import { t } from '../../i18n/index.js';
import { createLibraryLoader } from '../../utils/observers.js';
import { downloadImageLibraryPack, pickImageLibraryPackFile } from './image-library-pack-actions.js';
import { asArray, asObject } from '../../utils/value-coercion.js';
import { asText, asInteger, createElement, createButton, createCancelButton } from './qq-elements.js';

export function createImageLibrary({
    facade, shell, isCurrent, isActive, getPage, getOverlay, clearOverlay, showDialog, showAnchoredMenu,
    createIcon, makeSecondaryPage, leaseSessionFor, imageLeases, stickerRenderLeases, viewScrollState, render,
}) {
    const selectedImageAssetIds = new Set();
    const selectedStickerIds = new Set();
    let imageLibrarySelectionMode = false;
    let imageLibraryLazyLoading = null;
    let imageLibraryView = null;

    const clearImageLibrarySelection = () => {
        selectedImageAssetIds.clear();
        selectedStickerIds.clear();
        imageLibrarySelectionMode = false;
    };
    const disposeImageLibraryLazyLoading = () => {
        imageLibraryLazyLoading?.dispose();
        imageLibraryLazyLoading = null;
        imageLibraryView = null;
    };

    const renderImageLibrary = async (token) => {
        const packAction = createButton('', 'yuzi-qq-icon-button yuzi-qq-image-library-pack-action', {
            'aria-label': t("导入或导出图片资料"), title: t("导入或导出"), 'aria-haspopup': 'menu',
            'aria-expanded': 'false', 'data-qq-image-library-pack-menu': '1',
        });
        packAction.append(createIcon('arrow-right-arrow-left'));
        const deleteAction = createButton('', 'yuzi-qq-icon-button yuzi-qq-image-library-delete-action', {
            'aria-label': t("删除已选资源"), title: t("删除"), 'data-qq-image-library-delete': '1',
        });
        deleteAction.append(createIcon('trash'));
        const { main, scroll, content } = makeSecondaryPage(t("图片资料"), {
            actions: [packAction, deleteAction],
            className: 'yuzi-qq-settings-view yuzi-qq-image-library-view',
            headerClassName: 'yuzi-qq-image-library-header',
            titleClassName: 'yuzi-qq-image-library-title',
        });
        const stores = [
            { library: 'avatar', title: t("头像") },
            { library: 'profile-background', title: t("资料背景") },
            { library: 'chat-background', title: t("聊天背景") },
            { library: 'avatar-frame', title: t('头像框') },
            { library: 'bubble', title: t('气泡') },
            { library: 'sticker', title: t("表情仓库"), sticker: true },
        ];
        const results = await Promise.all(stores.map(({ library, sticker }) => (
            sticker ? facade.query.stickers() : facade.query.imageLibrary({ library })
        )));
        if (!isActive(token)) return main;
        const cards = stores.map((store, index) => ({
            ...store,
            assets: results[index]?.ok
                ? asArray(store.sticker ? results[index].stickers : results[index].assets)
                : [],
        }));
        const mediaSession = leaseSessionFor(token)?.media;
        const stickerSession = leaseSessionFor(token)?.stickers;
        imageLibraryLazyLoading = createLibraryLoader({ root: scroll, rootMargin: '180px 0px' });
        const { loadWhenVisible, cancel } = imageLibraryLazyLoading;
        const preview = (element, session, id, apply) => {
            if (!session) return;
            const cached = session.peek(id);
            if (cached?.url) return apply(cached.url);
            // 降级加载可能早于整页挂载。用本页归属判断缩略图是否还在。
            const current = () => isActive(token) && main.contains(element);
            loadWhenVisible(element, async () => {
                if (!current()) return;
                const render = await session.load(id);
                if (render?.url && current()) apply(render.url);
            });
        };
        const availableAssetIds = new Set(cards
            .filter((store) => !store.sticker)
            .flatMap(({ assets }) => assets.map((asset) => asText(asset.assetId)).filter(Boolean)));
        const availableStickerIds = new Set(cards
            .filter((store) => store.sticker)
            .flatMap(({ assets }) => assets.map((asset) => asText(asset.stickerId)).filter(Boolean)));
        [...selectedImageAssetIds].forEach((assetId) => {
            if (!availableAssetIds.has(assetId)) selectedImageAssetIds.delete(assetId);
        });
        [...selectedStickerIds].forEach((stickerId) => {
            if (!availableStickerIds.has(stickerId)) selectedStickerIds.delete(stickerId);
        });
        const selectionBar = createElement('div', 'yuzi-qq-image-library-selection-bar');
        const selectionCount = createElement('span', 'yuzi-qq-image-library-selection-count');
        selectionCount.setAttribute('aria-live', 'polite');
        const selectionDone = createButton(t("完成"), 'yuzi-qq-image-library-selection-done');
        selectionBar.append(selectionCount, selectionDone);
        content.prepend(selectionBar);
        const selectionGroups = [];
        const syncSelection = () => {
            const deleting = imageLibraryView?.deleting === true;
            main.classList.toggle('is-selection-mode', imageLibrarySelectionMode);
            const selectedCount = selectedImageAssetIds.size + selectedStickerIds.size;
            selectionBar.hidden = !imageLibrarySelectionMode;
            selectionCount.textContent = t`已选择 ${selectedCount} 项`;
            selectionDone.disabled = deleting;
            deleteAction.disabled = deleting || (imageLibrarySelectionMode && selectedCount === 0);
            deleteAction.setAttribute('aria-label', imageLibrarySelectionMode ? t("删除已选资源") : t("进入删除模式"));
            selectionGroups.forEach(({ items, selectedIds, selectAll, clearAll }) => {
                let count = 0;
                items.forEach((item, resourceId) => {
                    const selected = selectedIds.has(resourceId);
                    if (selected) count += 1;
                    item.classList.toggle('is-selected', selected);
                    item.setAttribute('aria-pressed', String(selected));
                    item.querySelector('.yuzi-qq-image-library-tick')?.setAttribute('aria-hidden', String(!selected));
                });
                selectAll.disabled = deleting || count === items.size;
                clearAll.disabled = deleting || count === 0;
            });
        };
        selectionDone.addEventListener('click', () => {
            clearImageLibrarySelection();
            syncSelection();
        });
        deleteAction.addEventListener('click', (event) => {
            event.stopPropagation();
            if (imageLibrarySelectionMode) {
                confirmImageLibraryDeletion();
                return;
            }
            imageLibrarySelectionMode = true;
            syncSelection();
        });
        cards.forEach(({ library, title, sticker, assets }) => {
            const card = createElement('section', 'yuzi-qq-image-library-card');
            card.setAttribute('aria-label', title);
            const heading = createElement('h2', 'yuzi-qq-image-library-heading');
            const label = createElement('span', '', title);
            const items = new Map();
            const selectedIds = sticker ? selectedStickerIds : selectedImageAssetIds;
            const sectionAction = (text, icon, select) => {
                const button = createButton('', 'yuzi-qq-icon-button yuzi-qq-image-library-section-action', {
                    'aria-label': `${title} · ${text}`,
                    title: text,
                });
                button.append(createIcon(icon));
                button.addEventListener('click', () => {
                    if (!imageLibrarySelectionMode || imageLibraryView?.deleting) return;
                    items.forEach((_item, resourceId) => {
                        if (select) selectedIds.add(resourceId);
                        else selectedIds.delete(resourceId);
                    });
                    syncSelection();
                });
                return button;
            };
            const selectAll = sectionAction(t("全选"), 'check-double', true);
            const clearAll = sectionAction(t("取消全选"), 'square-minus', false);
            const actions = createElement('span', 'yuzi-qq-image-library-section-actions');
            actions.append(selectAll, clearAll);
            heading.append(label, actions);
            selectionGroups.push({ sticker, items, selectedIds, selectAll, clearAll });
            const grid = createElement('div', 'yuzi-qq-image-library-grid');
            assets.forEach((asset) => {
                const resourceId = asText(sticker ? asset.stickerId : asset.assetId);
                if (!resourceId) return;
                const item = createButton('', 'yuzi-qq-image-library-item', {
                    'aria-label': sticker ? t("选择表情") : t("选择图片"),
                    [sticker ? 'data-qq-sticker-library-item' : 'data-qq-image-library-item']: resourceId,
                });
                const tick = createElement('span', 'yuzi-qq-image-library-tick');
                tick.append(createIcon('check'));
                tick.setAttribute('aria-hidden', 'true');
                item.append(tick);
                let longPressed = false;
                let longPressTimer = null;
                const clearLongPress = () => {
                    if (longPressTimer !== null) clearTimeout(longPressTimer);
                    longPressTimer = null;
                };
                item.addEventListener('pointerdown', (event) => {
                    if (imageLibraryView?.deleting) return;
                    if (event.button !== undefined && event.button !== 0) return;
                    longPressed = false;
                    clearLongPress();
                    longPressTimer = setTimeout(() => {
                        longPressTimer = null;
                        if (!isActive(token) || !item.isConnected || imageLibraryView?.deleting) return;
                        longPressed = true;
                        imageLibrarySelectionMode = true;
                        selectedIds.add(resourceId);
                        syncSelection();
                    }, 480);
                });
                ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => item.addEventListener(type, clearLongPress));
                item.addEventListener('click', (event) => {
                    event.stopPropagation();
                    if (longPressed) {
                        longPressed = false;
                        return;
                    }
                    if (!imageLibrarySelectionMode || imageLibraryView?.deleting) return;
                    if (selectedIds.has(resourceId)) selectedIds.delete(resourceId);
                    else selectedIds.add(resourceId);
                    syncSelection();
                });
                if (sticker) {
                    const fallback = asText(asset.description);
                    const visual = createElement('span', 'yuzi-qq-image-library-sticker', fallback || t("[表情]"));
                    preview(visual, stickerSession, resourceId, url => {
                        const image = createElement('img');
                        image.alt = fallback;
                        image.decoding = 'async';
                        image.src = url;
                        visual.classList.add('has-image');
                        visual.replaceChildren(image);
                    });
                    item.append(visual);
                } else {
                    const image = createElement('img');
                    image.alt = '';
                    image.decoding = 'async';
                    item.append(image);
                    preview(image, mediaSession, resourceId, url => { image.src = url; });
                }
                items.set(resourceId, item);
                grid.append(item);
            });
            const upload = createButton('', 'yuzi-qq-image-library-item yuzi-qq-image-library-upload-action', sticker
                ? { 'aria-label': t("上传表情"), title: t("上传表情"), 'data-qq-sticker-upload': '1' }
                : { 'aria-label': t("上传图片"), title: t("上传图片"), 'data-qq-image-library-upload': library });
            const uploadContent = createElement('span', 'yuzi-qq-image-library-upload-content');
            const uploadMark = createElement('strong', 'yuzi-qq-image-library-upload-mark', '＋');
            const uploadLabel = createElement('span', 'yuzi-qq-image-library-upload-label', sticker ? t("上传表情") : t("上传图片"));
            uploadContent.append(uploadMark, uploadLabel);
            upload.append(uploadContent);
            grid.append(upload);
            card.append(grid);
            content.append(heading, card);
        });
        content.append(createElement('p', 'phone-ios-group-footer yuzi-qq-image-library-footer', t("单张图片不超过 8 MB。")));
        imageLibraryView = {
            token,
            deleting: false,
            importing: false,
            syncSelection,
            removeDeleted(assetIds, stickerIds) {
                selectionGroups.forEach(({ sticker, items, selectedIds }) => {
                    (sticker ? stickerIds : assetIds).forEach((resourceId) => {
                        selectedIds.delete(resourceId);
                        const item = items.get(resourceId);
                        if (!item) return;
                        cancel(item.lastElementChild);
                        item.remove();
                        items.delete(resourceId);
                    });
                });
            },
        };
        syncSelection();
        return main;
    };

    const exportImageLibraryPack = async (button) => {
        button.disabled = true;
        const result = await facade.query.imageLibraryPack();
        button.disabled = false;
        if (!result?.ok || !result.pack) {
            shell.showToast?.(result?.error?.message || t("图片资料导出失败"), true);
            return;
        }
        downloadImageLibraryPack(result.pack);
        shell.showToast?.(t("已导出 QQ 图片资料"), false);
    };

    const confirmImageLibraryPackImport = (source) => {
        const view = imageLibraryView;
        const libraryPage = getPage();
        if (!view || !isActive(view.token)) return;
        const content = createElement('div', 'yuzi-qq-confirm-copy');
        const copy = createElement('p', '', t("导入会追加头像、资料背景、聊天背景和表情，也会追加头像框、气泡和套装；已配套的头像框与气泡会一起保留。相同资源 ID 会自动添加 (1)、(2)。"));
        const status = createElement('p', 'yuzi-qq-form-error');
        content.append(copy, status);
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t("导入"), 'yuzi-qq-primary-button');
        confirm.addEventListener('click', async () => {
            if (view.importing || !isActive(view.token)) return;
            const importOverlay = getOverlay();
            view.importing = true;
            confirm.disabled = true;
            confirm.textContent = t("导入中…");
            status.textContent = '';
            try {
                const result = await facade.intent.importImageLibraryPack({ source });
                if (!result?.ok) {
                    status.textContent = result?.error?.message || t("图片资料导入失败");
                    return;
                }
                if (!isCurrent()) return;
                if (getPage() === libraryPage) clearImageLibrarySelection();
                const imported = asObject(result.imported);
                shell.showToast?.(t`已导入：头像 ${asInteger(imported.avatars)}，头像框 ${asInteger(imported.avatarFrames)}，气泡 ${asInteger(imported.bubbles)}，套装 ${asInteger(imported.outfits)}，资料背景 ${asInteger(imported.profileBackgrounds)}，聊天背景 ${asInteger(imported.chatBackgrounds)}，表情 ${asInteger(imported.stickers)}`, false);
                if (!isActive(view.token) || imageLibraryView !== view) return;
                if (getOverlay() === importOverlay) clearOverlay();
                await render();
            } catch (error) {
                status.textContent = error?.message || t("图片资料导入失败");
            } finally {
                view.importing = false;
                confirm.disabled = false;
                confirm.textContent = t("导入");
            }
        });
        showDialog({
            title: t("导入图片资料"),
            content,
            actions: [cancel, confirm],
            className: 'yuzi-qq-confirm-dialog yuzi-qq-image-library-import-dialog',
        });
    };

    const importImageLibraryPack = () => {
        pickImageLibraryPackFile((source) => confirmImageLibraryPackImport(source), {
            onError: (message) => shell.showToast?.(message, true),
        });
    };

    const openImageLibraryPackMenu = (anchor) => {
        const menu = createElement('div', 'yuzi-qq-dialog-menu yuzi-qq-image-library-pack-menu');
        const importAction = createButton('', 'yuzi-qq-dialog-menu-item yuzi-qq-image-library-pack-menu-item');
        importAction.append(createIcon('file-import'), document.createTextNode(t("导入图片资料")));
        importAction.addEventListener('click', () => {
            clearOverlay();
            importImageLibraryPack();
        });
        const exportAction = createButton('', 'yuzi-qq-dialog-menu-item yuzi-qq-image-library-pack-menu-item');
        exportAction.append(createIcon('file-export'), document.createTextNode(t("导出图片资料")));
        exportAction.addEventListener('click', () => {
            clearOverlay();
            void exportImageLibraryPack(anchor);
        });
        menu.append(importAction, exportAction);
        showAnchoredMenu(anchor, menu);
    };

    const confirmImageLibraryDeletion = () => {
        const assetIds = [...selectedImageAssetIds];
        const stickerIds = [...selectedStickerIds];
        const total = assetIds.length + stickerIds.length;
        const view = imageLibraryView;
        const libraryPage = getPage();
        if (!imageLibrarySelectionMode || total === 0 || !view || view.deleting) return;
        const status = createElement('p', 'yuzi-qq-form-error');
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t("删除"), 'yuzi-qq-danger-button');
        confirm.addEventListener('click', async () => {
            if (view.deleting || !isActive(view.token)) return;
            const deletionOverlay = getOverlay();
            view.deleting = true;
            view.syncSelection();
            confirm.disabled = true;
            confirm.textContent = t("删除中…");
            status.textContent = '';
            try {
                const [imageResult, stickerResult] = await Promise.all([
                    assetIds.length > 0
                        ? facade.intent.deleteImageLibraryAssets({ assetIds })
                        : Promise.resolve({ ok: true, result: { deletedAssetIds: [] } }),
                    stickerIds.length > 0
                        ? facade.intent.deleteStickers({ stickerIds })
                        : Promise.resolve({ ok: true, result: { deletedStickerIds: [] } }),
                ]);
                const deletedAssetIds = imageResult?.ok ? imageResult.result?.deletedAssetIds || assetIds : [];
                const deletedStickerIds = stickerResult?.ok ? stickerResult.result?.deletedStickerIds || stickerIds : [];
                await Promise.all([
                    ...imageLeases.map(leases => leases.invalidate(deletedAssetIds)),
                    stickerRenderLeases.invalidate(deletedStickerIds),
                ]);
                const succeeded = imageResult?.ok && stickerResult?.ok;
                if (succeeded && getPage() === libraryPage) clearImageLibrarySelection();
                if (!isActive(view.token) || imageLibraryView !== view) {
                    imageLibraryView?.syncSelection();
                    return;
                }
                const scrollSnapshot = viewScrollState.capture();
                view.removeDeleted(deletedAssetIds, deletedStickerIds);
                viewScrollState.restore(scrollSnapshot, { token: view.token, isCurrent: isActive });
                if (!succeeded) {
                    status.textContent = imageResult?.error?.message
                        || stickerResult?.error?.message
                        || t("删除失败");
                    return;
                }
                if (getOverlay() === deletionOverlay) clearOverlay();
            } catch (error) {
                status.textContent = error?.message || t("删除失败");
            } finally {
                view.deleting = false;
                if (imageLibraryView === view) view.syncSelection();
                confirm.disabled = false;
                confirm.textContent = t("删除");
            }
        });
        showDialog({
            title: t`\u5220\u9664 ${total} \u9879\u8d44\u6e90`,
            content: status,
            actions: [cancel, confirm],
            className: 'yuzi-qq-confirm-dialog yuzi-qq-image-library-delete-dialog',
        });
    };

    const handlesChange = event => {
        if (!imageLibraryView || !isActive(imageLibraryView.token)) return false;
        if (event?.reason === 'image-library-assets-deleted') return imageLibraryView.deleting === true;
        if (event?.reason === 'image-library-pack-imported') return imageLibraryView.importing === true;
        return false;
    };

    return {
        renderImageLibrary, openImageLibraryPackMenu, clearImageLibrarySelection,
        disposeImageLibraryLazyLoading, handlesChange,
    };
}
