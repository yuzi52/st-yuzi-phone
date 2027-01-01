import { t } from '../../i18n/index.js';
import { asText, createButton, createCancelButton, createElement } from './qq-elements.js';
import {
    canCurrentUserHandleTransfer, groupTransferRecipients, messageContent,
} from './conversation-model.js';
import { deleteSelectedMessages } from './message-selection.js';
import { handleIncomingTransfer, submitNarrativeMessage, submitTransferMessage } from './narrative-tools.js';
import { TOOL_META } from './chat-composer.js';

/**
 * Interactive dialogs & message quick-action menus used inside the QQ chat room.
 */
export function createQQChatDialogs({
    facade, localSendReasons, conversationSnapshots, messageSelection,
    getViewport, getOverlay, getConversation, getMessageState, withLocalRefresh,
    clearOverlay, showDialog, showAnchoredMenu, createIcon, report,
    clearSelectionConversation, enterMessageSelection, openMessageEditor, recallMessage,
}) {
    const sendNarrativeMessage = (conversationId, type, content) => withLocalRefresh(conversationId, localSendReasons, async () => {
        const result = await submitNarrativeMessage({ facade, conversationId, type, content });
        if (!result?.ok) throw new Error(result?.error?.message || t('发送失败'));
        clearOverlay();
        return result;
    });

    const openNarrativeDialog = (conversationId, type) => {
        const meta = TOOL_META[type];
        const content = createElement('div', 'yuzi-qq-dialog-form');
        const input = createElement('textarea');
        input.rows = 4;
        input.placeholder = type === 'voice' ? t('输入要说的话') : t`描述${meta.label}内容`;
        input.setAttribute('aria-label', meta.label);
        const error = createElement('p', 'yuzi-qq-form-error');
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t('发送'), 'yuzi-qq-primary-button');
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
                error.textContent = errorValue.message || t('发送失败，请重试');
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
            recipient.setAttribute('aria-label', t('收款人'));
            const placeholder = createElement('option');
            placeholder.value = '';
            placeholder.textContent = t('选择收款人');
            recipient.append(placeholder, ...groupTransferRecipients(conversation).map((member) => {
                const option = createElement('option');
                option.value = member.personId;
                option.textContent = asText(member.formalName) || member.personId;
                return option;
            }));
        }
        const amount = createElement('input');
        amount.placeholder = t('金额');
        amount.setAttribute('aria-label', t('金额'));
        const currency = createElement('select');
        currency.setAttribute('aria-label', t('货币'));
        currency.append(
            new Option(t('人民币'), '人民币'),
            new Option(t('自定义'), 'custom'),
        );
        const customCurrency = createElement('input');
        customCurrency.placeholder = t('自定义货币');
        customCurrency.setAttribute('aria-label', t('自定义货币'));
        customCurrency.hidden = true;
        const selectedCurrency = () => (currency.value === 'custom' ? customCurrency.value : currency.value);
        const note = createElement('textarea');
        note.rows = 2;
        note.placeholder = t('备注');
        note.setAttribute('aria-label', t('备注'));
        const error = createElement('p', 'yuzi-qq-form-error');
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t('转账'), 'yuzi-qq-primary-button');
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
        confirm.addEventListener('click', () => withLocalRefresh(conversationId, localSendReasons, async () => {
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
                error.textContent = result?.error?.message || t('转账发送失败，请重试');
                toggle();
                return;
            }
            clearOverlay();
            return result;
        }));
        if (recipient) content.append(recipient);
        content.append(amount, currency, customCurrency, note, error);
        showDialog({ title: t('转账'), content, actions: [cancel, confirm] });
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
        const confirm = createButton(t('删除'), 'yuzi-qq-danger-button', { 'data-qq-delete-selected': conversationId });
        confirm.addEventListener('click', () => withLocalRefresh(conversationId, ['messages-deleted'], async () => {
            confirm.disabled = true;
            const result = await deleteSelectedMessages({ facade, conversationId, selection: messageSelection });
            if (!result?.ok) {
                error.textContent = result?.error?.message || t('删除失败');
                confirm.disabled = false;
                return;
            }
            clearSelectionConversation();
            clearOverlay();
            return result;
        }));
        showDialog({ title: t('删除消息'), content, actions: [cancel, confirm], className: 'yuzi-qq-delete-message-dialog' });
    };

    const openMessageQuickMenu = (conversationId, message) => {
        const viewport = getViewport();
        const anchor = [...viewport.querySelectorAll('[data-qq-message]')]
            .find((item) => item.dataset.qqMessage === message.messageId);
        if (!anchor) return;
        const menu = createElement('div', 'yuzi-qq-message-quick-menu');
        const remove = createButton('', 'yuzi-qq-message-quick-action', { role: 'menuitem' });
        remove.append(createIcon('trash'), document.createTextNode(t('删除')));
        const select = createButton('', 'yuzi-qq-message-quick-action', { role: 'menuitem' });
        select.append(createIcon('circle-check'), document.createTextNode(t('多选')));
        remove.addEventListener('click', async () => {
            menu.querySelectorAll('button').forEach((button) => { button.disabled = true; });
            try {
                await withLocalRefresh(conversationId, ['messages-deleted'], async () => {
                    const result = await facade.intent.deleteMessages({
                        conversationId,
                        messageIds: [message.messageId],
                    });
                    if (!result?.ok) throw new Error(result?.error?.message || t('删除失败'));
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
            edit.append(createIcon('pen-to-square'), document.createTextNode(t('编辑')));
            edit.addEventListener('click', () => openMessageEditor(conversationId, message));
            menu.append(edit);
        }
        if (message.senderType === 'self' && message.type !== 'system') {
            const recall = createButton('', 'yuzi-qq-message-quick-action', { role: 'menuitem' });
            recall.append(createIcon('rotate-left'), document.createTextNode(t('撤回')));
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
        menu.setAttribute('aria-label', t('消息操作'));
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
        menu.style.left = `${left}px`;
        menu.style.setProperty('--yuzi-qq-message-menu-arrow-left', `${center - left}px`);
        menu.style.top = `${Math.max(8, Math.min(top, layer.offsetHeight - menu.offsetHeight - 8))}px`;
    };

    const openTransferAction = (conversationId, messageId) => {
        const message = getMessageState(conversationId).items.find((item) => item.messageId === messageId);
        const conversation = conversationSnapshots.get(asText(conversationId));
        if (!message?.transfer || !canCurrentUserHandleTransfer(conversation, message)) return;
        const content = createElement('p', '', messageContent(message));
        const returnButton = createButton(t('退还'), 'yuzi-qq-secondary-button');
        const accept = createButton(t('收下'), 'yuzi-qq-primary-button');
        const handle = (action, button) => withLocalRefresh(conversationId, ['transfer-handled'], async () => {
            button.disabled = true;
            const result = await handleIncomingTransfer({ facade, conversationId, messageId, action });
            if (!result?.ok) {
                button.disabled = false;
                content.textContent = result?.error?.message || t('转账处理失败');
                return;
            }
            clearOverlay();
            return result;
        });
        returnButton.addEventListener('click', () => void handle('return', returnButton));
        accept.addEventListener('click', () => void handle('accept', accept));
        showDialog({ title: t('处理转账'), content, actions: [returnButton, accept] });
    };

    return Object.freeze({
        sendNarrativeMessage,
        openNarrativeDialog,
        openTransferDialog,
        openSelectedMessageDeletion,
        openMessageQuickMenu,
        openTransferAction,
    });
}
