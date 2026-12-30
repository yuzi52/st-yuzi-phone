import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { t } from '../../i18n/index.js';
import { createMediaViewerContent } from '../../ui-runtime/media-viewer-content.js';
import { isScrollContainerNearBottom } from '../../phone-core/stable-scroll-anchor.js';
import { shouldShowUnansweredIndicator } from './message-selection.js';
import { transferStatusLabel, voiceDurationSeconds } from './narrative-tools.js';
import { summarizeQQVoiceMessage } from '../voice/service.js';
import { asArray } from '../../utils/value-coercion.js';
import { asText, createElement, createButton } from './qq-elements.js';
import {
    messageContent, formatMessageTime, needsTimeDivider, groupRoleLabel, transferRecipientName,
    canCurrentUserHandleTransfer, contactFormalName,
} from './conversation-model.js';
import { normalizeGeneratedImagePath } from './message-tasks.js';

export function createMessageStream({
    getViewport, getRenderEpoch, jumpCounts, report, isActive, render, showDialog,
    avatar, applyPersonalBubble, renderQuoteCard, stickerImage, createIcon,
    getMessageState, loadMessages, isMessageSelectionMode, bindGroupMemberMention, bindSelectableMessage,
    isImageGenerationEnabled, imageGenerationController, voiceSynthesisController, voicePlayback,
}) {
    const openMessageMediaViewer = ({ type, imagePath = '', description = '' } = {}) => {
        if (!getViewport()) return;
        const mediaType = type === 'video' ? 'video' : 'image';
        const normalizedImagePath = mediaType === 'image' ? normalizeGeneratedImagePath(imagePath) : '';
        const viewer = createMediaViewerContent({imagePath:normalizedImagePath, description:asText(description), type:mediaType}, document);
        showDialog({
            title: '',
            content: viewer,
            className: 'yuzi-qq-image-view-dialog',
            presentation: 'viewer',
        });
    };

    const messageNode = (message, conversation, messageMarkers, currentIdentity) => {
        const conversationId = conversation.conversationId;
        if (message.senderType === 'system' || message.type === 'system') {
            const item = createElement('article', 'yuzi-qq-message yuzi-qq-system-message-row');
            item.append(createElement('p', 'yuzi-qq-system-message', message.content));
            return bindSelectableMessage(item, message, conversationId, conversation);
        }
        const own = message.senderType === 'self';
        const groupChat = conversation.kind === 'group';
        const groupMember = groupChat
            ? asArray(conversation.group?.members).find((person) => person?.personId === message.senderId)
            : null;
        const item = createElement(
            'article',
            `yuzi-qq-message yuzi-qq-${groupChat ? 'group' : 'private'}-message${own ? ' is-self' : ''}`,
        );
        const sender = own
            ? {
                formalName: asText(message.senderName) || currentIdentity.formalName,
                avatarAssetId: asText(message.senderAvatarAssetId) || currentIdentity.avatarAssetId,
                avatarUrl: currentIdentity.avatarUrl,
                avatarFrameAssetId: currentIdentity.avatarFrameAssetId,
                bubbleAssetId: currentIdentity.bubbleAssetId,
                messageTextColor: currentIdentity.messageTextColor,
            }
            : {
                formalName: asText(message.senderName) || contactFormalName(conversation),
                avatarAssetId: asText(message.senderAvatarAssetId)
                    || asText(groupMember?.avatarAssetId)
                    || conversation.avatarAssetId,
                avatarUrl: conversation.avatarUrl,
                avatarFrameAssetId: groupChat ? groupMember?.avatarFrameAssetId : conversation.avatarFrameAssetId,
                bubbleAssetId: groupChat ? groupMember?.bubbleAssetId : conversation.bubbleAssetId,
                messageTextColor: groupChat ? groupMember?.messageTextColor : conversation.messageTextColor,
            };
        const senderAvatar = avatar(
            sender,
            `yuzi-qq-avatar yuzi-qq-message-avatar yuzi-qq-${groupChat ? 'group' : 'private'}-message-avatar${own ? '' : ' yuzi-qq-avatar-button'}`,
            {
                interactive: !own,
                showFrame: true,
                attributes: own
                    ? {}
                    : groupChat
                        ? {
                            'aria-label': t`打开${asText(sender.formalName) || t("群成员")}的用户资料`,
                            title: t("打开群成员资料"),
                            'data-qq-group-member-profile': asText(message.senderId),
                            'data-qq-group-member-mention': asText(message.senderId),
                            'data-qq-group-conversation': conversationId,
                        }
                        : {
                            'aria-label': t`打开${asText(sender.formalName) || t("对方")}的用户资料`,
                            title: t("打开用户资料"),
                            'data-qq-profile': conversationId,
                        },
            },
        );
        if (groupChat && !own && groupMember) {
            bindGroupMemberMention(senderAvatar, conversationId, groupMember);
        }
        const stack = createElement('div', `yuzi-qq-message-stack yuzi-qq-${groupChat ? 'group' : 'private'}-message-stack`);
        if (groupChat && !own) {
            const identity = createElement('span', 'yuzi-qq-group-message-identity');
            identity.append(createElement('span', 'yuzi-qq-group-message-name', asText(sender.formalName) || t("群成员")));
            const role = groupRoleLabel(conversation.group, message.senderId);
            if (role) {
                identity.append(createElement('span', 'yuzi-qq-group-role-badge', role));
            }
            stack.append(identity);
        }
        let body;
        if (message.type === 'voice') {
            const summarized = summarizeQQVoiceMessage(message.content, message.voice);
            const loading = voiceSynthesisController.isLoading(message.messageId);
            const playing = voicePlayback.isPlaying(`voice:${asText(message.messageId)}`);
            body = createElement('div', [
                'yuzi-qq-voice-message',
                summarized.hasAudio ? 'has-audio' : 'is-placeholder',
                loading ? 'is-loading' : '',
                playing ? 'is-playing' : '',
            ].filter(Boolean).join(' '));
            const playButton = createElement('button', 'yuzi-qq-voice-play');
            playButton.type = 'button';
            playButton.dataset.qqVoice = message.messageId;
            playButton.disabled = loading;
            playButton.setAttribute(
                'aria-label',
                summarized.hasAudio ? t("播放语音") : t("生成语音"),
            );
            const summary = createElement('span', 'yuzi-qq-voice-summary');
            summary.append(loading
                ? createElement('span', 'yuzi-qq-voice-spinner')
                : createIcon(playing ? 'pause' : 'volume-high', 'yuzi-qq-voice-icon'));
            const duration = createElement('strong', 'yuzi-qq-voice-duration');
            duration.textContent = summarized.durationSeconds > 0
                ? `${summarized.durationSeconds}″`
                : `${voiceDurationSeconds(summarized.displayText)}″`;
            summary.append(duration);
            playButton.append(summary);
            const transcriptToggle = createElement('button', 'yuzi-qq-voice-transcript-toggle');
            transcriptToggle.type = 'button';
            transcriptToggle.dataset.qqVoiceTranscript = message.messageId;
            transcriptToggle.setAttribute('aria-expanded', 'false');
            transcriptToggle.setAttribute('aria-label', t("查看语音原文"));
            transcriptToggle.append(createIcon('chevron-down', 'yuzi-qq-voice-transcript-icon'));
            const original = createElement('span', 'yuzi-qq-voice-original', summarized.displayText);
            body.append(playButton, transcriptToggle, original);
        } else if (message.type === 'image') {
            const imagePath = normalizeGeneratedImagePath(message.generatedImagePath);
            const loading = imageGenerationController.isLoading(message.messageId);
            const descriptionText = asText(message.content) || t("图片消息");
            body = createElement(
                'div',
                `yuzi-qq-generated-image-card${imagePath ? ' has-image' : ' is-placeholder'}${loading ? ' is-loading' : ''}`,
            );
            const media = createElement('div', 'yuzi-qq-generated-image-media');
            const viewerButton = createButton(
                '',
                `yuzi-qq-generated-image-viewer-button${imagePath ? ' has-image' : ' is-placeholder'}`,
                {
                    'aria-label': imagePath ? t("点击放大查看图片") : t("点击查看图片详情"),
                    title: imagePath ? t("点击放大查看") : t("点击查看图片详情"),
                    'data-qq-view-media': 'image',
                    'data-qq-view-media-image': imagePath,
                    'data-qq-view-media-description': descriptionText,
                    'data-qq-media-conversation-id': conversationId,
                },
            );
            if (imagePath) {
                const image = createElement('img', 'yuzi-qq-generated-image');
                image.src = imagePath;
                image.alt = descriptionText;
                image.loading = 'lazy';
                viewerButton.append(image);
            } else {
                const visual = createElement('span', 'yuzi-qq-generated-image-placeholder');
                visual.append(createIcon('image'));
                visual.append(createElement('span', 'yuzi-qq-generated-image-description', descriptionText));
                viewerButton.append(visual);
            }
            media.append(viewerButton);
            if (isImageGenerationEnabled() && !isMessageSelectionMode(conversationId)) {
                const action = createButton(
                    '',
                    `yuzi-qq-image-generate-button${imagePath ? ' yuzi-qq-image-regenerate-button' : ''}${loading ? ' is-loading' : ''}`,
                    {
                        'aria-label': imagePath ? t("重新生成图片") : t("生成图片"),
                        'aria-busy': String(loading),
                        title: imagePath ? t("重新生成") : t("生成图片"),
                        'data-qq-generate-image': message.messageId,
                        'data-qq-image-conversation-id': conversationId,
                    },
                );
                action.disabled = loading;
                action.append(createIcon(imagePath ? 'rotate' : 'wand-magic-sparkles'));
                ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'contextmenu'].forEach((eventName) => {
                    action.addEventListener(eventName, (event) => event.stopPropagation());
                });
                media.append(action);
            }
            body.append(media);
        } else if (message.type === 'video') {
            const descriptionText = asText(message.content) || t("视频消息");
            body = createButton('', 'yuzi-qq-narrative-card is-video yuzi-qq-media-viewer-button', {
                'aria-label': t("点击查看视频详情"),
                title: t("点击查看视频详情"),
                'data-qq-view-media': 'video',
                'data-qq-view-media-description': descriptionText,
                'data-qq-media-conversation-id': conversationId,
            });
            const visual = createElement('span', 'yuzi-qq-narrative-visual');
            visual.append(createIcon('video'));
            const copy = createElement('span', 'yuzi-qq-narrative-copy');
            const label = createElement('strong', 'yuzi-qq-narrative-label', t("视频"));
            const description = createElement('span', 'yuzi-qq-narrative-description', descriptionText);
            copy.append(label, description);
            body.append(visual, copy);
        } else if (message.type === 'transfer') {
            body = createElement('button', 'yuzi-qq-transfer-card');
            body.type = 'button';
            if (canCurrentUserHandleTransfer(conversation, message)) {
                body.dataset.qqTransfer = message.messageId;
            }
            const transferIcon = createElement('span', 'yuzi-qq-transfer-icon');
            transferIcon.append(createIcon('wallet'));
            const copy = createElement('span', 'yuzi-qq-transfer-copy');
            const amount = createElement('strong', 'yuzi-qq-transfer-amount', messageContent(message));
            const note = createElement('span', 'yuzi-qq-transfer-note', asText(message.transfer?.note) || t("转账"));
            const state = createElement('small', 'yuzi-qq-transfer-status', transferStatusLabel(message));
            copy.append(amount, note);
            const recipientName = transferRecipientName(conversation, message);
            if (conversation.kind === 'group' && recipientName) {
                copy.append(createElement('span', 'yuzi-qq-transfer-recipient', t`转给：${recipientName}`));
            }
            copy.append(state);
            body.append(transferIcon, copy);
        } else if (message.type === 'sticker') {
            body = stickerImage(message.stickerId, message.content || t("[表情]"), 'yuzi-qq-sticker-message yuzi-qq-sticker-image');
        } else {
            body = createElement('span', 'yuzi-qq-message-bubble yuzi-qq-private-message-bubble');
            body.textContent = parseQQVoiceText(message.content).displayText;
        }
        if (groupChat && message.quote) {
            const bubble = createElement('div', 'yuzi-qq-message-bubble yuzi-qq-quoted-message');
            body.classList.add('yuzi-qq-quoted-message-content');
            bubble.append(renderQuoteCard(message.quote, { className: 'yuzi-qq-message-quote' }), body);
            body = bubble;
        }
        if (message.type === 'text' || message.type === 'voice') {
            applyPersonalBubble(body, sender.bubbleAssetId, sender.messageTextColor);
        }
        body.setAttribute('data-qq-message-body', '');
        stack.append(body);
        if (messageMarkers.failed && own && messageMarkers.lastSelf?.messageId === message.messageId) {
            const retry = createButton('', 'yuzi-qq-retry-button', {
                'aria-label': t("重试本批消息"), title: t("重试"), 'data-qq-retry': conversation.conversationId,
            });
            retry.append(createIcon('rotate'));
            stack.append(retry);
        }
        if (messageMarkers.unanswered === message) {
            stack.append(createElement('span', 'yuzi-qq-unanswered-indicator', t("已读不回")));
        }
        item.append(senderAvatar, stack);
        return bindSelectableMessage(item, message, conversationId, conversation);
    };

    const renderMessageStream = (conversation, currentStoryTime, currentIdentity) => {
        const chatKind = conversation?.kind === 'group' ? 'group' : 'private';
        const stream = createElement('section', `yuzi-qq-message-stream yuzi-qq-${chatKind}-message-stream`);
        stream.dataset.qqMessageStream = conversation.conversationId;
        const data = getMessageState(conversation.conversationId);
        let lastSelf = null;
        for (let index = data.items.length - 1; index >= 0; index -= 1) {
            if (data.items[index].senderType !== 'self') continue;
            lastSelf = data.items[index];
            break;
        }
        const { phase, error } = conversation.request || {};
        const stopped = phase === 'failed' && error === 'AI 生成已终止';
        const interrupted = phase === 'interrupted';
        const messageMarkers = {
            lastSelf,
            failed: phase === 'failed' && !stopped,
            unanswered: (conversation.request?.phase || 'idle') === 'idle'
                && shouldShowUnansweredIndicator(data.items, data.items.indexOf(lastSelf), conversation.readMessageId)
                ? lastSelf
                : null,
        };
        let previous = null;
        data.items.forEach((message) => {
            if (needsTimeDivider(previous, message)) {
                const divider = createElement('p', 'yuzi-qq-time-divider');
                divider.textContent = formatMessageTime(message.storyTime, currentStoryTime);
                divider.dataset.qqScrollKey = `divider:${message.messageId}`;
                stream.append(divider);
            }
            const node = messageNode(message, conversation, messageMarkers, currentIdentity);
            node.dataset.qqScrollKey = `message:${message.messageId}`;
            stream.append(node);
            previous = message;
        });
        if (stopped || interrupted) {
            const status = createElement('p', 'yuzi-qq-time-divider', interrupted ? t("回复已中断") : t("已停止生成"));
            const retry = createButton(t("重试"), 'yuzi-qq-resume-reply', {
                'data-qq-retry': conversation.conversationId, 'aria-label': t("重试本批消息"),
            });
            status.append(' ', retry);
            stream.append(status);
        } else if (messageMarkers.failed) {
            stream.append(createElement('p', 'yuzi-qq-request-error', t("错误")));
        }
        stream.addEventListener('scroll', () => {
            if (isScrollContainerNearBottom(stream) && jumpCounts.has(conversation.conversationId)) {
                jumpCounts.delete(conversation.conversationId);
                getViewport()?.querySelector('[data-qq-jump-latest]')?.remove();
            }
            if (stream.scrollTop > 28) return;
            const state = getMessageState(conversation.conversationId);
            if (!state.hasMore || stream.dataset.loading === 'true') return;
            stream.dataset.loading = 'true';
            const token = getRenderEpoch();
            void loadMessages(conversation.conversationId, {
                prepend: true,
            }).then(result => result && isActive(token) ? render({ refreshMessages: false }) : undefined)
                .catch(report)
                .finally(() => { stream.dataset.loading = 'false'; });
        });
        return stream;
    };

    return { openMessageMediaViewer, renderMessageStream };
}
