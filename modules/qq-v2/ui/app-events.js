import { t } from '../../i18n/index.js';
import { asText } from './qq-elements.js';
import { shouldCloseConversationSwipe } from './conversation-model.js';

/**
 * Delegated click, form submit, change, and chat tool dispatch for QQ v2 UI.
 */
export function createQQAppEventHandlers({
    facade, shell, localSendReasons, jumpCounts, getRoot, getViewport, getPage,
    isDisposed, getOpenSwipeConversationId, switchRootTab, closeConversationSwipe,
    getConversation, isMessageSelectionMode, isImageGenerationEnabled,
    imageGenerationController, openMessageMediaViewer, assistantUI, contacts,
    profiles, profileImages, settingsPages, go, back, openChat,
    confirmConversationDeletion, openContactPackMenu, openImageLibraryPackMenu,
    uploadImageLibraryAsset, uploadSticker, openTransferAction, openTransferDialog,
    openNarrativeDialog, playVoiceMessage, withLocalRefresh, onWakeDeferred, toggleEmojiPanel,
    submitComposer, render, report,
}) {
    let proactiveTriggerPending = false;

    const triggerProactive = async (conversationId) => {
        if (proactiveTriggerPending) {
            shell.showToast?.(t('正在处理，请稍后'));
            return;
        }
        proactiveTriggerPending = true;
        try {
            const result = await facade.intent.triggerProactive({ conversationId });
            if (isDisposed()) return;
            if (!result?.ok) throw new Error(result?.error?.message || t('暂时无法触发主动消息'));
            if (['request-pending', 'manual-pending', 'proactive-pending'].includes(result.result.skipped)) {
                shell.showToast?.(t('正在处理，请稍后'));
            } else if (!result.result.queued && result.result.skipped !== 'assistant-unsupported') {
                shell.showToast?.(t('暂时无法触发主动消息'), true);
            }
        } catch {
            if (!isDisposed()) shell.showToast?.(t('暂时无法触发主动消息'), true);
        } finally {
            proactiveTriggerPending = false;
        }
    };

    const openChatTool = (tool) => {
        const conversationId = getPage()?.conversationId;
        if (!conversationId || tool === 'plus') return;
        if (tool === 'emoji') return toggleEmojiPanel();
        if (tool === 'transfer') return openTransferDialog(conversationId);
        return openNarrativeDialog(conversationId, tool);
    };

    const sendSticker = (stickerId, text) => {
        const conversationId = getPage()?.conversationId;
        if (!conversationId) return;
        return withLocalRefresh(conversationId, localSendReasons, async () => {
            const result = await facade.intent.sendMessage({
                conversationId, message: { type: 'sticker', content: text || stickerId, stickerId },
            });
            if (!result?.ok) report(new Error(result?.error?.message || t('发送失败')));
            return result;
        });
    };

    const handleClick = async (event) => {
        const root = getRoot();
        const viewport = getViewport();
        const page = getPage();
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
        const openSwipeConversationId = getOpenSwipeConversationId();
        const targetConversationId = target.closest('[data-qq-conversation-id]')?.dataset.qqConversationId || '';
        const actionConversationId = target.dataset.qqDeleteConversation || '';
        if (shouldCloseConversationSwipe(openSwipeConversationId, targetConversationId, actionConversationId)) {
            closeConversationSwipe();
            return;
        }
        if (target.dataset.qqTab) return switchRootTab(target.dataset.qqTab);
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
            if (!result?.ok) report(new Error(result?.error?.message || t('更新失败')));
            return render();
        }
        const retryConversationId = target.dataset.qqRetry || target.dataset.qqWakeDeferred;
        if (retryConversationId) {
            return withLocalRefresh(retryConversationId, localSendReasons, async () => {
                const result = await facade.intent.retryRequest({ conversationId: retryConversationId });
                if (!result?.ok) report(new Error(result?.error?.message || t('重试失败')));
                else onWakeDeferred?.(retryConversationId);
                return result;
            });
        }
        if (target.dataset.qqStopGeneration) {
            const result = await facade.intent.cancelManualRequest({ conversationId: target.dataset.qqStopGeneration });
            if (!result?.ok) report(new Error(result?.error?.message || t('终止生成失败')));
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
        }
    };

    const handleSubmit = async (event) => {
        const root = getRoot();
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

    return Object.freeze({
        handleClick,
        handleSubmit,
        handleChange,
        reset() { proactiveTriggerPending = false; },
    });
}
