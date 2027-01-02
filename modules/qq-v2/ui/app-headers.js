import { t } from '../../i18n/index.js';
import { createPhoneNavIconElement } from '../../phone-core/navigation-ui.js';
import { asObject } from '../../utils/value-coercion.js';
import { QQ_PLATFORM_ID } from '../platforms.js';
import { getConversationPresence, getGlobalUxSettings } from '../storage/ux-state-store.js';
import { getPresenceUiForPlatform, isPacingTyping } from './pacing-engine.js';
import { asText, createButton, createElement } from './qq-elements.js';
import { chatStatusText, chatTitle } from './conversation-model.js';
import { createQQFigmaIconElement } from './figma-icons.js';

/**
 * Navigation headers, secondary-page chrome, root identity header, chat header,
 * and bottom root tabbar builders for the QQ v2 UI shell.
 */
export function createQQAppHeaders({
    tabs, tabMeta, facade, getTab, getCurrentContext, identityAvatar, createIcon, getScopeId = () => '',
}) {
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
                'aria-label': t('返回'), 'data-qq-back': '1', title: t('返回'),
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
            'aria-label': t('返回'), 'data-qq-back': '1', title: t('返回'),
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
        const statusText = createElement('span', '', t('在线 - WIFI'));
        status.append(statusDot, statusText);
        copy.append(heading);
        if (showPresence) copy.append(status);
        const actions = createElement('div', `yuzi-qq-identity-actions${actionsClassName ? ` ${actionsClassName}` : ''}`);
        if (action) actions.append(action);
        header.append(identityAvatar(context, profile, title, token, { showFrame: true }), copy, actions);
        return header;
    };

    const resolvePrivatePresenceUi = (conversation) => {
        if (conversation?.kind !== 'private' || conversation?.assistantCharacterId) return null;
        if (getGlobalUxSettings().pacingEnabled !== true) return null;
        const resolvedScopeId = asText(getScopeId?.());
        if (!resolvedScopeId) return null;
        const presence = getConversationPresence(resolvedScopeId, conversation.conversationId);
        const effectivePresence = presence?.deferred && !presence.statusText
            ? { ...presence, statusText: presence.deferred.statusText }
            : presence;
        const isTyping = ['queued', 'running'].includes(conversation.request?.phase)
            || isPacingTyping(resolvedScopeId, conversation.conversationId);
        return getPresenceUiForPlatform(QQ_PLATFORM_ID, effectivePresence, {
            isTyping,
            defaultOnlineLabel: t('在线'),
            pacingEnabled: true,
        });
    };

    const makeChatHeader = (conversation) => {
        const chatKind = conversation?.kind === 'group' ? 'group' : 'private';
        const header = createElement('header', `phone-nav-bar is-embedded yuzi-qq-chat-header yuzi-qq-${chatKind}-chat-header is-left-aligned`);
        const leading = createElement('div', 'phone-nav-leading');
        const backButton = createButton('', 'phone-nav-icon-button phone-nav-back yuzi-qq-icon-button yuzi-qq-chat-back-button yuzi-qq-private-chat-back-button', {
            'aria-label': t('返回'), 'data-qq-back': '1', title: t('返回'),
        });
        backButton.append(createPhoneNavIconElement('back'));
        leading.append(backButton);
        const center = createElement('div', 'phone-nav-center');
        const copy = createElement('div', `yuzi-qq-chat-heading-copy yuzi-qq-${chatKind}-chat-heading-copy`);
        const heading = createElement('h1', `phone-nav-title yuzi-qq-chat-title yuzi-qq-${chatKind}-chat-title`);
        heading.textContent = chatTitle(conversation);
        const status = createElement('span', `yuzi-qq-chat-status yuzi-qq-${chatKind}-chat-status`);
        const presenceUi = resolvePrivatePresenceUi(conversation);
        const label = createElement('span', '', presenceUi?.headerSub || chatStatusText(conversation));
        if (chatKind === 'private') {
            const dot = createElement('span', 'yuzi-qq-chat-status-dot');
            dot.setAttribute('aria-hidden', 'true');
            if (presenceUi?.dotColor) dot.style.background = presenceUi.dotColor;
            status.append(dot);
        }
        status.append(label);
        copy.append(heading, status);
        center.append(copy);
        const actions = createElement('div', `phone-nav-trailing yuzi-qq-chat-header-actions yuzi-qq-${chatKind}-chat-header-actions`);
        actions.classList.add('phone-nav-inline-actions');
        if (!conversation.assistantCharacterId) {
            const proactive = createButton('', 'phone-nav-icon-button yuzi-qq-icon-button yuzi-qq-chat-proactive-button', {
                'aria-label': t('触发主动消息'), title: t('触发主动消息'),
                'data-qq-proactive': conversation.conversationId,
            });
            proactive.append(createQQFigmaIconElement('hand'));
            actions.append(proactive);
        }
        const detail = createButton('', 'phone-nav-icon-button yuzi-qq-icon-button yuzi-qq-chat-overflow-button', {
            'aria-label': t('会话详情'), title: t('会话详情'), 'data-qq-conversation-detail': conversation.conversationId,
        });
        detail.append(createIcon('bars'));
        actions.append(detail);
        header.append(leading, center, actions);
        return header;
    };

    const makeNav = () => {
        const currentTab = getTab();
        const navigation = createElement('nav', 'yuzi-qq-nav yuzi-qq-root-tabbar');
        navigation.setAttribute('data-phone-bottom-bar', '');
        navigation.setAttribute('aria-label', t('QQ 主导航'));
        tabs.forEach(([id, sourceLabel]) => {
            const label = t(sourceLabel);
            const item = createButton(label, `yuzi-qq-nav-item yuzi-qq-root-tab${currentTab === id ? ' is-active' : ''}`, {
                'data-qq-tab': id,
            });
            const icon = createQQFigmaIconElement(tabMeta[id]?.icon || 'message', document, 'yuzi-qq-nav-icon');
            const labelNode = createElement('span', 'yuzi-qq-nav-label', label);
            item.replaceChildren(icon, labelNode);
            navigation.append(item);
        });
        return navigation;
    };

    return Object.freeze({
        makeHeader,
        makeSecondaryPage,
        makeProfileTop,
        makeRootIdentityHeader,
        makeChatHeader,
        makeNav,
    });
}
