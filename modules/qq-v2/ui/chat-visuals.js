import { parseQQVoiceText } from '../voice/emotion-tags.js';
import { decorateQQAvatar, decorateQQBubble } from './appearance.js';
import { t } from '../../i18n/index.js';
import { quotePreviewText } from './message-menu.js';
import { messageTextColorCssValue } from '../domain/message-text-color.js';
import { asArray, asObject } from '../../utils/value-coercion.js';
import { asText, initial, createElement, createButton } from './qq-elements.js';
import { chatTitle } from './conversation-model.js';

function setImage(element, url, alt = '') {
    const image = createElement('img');
    image.alt = alt;
    image.src = url;
    element.classList.add('has-image');
    element.replaceChildren(image);
}

function bindImage(element, session, assetId, isCurrent, alt) {
    if (!assetId || !session) return;
    const cached = session.peek(assetId);
    if (cached?.url) return setImage(element, cached.url, alt);
    void session.load(assetId).then(render => {
        if (render?.url && isCurrent()) setImage(element, render.url, alt);
    }).catch(() => {});
}

export function createChatVisuals({ getRenderEpoch, avatarRenderLeases, isActive, leaseSessionFor, createIcon }) {
    const applyPersonalFrame = (element, assetId, token = getRenderEpoch()) => {
        if (!assetId || element.classList.contains('yuzi-qq-group-avatar-member')) return;
        const session = leaseSessionFor(token)?.avatars;
        const apply = (render) => {
            if (render?.url && isActive(token)) {
                decorateQQAvatar(element, render.url, render.media?.avatarFrameTransform);
            }
        };
        const cached = session?.peek(assetId);
        void (cached ? Promise.resolve(cached) : session?.load(assetId))?.then(apply).catch(() => {});
    };

    const applyPersonalBubble = (element, assetId, messageTextColor, token = getRenderEpoch()) => {
        const textColor = messageTextColor && messageTextColorCssValue(messageTextColor);
        if (textColor) element.style.color = textColor;
        const session = assetId && leaseSessionFor(token)?.bubbles;
        if (!session) return;
        const apply = render => {
            if (!render?.url || !isActive(token)) return;
            decorateQQBubble(element, render.url, {
                ...asObject(render.media?.bubble),
                ...(textColor ? { textColor } : {}),
            });
        };
        const cached = session.peek(assetId);
        if (cached?.url) apply(cached);
        else void session.load(assetId).then(apply).catch(() => {});
    };

    const avatar = (person, className = 'yuzi-qq-avatar', {
        interactive = false,
        attributes = {},
        showFrame = false,
        token = getRenderEpoch(),
        renderSession = null,
        isAvatarCurrent = null,
    } = {}) => {
        const element = interactive
            ? createButton('', className, attributes)
            : createElement('span', className);
        if (!interactive) element.setAttribute('aria-hidden', 'true');
        element.textContent = initial(person?.formalName || person?.title);
        if (showFrame) applyPersonalFrame(element, person?.avatarFrameAssetId, token);
        const url = asText(person?.avatarUrl);
        if (url) setImage(element, url);
        bindImage(element, renderSession || leaseSessionFor(token)?.avatars, asText(person?.avatarAssetId),
            isAvatarCurrent || (() => isActive(token)));
        return element;
    };

    const identityAvatar = (context, profile, title, token, { showFrame = false } = {}) => {
        const user = asObject(context?.user);
        return avatar({
            formalName: user.name || title, avatarUrl: user.avatar,
            avatarAssetId: profile?.avatarAssetId, avatarFrameAssetId: profile?.avatarFrameAssetId,
        }, 'yuzi-qq-identity-avatar yuzi-qq-current-profile-trigger', {
            token, showFrame, interactive: true,
            attributes: { 'aria-label': t("当前用户资料"), 'data-qq-current-profile': '1', title: t("当前用户资料") },
        });
    };

    const createDialogAvatars = () => {
        const token = getRenderEpoch();
        const session = avatarRenderLeases.begin();
        let active = true;
        return {
            render: (person) => avatar(person, 'yuzi-qq-avatar yuzi-qq-picker-avatar', {
                renderSession: session,
                isAvatarCurrent: () => active && isActive(token),
            }),
            dispose() {
                active = false;
                void session.abort();
            },
        };
    };

    const groupAvatar = (conversation, className = 'yuzi-qq-avatar', {
        interactive = false,
        attributes = {},
    } = {}) => {
        const element = interactive
            ? createButton('', `${className} yuzi-qq-group-avatar`, attributes)
            : createElement('span', `${className} yuzi-qq-group-avatar`);
        if (!interactive) element.setAttribute('aria-hidden', 'true');
        const members = asArray(conversation?.group?.members).filter(Boolean).slice(0, 9);
        element.dataset.qqGroupAvatarCount = String(members.length);
        if (members.length === 0) {
            element.textContent = initial(chatTitle(conversation));
            return element;
        }
        element.replaceChildren(...members.map((member) => (
            avatar(member, 'yuzi-qq-avatar yuzi-qq-group-avatar-member')
        )));
        return element;
    };

    const conversationAvatar = (conversation, className = 'yuzi-qq-avatar', options = {}) => (
        conversation?.kind === 'group'
            ? groupAvatar(conversation, className, options)
            : avatar(conversation, className, options)
    );

    const renderQuoteCard = (quote, { className = '', onClose = null } = {}) => {
        const card = createElement('div', `yuzi-qq-quote-card${className ? ` ${className}` : ''}`);
        const copy = createElement('div', 'yuzi-qq-quote-card-copy');
        const meta = createElement('div', 'yuzi-qq-quote-card-meta');
        meta.append(createElement('strong', 'yuzi-qq-quote-card-sender', asText(quote?.senderName) || t("群成员")));
        const storyTime = asText(quote?.storyTime);
        if (storyTime) {
            const time = createElement('time', 'yuzi-qq-quote-card-time');
            time.dateTime = storyTime;
            time.textContent = storyTime;
            meta.append(time);
        }
        const content = createElement('span', 'yuzi-qq-quote-card-content');
        content.textContent = parseQQVoiceText(quotePreviewText(quote)).displayText;
        copy.append(meta, content);
        card.append(copy);
        if (typeof onClose === 'function') {
            const close = createButton('', 'yuzi-qq-quote-card-close', {
                'aria-label': t("取消引用"),
                title: t("取消引用"),
            });
            close.append(createIcon('xmark'));
            close.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                onClose();
            });
            card.append(close);
        }
        return card;
    };

    const stickerImage = (stickerId, fallback, className = 'yuzi-qq-sticker-image') => {
        const element = createElement('span', className, fallback || t("[表情]"));
        const token = getRenderEpoch();
        bindImage(element, leaseSessionFor(token)?.stickers, stickerId,
            () => isActive(token) && element.isConnected, fallback || '');
        return element;
    };

    return {
        avatar, identityAvatar, groupAvatar, conversationAvatar, createDialogAvatars,
        renderQuoteCard, stickerImage, applyPersonalBubble,
    };
}
