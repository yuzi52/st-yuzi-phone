import { t } from '../../i18n/index.js';
import { pickImageFiles } from '../../settings-app/services/media-upload.js';
import { showSettingsActionSheet, showSettingsSheet } from '../../settings-app/ui/settings-layer.js';
import { asArray } from '../../utils/value-coercion.js';
import { createLibraryLoader } from '../../utils/observers.js';
import { asText, createElement, createButton, createCancelButton } from './qq-elements.js';

export function createProfileImages({
    facade, profiles, getViewport, getRenderEpoch, profileLibraryRenderLeases, sheetRuntime,
    report, clearOverlay, closeEmojiPanel, showDialog, withLocalRefresh, isActive, getConversation,
}) {
    const { PROFILE_ASSET_META, saveProfilePatch, profileChangeReason } = profiles;
    let closePicker = null;
    let profileLibraryPickerRequest = 0;

    const cancelPicker = () => {
        profileLibraryPickerRequest += 1;
        closePicker?.();
    };

    const backgroundReasons = ['private-profile-changed', 'group-profile-changed'];
    const setBackground = async (conversationId, backgroundAssetId) => {
        const conversation = await getConversation(conversationId);
        const owner = conversation?.kind === 'group' ? 'group' : 'private';
        const result = await saveProfilePatch({ owner, conversationId }, { backgroundAssetId });
        if (!result?.ok) throw new Error(result?.error?.message || t("聊天背景更新失败"));
        return result;
    };

    const upload = ({ owner, conversationId = '', characterId, fieldName, library }) => {
        const token = getRenderEpoch();
        const background = library === 'chat-background';
        const assistant = !background && owner === 'assistant';
        const reasons = background ? backgroundReasons : [profileChangeReason(owner)];
        if (assistant) reasons.push('image-library-asset-saved');
        const targetId = assistant || owner === 'current' ? '' : conversationId;
        pickImageFiles(([{ file }]) => withLocalRefresh(targetId, reasons, async () => {
            if (assistant && !isActive(token)) return;
            const media = { kind: background ? 'background' : library, blob: file, mimeType: file.type || 'image/png' };
            if (targetId) media.conversationId = targetId;
            // 陪聊头像随全局人物保存，普通资料图片属于当前聊天。
            const saved = assistant
                ? await facade.intent.saveImageLibraryAsset({ library: 'avatar', blob: file, mimeType: file.type })
                : await facade.intent.saveMedia({ media });
            if (!saved?.ok) throw new Error(saved?.error?.message || t("图片保存失败"));
            if (background) return setBackground(conversationId, saved.media.assetId);
            if (assistant && !isActive(token)) return;
            const assetId = assistant ? saved.asset.assetId : saved.media.assetId;
            const updated = await saveProfilePatch({ owner, conversationId, characterId }, { [fieldName]: assetId });
            if (!updated?.ok) throw new Error(updated?.error?.message || t("资料更新失败"));
            return updated;
        }), {
            multiple: false,
            maxSizeMB: 8,
            onError: message => report(new Error(message)),
        });
    };

    const openImageLibraryPicker = async ({ library, selectedAssetId = '', onSelect, focusField = '', owner, conversationId = '' }) => {
        clearOverlay();
        closeEmojiPanel();
        const token = getRenderEpoch();
        const request = profileLibraryPickerRequest;
        const result = await facade.query.imageLibrary({ library });
        if (!isActive(token) || request !== profileLibraryPickerRequest) return;
        if (!result?.ok) {
            report(new Error(result?.error?.message || t("读取图片资料失败")));
            return;
        }
        const assets = asArray(result.assets).filter((asset) => asText(asset.assetId));
        const content = createElement('div', 'yuzi-qq-profile-library-picker');
        const grid = createElement('div', 'yuzi-qq-profile-library-picker-grid');
        const label = Object.values(PROFILE_ASSET_META).find((meta) => meta.library === library)?.label || t("图片");
        const title = t`选择${label}`;
        let loader, renderSession;
        const sheet = showSettingsSheet({
            title,
            className: 'yuzi-qq-settings-layer yuzi-qq-profile-library-picker-sheet',
            runtime: sheetRuntime,
            onClose: () => {
                closePicker = null;
                loader?.dispose();
                void renderSession?.abort();
            },
        });
        if (!sheet) return;
        closePicker = sheet.close;
        const body = sheet.overlay.querySelector('.phone-ios-sheet-body');
        body.append(content);
        // 隐藏手机会更新页面代次，但保留弹层。关掉或替换弹层才结束本次选图。
        const pickerOpen = () => closePicker === sheet.close && content.isConnected;
        if (assets.length === 0) {
            content.append(createElement('p', 'yuzi-qq-settings-status', t("图片资料中还没有可用素材")));
        } else {
            renderSession = profileLibraryRenderLeases.begin();
            loader = createLibraryLoader({ root: body, rootMargin: '140px 0px' });
            assets.forEach((asset) => {
                const assetId = asText(asset.assetId);
                const item = createButton('', `yuzi-qq-profile-library-picker-item${assetId === selectedAssetId ? ' is-selected' : ''}`, {
                    'aria-label': title,
                    'aria-pressed': String(assetId === selectedAssetId),
                    title,
                });
                const image = createElement('img');
                image.alt = '';
                image.decoding = 'async';
                item.append(image);
                const cached = renderSession.peek(assetId);
                if (cached?.url) image.src = cached.url;
                else loader.loadWhenVisible(item, async () => {
                    if (!pickerOpen()) return;
                    const render = await renderSession.load(assetId);
                    if (render?.url && pickerOpen()) image.src = render.url;
                });
                item.addEventListener('click', async () => {
                    grid.querySelectorAll('button').forEach((button) => { button.disabled = true; });
                    try {
                        await withLocalRefresh(conversationId, [profileChangeReason(owner)], async () => {
                            await onSelect(assetId);
                            if (!pickerOpen()) return;
                            clearOverlay();
                            return true;
                        });
                        if (focusField) getViewport()?.querySelector(`[data-qq-profile-asset-menu="${focusField}"]`)?.focus({ preventScroll: true });
                    } catch (error) {
                        grid.querySelectorAll('button').forEach((button) => { button.disabled = false; });
                        report(error);
                    }
                });
                grid.append(item);
            });
            content.append(grid);
        }
    };

    const updateProfileLibraryAsset = async ({ owner, conversationId = '', characterId = '', fieldName, library }) => {
        const token = getRenderEpoch();
        const profile = owner === 'current'
            ? (await facade.query.currentProfile())?.profile
            : owner === 'assistant'
                ? asArray((await facade.query.assistantCharacters())?.characters).find((character) => character.characterId === characterId)
                : await getConversation(conversationId);
        if (!isActive(token)) return;
        await openImageLibraryPicker({
            library,
            owner,
            conversationId,
            selectedAssetId: asText(profile?.[fieldName]),
            focusField: fieldName,
            onSelect: async (assetId) => {
                const result = await saveProfilePatch({ owner, conversationId, characterId }, { [fieldName]: assetId });
                if (!result?.ok) throw new Error(result?.error?.message || t("资料更新失败"));
            },
        });
    };

    const clearProfileLibraryAsset = async ({ owner, conversationId = '', characterId = '', fieldName }) => {
        await withLocalRefresh(conversationId, [profileChangeReason(owner)], async () => {
            const result = await saveProfilePatch({ owner, conversationId, characterId }, { [fieldName]: '' });
            if (!result?.ok) throw new Error(result?.error?.message || t("资料更新失败"));
            return result;
        });
        getViewport()?.querySelector(`[data-qq-profile-asset-menu="${fieldName}"]`)?.focus({ preventScroll: true });
    };

    const openProfileAssetMenu = (row) => {
        const fieldName = row.dataset.qqProfileAssetMenu;
        const meta = PROFILE_ASSET_META[fieldName];
        if (!meta) return;
        const { label, library } = meta;
        const owner = row.dataset.qqProfileFieldOwner;
        const conversationId = row.dataset.qqProfileFieldConversation;
        const characterId = row.dataset.qqProfileFieldCharacter;
        const value = row.dataset.qqProfileAssetId;
        const decoration = library === 'avatar-frame' || library === 'bubble';
        const choose = () => void updateProfileLibraryAsset({ owner, conversationId, characterId, fieldName, library }).catch(report);
        if (decoration && !value) return choose();
        const clear = () => void clearProfileLibraryAsset({ owner, conversationId, characterId, fieldName }).catch(report);
        const remove = () => {
            if (library !== 'avatar') return clear();
            const message = createElement('p', '', t("删除后恢复默认头像。"));
            const cancel = createCancelButton(clearOverlay);
            const confirm = createButton(t("删除头像"), 'yuzi-qq-danger-button');
            confirm.addEventListener('click', () => { clearOverlay(); clear(); });
            showDialog({ title: t("删除头像"), content: message, actions: [cancel, confirm] });
        };
        clearOverlay();
        closeEmojiPanel();
        showSettingsActionSheet({
            title: label,
            className: 'yuzi-qq-settings-layer',
            runtime: sheetRuntime,
            actions: [
                { label: decoration ? t`选择${label}` : t("从图片资料选"), onSelect: choose },
                !decoration && {
                    label: t("从本地上传"),
                    onSelect: () => upload({ owner, characterId, conversationId, fieldName, library }),
                },
                value && { label: decoration ? t`清除${label}` : t`删除${label}`, danger: true, onSelect: remove },
            ],
        });
    };

    return {
        cancelPicker,
        openMenu: openProfileAssetMenu,
        pickAvatar: conversationId => upload({ owner: 'private', conversationId, fieldName: 'avatarAssetId', library: 'avatar' }),
        pickBackground: conversationId => upload({ conversationId, library: 'chat-background' }),
        clearBackground: id => withLocalRefresh(id, backgroundReasons, () => setBackground(id, '')),
    };
}
