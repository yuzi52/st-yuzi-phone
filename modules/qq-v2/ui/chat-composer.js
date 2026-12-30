import { t } from '../../i18n/index.js';
import { composerAction, shouldSubmitComposerKey } from './composer.js';
import { selectedMessagesInjectionAction, updateSelectedMessagesInjection } from './message-selection.js';
import { createQQFigmaIconElement, QQ_FIGMA_TOOL_ICON_MAP } from './figma-icons.js';
import { asArray } from '../../utils/value-coercion.js';
import { asText, createElement, createButton } from './qq-elements.js';

export const TOOL_META = Object.freeze({
    voice: { get label() { return t("语音"); }, icon: 'microphone', figmaIcon: QQ_FIGMA_TOOL_ICON_MAP.voice },
    image: { get label() { return t("图片"); }, icon: 'image', figmaIcon: QQ_FIGMA_TOOL_ICON_MAP.image },
    video: { get label() { return t("视频"); }, icon: 'camera', figmaIcon: QQ_FIGMA_TOOL_ICON_MAP.video },
    transfer: { get label() { return t("转账"); }, icon: 'wallet', figmaIcon: QQ_FIGMA_TOOL_ICON_MAP.transfer },
    emoji: { get label() { return t("表情"); }, icon: 'face-smile', figmaIcon: QQ_FIGMA_TOOL_ICON_MAP.emoji },
    plus: { get label() { return t("更多"); }, icon: 'circle-plus', figmaIcon: QQ_FIGMA_TOOL_ICON_MAP.plus },
});

export function createChatComposer({
    facade, drafts, quoteDrafts, composerAutoHeight, messageSelection, report, isActive, render,
    renderQuoteCard, stickerImage, createIcon, selectableMessages, exitMessageSelection, loadMessages,
    insertGroupMention, submitComposer, submitBatch, openSelectedMessageDeletion, closeEmojiPanel,
}) {
    const renderComposer = (conversation, sendButtonEnabled = false) => {
        const chatKind = conversation?.kind === 'group' ? 'group' : 'private';
        const form = createElement('form', `yuzi-qq-composer yuzi-qq-${chatKind}-composer yuzi-qq-${chatKind}-chat-composer`);
        form.dataset.qqComposer = conversation.conversationId;
        form.setAttribute('data-phone-bottom-bar', '');
        const toolBar = createElement('div', `yuzi-qq-tool-bar yuzi-qq-${chatKind}-composer-tools yuzi-qq-${chatKind}-chat-tools`);
        ['voice', 'image', 'video', 'transfer', 'emoji', 'plus'].forEach((type) => {
            const meta = TOOL_META[type];
            const button = createButton('', `yuzi-qq-tool-button yuzi-qq-${chatKind}-composer-tool yuzi-qq-${chatKind}-chat-tool`, {
                'aria-label': meta.label,
                title: meta.label,
                'data-qq-tool': type,
            });
            button.append(createQQFigmaIconElement(meta.figmaIcon || meta.icon, document, 'yuzi-qq-tool-icon'));
            if (!conversation.canSend || type === 'plus') button.disabled = !conversation.canSend || type === 'plus';
            toolBar.append(button);
        });
        const input = createElement('textarea', `yuzi-qq-composer-input yuzi-qq-${chatKind}-composer-input yuzi-qq-${chatKind}-chat-composer-input`);
        input.name = 'message';
        input.rows = 1;
        input.value = drafts.get(conversation.conversationId) || '';
        input.placeholder = conversation.canSend ? t("发消息") : t("该会话已只读");
        input.disabled = !conversation.canSend;
        input.setAttribute('aria-label', t("消息输入框"));
        const mentionPanel = chatKind === 'group'
            ? createElement('div', 'yuzi-qq-mention-panel')
            : null;
        if (mentionPanel) mentionPanel.hidden = true;
        const syncMentionPanel = () => {
            if (!mentionPanel) return;
            const cursor = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
            const match = input.value.slice(0, cursor).match(/@([^\s@]*)$/u);
            if (!match) {
                mentionPanel.hidden = true;
                mentionPanel.replaceChildren();
                return;
            }
            const query = match[1].toLocaleLowerCase();
            const options = asArray(conversation.group?.members)
                .filter((member) => asText(member?.formalName).toLocaleLowerCase().includes(query))
                .map((member) => ({
                    id: member.personId,
                    label: member.formalName,
                    member,
                    all: false,
                }));
            if (['owner', 'admin'].includes(asText(conversation.group?.selfRole))
                && '全体成员'.includes(match[1])) {
                options.push({ id: '', label: t("全体成员"), member: null, all: true });
            }
            mentionPanel.replaceChildren(...options.map((option) => {
                const button = createButton('', 'yuzi-qq-mention-option');
                button.append(createElement('span', 'yuzi-qq-mention-option-name', `@${option.label}`));
                button.addEventListener('click', (event) => {
                    event.preventDefault();
                    insertGroupMention(
                        conversation.conversationId,
                        option.id,
                        option.label,
                        { all: option.all },
                    );
                });
                return button;
            }));
            mentionPanel.hidden = options.length === 0;
        };
        input.addEventListener('input', () => {
            drafts.set(conversation.conversationId, input.value);
            composerAutoHeight.schedule(input);
            syncMentionPanel();
        });
        input.addEventListener('focus', () => closeEmojiPanel());
        input.addEventListener('keydown', (event) => {
            if (!shouldSubmitComposerKey(event)) return;
            event.preventDefault();
            void submitComposer(conversation.conversationId, input.value).catch(report);
        });
        const inputRow = createElement('div', `yuzi-qq-composer-input-row yuzi-qq-${chatKind}-composer-input-row`);
        inputRow.append(input);
        const action = composerAction({ enabled: sendButtonEnabled, phase: conversation.request?.phase });
        if (action === 'stop') {
            const stop = createButton('', 'yuzi-qq-stop-generation-button', {
                'aria-label': t("终止 AI 生成"),
                title: t("终止 AI 生成"),
                'data-qq-stop-generation': conversation.conversationId,
            });
            stop.append(createIcon('stop'));
            inputRow.append(stop);
        } else if (action === 'send') {
            const send = createButton('', 'yuzi-qq-send-batch-button', {
                'aria-label': t("发送并请求 AI 回复"), title: t("发送并请求 AI 回复"),
            });
            send.disabled = !conversation.canSend;
            send.append(createIcon('paper-plane'));
            send.addEventListener('click', async () => {
                send.disabled = true;
                try {
                    const result = await submitBatch(conversation.conversationId, input.value);
                    if (!result?.ok && !['draft-failed', 'stale'].includes(result?.status)) {
                        report(new Error(result?.error?.message || t("请求回复失败")));
                    }
                } catch (error) { report(error); }
                finally { send.disabled = !conversation.canSend; }
            });
            inputRow.append(send);
        }
        if (chatKind === 'group') {
            const quote = quoteDrafts.get(conversation.conversationId);
            if (quote) {
                form.append(renderQuoteCard(quote, {
                    className: 'yuzi-qq-quote-preview',
                    onClose: () => {
                        quoteDrafts.clear(conversation.conversationId);
                        void render().catch(report);
                    },
                }));
            }
            form.append(mentionPanel);
        }
        form.append(inputRow, toolBar);
        return form;
    };

    const renderMessageSelectionBar = (conversation, { globalWorldbookEnabled = false } = {}) => {
        const conversationId = conversation.conversationId;
        const selectedCount = messageSelection.get(conversationId).length;
        const injectionAction = selectedMessagesInjectionAction({
            conversationId,
            selection: messageSelection,
            messages: selectableMessages(conversationId),
            globalEnabled: globalWorldbookEnabled,
            conversationEnabled: conversation.injection?.enabled === true,
        });
        const bar = createElement('section', 'yuzi-qq-composer yuzi-qq-message-selection-bar');
        bar.dataset.qqMessageSelectionBar = conversationId;
        bar.setAttribute('data-phone-bottom-bar', '');
        const primaryRow = createElement('div', 'yuzi-qq-message-selection-primary-row');
        const status = createElement('strong', 'yuzi-qq-message-selection-status', t`已选择 ${selectedCount} 条`);
        const injection = createButton(
            injectionAction.label,
            'yuzi-qq-message-selection-injection-action',
            { 'data-qq-update-selected-injection': conversationId },
        );
        injection.disabled = !injectionAction.enabled;
        if (!globalWorldbookEnabled || conversation.injection?.enabled !== true) {
            injection.title = t("请先开启世界书总闸和会话开关");
        }
        injection.addEventListener('click', async () => {
            injection.disabled = true;
            const result = await updateSelectedMessagesInjection({
                facade,
                conversationId,
                selection: messageSelection,
                messages: selectableMessages(conversationId),
                globalEnabled: globalWorldbookEnabled,
                conversationEnabled: conversation.injection?.enabled === true,
            });
            if (!result?.ok) {
                injection.disabled = !injectionAction.enabled;
                report(new Error(result?.error?.message || t("更新注入条目失败")));
                return;
            }
            if (await loadMessages(conversationId)) await render({ refreshMessages: false });
        });
        primaryRow.append(status);
        if (!conversation.assistantCharacterId) primaryRow.append(injection);
        const actions = createElement('div', 'yuzi-qq-message-selection-actions');
        const actionButton = (label, iconName, className = '') => {
            const button = createButton('', `yuzi-qq-message-selection-action${className ? ` ${className}` : ''}`, {
                'aria-label': label,
                title: label,
            });
            button.append(createIcon(iconName));
            return button;
        };
        const exit = actionButton(t("退出"), 'xmark');
        exit.dataset.qqExitMessageSelection = conversationId;
        exit.addEventListener('click', () => {
            exitMessageSelection(conversationId);
            void render().catch(report);
        });
        const selectAll = actionButton(t("全选"), 'check-double');
        selectAll.dataset.qqSelectAllMessages = conversationId;
        selectAll.addEventListener('click', () => {
            messageSelection.selectAll(conversationId, selectableMessages(conversationId));
            void render().catch(report);
        });
        const remove = actionButton(t("删除"), 'trash', 'is-danger');
        remove.dataset.qqDeleteSelected = conversationId;
        remove.disabled = selectedCount === 0;
        remove.addEventListener('click', () => openSelectedMessageDeletion(conversationId));
        actions.append(exit, selectAll, remove);
        bar.append(primaryRow, actions);
        return bar;
    };

    const renderEmojiPanel = async (token, chatKind) => {
        const panel = createElement('section', `yuzi-qq-emoji-panel yuzi-qq-${chatKind}-emoji-panel`);
        panel.setAttribute('aria-label', t("表情面板"));
        const resources = await facade.query.stickers();
        if (!isActive(token)) return panel;
        const upload = createButton('', 'yuzi-qq-emoji-item yuzi-qq-emoji-upload-item', {
            'aria-label': t("上传表情"),
            title: t("上传表情"),
            'data-qq-sticker-upload': '1',
        });
        upload.append(createIcon('plus'));
        panel.append(upload);
        asArray(resources?.stickers).forEach((sticker) => {
            const stickerId = asText(sticker.stickerId);
            if (!stickerId) return;
            const description = asText(sticker.description) || t("[表情]");
            const item = createButton('', 'yuzi-qq-emoji-item', {
                'aria-label': description,
                title: description,
                'data-qq-sticker': stickerId,
                'data-qq-sticker-text': description,
            });
            item.append(stickerImage(stickerId, description, 'yuzi-qq-emoji-image'));
            panel.append(item);
        });
        return panel;
    };

    return { renderComposer, renderMessageSelectionBar, renderEmojiPanel };
}
