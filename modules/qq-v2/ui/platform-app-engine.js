/**
 * Unified Multi-Platform App Shell Runtime for 微信 / LINE / WhatsApp / KakaoTalk.
 * Owns lifecycle, theme sync, scene navigation, zero-teardown chat refresh, avatars,
 * chats list chrome, standard chat settings, bookmarks pages, cover profile sheets,
 * and anchored message menus.
 */
import { normalizeMessagingPlatform } from '../platforms.js';
import {
    captureScrollAnchor, createPlatformMediaCache, createPlatformSessionController,
    openPlatformContactVoicePicker, openPlatformGroupManageSheet,
    openPlatformMediaViewer, openPlatformWorldbookSheet, restoreScrollAnchor,
} from './platform-chat-core.js';
import {
    bindPlatformRowSwipe, buildPlatformMessageActions, createPlatformModalKit, launchPlatformCall,
    openPlatformAddFriendDialog, openPlatformChatStickerSheet, openPlatformCreateGroupDialog,
    openPlatformMigrateSheet, openPlatformProfileMediaSheet, openPlatformTransferDialog,
    positionAnchoredMessageMenu,
} from './platform-dialogs-kit.js';
import { createComposerAutoHeightController } from './composer.js';
import { getPhoneSettings } from '../../settings.js';
import { patchConvPrefs } from '../storage/ux-state-store.js';
import { listBookmarks, removeBookmarkById } from './client-store.js';
import {
    createPlatformImageGenController, createPlatformVoiceController,
    hasPlatformAvatarOverride, hasPlatformCoverOverride,
    resolvePlatformAvatarAssetId, resolvePlatformCoverAssetId,
} from './media-kit.js';
import {
    asArray, asObject, asText, bindPlatformAppHostHooks, btn, createOpenedConversationSync,
    createPlatformOverlayManager, createPlatformSceneViewport, el, hashSeed, initialChar,
    mountPlatformTemporaryOverlay, pickPaletteColor, svgIcon,
} from './platform-shell-kit.js';

const SHARED_ICON_SPECS = Object.freeze({
    search: [[{ tag: 'circle', cx: '10.8', cy: '10.8', r: '6.5' }, { d: 'm19 19-3.6-3.6' }]],
    back: [[{ d: 'M15.2 5 8.2 12l7 7' }], { strokeWidth: '2.1' }],
    chevronRight: [[{ d: 'm9.2 6.2 5.8 5.8-5.8 5.8' }], { strokeWidth: '1.8' }],
    phone: [[{ d: 'M6.6 4.5h2.6l1.2 3.7-1.7 1.3a11.5 11.5 0 0 0 5.8 5.8l1.3-1.7 3.7 1.2v2.6a1.5 1.5 0 0 1-1.6 1.5A14.4 14.4 0 0 1 5.1 6.1 1.5 1.5 0 0 1 6.6 4.5Z' }]],
    video: [[{ tag: 'rect', x: '3', y: '6.5', width: '13', height: '11', rx: '2.2' }, { d: 'm16 10.5 5-3v9l-5-3Z' }]],
    bell: [[{ d: 'M6.5 10a5.5 5.5 0 1 1 11 0c0 4.5 1.7 5.8 1.7 5.8H4.8S6.5 14.5 6.5 10ZM10 19a2 2 0 0 0 4 0' }]],
    bellOff: [[{ d: 'M6.5 10a5.5 5.5 0 0 1 9.4-3.9M17.5 10c0 3 .8 4.6 1.4 5.4M4.8 15.8h10.8M10 19a2 2 0 0 0 4 0M4 4l16 16' }]],
    addUser: [[{ tag: 'circle', cx: '9.5', cy: '8', r: '3.2' }, { d: 'M3.5 19.5c.7-3 3-4.8 6-4.8s5.3 1.8 6 4.8M18.5 8v5M16 10.5h5' }]],
    newChat: [[{ d: 'M12 4.5c-4.7 0-8.5 2.9-8.5 6.5 0 2 1.1 3.8 2.9 5l-.6 2.7 2.8-1.4c1 .3 2.1.4 3.4.4 4.7 0 8.5-2.9 8.5-6.7S16.7 4.5 12 4.5ZM12 8.4v5.2M9.4 11h5.2' }]],
    moreDots: [[{ tag: 'circle', cx: '6', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '12', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '18', cy: '12', r: '1.5', fill: 'currentColor', stroke: 'none' }]],
    gear: [[{ tag: 'circle', cx: '12', cy: '12', r: '3.1' }, { d: 'M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M5.8 5.8l1.5 1.5M16.7 16.7l1.5 1.5M18.2 5.8l-1.5 1.5M7.3 16.7l-1.5 1.5' }]],
    plus: [[{ d: 'M12 5v14M5 12h14' }], { strokeWidth: '2.1' }],
    camera: [[{ d: 'M4 8.5h3l1.4-2h7.2l1.4 2h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18v-8A1.5 1.5 0 0 1 4 8.5Z' }, { tag: 'circle', cx: '12', cy: '13.5', r: '3' }]],
    gallery: [[{ tag: 'rect', x: '3.5', y: '5.2', width: '17', height: '13.6', rx: '2.2' }, { tag: 'circle', cx: '8.4', cy: '9.6', r: '1.3' }, { d: 'm4.6 16.6 4.4-4.2 3.1 3 2.4-2.2 4.9 4.4' }]],
    smiley: [[{ tag: 'circle', cx: '12', cy: '12', r: '8.8' }, { tag: 'circle', cx: '9.2', cy: '10.2', r: '1', fill: 'currentColor', stroke: 'none' }, { tag: 'circle', cx: '14.8', cy: '10.2', r: '1', fill: 'currentColor', stroke: 'none' }, { d: 'M8.5 14.3a3.9 3.9 0 0 0 7 0' }]],
    mic: [[{ tag: 'rect', x: '9', y: '4', width: '6', height: '10', rx: '3' }, { d: 'M6 11.5a6 6 0 0 0 12 0M12 17.5v3M9 20.5h6' }]],
    sendPlane: [[{ d: 'M3.5 11.5 20.4 4.2a.6.6 0 0 1 .8.75L15.6 20.3a.6.6 0 0 1-1.08.08l-3.1-5.4-5.4-3.1a.6.6 0 0 1 .08-1.08Z', fill: 'currentColor', stroke: 'none' }]],
    stopSquare: [[{ tag: 'rect', x: '6', y: '6', width: '12', height: '12', rx: '2.4', fill: 'currentColor', stroke: 'none' }]],
    play: [[{ d: 'm8 6 10 6-10 6V6Z', fill: 'currentColor', stroke: 'none' }]],
    close: [[{ d: 'M6 6l12 12M18 6 6 18' }], { strokeWidth: '2' }],
    pin: [[{ d: 'M14.5 4.5 19.5 9.5l-2 2-2.2-.6-3.8 3.8.6 2.3-1.4 1.4-3.5-3.5L4 18l3.1-3.2-3.5-3.5 1.4-1.4 2.3.6 3.8-3.8-.6-2.2 2-2Z' }]],
    location: [[{ d: 'M12 20.5s6.5-5.6 6.5-10.3a6.5 6.5 0 1 0-13 0c0 4.7 6.5 10.3 6.5 10.3Z' }, { tag: 'circle', cx: '12', cy: '10.2', r: '2.2' }]],
    wallet: [[{ tag: 'rect', x: '3.5', y: '6', width: '17', height: '12.5', rx: '2.4' }, { d: 'M15 10.2h5.5v4.2H15a2.1 2.1 0 0 1 0-4.2Z' }]],
    spark: [[{ d: 'M12 3l2.2 6.2L20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.8L12 3Z' }]],
    reply: [[{ d: 'M9 7 4 12l5 5M4 12h10.5a5 5 0 0 1 5 5v1' }]],
    copy: [[{ tag: 'rect', x: '8', y: '8', width: '11', height: '12', rx: '1.6' }, { d: 'M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15' }]],
    edit: [[{ d: 'M16.5 4.5a2.1 2.1 0 0 1 3 3L9 18l-4 1 1-4L16.5 4.5Z' }]],
    undo: [[{ d: 'M9 7 4 12l5 5M4 12h10a5 5 0 0 1 0 10h-2' }]],
    select: [[{ tag: 'circle', cx: '12', cy: '12', r: '8.5' }, { d: 'm8.5 12 2.4 2.4L15.6 9.6' }]],
    trash: [[{ d: 'M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12' }]],
    refresh: [[{ d: 'M20 12a8 8 0 1 1-2.3-5.6L20 8.5M20 4v4.5h-4.5' }]],
    check: [[{ d: 'm5 12.5 4.5 4.5L19 7.5' }], { strokeWidth: '2.1' }],
    menu: [[{ d: 'M4.5 7h15M4.5 12h15M4.5 17h15' }], { strokeWidth: '1.9' }],
});

export function createPlatformIcons(overrides = {}, defaultStrokeWidth = '1.85') {
    const out = {
        star: (filled) => svgIcon([{
            d: 'm12 3.8 2.5 5.1 5.6.8-4 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4-4 5.6-.8L12 3.8Z',
            fill: filled ? '#FBBF24' : 'none',
            stroke: filled ? '#FBBF24' : 'currentColor',
        }], { strokeWidth: defaultStrokeWidth }),
    };
    for (const [k, [paths, opts]] of Object.entries(SHARED_ICON_SPECS)) {
        out[k] = () => svgIcon(paths, { strokeWidth: defaultStrokeWidth, ...opts });
    }
    return Object.freeze({ ...out, ...overrides });
}

export function openWallpaperPresetSheet(ctx, conv, {
    title = '选择聊天背景', presets = [], prefKey = '', uploadTitle = '上传聊天背景', uploadLabel = '从相册 / 图库上传背景图',
    openMediaPicker = null,
} = {}) {
    const isGroup = conv?.kind === 'group';
    const pickMedia = openMediaPicker || ctx.openProfileMediaSheet;
    ctx.modalKit.openActionSheet({
        title,
        items: [
            ...presets.map((p) => ({
                label: p.label,
                onSelect: async () => {
                    patchConvPrefs(ctx.getScopeId(), conv.conversationId, { [prefKey]: p.id });
                    if (asText(conv.backgroundAssetId)) {
                        const method = isGroup ? 'updateGroupProfile' : 'updatePrivateProfile';
                        await ctx.facade.intent[method]?.({ conversationId: conv.conversationId, profile: { backgroundAssetId: '' } });
                    }
                    ctx.showToast(`已切换为「${p.label}」`);
                    await ctx.render();
                },
            })),
            {
                label: uploadLabel,
                onSelect: () => pickMedia({
                    title: uploadTitle,
                    owner: isGroup ? 'group' : 'private',
                    conversationId: conv.conversationId,
                    fieldName: 'backgroundAssetId',
                    mediaKind: 'background',
                    library: 'chat-background',
                    currentAssetId: conv.backgroundAssetId,
                }),
            },
        ],
    });
}

export function textEl(tag, className = '', text = '', attrs = {}) {
    const node = el(tag, className, attrs);
    if (text !== undefined && text !== null && text !== '') node.textContent = String(text);
    return node;
}

export function iconBtn(icon, className = '', label = '', onClick = null, attrs = {}) {
    const node = btn('', className, { ...(label ? { 'aria-label': label } : {}), ...attrs });
    if (icon) node.append(typeof icon === 'function' ? icon() : icon);
    if (typeof onClick === 'function') node.addEventListener('click', onClick);
    return node;
}

export function makeCellRow({
    cellClass = '', labelClass = '', valueClass = '', arrowClass = '', iconWrapClass = '',
    dangerClass = 'is-danger', chevronIcon = null, label = '', value = null, leading = null,
    trailing = null, icon = null, iconClass = '', extraClass = '', attrs = {}, arrow = true,
    danger = false, tapFeedback = false, inert = false, onClick = null,
} = {}) {
    const clickable = !inert && typeof onClick === 'function';
    const cls = [cellClass, extraClass, inert ? 'is-inert-decor' : ''].filter(Boolean).join(' ');
    const row = clickable ? btn('', cls, attrs) : el('div', cls, { ...(inert ? { 'aria-disabled': 'true' } : {}), ...attrs });
    if (leading) row.append(leading);
    if (icon) {
        const ic = el('span', [iconWrapClass, iconClass].filter(Boolean).join(' '));
        ic.append(typeof icon === 'function' ? icon() : icon);
        row.append(ic);
    }
    row.append(textEl('span', danger ? `${labelClass} ${dangerClass}`.trim() : labelClass, label));
    if (trailing) row.append(trailing);
    else if (value !== null && value !== undefined && value !== '') row.append(textEl('span', valueClass, String(value)));
    if (arrow && chevronIcon && (clickable || inert)) {
        const arr = el('span', arrowClass);
        arr.append(typeof chevronIcon === 'function' ? chevronIcon() : chevronIcon);
        row.append(arr);
    }
    if (clickable) {
        row.addEventListener('click', () => {
            if (tapFeedback) row.classList.add('is-tapped');
            onClick();
        });
    }
    return row;
}

export function makeSwitchRow({
    cellClass = '', labelClass = '', switchClass = '', trackClass = '',
    label = '', checked = false, attrs = {}, inputAttrs = {}, onChange = null,
} = {}) {
    const row = el('label', cellClass, attrs);
    const sw = el('span', switchClass);
    const inp = el('input', '', { type: 'checkbox', ...inputAttrs });
    inp.checked = Boolean(checked);
    inp.addEventListener('change', () => onChange?.(inp.checked));
    sw.append(inp, el('span', trackClass));
    row.append(textEl('span', labelClass, label), sw);
    return row;
}

export function buildSelfEntity(stateData) {
    const selfName = asText(stateData?.context?.user?.name) || '我';
    return {
        selfName,
        entity: { formalName: selfName, ...asObject(stateData?.selfProfile), avatarUrl: stateData?.context?.user?.avatar },
    };
}

export function createPlatformAppEngine(appOpts = {}, spec = {}) {
    const {
        facade, shell = {}, scopeId: initialScopeId = '', onError = () => {},
        getSettings = getPhoneSettings, isVisible = () => true, isCurrent = () => true, onDeferredRender = () => {},
    } = appOpts;
    if (!facade?.query || !facade?.intent) throw new TypeError(`${spec.platformLabel || 'Platform'} App needs an injected Facade`);

    const p = spec.prefix;
    const platformId = spec.platformId;
    const rootClass = `yuzi-${p}-app`;
    const viewportClass = `yuzi-${p}-viewport`;
    const sceneClass = `yuzi-${p}-scene`;
    const bodyClass = spec.bodyClass || `yuzi-${p}-body`;
    const streamSelector = spec.streamSelector || `[data-${p}-stream]`;
    const inputSelector = spec.inputSelector || `[data-${p}-input="1"]`;
    const rootIsContainer = spec.rootMode === 'container';

    let root = null;
    let viewport = null;
    let disposed = false;
    let renderEpoch = 0;
    let resolveReady;
    const ready = new Promise((res) => { resolveReady = res; });
    const settleReady = (ok) => { resolveReady?.(ok); resolveReady = null; };

    let activeTab = spec.defaultTab || 'chats';
    const pageStack = [];
    let lastNavDepth = 0;
    let lastSceneKey = '';
    let activeScopeId = asText(initialScopeId);
    let hostHooks = null;
    let activeCallHandle = null;
    let activeChatView = null;
    let forceScrollBottomConvId = '';
    let pendingScrollRestore = null;
    let refreshTimer = null;
    let refreshQueued = false;
    let pendingReloadChat = false;

    const sceneScrollTops = new Map();
    const activeOverlayElements = new Set();
    const mediaCache = createPlatformMediaCache(facade);
    const composerAutoHeight = createComposerAutoHeightController();

    const topPage = () => pageStack[pageStack.length - 1] || null;
    const currentSceneKey = () => {
        const top = topPage();
        return top ? `${pageStack.length}:${top.type}:${top.conversationId || ''}` : `tab:${activeTab}`;
    };
    const isActive = (token) => !disposed && isCurrent() && isVisible() && token === renderEpoch;
    const getThemeMode = () => (getSettings()?.phoneThemeMode === 'dark' ? 'dark' : 'light');

    const overlays = createPlatformOverlayManager({
        getRoot: () => root,
        shell,
        toastClassName: `yuzi-${p}-toast`,
        toastVisibleClass: '',
        toastErrorClass: '',
        toastDurationMs: spec.toastDurationMs || 2000,
    });
    const showToast = (msg, isErr = false) => overlays.showToast(msg, isErr);

    const reportError = (err, silentToast = false) => {
        if (!silentToast) showToast(err?.message || '操作失败，请重试', true);
        try { onError(err); } catch {}
    };

    const syncTheme = () => {
        if (disposed || !root) return 'light';
        const mode = getThemeMode();
        if (root.getAttribute('data-yuzi-phone-theme') !== mode) root.setAttribute('data-yuzi-phone-theme', mode);
        for (const elNode of [...activeOverlayElements]) {
            if (!elNode?.isConnected) { activeOverlayElements.delete(elNode); continue; }
            if (elNode.getAttribute?.('data-yuzi-phone-theme') !== mode) elNode.setAttribute('data-yuzi-phone-theme', mode);
        }
        spec.onSyncTheme?.(root, mode, ctx);
        return mode;
    };

    const mountTrackedOverlay = (element, options = {}) => {
        if (!element) return () => {};
        element.setAttribute?.('data-yuzi-phone-theme', getThemeMode());
        activeOverlayElements.add(element);
        let closed = false, tracked = () => {};
        const userOnClose = options.onClose;
        const rawDispose = mountPlatformTemporaryOverlay(element, {
            layerClass: spec.ui?.layerClass || `yuzi-${p}-layer`,
            fallbackHost: root,
            closeOnEscape: true,
            ...options,
            onClose: () => {
                if (closed) return;
                closed = true;
                activeOverlayElements.delete(element);
                tracked();
                try { userOnClose?.(); } catch {}
            },
        });
        tracked = overlays.track(() => { activeOverlayElements.delete(element); rawDispose(); });
        if (closed) tracked();
        return tracked;
    };

    const trackOverlay = (disposeFn, element = null) => {
        if (typeof disposeFn !== 'function') return () => {};
        if (element) { element.setAttribute?.('data-yuzi-phone-theme', getThemeMode()); activeOverlayElements.add(element); }
        return overlays.track(() => { if (element) activeOverlayElements.delete(element); disposeFn(); });
    };

    const hasActiveOverlay = () => {
        for (const elNode of [...activeOverlayElements]) if (!elNode?.isConnected) activeOverlayElements.delete(elNode);
        return overlays.hasActive() || activeOverlayElements.size > 0;
    };

    const closeOverlays = () => {
        overlays.closeAll();
        activeOverlayElements.clear();
        if (spec.coverAttr) root?.removeAttribute(spec.coverAttr);
        root?.querySelectorAll('.is-menu-target').forEach((n) => n.classList.remove('is-menu-target'));
        spec.onCloseOverlays?.(ctx);
    };

    const clearActiveChatView = () => {
        if (!activeChatView) return;
        const prev = activeChatView;
        activeChatView = null;
        try { prev.dispose?.(); } catch {}
    };

    const syncRuntimeOpenedConversation = createOpenedConversationSync({
        facade,
        getScopeId: () => activeScopeId,
        getOpenedConversationId: () => (topPage()?.type === 'chat' ? asText(topPage().conversationId) : ''),
        isVisible,
        isDisposed: () => disposed,
    });

    const clearPendingRefresh = () => {
        if (refreshTimer !== null) { clearTimeout(refreshTimer); refreshTimer = null; }
        refreshQueued = false;
        pendingReloadChat = false;
    };

    const scheduleRefresh = ({ reloadActiveChat = false } = {}) => {
        if (disposed || !viewport || !isCurrent()) return;
        if (!isVisible()) { onDeferredRender(); return; }
        if (reloadActiveChat) pendingReloadChat = true;
        if (refreshQueued || refreshTimer !== null) return;
        const run = async () => {
            refreshTimer = null;
            refreshQueued = false;
            const shouldReload = pendingReloadChat;
            pendingReloadChat = false;
            if (disposed || !viewport || !isCurrent() || !isVisible()) return;
            const current = topPage();
            if (shouldReload && current?.type === 'chat' && current.conversationId) {
                try { await session.loadMessages(current.conversationId, { retain: true }); } catch {}
            }
            if (!disposed && viewport && isCurrent() && isVisible()) await render();
        };
        const delay = Number(spec.refreshDelayMs) || 0;
        if (delay > 0) refreshTimer = setTimeout(() => { void run(); }, delay);
        else { refreshQueued = true; queueMicrotask(() => { if (refreshQueued) void run(); }); }
    };

    const session = createPlatformSessionController({
        facade,
        platform: platformId,
        onRefresh: (event) => {
            if (disposed || !isCurrent()) return;
            if (event?.source === 'facade' && asText(event?.reason) === 'conversation-opened') return;
            scheduleRefresh({ reloadActiveChat: event?.source === 'facade' });
        },
    });

    const voiceController = createPlatformVoiceController({
        facade,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) scheduleRefresh(); },
        onToast: showToast,
        reportError: (e) => reportError(e, true),
    });

    const imageGenController = createPlatformImageGenController({
        facade,
        getSettings,
        onStateChange: () => { if (!disposed && isCurrent() && isVisible()) scheduleRefresh(); },
        onSuccess: async ({ conversationId } = {}) => {
            if (conversationId) await reloadChat(conversationId, { retain: true });
            else await render();
        },
        onToast: showToast,
        reportError: (e) => reportError(e, true),
    });

    const modalKit = createPlatformModalKit({
        getRoot: () => root,
        closeOverlays,
        mountOverlay: mountTrackedOverlay,
        reportError,
        ui: spec.ui || {},
    });

    const avatarCfg = spec.avatar || {};
    const renderAvatar = (entity, sizeClass = '') => {
        const isGroup = entity?.kind === 'group';
        const ownAsset = resolvePlatformAvatarAssetId(entity, platformId);
        const members = isGroup ? asArray(entity?.group?.members).filter(Boolean).slice(0, 4) : [];
        const useMosaic = isGroup
            && (!avatarCfg.checkOwnAssetForGroup || !ownAsset)
            && (avatarCfg.mosaicRequiresTwo ? members.length >= 2 : true);
        if (useMosaic) {
            const countCls = avatarCfg.mosaicCountClasses
                ? (members.length === 2 ? ' is-two' : members.length === 3 ? ' is-three' : '')
                : '';
            const wrap = el(avatarCfg.tag || 'div', `${avatarCfg.cls} ${avatarCfg.mosaicCls}${countCls}${sizeClass ? ` ${sizeClass}` : ''}`.trim());
            const slots = members.length ? members : [{ formalName: entity.title || '群' }];
            slots.forEach((m) => {
                const cell = el('span', avatarCfg.mosaicCellCls);
                const nm = asText(m.formalName || m.name) || '?';
                cell.style.background = pickPaletteColor(nm, spec.palette, spec.paletteSeed);
                cell.textContent = initialChar(nm, spec.initialFallback);
                mediaCache.bindMediaImage(cell, { assetId: resolvePlatformAvatarAssetId(m, platformId), directUrl: asText(m?.avatarUrl), alt: '' });
                wrap.append(cell);
            });
            return wrap;
        }
        const name = asText(entity?.formalName || entity?.title || entity?.name) || spec.initialFallback || '?';
        const node = el(avatarCfg.tag || 'div', `${avatarCfg.cls}${sizeClass ? ` ${sizeClass}` : ''}`.trim());
        node.style.background = pickPaletteColor(name, spec.palette, spec.paletteSeed);
        node.textContent = initialChar(name, spec.initialFallback);
        mediaCache.bindMediaImage(node, { assetId: ownAsset, directUrl: asText(entity?.avatarUrl), alt: '' });
        return node;
    };

    const createScrollBody = (extraClass = '', padding = '0') => {
        const body = el('main', `${bodyClass}${extraClass ? ` ${extraClass}` : ''} phone-app-body`);
        body.style.padding = padding;
        body.style.color = `var(--yuzi-${p}-text)`;
        return body;
    };

    const fetchState = async () => {
        const state = await session.loadState();
        let context = asObject(state.context);
        if (!context.scopeId && typeof facade.query.currentContext === 'function') {
            context = asObject((await facade.query.currentContext())?.context);
        }
        const nextScope = asText(state.scopeId || context.scopeId);
        if (nextScope) activeScopeId = nextScope;
        const { conversations, allFriends } = state;
        const unreadTotal = typeof spec.computeUnreadTotal === 'function'
            ? spec.computeUnreadTotal(conversations, ctx)
            : conversations.reduce((sum, c) => sum + Math.max(0, Math.trunc(Number(c?.unreadCount) || 0)), 0);
        return {
            scopeId: activeScopeId, context, conversations, allFriends,
            selfProfile: asObject(state.currentProfile), globalSettings: asObject(state.globalSettings),
            totalUnread: unreadTotal, unreadTotal,
        };
    };

    const pushPage = (next) => {
        closeOverlays();
        clearActiveChatView();
        if (next?.type === 'chat' && next.conversationId) forceScrollBottomConvId = next.conversationId;
        pageStack.push(next);
        void render();
    };

    const openChat = async (conversationId, { resetStack = false } = {}) => {
        const cid = asText(conversationId);
        if (!cid || disposed) return;
        closeOverlays();
        clearActiveChatView();
        spec.onOpenChat?.(cid, ctx);
        if (resetStack) { activeTab = spec.defaultTab || 'chats'; pageStack.length = 0; }
        forceScrollBottomConvId = cid;
        pageStack.push({ type: 'chat', conversationId: cid });
        try { await syncRuntimeOpenedConversation.openNow(cid); } catch {}
        await session.loadMessages(cid, { prepend: false, retain: false });
        clearPendingRefresh();
        await render();
    };

    const reloadChat = async (conversationId, { retain = true, scrollBottom = false } = {}) => {
        if (scrollBottom) forceScrollBottomConvId = conversationId;
        await session.loadMessages(conversationId, { prepend: false, retain });
        await render();
    };

    const popPage = () => {
        if (!pageStack.length) return;
        closeOverlays();
        voiceController.stop();
        clearActiveChatView();
        spec.onBeforePop?.(ctx);
        pageStack.pop();
        void render();
    };

    const switchTab = (tabId) => {
        if (activeTab === tabId && pageStack.length === 0) return;
        closeOverlays();
        voiceController.stop();
        clearActiveChatView();
        spec.onTabSwitch?.(tabId, ctx);
        activeTab = tabId;
        pageStack.length = 0;
        void render();
    };

    const sceneViewport = createPlatformSceneViewport({
        sceneClass,
        dragScrimVar: `--yuzi-${p}-drag-scrim`,
        stackingMode: spec.stackingMode || 'prepend',
        pushDurationMs: 365, popDurationMs: 345, swipeSettleMs: 225, edgeThresholdPx: 28,
        canStartDrag: () => pageStack.length > 0 && !hasActiveOverlay() && (adapters?.canStartDrag ? adapters.canStartDrag() : true),
        isDisposed: () => disposed,
        onBeforeDragPop: () => {
            closeOverlays();
            voiceController.stop();
            clearActiveChatView();
            spec.onBeforePop?.(ctx);
        },
        onPopCommitted: () => { pageStack.pop(); void render(); },
    });

    const startCall = (conv, mode, stateData) => {
        closeOverlays();
        return launchPlatformCall({
            facade, scopeId: activeScopeId, platform: platformId, conv, mode,
            getRoot: () => root, selfName: asText(stateData?.context?.user?.name) || '我',
            storyTime: asText(stateData?.context?.storyTime),
            renderAvatar: (t) => renderAvatar(t, spec.callAvatarSize || 'is-profile'),
            showToast, getActiveCall: () => activeCallHandle, setActiveCall: (h) => { activeCallHandle = h; },
            onFinished: () => {
                if (topPage()?.type === 'chat' && topPage()?.conversationId === conv.conversationId) {
                    void reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
                } else void render();
            },
        });
    };

    const openCallChoiceSheet = (conv, stateData, { title = '', voiceLabel = '语音通话', videoLabel = '视频通话' } = {}) => {
        if (!conv?.conversationId) return false;
        if (conv.kind === 'group') { showToast('群聊暂不支持发起单人通话'); return false; }
        modalKit.openActionSheet({
            title: title || `呼叫 ${conv.remark || conv.formalName || conv.title}`,
            items: [
                { label: voiceLabel, onSelect: () => startCall(conv, 'voice', stateData) },
                { label: videoLabel, onSelect: () => startCall(conv, 'video', stateData) },
            ],
        });
        return true;
    };

    const openMediaViewer = (opts = {}) => {
        const close = openPlatformMediaViewer({ ...opts, container: root, fallbackHost: root, onToast: showToast });
        if (typeof close === 'function') trackOverlay(close);
        return close;
    };

    const openProfileMediaSheet = (opts = {}) => openPlatformProfileMediaSheet({
        facade, mediaCache, platform: platformId, platformLabel: spec.platformLabel,
        getRoot: () => root, trackOverlay: (fn) => trackOverlay(fn), closeOverlays, modalKit,
        showToast, reportError, isDisposed: () => disposed, ui: spec.ui || {},
        allowViewFull: spec.mediaAllowViewFull === true, coverLabel: spec.mediaCoverLabel || '封面',
        attrs: spec.mediaAttrs || {}, onApplied: () => render(), ...opts,
    });

    const openAddFriend = (opts = {}) => openPlatformAddFriendDialog({
        scopeId: activeScopeId,
        facade, platform: platformId, platformLabel: spec.platformLabel, modalKit,
        getRoot: () => root, showToast, reportError, onAdded: () => render(), ...opts,
    });

    const openCreateGroup = (friendsList, opts = {}) => openPlatformCreateGroupDialog({
        facade, platform: platformId, friends: asArray(friendsList).filter((c) => (
            normalizeMessagingPlatform(c?.platform) === platformId && c?.kind === 'private'
            && !c?.assistantCharacterId && ['active', 'contact'].includes(c?.status) && asText(c?.personId)
        )),
        modalKit, showToast, reportError, ui: spec.ui || {},
        onCreated: async (res) => {
            const cid = asText(res?.result?.conversation?.conversationId);
            if (cid) await openChat(cid);
            else await render();
        },
        ...opts,
    });

    const openTransfer = (conv, opts = {}) => openPlatformTransferDialog({
        session, conv, platform: platformId, modalKit, showToast, reportError, ui: spec.ui || {},
        onSent: async () => { await reloadChat(conv.conversationId, { retain: true, scrollBottom: true }); },
        ...opts,
    });

    const openStickerSheet = (conv, opts = {}) => openPlatformChatStickerSheet({
        facade, session, mediaCache, conv, getRoot: () => root, showToast,
        onSent: async () => { await reloadChat(conv.conversationId, { retain: true, scrollBottom: true }); },
        onChanged: () => { void render(); }, ...opts,
    });

    const toggleMutePref = (cid, nextMuted, rerender = true) => {
        patchConvPrefs(activeScopeId, cid, { muted: nextMuted });
        void facade.intent.syncLiveStatusWorldbook?.({});
        showToast(nextMuted ? '已开启消息免打扰' : '已关闭消息免打扰');
        if (rerender) void render();
    };

    const togglePinPref = (cid, nextPinned, rerender = true) => {
        patchConvPrefs(activeScopeId, cid, { pinned: nextPinned });
        showToast(nextPinned ? '已置顶聊天' : '已取消置顶');
        if (rerender) void render();
    };

    const confirmDeleteConv = (conv, { resetStack = false, title = '', confirmText = '', onDeleted = null } = {}) => {
        const isGroup = conv.kind === 'group';
        modalKit.openDialog({
            title: title || (isGroup ? `确定清空“${conv.title}”的群聊记录？` : `确定删除与“${conv.title}”的会话？`),
            confirmText: confirmText || (isGroup ? '清空' : '删除'),
            danger: true,
            onConfirm: async () => {
                const res = await facade.intent.deleteConversation?.({ conversationId: conv.conversationId });
                if (!res?.ok) throw new Error(res?.error?.message || '操作失败');
                session.resetMessages(conv.conversationId);
                onDeleted?.(conv.conversationId);
                if (resetStack) { clearActiveChatView(); pageStack.length = 0; }
                showToast(isGroup ? '已清空群聊记录' : '已删除会话');
                await render();
            },
        });
    };

    const promptSendText = (conv, { title, placeholder, confirmText = '发送', multiline = false, sendFn, onSent = null } = {}) => modalKit.openPromptDialog({
        title, placeholder, confirmText, multiline,
        onConfirm: async (val) => {
            if (!val) { showToast('请输入内容'); return true; }
            const res = await sendFn(val);
            if (!res?.ok) throw new Error(res?.error?.message || '发送失败');
            await onSent?.();
            await reloadChat(conv.conversationId, { retain: true, scrollBottom: true });
            return false;
        },
    });

    const renderTabBar = (tabs, totalUnread, barSpec = {}) => {
        const bar = el('nav', `yuzi-${p}-tabbar`, { 'aria-label': `${spec.platformLabel} 导航`, 'data-phone-bottom-bar': '' });
        tabs.forEach((item) => {
            const active = !item.inert && activeTab === item.id;
            const cls = `yuzi-${p}-tab-btn${active ? ' is-active' : ''}${item.inert ? ' is-inert-decor' : ''}`;
            const tabBtn = btn('', cls, {
                [`data-${p}-tab`]: item.id,
                'aria-current': active ? 'page' : undefined,
                ...(item.inert ? { 'aria-disabled': 'true', ...(barSpec.inertTabIndex ? { tabindex: '-1' } : {}) } : {}),
            });
            const iconWrap = el('span', `yuzi-${p}-tab-icon-wrap`);
            iconWrap.append(item.icon(active));
            const badgeNum = item.badge === 'unread' ? totalUnread : (Number(item.badge) || 0);
            if (badgeNum > 0) {
                iconWrap.append(textEl('span', barSpec.badgeClass || `yuzi-${p}-tab-badge`, badgeNum > 99 ? '99+' : String(badgeNum)));
            }
            tabBtn.append(iconWrap, textEl('span', barSpec.labelClass || '', item.label));
            if (!item.inert) tabBtn.addEventListener('click', () => switchTab(item.id));
            bar.append(tabBtn);
        });
        return bar;
    };

    const ctx = {
        facade, shell, getSettings, prefix: p, platformId, platformLabel: spec.platformLabel,
        session, mediaCache, voiceController, imageGenController, composerAutoHeight, modalKit, overlays, sceneViewport,
        pageStack, topPage, currentSceneKey, isActive, getThemeMode, syncTheme,
        getRoot: () => root, getViewport: () => viewport, getScopeId: () => activeScopeId,
        getActiveTab: () => activeTab, setActiveTab: (t) => { activeTab = t; },
        isDisposed: () => disposed,
        setForceScrollBottom: (cid) => { forceScrollBottomConvId = asText(cid); },
        consumeForceScrollBottom: (cid) => {
            if (forceScrollBottomConvId && forceScrollBottomConvId === cid) { forceScrollBottomConvId = ''; return true; }
            return false;
        },
        getPendingScrollRestore: () => pendingScrollRestore,
        setPendingScrollRestore: (v) => { pendingScrollRestore = v; },
        showToast, reportError, mountTrackedOverlay, trackOverlay, closeOverlays, hasActiveOverlay,
        renderAvatar, createScrollBody, renderTabBar,
        openChat, reloadChat, pushPage, popPage, switchTab, render: () => render(), scheduleRefresh,
        startCall, openCallChoiceSheet, openMediaViewer, openProfileMediaSheet,
        openAddFriend, openCreateGroup, openTransfer, openStickerSheet,
        toggleMutePref, togglePinPref, confirmDeleteConv, promptSendText,
        openWorldbook: (conv, stateData) => openPlatformWorldbookSheet({
            facade, conversation: conv, globalWorldbookEnabled: stateData.globalSettings?.worldbook?.enabled === true,
            container: root, onUpdated: () => render(), onToast: showToast,
        }),
        openGroupManage: (conv, stateData) => openPlatformGroupManageSheet({
            facade, conversation: conv, samePlatformFriends: stateData.allFriends, container: root,
            onUpdated: () => render(), onLeft: () => { clearActiveChatView(); pageStack.length = 0; void render(); }, onToast: showToast,
        }),
        openContactVoice: (personId, currentVoiceId, currentVoice, onUpdated) => openPlatformContactVoicePicker({
            facade, personId, currentVoiceId, currentVoice, onUpdated: onUpdated || (() => render()), onToast: showToast,
        }),
        openMigrate: (conv, onMigrated) => openPlatformMigrateSheet({
            facade, conv, currentPlatform: platformId, currentLabel: spec.platformLabel, modalKit, showToast,
            onMigrated: onMigrated || (async () => { clearActiveChatView(); pageStack.length = 0; await render(); }),
        }),
        openRemarkPrompt: (conv, { title = '设置备注', placeholder = '输入备注名', confirmText = '保存' } = {}) => modalKit.openPromptDialog({
            title, placeholder, initialValue: asText(conv?.remark), confirmText,
            onConfirm: async (remark) => {
                const res = await facade.intent.updatePrivateProfile?.({ conversationId: conv.conversationId, profile: { remark } });
                if (!res?.ok) throw new Error(res?.error?.message || '保存失败');
                showToast(remark ? '备注已更新' : '已清除备注');
                await render();
            },
        }),
    };

    const adapters = spec.setup(ctx);

    async function render() {
        if (disposed || !viewport || !isCurrent()) { settleReady(false); return; }
        if (!isVisible()) { onDeferredRender(); return; }
        syncRuntimeOpenedConversation(true);
        const token = ++renderEpoch;
        try {
            const stateData = await fetchState();
            if (!isActive(token)) return;
            syncTheme();
            spec.onAfterStateLoaded?.(stateData, ctx);

            const current = topPage();
            const preDepth = pageStack.length;
            const preKey = currentSceneKey();

            // Zero-teardown in-place patch when staying in the same chat room
            if (
                current?.type === 'chat'
                && preDepth === lastNavDepth
                && preKey === lastSceneKey
                && activeChatView?.conversationId === current.conversationId
                && activeChatView.scene?.isConnected
                && sceneViewport.getCurrentScene() === activeChatView.scene
                && activeChatView.canPatch(stateData)
            ) {
                const patched = await activeChatView.patch(stateData, token);
                if (!isActive(token)) return;
                if (patched === true) { settleReady(true); return; }
            }

            const oldScene = sceneViewport.getCurrentScene();
            const prevStream = oldScene?.querySelector(streamSelector) || null;
            const sameChat = current?.type === 'chat' && prevStream?.getAttribute(`data-${p}-stream`) === current.conversationId;
            const savedStreamTop = sameChat ? (Number(prevStream.scrollTop) || 0) : 0;
            const wasNearBottom = !sameChat || (prevStream.scrollHeight - prevStream.scrollTop - prevStream.clientHeight) <= 72;

            let focusSnapshot = null;
            const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
            if (oldScene && activeEl && oldScene.contains(activeEl)) {
                const sels = [inputSelector, spec.searchInputSelector, spec.inChatSearchInputSelector].filter(Boolean);
                const hit = sels.find((s) => activeEl.matches?.(s));
                if (hit) focusSnapshot = { sel: hit, start: activeEl.selectionStart, end: activeEl.selectionEnd };
            }

            let sameSceneBodyAnchor = null;
            if (oldScene && lastSceneKey) {
                const prevBody = oldScene.querySelector(`.${bodyClass}`);
                if (prevBody) {
                    sceneScrollTops.set(lastSceneKey, prevBody.scrollTop);
                    if (preKey === lastSceneKey) sameSceneBodyAnchor = captureScrollAnchor(prevBody);
                }
            }

            clearActiveChatView();

            let built = current
                ? await adapters.renderPage(token, current, stateData)
                : await adapters.renderTab(token, activeTab, stateData);
            if (!isActive(token)) { built?.chatView?.dispose?.(); return; }

            const content = built?.fragment || built?.content || built;
            const nextChatView = built?.chatView || null;
            const nextDepth = pageStack.length;
            const nextKey = currentSceneKey();
            const reqMode = !oldScene ? 'none' : nextDepth > lastNavDepth ? 'push' : nextDepth < lastNavDepth ? 'pop' : 'none';

            const nextScene = el('div', sceneClass, { [`data-${p}-scene-key`]: nextKey });
            nextScene.append(content);
            const commit = sceneViewport.commitScene(nextScene, { depth: nextDepth, mode: reqMode });
            const effMode = commit?.mode || 'none';

            if (nextChatView && topPage()?.type === 'chat') {
                nextChatView.attachScene(nextScene);
                activeChatView = nextChatView;
            }

            const topAfter = topPage();
            if (topAfter?.type === 'chat') {
                const streamEl = nextScene.querySelector(streamSelector);
                const cid = topAfter.conversationId;
                const restore = pendingScrollRestore?.conversationId === cid ? pendingScrollRestore : null;
                if (restore) pendingScrollRestore = null;
                const forceBottom = ctx.consumeForceScrollBottom(cid);
                const applyScroll = () => {
                    if (!streamEl?.isConnected) return;
                    if (restore?.mode === 'anchor') {
                        streamEl.scrollTop = Math.max(0, restore.prevScrollTop + Math.max(0, streamEl.scrollHeight - restore.prevScrollHeight));
                    } else if (forceBottom || effMode !== 'none' || nextKey !== lastSceneKey || wasNearBottom) {
                        streamEl.scrollTop = streamEl.scrollHeight;
                    } else {
                        streamEl.scrollTop = savedStreamTop;
                    }
                };
                applyScroll();
                const nextInput = nextScene.querySelector(inputSelector);
                if (nextInput) composerAutoHeight.schedule(nextInput);
                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => {
                        if (disposed || !nextScene.isConnected) return;
                        applyScroll();
                        if (effMode === 'none' && focusSnapshot && !hasActiveOverlay()) {
                            const tgt = nextScene.querySelector(focusSnapshot.sel);
                            if (tgt && !tgt.disabled) {
                                tgt.focus({ preventScroll: true });
                                if (typeof focusSnapshot.start === 'number') {
                                    try { tgt.setSelectionRange(focusSnapshot.start, focusSnapshot.end ?? focusSnapshot.start); } catch {}
                                }
                            }
                        }
                    });
                }
            } else {
                const bodyEl = nextScene.querySelector(`.${bodyClass}`);
                if (bodyEl) {
                    if (effMode === 'none' && nextKey === lastSceneKey && sameSceneBodyAnchor) restoreScrollAnchor(bodyEl, sameSceneBodyAnchor);
                    else if ((effMode === 'pop' || reqMode === 'pop' || nextKey === lastSceneKey) && sceneScrollTops.has(nextKey)) {
                        bodyEl.scrollTop = sceneScrollTops.get(nextKey);
                    }
                }
                if (focusSnapshot && !hasActiveOverlay() && spec.searchInputSelector && focusSnapshot.sel === spec.searchInputSelector) {
                    const tgt = nextScene.querySelector(focusSnapshot.sel);
                    if (tgt) {
                        tgt.focus({ preventScroll: true });
                        if (typeof focusSnapshot.start === 'number') {
                            try { tgt.setSelectionRange(focusSnapshot.start, focusSnapshot.end ?? focusSnapshot.start); } catch {}
                        }
                    }
                }
            }

            lastNavDepth = nextDepth;
            lastSceneKey = nextKey;
            settleReady(true);
        } catch (err) {
            if (isActive(token)) {
                reportError(err, spec.silentRenderErrors === true);
                settleReady(false);
            }
        }
    }

    const appApi = {
        mount(container) {
            if (!container) throw new TypeError(`${spec.platformLabel} App mount requires a container`);
            disposed = false;
            viewport = el('div', viewportClass);
            sceneViewport.attach(viewport);
            if (rootIsContainer) {
                root = container;
                root.classList.add(rootClass);
                root.replaceChildren(viewport);
            } else {
                root = el('div', rootClass, spec.rootAttr ? { [spec.rootAttr]: '1' } : {});
                root.append(viewport);
                container.replaceChildren(root);
            }
            syncTheme();
            hostHooks?.dispose();
            hostHooks = bindPlatformAppHostHooks({
                platformId,
                syncTheme: (detail) => { if (!disposed && root && (!detail?.key || detail.key === 'phoneThemeMode')) syncTheme(); },
                onCloseOverlays: closeOverlays,
                onOpenChat: (cid) => { void openChat(cid, { resetStack: rootIsContainer }); },
                isDisposed: () => disposed,
            });
            if (!hostHooks.consumeInitialTarget()) void render();
            return this;
        },
        whenReady: () => ready,
        async refresh() {
            if (disposed || !viewport || !isCurrent()) return;
            clearPendingRefresh();
            const current = topPage();
            if (current?.type === 'chat') await session.loadMessages(current.conversationId, { prepend: false, retain: true });
            await render();
        },
        handleChange: () => true,
        resume() { syncRuntimeOpenedConversation(true); },
        suspend() {
            syncRuntimeOpenedConversation(false);
            clearPendingRefresh();
            clearActiveChatView();
            voiceController.stop();
            composerAutoHeight.cancel();
            spec.onSuspend?.(ctx);
        },
        ...(spec.hasReset ? {
            reset() {
                syncRuntimeOpenedConversation(false);
                clearActiveChatView();
                activeCallHandle?.dispose?.(); activeCallHandle = null;
                session.resetMessages();
                activeTab = spec.defaultTab || 'chats';
                pageStack.length = 0;
                sceneViewport.reset();
                lastNavDepth = 0; lastSceneKey = '';
                closeOverlays();
                spec.onReset?.(ctx);
                return render();
            },
        } : {}),
        destroy() {
            if (disposed) return;
            syncRuntimeOpenedConversation(false);
            disposed = true;
            clearPendingRefresh();
            clearActiveChatView();
            hostHooks?.dispose(); hostHooks = null;
            sceneViewport.dispose();
            settleReady(false);
            activeCallHandle?.dispose?.(); activeCallHandle = null;
            voiceController.destroy();
            imageGenController.destroy();
            session.dispose();
            overlays.dispose();
            activeOverlayElements.clear();
            if (spec.coverAttr) root?.removeAttribute(spec.coverAttr);
            syncRuntimeOpenedConversation.reset();
            composerAutoHeight.dispose();
            mediaCache.dispose();
            spec.onDestroy?.(ctx);
            if (rootIsContainer) {
                root?.classList.remove(rootClass);
                root?.removeAttribute('data-yuzi-phone-theme');
                root?.replaceChildren();
            } else {
                root?.removeAttribute('data-yuzi-phone-theme');
                root?.remove();
            }
            root = null;
            viewport = null;
        },
    };
    return Object.freeze(appApi);
}

// =========================================================================
// Shared Platform UI Builders (Bookmarks, Cover Profile, Anchored Menu, Chat Rows)
// =========================================================================

export function renderSwipeableChatList(container, {
    rows, emptyText, emptyClass, wrapClass, itemAttrs = () => ({}),
    maxLeft = 0, maxRight = 0, bindOnInner = false,
    renderActions, renderRow, onRowClick, swipedClsLeft = '', swipedClsRight = '',
} = {}) {
    container.replaceChildren();
    if (!rows.length) { container.append(textEl('div', emptyClass, emptyText)); return; }
    let activeReset = null;
    rows.forEach((conv) => {
        const wrap = el('div', wrapClass, itemAttrs(conv));
        const clearSwipe = () => { activeReset?.(); activeReset = null; };
        const actionNodes = renderActions(conv, clearSwipe);
        const row = renderRow(conv);
        const swipeTarget = bindOnInner ? row : wrap;
        const swipe = bindPlatformRowSwipe(swipeTarget, {
            ...(bindOnInner ? {} : { innerEl: row }),
            maxLeft, maxRight,
            onOpenChange: (dir, resetFn) => {
                if (dir && activeReset && activeReset !== resetFn) activeReset();
                activeReset = dir ? resetFn : null;
                if (swipedClsLeft) wrap.classList.toggle(swipedClsLeft, dir === 'left');
                if (swipedClsRight) wrap.classList.toggle(swipedClsRight, dir === 'right');
            },
        });
        row.addEventListener('pointerdown', (e) => {
            if (e.button === 0 && activeReset && activeReset !== swipe.reset) { activeReset(); activeReset = null; }
        });
        row.addEventListener('click', () => {
            if (swipe.isDragging()) return;
            if (activeReset) { activeReset(); activeReset = null; return; }
            onRowClick(conv, row);
        });
        wrap.append(...asArray(actionNodes), row);
        container.append(wrap);
    });
}

export function renderPlatformBookmarksPage(ctx, {
    header, bodyExtraClass = '', bodyPadding = '0', emptyClass = '', emptyText = '',
    itemAttr = '', cardClass = 'yuzi-ux-list-card', rowClass = 'yuzi-ux-bookmark-item',
    delClass = '', renderRow = null,
} = {}) {
    const frag = document.createDocumentFragment();
    frag.append(header);
    const body = ctx.createScrollBody(bodyExtraClass, bodyPadding);
    const items = listBookmarks(ctx.getScopeId(), ctx.platformId);
    if (!items.length) {
        body.append(textEl('div', emptyClass, emptyText));
    } else {
        const list = el('div', cardClass);
        items.forEach((item) => {
            if (typeof renderRow === 'function') { list.append(renderRow(item)); return; }
            const card = el('div', rowClass, itemAttr ? { [itemAttr]: item.id } : {});
            const meta = el('div', 'yuzi-ux-bookmark-meta');
            const del = btn('移除', delClass);
            del.addEventListener('click', (e) => {
                e.stopPropagation();
                removeBookmarkById(ctx.getScopeId(), item.id);
                ctx.showToast('已移除');
                void ctx.render();
            });
            meta.append(textEl('span', '', item.isMemo ? 'Keep 随手记' : `${item.senderName} · ${item.conversationTitle}`), del);
            card.append(meta, textEl('div', 'yuzi-ux-bookmark-text', ctx.session.stripCallIdSuffix(item.content)));
            if (item.conversationId) card.addEventListener('click', () => { void ctx.openChat(item.conversationId, { resetStack: true }); });
            list.append(card);
        });
        body.append(list);
    }
    frag.append(body);
    return frag;
}

export function openAnchoredMessageMenu(ctx, {
    conversation, message, anchorEl = null, visibleMessages = [], selfName = '我',
    resolvePersonName = null, onQuote = null, isTranscriptExpanded = false, onToggleTranscript = null,
    isBookmarked = false, onBookmarkToggle = null, copyText = null, icons = {}, labels = {},
    confirmDelete = true, reactions = null, activeReactions = [], onToggleReaction = null,
    classes = {}, headerSelector = '', composerSelector = '', arrowVar = '',
} = {}) {
    if (!ctx.getRoot() || !conversation?.conversationId || !message?.messageId) return;
    ctx.closeOverlays();
    const actions = buildPlatformMessageActions({
        facade: ctx.facade, session: ctx.session, platform: ctx.platformId, scopeId: ctx.getScopeId(),
        conversation, message, visibleMessages, selfName, resolvePersonName,
        getRoot: ctx.getRoot, showToast: ctx.showToast, reportError: ctx.reportError, modalKit: ctx.modalKit,
        onReload: () => ctx.reloadChat(conversation.conversationId, { retain: true }),
        onQuote, isTranscriptExpanded, onToggleTranscript, isBookmarked, onBookmarkToggle,
        copyText, icons, labels, confirmDelete,
    });
    if (!actions.length) return;

    anchorEl?.classList?.add('is-menu-target');
    const layer = el('div', classes.layer);
    layer.style.cssText = 'position:absolute;inset:0;z-index:30;';
    const backdrop = el('div', classes.backdrop);
    let dispose = () => {};

    const menu = el('div', classes.menu, { role: 'menu', ...(classes.menuAttr ? { [classes.menuAttr]: '1' } : {}) });
    actions.forEach((act) => {
        const item = btn('', `${classes.item}${act.danger ? ' is-danger' : ''}`, { role: 'menuitem' });
        if (act.icon) item.append(act.icon);
        item.append(textEl('span', '', act.label));
        item.addEventListener('click', () => { dispose(); void Promise.resolve(act.onSelect?.()).catch(ctx.reportError); });
        menu.append(item);
    });
    if (classes.autoGridCols && menu.childElementCount < 4) {
        menu.style.gridTemplateColumns = `repeat(${menu.childElementCount}, minmax(60px, 1fr))`;
    }

    let positionedEl = menu;
    if (classes.overlay) {
        const overlay = el('div', classes.overlay, classes.overlayAttr ? { [classes.overlayAttr]: '1' } : {});
        if (asArray(reactions).length > 0 && typeof onToggleReaction === 'function') {
            const rBar = el('div', classes.reactionBar);
            const activeSet = new Set(activeReactions || []);
            reactions.forEach((emoji) => {
                const active = activeSet.has(emoji);
                const rb = btn(emoji, `${classes.reactionBtn}${active ? ' is-active' : ''}`, classes.reactionAttr ? { [classes.reactionAttr]: emoji } : {});
                if (active && classes.activeReactionBg) rb.style.background = classes.activeReactionBg;
                rb.addEventListener('click', () => { onToggleReaction(emoji); dispose(); });
                rBar.append(rb);
            });
            overlay.append(rBar);
        }
        overlay.append(menu);
        positionedEl = overlay;
    }

    backdrop.addEventListener('click', () => dispose());
    layer.append(backdrop, positionedEl);
    dispose = ctx.mountTrackedOverlay(layer, {
        fallbackHost: ctx.getRoot(), closeOnEscape: true,
        onClose: () => { anchorEl?.classList?.remove('is-menu-target'); },
    });
    positionAnchoredMessageMenu({ layer, root: ctx.getRoot(), menu: positionedEl, anchorEl, headerSelector, composerSelector, arrowVar });
}

export function openPlatformCoverProfileSheet(ctx, {
    isSelf = false, conv = null, stateData = null, gradients = [], coverAttr = '',
    sheetClass = '', sheetAttr = {}, coverElOnSheet = false, coverClass = '',
    buildTopBar, buildBody, avatarSize = 'is-profile',
} = {}) {
    ctx.closeOverlays();
    const root = ctx.getRoot();
    if (!root) return null;
    const { selfName, entity: selfEntity } = buildSelfEntity(stateData);
    const displayName = isSelf ? selfName : (conv.remark || conv.formalName || conv.title);
    const targetProfile = isSelf ? stateData?.selfProfile : conv;
    const owner = isSelf ? 'current' : 'private';
    const cid = isSelf ? '' : conv.conversationId;
    const coverAssetId = resolvePlatformCoverAssetId(targetProfile, ctx.platformId);
    const avatarAssetId = resolvePlatformAvatarAssetId(targetProfile, ctx.platformId);
    const avatarUrl = asText(isSelf ? stateData?.context?.user?.avatar : conv?.avatarUrl);
    const fallbackGrad = gradients[hashSeed(displayName, ctx.prefix.toUpperCase()) % Math.max(1, gradients.length)] || '';

    const sheet = el('div', sheetClass, sheetAttr);
    const coverHost = coverElOnSheet ? sheet : el('div', coverClass);
    const paintCover = (assetId) => {
        const id = asText(assetId);
        if (!id) { coverHost.style.backgroundImage = fallbackGrad; coverHost.classList.remove('has-cover-img'); return; }
        ctx.mediaCache.bindBackgroundImage(coverHost, id, { onLoaded: () => { coverHost.classList.add('has-cover-img'); } });
    };
    coverHost.style.backgroundImage = fallbackGrad;
    if (coverAssetId) paintCover(coverAssetId);

    let closeSheet = () => {};
    const openCoverPicker = () => ctx.openProfileMediaSheet({
        title: isSelf ? '更换我的封面背景' : `更换「${displayName}」的封面背景`,
        owner, conversationId: cid, fieldName: 'profileBackgroundAssetId',
        mediaKind: 'profile-background', library: 'profile-background',
        currentAssetId: coverAssetId, hasOverride: hasPlatformCoverOverride(targetProfile, ctx.platformId),
        onAfterApply: ({ assetId }) => paintCover(assetId),
    });
    const openAvatarPicker = (onUpdated = null) => ctx.openProfileMediaSheet({
        title: isSelf ? `更换我的 ${ctx.platformLabel} 头像` : `更换「${displayName}」的头像`,
        owner, conversationId: cid, fieldName: 'avatarAssetId', mediaKind: 'avatar', library: 'avatar',
        currentAssetId: avatarAssetId, currentUrl: avatarUrl,
        hasOverride: hasPlatformAvatarOverride(targetProfile, ctx.platformId),
        onAfterApply: onUpdated ? ({ assetId }) => onUpdated(assetId) : null,
    });

    const api = {
        sheet, coverHost, displayName, selfName, selfEntity, targetProfile, owner, cid,
        avatarSeed: isSelf ? selfEntity : conv, avatarSize,
        close: () => closeSheet(), openCoverPicker, openAvatarPicker,
    };
    const topNodes = buildTopBar(api);
    const bodyNodes = buildBody(api);
    if (coverElOnSheet) sheet.append(...asArray(topNodes), ...asArray(bodyNodes));
    else { coverHost.append(...asArray(topNodes)); sheet.append(coverHost, ...asArray(bodyNodes)); }

    if (coverAttr) root.setAttribute(coverAttr, '1');
    closeSheet = ctx.mountTrackedOverlay(sheet, {
        statusBarTone: 'light', closeOnEscape: true,
        onClose: () => { if (coverAttr) root?.removeAttribute(coverAttr); },
    });
    return closeSheet;
}
