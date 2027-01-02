// Visual-neutral shared dialogs, sheets, context menus & chat-actions kit (WeChat/LINE/WhatsApp/KakaoTalk).
import { asArray, asText, btn, el, mountPlatformTemporaryOverlay, textEl } from './platform-shell-kit.js';
import { createFriendEntry } from './friend-entry.js';
import {
    copyTextToClipboard,
    openPlatformCall, openPlatformEditMessageSheet, openPlatformMediaLibraryPicker,
    openPlatformMediaViewer, openPlatformStickerSheet, stripCallIdSuffix,
} from './platform-chat-core.js';
import { buildScopedProfileAssetPatch } from './media-kit.js';
import { createCurrencyPicker } from './currency-utils.js';
import { openShowToStoryMultiPicker, showChatMessagesToStory } from './show-to-story.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { normalizeMessagingPlatform, resolveMessagingPlatformLabel } from '../platforms.js';

const SELF_ID = '__self__';
const EDITABLE_TYPES = new Set(['text', 'voice', 'image', 'video', 'sticker', 'transfer']);
const MIGRATE_PLATFORMS = Object.freeze(['wechat', 'line', 'whatsapp', 'kakaotalk', 'qq']);

const cls = (...parts) => parts.filter(Boolean).join(' ');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const attrMap = (spec) => (!spec ? {} : typeof spec === 'string' ? { [spec]: '1' } : spec);
const iconNode = (ic) => (typeof ic === 'function' ? ic() : ic || null);
const reportErr = (fn, err) => { if (typeof fn === 'function') fn(err); };
const bindEnterOk = (inp) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.closest('[role="dialog"]')?.querySelector('[data-pf-dialog-ok="1"]')?.click(); });
const bindCloseAct = (node, getDispose, fn, errFn) => node.addEventListener('click', () => { getDispose()(); void Promise.resolve(fn?.()).catch((e) => reportErr(errFn, e)); });
const mountLayer = (mountOverlay, node, { layerClass = '', fallbackHost = null, onClose = null } = {}) => (
    (typeof mountOverlay === 'function' ? mountOverlay : mountPlatformTemporaryOverlay)(
        node, { ...(layerClass ? { layerClass } : {}), fallbackHost, closeOnEscape: true, ...(onClose ? { onClose } : {}) },
    ) || (() => {})
);
async function runGuarded(fn, reportError, keepOnError = false) {
    try { return await fn(); } catch (err) { if (typeof reportError === 'function') { reportError(err); return keepOnError; } throw err; }
}

// 1. Visual-Neutral Action Sheet / Dialog / Prompt Kit
export function createPlatformModalKit({ getRoot = () => null, closeOverlays = () => {}, mountOverlay = null, reportError = null, ui = {} } = {}) {
    const cancelLabel = ui.cancelText || '取消';
    function openActionSheet({ title = '', items = [] } = {}) {
        closeOverlays?.();
        const root = getRoot?.();
        if (!root) return () => {};
        const backdrop = el('div', ui.sheetBackdropClass || '', attrMap(ui.actionSheetAttr));
        const sheet = el('div', ui.actionSheetClass || '');
        const dismissMs = Math.max(0, Number(ui.sheetDismissMs) || 0);
        let dismissTimer = null, dispose = () => {};
        const dismiss = () => {
            if (!dismissMs) { dispose(); return; }
            if (sheet.classList.contains('is-closing')) return;
            sheet.classList.add('is-closing');
            dismissTimer = setTimeout(() => { dismissTimer = null; dispose(); }, dismissMs);
        };
        if (title) sheet.append(textEl('div', ui.actionSheetTitleClass || '', title));
        asArray(items).filter(Boolean).forEach((item) => {
            const b = btn(item.label, cls(ui.actionSheetBtnClass, item.danger && (ui.actionSheetDangerClass || 'is-danger')), item.attrs || {});
            bindCloseAct(b, () => dispose, item.onSelect, reportError);
            sheet.append(b);
        });
        const cancelBtn = btn(cancelLabel, cls(ui.actionSheetBtnClass, ui.actionSheetCancelBtnClass));
        cancelBtn.addEventListener('click', dismiss);
        if (ui.actionSheetGapClass) { sheet.append(el('div', ui.actionSheetGapClass), cancelBtn); backdrop.append(sheet); }
        else { const cancelCard = el('div', ui.actionSheetCancelCardClass || ui.actionSheetClass || ''); cancelCard.append(cancelBtn); backdrop.append(sheet, cancelCard); }
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) dismiss(); });
        dispose = mountLayer(mountOverlay, backdrop, { layerClass: ui.layerClass, fallbackHost: root, onClose: () => { if (dismissTimer !== null) { clearTimeout(dismissTimer); dismissTimer = null; } } });
        return dispose;
    }

    function openDialog({ title = '', bodyEl = null, confirmText = '确定', cancelText = cancelLabel, danger = false, onConfirm = null } = {}) {
        closeOverlays?.();
        const root = getRoot?.();
        if (!root) return () => {};
        const backdrop = el('div', ui.modalBackdropClass || ''), dialog = el('div', ui.dialogClass || '', { role: 'dialog', 'aria-label': title });
        const body = el('div', ui.dialogBodyClass || ''), actions = el('div', ui.dialogActionsClass || '');
        body.append(textEl('h3', ui.dialogTitleClass || '', title), ...(bodyEl ? [bodyEl] : []));
        const okBtn = btn(confirmText, cls(ui.dialogBtnClass, danger ? (ui.dialogDangerClass || 'is-danger') : (ui.dialogPrimaryClass || 'is-confirm')), { 'data-pf-dialog-ok': '1' });
        let dispose = () => {};
        if (cancelText !== null) { const cBtn = btn(cancelText, ui.dialogBtnClass || ''); cBtn.addEventListener('click', () => dispose()); actions.append(cBtn); }
        okBtn.addEventListener('click', async () => {
            okBtn.disabled = true;
            try { if (await onConfirm?.() !== true) dispose(); } catch (err) { reportErr(reportError, err); } finally { okBtn.disabled = false; }
        });
        actions.append(okBtn);
        dialog.append(body, actions);
        backdrop.append(dialog);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) dispose(); });
        dispose = mountLayer(mountOverlay, backdrop, { layerClass: ui.layerClass, fallbackHost: root });
        const firstInput = dialog.querySelector('input, textarea');
        if (firstInput) setTimeout(() => { if (backdrop.isConnected) firstInput.focus(); }, 20);
        return dispose;
    }

    function openPromptDialog({ title = '', placeholder = '', initialValue = '', confirmText = '确定', cancelText = cancelLabel, danger = false, multiline = false, onConfirm = null, extra = null } = {}) {
        let input = null;
        if (placeholder !== null) {
            input = multiline ? el('textarea', ui.dialogInputClass || '', { rows: '3', placeholder }) : el('input', ui.dialogInputClass || '', { type: 'text', placeholder, autocomplete: 'off' });
            input.value = String(initialValue ?? '');
            if (!multiline) bindEnterOk(input);
        }
        const bodyEl = extra ? document.createDocumentFragment() : input;
        if (extra) bodyEl.append(input, extra);
        return openDialog({ title, bodyEl, confirmText, cancelText, danger, onConfirm: () => onConfirm?.(input ? asText(input.value) : true) });
    }
    return Object.freeze({ openActionSheet, openDialog, openPromptDialog });
}

export function openPlatformStatusDialog({
    modalKit, title = '状态消息', initialValue = '', placeholder = '', confirmText = '保存',
    presets = [], chipsWrapClass = '', chipClass = '', chipsStyle = '', toggleOnly = false,
    inputClass = '', onSave = null, reportError = null,
} = {}) {
    if (!modalKit?.openDialog) return () => {};
    if (!asArray(presets).length && !toggleOnly) {
        return modalKit.openPromptDialog({
            title, placeholder, initialValue, confirmText,
            onConfirm: (val) => runGuarded(() => onSave?.(val), reportError, true),
        });
    }
    let picked = asText(initialValue);
    let input = null;
    const wrap = toggleOnly ? el('div', chipsWrapClass) : el('div');
    if (!toggleOnly) {
        input = el('input', inputClass, { type: 'text', value: String(initialValue ?? ''), placeholder });
        bindEnterOk(input);
        wrap.append(input);
    }
    const chipsHost = toggleOnly ? wrap : el('div', chipsWrapClass);
    if (!toggleOnly && chipsStyle) chipsHost.style.cssText = chipsStyle;
    asArray(presets).forEach((preset) => {
        const chip = btn(preset, cls(chipClass, toggleOnly && picked === preset && 'is-active'));
        chip.addEventListener('click', () => {
            if (toggleOnly) {
                picked = picked === preset ? '' : preset;
                chipsHost.querySelectorAll('button').forEach((n) => n.classList.toggle('is-active', n.textContent === picked));
            } else if (input) {
                input.value = preset;
            }
        });
        chipsHost.append(chip);
    });
    if (!toggleOnly) wrap.append(chipsHost);
    return modalKit.openDialog({
        title, bodyEl: wrap, confirmText,
        onConfirm: () => runGuarded(() => onSave?.(toggleOnly ? picked : asText(input?.value)), reportError, true),
    });
}

// 2. Profile / Chat Media Asset Picker Sheet
export function openPlatformProfileMediaSheet(opts = {}) {
    const {
        facade, mediaCache = null, platform = 'wechat', platformLabel = '', getRoot = () => null, trackOverlay = null,
        onTrackLibraryPicker = null, closeOverlays = () => {}, modalKit, showToast = () => {}, reportError = null, onApplied = null,
        isDisposed = () => false, ui = {}, title = '', owner = 'private', conversationId = '', fieldName = 'avatarAssetId',
        mediaKind = 'avatar', library = 'avatar', currentAssetId = '', currentUrl = '', hasOverride = false,
        allowViewFull = false, allowGroupScope = false, coverLabel = '封面', onAfterApply = null, attrs = {},
    } = opts;
    const isAvatar = fieldName === 'avatarAssetId', isCover = fieldName === 'profileBackgroundAssetId', isBg = fieldName === 'backgroundAssetId';
    const shortLabel = isBg ? '聊天背景' : isCover ? '封面' : '头像';
    const toastLabel = isBg ? '聊天背景' : isCover ? (coverLabel || '封面') : '头像';
    const pfLabel = asText(platformLabel) || resolveMessagingPlatformLabel(platform);
    const attr = (key, val) => (attrs?.[key] ? { [attrs[key]]: val } : undefined);

    const applyAsset = async (assetId, scope = 'shared') => {
        const cleanId = asText(assetId), profile = buildScopedProfileAssetPatch({ fieldName, assetId: cleanId, platform, scope }), intent = facade?.intent;
        const res = await (owner === 'current' ? intent?.updateCurrentProfile?.({ profile }) : owner === 'group' ? intent?.updateGroupProfile?.({ conversationId, profile }) : intent?.updatePrivateProfile?.({ conversationId, profile }));
        if (!res?.ok) throw new Error(res?.error?.message || '更新失败');
        if (cleanId && mediaCache?.loadMedia) await mediaCache.loadMedia(cleanId);
        if (scope === 'clear-platform') showToast(`已恢复使用共用${toastLabel}`);
        else if (cleanId) showToast(isBg ? '聊天背景已更新' : scope === 'platform' ? `${toastLabel}已更新（仅在 ${pfLabel} 生效）` : `${toastLabel}已更新（全部软件共用）`);
        else showToast(isBg ? (ui.clearBgToast || '已清除聊天背景') : `已恢复默认${toastLabel}`);
        const detail = { assetId: cleanId, scope, fieldName, owner, conversationId };
        await onAfterApply?.(detail);
        await onApplied?.(detail);
    };

    const pickScopeAndApply = (assetId) => {
        if (isBg || (owner === 'group' && !allowGroupScope)) return applyAsset(assetId, 'shared');
        modalKit.openActionSheet({
            title: `选择${shortLabel}生效范围`,
            items: [
                { label: `仅在 ${pfLabel} 使用`, attrs: attr('scopePlatform', fieldName), onSelect: () => applyAsset(assetId, 'platform') },
                { label: '全部软件共用（同步到 5 个软件）', attrs: attr('scopeShared', fieldName), onSelect: () => applyAsset(assetId, 'shared') },
            ],
        });
        return undefined;
    };

    const openLibrary = async () => {
        closeOverlays?.();
        if (isDisposed?.()) return;
        const itemClass = typeof ui.libraryItemClass === 'function' ? ui.libraryItemClass(library) : ui.libraryItemClass;
        const close = await openPlatformMediaLibraryPicker({
            facade, mediaCache, library, title: `选择${shortLabel}`, selectedAssetId: asText(currentAssetId),
            layerClass: ui.layerClass, dialogClass: ui.dialogClass, gridClass: ui.libraryGridClass, itemClass, cancelClass: ui.dialogBtnClass,
            fallbackHost: getRoot?.(), onSelect: (id) => Promise.resolve(pickScopeAndApply(id)).catch((e) => reportErr(reportError, e)), onToast: showToast,
        });
        if (typeof close !== 'function') return;
        if (isDisposed?.()) { close(); return; }
        (typeof onTrackLibraryPicker === 'function' ? onTrackLibraryPicker : trackOverlay)?.(close);
    };

    const items = [];
    if (allowViewFull && (isAvatar || isCover) && (asText(currentAssetId) || asText(currentUrl))) {
        items.push({
            label: ui.viewFullLabel || '查看大图',
            onSelect: async () => {
                const url = asText(currentAssetId) ? await mediaCache?.loadMedia?.(currentAssetId) : asText(currentUrl);
                if (!url || isDisposed?.()) return;
                const root = getRoot?.();
                const close = openPlatformMediaViewer({ url, title: title || `${shortLabel}预览`, kind: 'image', hostEl: root, fallbackHost: root, container: root, onToast: showToast });
                if (typeof close === 'function') trackOverlay?.(close);
            },
        });
    }
    if (typeof facade?.intent?.saveMedia === 'function') {
        items.push({
            label: ui.pickLocalLabel || '从相册选择', attrs: attr('pickLocal', fieldName),
            onSelect: () => pickImageFiles(async ([selected]) => {
                const blob = selected?.file;
                if (!blob || isDisposed?.()) return;
                try {
                    const saved = await facade.intent.saveMedia({ media: { kind: mediaKind, ...(conversationId ? { conversationId } : {}), mimeType: blob.type || 'image/png', blob } });
                    if (!saved?.ok || !saved.media?.assetId) throw new Error(saved?.error?.message || '图片保存失败');
                    await pickScopeAndApply(saved.media.assetId);
                } catch (err) { reportErr(reportError, err); }
            }, { multiple: false, maxSizeMB: 8, onError: (msg) => showToast(msg || '图片读取失败', true) }),
        });
    }
    if (typeof facade?.query?.imageLibrary === 'function') items.push({ label: ui.pickLibraryLabel || '从图片资料库选', attrs: attr('pickLibrary', library), onSelect: openLibrary });
    if ((isAvatar || isCover) && hasOverride) items.push({ label: `恢复使用共用${shortLabel}`, attrs: attr('restoreShared', fieldName), onSelect: () => applyAsset('', 'clear-platform') });
    if (asText(currentAssetId)) items.push({ label: isBg ? (ui.clearBgLabel || '清除聊天背景') : `恢复默认${shortLabel}`, danger: true, attrs: attr('clearAsset', fieldName), onSelect: () => applyAsset('', 'shared') });
    if (!items.length) { showToast('当前环境暂不支持修改图片'); return; }
    modalKit.openActionSheet({ title, items });
}

// 3. Transfer / Create Group / Add Friend Dialogs
export function openPlatformTransferDialog(opts = {}) {
    const {
        session, conv, platform = 'wechat', title = '转账', defaultNote = '', step = '0.01', min = '0.01',
        amountPlaceholder = '输入金额', notePlaceholder = '添加转账说明（选填）', confirmText = '转账', emptyGroupText = '群内暂无可收款成员',
        recipientFirst = false, recipientAttr = '', modalKit, showToast = () => {}, reportError = null, ui = {}, onSent = null,
    } = opts;
    const isGroup = conv?.kind === 'group';
    const members = isGroup ? asArray(conv?.group?.members).filter((m) => asText(m?.personId) && m.personId !== SELF_ID) : [];
    if (isGroup && !members.length) { showToast(emptyGroupText, true); return; }
    const inputCls = ui.dialogInputClass || '', wrap = el('div');
    const recipientSelect = isGroup ? el('select', inputCls, { 'aria-label': '选择群内收款人', ...attrMap(recipientAttr) }) : null;
    if (recipientSelect) members.forEach((m) => recipientSelect.append(textEl('option', '', `收款人：${asText(m.formalName) || m.personId}`, { value: m.personId })));
    const amountInput = el('input', inputCls, { type: 'number', step: String(step), min: String(min), placeholder: amountPlaceholder });
    bindEnterOk(amountInput);
    const currencyPicker = createCurrencyPicker({ platform, selectClass: inputCls, inputClass: inputCls });
    const noteInput = el('input', inputCls, { type: 'text', placeholder: notePlaceholder });
    noteInput.style.marginTop = '8px';
    if (recipientSelect) recipientSelect.style[recipientFirst ? 'marginBottom' : 'marginTop'] = '8px';
    wrap.append(...(recipientSelect && recipientFirst ? [recipientSelect] : []), amountInput, currencyPicker.element, noteInput, ...(recipientSelect && !recipientFirst ? [recipientSelect] : []));
    modalKit.openDialog({
        title, bodyEl: wrap, confirmText,
        onConfirm: () => runGuarded(async () => {
            const amount = asText(amountInput.value), recipientId = recipientSelect ? asText(recipientSelect.value) : '';
            if (!amount || Number(amount) <= 0) { showToast('请输入有效金额', true); return true; }
            if (isGroup && !recipientId) { showToast('请选择群聊收款人', true); return true; }
            const res = await session.sendTransfer(conv.conversationId, { amount, currency: currencyPicker.getCurrency(), note: asText(noteInput.value) || defaultNote || title, recipientId, isGroup });
            if (!res?.ok) throw new Error(res?.error?.message || '转账发送失败');
            await onSent?.(res);
            return false;
        }, reportError, true),
    });
}

export function openPlatformCreateGroupDialog(opts = {}) {
    const {
        facade, platform = '', friends = [], title = '发起群聊', minFriendsError = '发起群聊至少需要 2 位好友',
        namePlaceholder = '输入群聊名称', confirmText = '完成', listClass = '', itemClass = '', checkClass = '',
        avatarRenderer = null, modalKit, showToast = () => {}, reportError = null, ui = {}, onCreated = null,
    } = opts;
    const list = asArray(friends);
    if (list.length < 2) { showToast(minFriendsError); return; }
    const wrap = el('div'), selected = new Set(), picker = el('div', listClass);
    const nameInput = el('input', ui.dialogInputClass || '', { type: 'text', placeholder: namePlaceholder, autocomplete: 'off' });
    picker.style.marginTop = '10px';
    list.forEach((f) => {
        const row = el('label', itemClass), chk = el('input', checkClass, { type: 'checkbox' });
        chk.addEventListener('change', () => { chk.checked ? selected.add(f.personId) : selected.delete(f.personId); });
        const av = typeof avatarRenderer === 'function' ? avatarRenderer(f) : null;
        row.append(chk, ...(av ? [av] : []), textEl('span', '', asText(f.remark || f.formalName || f.title) || asText(f.personId)));
        picker.append(row);
    });
    wrap.append(nameInput, picker);
    modalKit.openDialog({
        title, bodyEl: wrap, confirmText,
        onConfirm: () => runGuarded(async () => {
            const name = asText(nameInput.value);
            if (!name) { showToast('请填写群名称'); return true; }
            if (selected.size < 2) { showToast('请至少选择 2 位好友'); return true; }
            const createFn = facade?.intent?.createGroupConversation || facade?.intent?.createGroup;
            const res = await createFn?.({ name, memberIds: [...selected], ...(platform ? { platform } : {}) });
            if (!res?.ok) throw new Error(res?.error?.message || '建群失败');
            showToast(`已创建群聊「${name}」`);
            await onCreated?.(res);
            return false;
        }, reportError, true),
    });
}

export function openPlatformAddFriendDialog({ facade, scopeId, platform = 'wechat', platformLabel = '', title = '', placeholder = '输入对方姓名（与正文角色名一致）', modalKit, getRoot = () => null, showToast = () => {}, reportError = null, onAdded = null } = {}) {
    const pfLabel = asText(platformLabel) || resolveMessagingPlatformLabel(platform);
    const entry = createFriendEntry({ facade, platform, scopeId, getRoot, showToast, reportError, dismiss: () => close(), onPicked: () => onAdded?.() });
    const close = modalKit.openPromptDialog({
        extra: entry.element,
        title: title || `添加 ${pfLabel} 好友`, placeholder, confirmText: '添加',
        onConfirm: (rawName) => runGuarded(async () => {
            const name = asText(rawName);
            if (!name) { showToast('请输入姓名'); return true; }
            const res = await entry.add(name);
            if (res?.cancelled) return false;
            if (!res?.ok) throw new Error(res?.error?.message || '添加失败');
            showToast((res.migrated ? `已将“${name}”迁移到${pfLabel}` : `已添加“${name}”`) + (res.dialogueMessage ? '，' + res.dialogueMessage : ''));
            await onAdded?.(res);
            return false;
        }, reportError, true),
    });
}

// 4. Message Context Actions, Anchored Positioning & Reaction Overlay
export function buildPlatformMessageActions(opts = {}) {
    const {
        facade, session, platform = 'wechat', scopeId = '', conversation, message, visibleMessages = [], selfName = '我',
        resolvePersonName = null, getRoot = () => null, showToast = () => {}, reportError = null, modalKit = null, onReload = null,
        onQuote = null, onToggleTranscript = null, isTranscriptExpanded = false, onBookmarkToggle = null, isBookmarked = false,
        copyText = null, icons = {}, labels = {}, confirmDelete = true,
    } = opts;
    if (!conversation?.conversationId || !message?.messageId) return [];
    const msgType = asText(message.type) || 'text', isSelf = message.senderType === 'self' || message.senderId === SELF_ID;
    const isSystem = message.senderType === 'system' || message.senderId === '__system__' || msgType === 'system', isRecalled = msgType === 'recalled';
    const storyBase = { platform, conversation, selfName: asText(selfName) || '我', scopeId, resolvePersonName, onToast: showToast }, actions = [];
    const push = (key, label, onSelect, { danger = false, iconKey = key } = {}) => actions.push({ key, label, icon: iconNode(icons[iconKey]), danger, onSelect });

    if (!isSystem && !isRecalled && typeof onQuote === 'function') push('quote', labels.quote || '引用', () => onQuote(message));
    if (!isRecalled && (typeof copyText === 'function' || msgType === 'text' || msgType === 'voice')) {
        push('copy', labels.copy || '复制', async () => {
            const text = typeof copyText === 'function' ? asText(copyText(message))
                : msgType === 'voice' ? (parseQQVoiceText(message.content).displayText || asText(message.content))
                    : (session?.stripCallIdSuffix ? session.stripCallIdSuffix(message.content) : stripCallIdSuffix(message.content));
            if (!text) { showToast('该消息无可复制文字', true); return; }
            const ok = await copyTextToClipboard(text);
            showToast(ok ? (labels.copiedToast || '已复制') : '复制失败', !ok);
        });
    }
    if (msgType === 'voice' && !isRecalled && typeof onToggleTranscript === 'function') push('transcript', isTranscriptExpanded ? (labels.transcriptHide || '收起') : (labels.transcriptShow || '转文字'), () => onToggleTranscript(message));
    if (!isSystem && !isRecalled && typeof onBookmarkToggle === 'function') push('bookmark', isBookmarked ? (labels.unbookmark || '取消收藏') : (labels.bookmark || '收藏'), () => onBookmarkToggle(message), { iconKey: isBookmarked && icons.unbookmark ? 'unbookmark' : 'bookmark' });
    if (typeof facade?.intent?.editMessage === 'function' && !isSystem && !isRecalled && EDITABLE_TYPES.has(msgType)) {
        push('edit', msgType === 'transfer' ? (labels.editTransfer || labels.edit || '编辑') : (labels.edit || '编辑'), () => openPlatformEditMessageSheet({ facade, conversation, message, container: getRoot?.(), onUpdated: () => onReload?.({ reason: 'edit' }), onToast: showToast }));
    }
    if (typeof facade?.intent?.recallMessage === 'function' && isSelf && !isSystem && !isRecalled) {
        const recallLabel = labels.recall || '撤回';
        push('recall', recallLabel, async () => {
            const res = await session.recallMessage(conversation.conversationId, message.messageId);
            if (!res?.ok) throw new Error(res?.error?.message || `${recallLabel}失败`);
            showToast(labels.recalledToast || `已${recallLabel}消息`);
            await onReload?.({ reason: 'recall' });
        });
    }
    if (!isSystem && !isRecalled) {
        push('showStory', labels.showStory || '给正文看', () => showChatMessagesToStory({ ...storyBase, messages: [message] }));
        if (asArray(visibleMessages).length > 0) push('multiStory', labels.multiStory || '多选正文', () => openShowToStoryMultiPicker({ ...storyBase, allMessages: asArray(visibleMessages), initialMessageId: message.messageId, container: getRoot?.() }));
    }
    if (typeof facade?.intent?.deleteMessages === 'function') {
        const doDelete = async () => {
            const res = await session.deleteMessages(conversation.conversationId, [message.messageId]);
            if (!res?.ok) throw new Error(res?.error?.message || '删除失败');
            showToast('已删除消息');
            await onReload?.({ reason: 'delete' });
        };
        push('delete', labels.delete || '删除', () => {
            if (typeof confirmDelete === 'function') return confirmDelete(doDelete);
            if (confirmDelete !== false && modalKit?.openDialog) { modalKit.openDialog({ title: labels.deleteConfirmTitle || '确定删除这条消息吗？', confirmText: labels.delete || '删除', danger: true, onConfirm: () => runGuarded(doDelete, reportError) }); return undefined; }
            return doDelete();
        }, { danger: true });
    }
    return actions;
}

export function positionAnchoredMessageMenu({ layer, root = null, menu, anchorEl = null, headerSelector = '', composerSelector = '', arrowVar = '' } = {}) {
    if (!layer || !menu) return;
    const lr = layer.getBoundingClientRect(), rr = root?.getBoundingClientRect?.() || lr, mr = menu.getBoundingClientRect();
    const sx = layer.offsetWidth > 0 && lr.width > 0 ? lr.width / layer.offsetWidth : 1;
    const sy = layer.offsetHeight > 0 && lr.height > 0 ? lr.height / layer.offsetHeight : 1;
    const layerW = layer.offsetWidth || (lr.width / sx), layerH = layer.offsetHeight || (lr.height / sy);
    const menuW = menu.offsetWidth || (mr.width / sx), menuH = menu.offsetHeight || (mr.height / sy);
    if (!anchorEl || layerW <= 0 || layerH <= 0) { menu.style.left = '50%'; menu.style.transform = 'translateX(-50%)'; menu.style.bottom = '86px'; return; }
    const hr = headerSelector ? root?.querySelector?.(headerSelector)?.getBoundingClientRect?.() : null;
    const cr = composerSelector ? root?.querySelector?.(composerSelector)?.getBoundingClientRect?.() : null;
    const safeTop = hr?.height > 0 && lr.height > 0 ? Math.max(8, (hr.bottom - lr.top) / sy + 8) : 92;
    const compBottom = cr?.height > 0 && lr.height > 0 ? (cr.top - lr.top) / sy - 8 : null;
    const rootBottom = rr.height > 0 && lr.height > 0 ? (rr.bottom - lr.top) / sy - 58 : (layerH - 58);
    const safeBottom = compBottom !== null ? Math.min(compBottom, rootBottom) : rootBottom;
    const tr = anchorEl.getBoundingClientRect(), relTop = (tr.top - lr.top) / sy, relBottom = (tr.bottom - lr.top) / sy, centerX = ((tr.left + tr.right) / 2 - lr.left) / sx;
    const minLeft = rr.width > 0 ? Math.max(10, (rr.left - lr.left) / sx + 10) : 10;
    const maxRight = rr.width > 0 ? Math.min(layerW - 10, (rr.right - lr.left) / sx - 10) : (layerW - 10);
    const left = clamp(centerX - menuW / 2, minLeft, Math.max(minLeft, maxRight - menuW));
    menu.style.left = `${Math.round(left)}px`;
    if (arrowVar) menu.style.setProperty(arrowVar, `${Math.round(clamp(centerX - left, 18, Math.max(18, menuW - 18)))}px`);
    const aboveTop = relTop - menuH - 10, belowTop = relBottom + 10, maxTop = Math.max(safeTop, Math.min(layerH - menuH - 12, safeBottom - menuH));
    const placeAbove = aboveTop >= safeTop || (belowTop + menuH > safeBottom && (relTop - safeTop) >= (safeBottom - relBottom));
    const top = aboveTop >= safeTop ? Math.min(maxTop, aboveTop) : belowTop + menuH <= safeBottom ? Math.max(safeTop, belowTop) : clamp(placeAbove ? aboveTop : belowTop, safeTop, maxTop);
    menu.style.top = `${Math.round(top)}px`;
    menu.classList.add(placeAbove ? 'is-above' : 'is-below');
}

export function buildReactionBar({
    reactions = [], activeReactions = [], barClass = '', btnClass = '', attrName = '', activeBg = '', onSelect = null,
} = {}) {
    const list = asArray(reactions);
    if (!list.length || typeof onSelect !== 'function') return null;
    const bar = el('div', barClass);
    const activeSet = new Set(activeReactions || []);
    list.forEach((emoji) => {
        const active = activeSet.has(emoji);
        const rBtn = btn(emoji, cls(btnClass, active && 'is-active'), {
            ...(attrName ? { [attrName]: emoji } : {}),
            'aria-label': `回应 ${emoji}`,
        });
        if (active && activeBg) rBtn.style.background = activeBg;
        rBtn.addEventListener('click', () => onSelect(emoji));
        bar.append(rBtn);
    });
    return bar;
}

export function buildActionMenuList({ menuClass = '', menuAttr = '', itemClass = '', actions = [], itemIconFirst = false, getDispose = () => () => {}, reportError = null } = {}) {
    const menu = el('div', menuClass, { role: 'menu', ...attrMap(menuAttr) });
    asArray(actions).filter(Boolean).forEach((act) => {
        const item = btn('', cls(itemClass, act.danger && 'is-danger'), { role: 'menuitem' });
        const lb = textEl('span', '', act.label);
        const ic = iconNode(act.icon);
        item.append(...(itemIconFirst ? [ic, lb] : [lb, ic]).filter(Boolean));
        bindCloseAct(item, getDispose, act.onSelect, reportError);
        menu.append(item);
    });
    return menu;
}

export function openPlatformReactionContextOverlay(opts = {}) {
    const {
        overlayClass = '', overlayAttr = '', layerClass = '', getRoot = null, reactBarClass = '', reactBtnClass = '', reactAttr = '',
        activeReactBg = '', menuClass = '', itemClass = '', reactions = [], activeReactions = [], actions = [],
        onToggleReaction = null, closeOverlays = () => {}, mountOverlay = null, reportError = null, itemIconFirst = false,
    } = opts;
    const cleanActions = asArray(actions).filter(Boolean);
    const cleanReactions = asArray(reactions);
    if (!cleanActions.length && (!cleanReactions.length || typeof onToggleReaction !== 'function')) return () => {};
    closeOverlays?.();
    const overlay = el('div', overlayClass, attrMap(overlayAttr));
    let dispose = () => {};
    const reactBar = buildReactionBar({
        reactions: cleanReactions, activeReactions, barClass: reactBarClass, btnClass: reactBtnClass, attrName: reactAttr, activeBg: activeReactBg,
        onSelect: typeof onToggleReaction === 'function'
            ? (emoji) => {
                dispose();
                void Promise.resolve(onToggleReaction(emoji)).catch((e) => reportErr(reportError, e));
            }
            : null,
    });
    if (reactBar) overlay.append(reactBar);
    if (cleanActions.length) overlay.append(buildActionMenuList({ menuClass, itemClass, actions: cleanActions, itemIconFirst, getDispose: () => dispose, reportError }));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) dispose(); });
    dispose = mountLayer(mountOverlay, overlay, { layerClass, fallbackHost: getRoot?.() || null });
    return dispose;
}

// 5. Call, Sticker, Platform Migration & Row Swipe Helpers
export function launchPlatformCall({ facade, scopeId = '', platform = 'wechat', conv, mode = 'voice', getRoot = () => null, selfName = '我', storyTime = '', renderAvatar = null, showToast = () => {}, getActiveCall = null, setActiveCall = null, onFinished = null } = {}) {
    if (!conv?.conversationId || conv.kind === 'group') {
        if (conv?.kind === 'group') showToast('群聊暂不支持发起单人通话');
        return null;
    }
    try { getActiveCall?.()?.dispose?.(); } catch { /* ignore */ }
    setActiveCall?.(null);
    const handle = openPlatformCall({
        facade, scopeId, platform, conversation: conv, hostEl: getRoot?.(), mode: mode === 'video' ? 'video' : 'voice',
        selfName: asText(selfName) || '我', storyTime: asText(storyTime), renderAvatar, onToast: showToast,
        onFinished: (record) => { if (getActiveCall?.() === handle) setActiveCall?.(null); void onFinished?.(record); },
    });
    setActiveCall?.(handle);
    return handle;
}

export function openPlatformChatStickerSheet({ facade, session, mediaCache = null, conv = null, getRoot = () => null, showToast = () => {}, sendHint = '请在聊天界面中点击发送表情', onSent = null, onChanged = null } = {}) {
    const cid = asText(conv?.conversationId);
    return openPlatformStickerSheet({
        facade, conversationId: cid, container: getRoot?.(), onToast: showToast,
        onSendSticker: async (sticker) => {
            if (!cid) {
                showToast(sendHint);
                return;
            }
            const desc = asText(sticker?.description);
            const res = await session.sendSticker(cid, sticker.stickerId, { description: desc, content: desc || '[表情]', isGroup: conv.kind === 'group' });
            if (!res?.ok) {
                showToast(res?.error?.message || '表情发送失败', true);
                return;
            }
            await onSent?.(res, sticker);
        },
        onChanged: () => {
            mediaCache?.invalidateStickers?.();
            void onChanged?.();
        },
    });
}

export function openPlatformMigrateSheet({ facade, conv, currentPlatform = '', currentLabel = '', modalKit, showToast = () => {}, onMigrated = null } = {}) {
    if (!conv?.conversationId) return;
    const current = normalizeMessagingPlatform(currentPlatform || currentLabel);
    modalKit.openActionSheet({
        title: `将“${asText(conv.title || conv.formalName) || '该会话'}”迁移到其他通讯软件`,
        items: MIGRATE_PLATFORMS.filter((pf) => pf !== current).map((pf) => ({
            label: `迁移到 ${resolveMessagingPlatformLabel(pf)}`,
            onSelect: async () => {
                const res = await facade?.intent?.updateConversationPlatform?.({ conversationId: conv.conversationId, platform: pf });
                if (!res?.ok) throw new Error(res?.error?.message || '迁移失败');
                showToast(`已迁移到 ${resolveMessagingPlatformLabel(pf)}`);
                await onMigrated?.(pf, res);
            },
        })),
    });
}

export function bindPlatformRowSwipe(rowEl, { innerEl = null, maxLeft = 0, maxRight = 0, onOpenChange = null } = {}) {
    const target = innerEl || rowEl;
    if (!rowEl || !target) return { reset: () => {}, isDragging: () => false, isOpen: () => false, unbind: () => {} };
    const leftCap = Math.max(0, Number(maxLeft) || 0), rightCap = Math.max(0, Number(maxRight) || 0);
    let startX = 0, startY = 0, dragging = false, justDragged = false, offset = 0, openDir = null, dragTimer = null;
    const reset = () => { target.style.transition = ''; target.style.transform = ''; if (openDir !== null) { openDir = null; onOpenChange?.(null, reset); } };
    const onDown = (e) => { if (e.button !== 0) return; startX = e.clientX; startY = e.clientY; dragging = false; offset = 0; };
    const onMove = (e) => {
        if (!startX && !startY) return;
        const dx = e.clientX - startX, dy = Math.abs(e.clientY - startY);
        if (!dragging) {
            if (dy > 18 && dy > Math.abs(dx)) { startX = 0; startY = 0; return; }
            if (Math.abs(dx) < 10) return;
            dragging = true; target.style.transition = 'none';
        }
        offset = clamp(dx, -leftCap, rightCap);
        target.style.transform = `translate3d(${offset}px, 0, 0)`;
    };
    const onEnd = () => {
        if (!dragging) { startX = 0; startY = 0; return; }
        target.style.transition = '';
        if (rightCap > 0 && offset > Math.min(36, rightCap * 0.5)) { target.style.transform = `translate3d(${rightCap}px, 0, 0)`; openDir = 'right'; onOpenChange?.('right', reset); }
        else if (leftCap > 0 && offset < -Math.min(42, leftCap * 0.5)) { target.style.transform = `translate3d(-${leftCap}px, 0, 0)`; openDir = 'left'; onOpenChange?.('left', reset); }
        else reset();
        startX = 0; startY = 0; justDragged = true; clearTimeout(dragTimer);
        dragTimer = setTimeout(() => { dragging = false; justDragged = false; }, 40);
    };
    const evts = [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onEnd], ['pointercancel', onEnd]];
    evts.forEach(([t, fn]) => rowEl.addEventListener(t, fn));
    return { reset, isDragging: () => dragging || justDragged, isOpen: () => openDir !== null, unbind: () => { clearTimeout(dragTimer); evts.forEach(([t, fn]) => rowEl.removeEventListener(t, fn)); } };
}
