import { pickQQVoice } from '../voice/picker.js';
import { normalizeQQContactVoice } from '../voice/contact-voice.js';
import { t } from '../../i18n/index.js';
import { bindSettingsGroupedControls } from '../../settings-app/ui/settings-controls.js';
import { asArray, asObject } from '../../utils/value-coercion.js';
import { asText, createElement, createButton } from './qq-elements.js';
import {
    normalizeName, chatTitle, groupRoleLabel, chatStatusText, groupMemberManagementActions,
    groupLifecycleAction, shouldRenameGroup, contactFormalName,
} from './conversation-model.js';
import { settingKeywords } from './settings-model.js';
import {
    qqSettingsSwitch, qqSettingsNumber, qqSettingsInlineText, qqSettingsSegment,
    bindQQSettingsNumberEditors,
} from './settings-controls.js';

export const currentProfileName = (context) => asText(context?.user?.name) || t("我");

export function createProfilePages({
    facade, shell, report, isActive, leaseSessionFor, layerRuntime, getConversation, getCurrentContext,
    avatar, groupAvatar, identityAvatar, createIcon, makeSecondaryPage, makeProfileTop, assistantSettings,
}) {

    const profileSummaryRow = (person) => {
        const text = [asText(person.gender), asText(person.birthday)].filter(Boolean).join(' | ');
        if (!text) return null;
        const row = createElement('div', 'yuzi-qq-profile-row yuzi-qq-profile-detail-row yuzi-qq-profile-summary-row yuzi-qq-current-profile-summary-row');
        const summary = createElement('p', 'yuzi-qq-profile-summary', text);
        row.append(summary, createIcon('chevron-right', 'yuzi-qq-profile-summary-arrow'));
        return row;
    };

    const profileSignatureRow = (value) => {
        const text = asText(value);
        if (!text) return null;
        const row = createElement('div', 'yuzi-qq-profile-row yuzi-qq-profile-detail-row yuzi-qq-profile-signature-row yuzi-qq-current-profile-signature-row');
        const signature = createElement('p', 'yuzi-qq-profile-signature', text);
        row.append(signature, createIcon('pencil', 'yuzi-qq-profile-signature-pencil'));
        return row;
    };

    const renderProfileSurface = async ({ token, person, statusText = '', backgroundAssetId = '', actions, className = '' }) => {
        const main = createElement('main', `yuzi-qq-view yuzi-qq-profile-view yuzi-qq-profile-page${className ? ` ${className}` : ''}`);
        const backgroundLayer = makeProfileTop();
        backgroundLayer.classList.add('yuzi-qq-profile-background-layer');
        main.append(backgroundLayer);
        if (backgroundAssetId) {
            const mediaSession = leaseSessionFor(token)?.background;
            const applyBackground = (media) => {
                if (!media?.url || !isActive(token)) return;
                backgroundLayer.classList.add('has-profile-background');
                backgroundLayer.style.backgroundImage = `url("${media.url}")`;
            };
            const cached = mediaSession?.peek(backgroundAssetId);
            if (cached) applyBackground(cached);
            else {
                void mediaSession?.load(backgroundAssetId).then(applyBackground).catch(() => {
                    // The default profile surface remains available when its background cannot render.
                });
            }
        }
        if (!isActive(token)) return main;
        const sheet = createElement('section', 'yuzi-qq-profile-sheet yuzi-qq-profile-content-sheet');
        const hero = createElement('div', 'yuzi-qq-profile-row yuzi-qq-profile-hero');
        const portrait = avatar(person, 'yuzi-qq-avatar yuzi-qq-avatar-large yuzi-qq-profile-portrait');
        const copy = createElement('div', 'yuzi-qq-profile-copy yuzi-qq-profile-hero-copy');
        const name = createElement('h2', 'yuzi-qq-profile-name yuzi-qq-profile-hero-name', asText(person.formalName) || t("未命名"));
        const status = createElement('p', 'yuzi-qq-profile-status yuzi-qq-profile-hero-status', statusText);
        copy.append(name);
        if (statusText) copy.append(status);
        hero.append(portrait, copy);
        const details = createElement('div', 'yuzi-qq-profile-details');
        const detailRows = [
            profileSummaryRow(person),
            profileSignatureRow(person.signature),
        ].filter(Boolean);
        details.append(...detailRows);
        sheet.append(hero);
        if (detailRows.length) sheet.append(details);
        main.append(sheet, actions);
        return main;
    };

    const renderProfile = async (token, page) => {
        const conversation = await getConversation(page.conversationId);
        if (!conversation || !isActive(token)) {
            const main = createElement('main', 'yuzi-qq-view yuzi-qq-profile-view yuzi-qq-profile-page');
            main.append(makeProfileTop());
            return main;
        }
        const actions = createElement('div', 'yuzi-qq-profile-actions yuzi-qq-profile-action-bar yuzi-qq-profile-footer-actions');
        actions.setAttribute('data-phone-bottom-bar', '');
        if (conversation.status === 'readonly') {
            actions.append(createButton(t("添加好友"), 'yuzi-qq-primary-button yuzi-qq-profile-action yuzi-qq-profile-restore-action', {
                'data-qq-restore-friend': conversation.conversationId,
            }));
        } else if (conversation.status === 'active' || conversation.status === 'contact') {
            actions.append(createButton(t("删除好友"), 'yuzi-qq-danger-button yuzi-qq-profile-action yuzi-qq-profile-remove-action', {
                'data-qq-remove-friend': conversation.conversationId,
            }));
        }
        actions.append(createButton(t("编辑资料"), 'yuzi-qq-secondary-button yuzi-qq-profile-action', {
            'data-qq-edit-profile': conversation.conversationId,
        }));
        actions.append(createButton(conversation.status === 'readonly' ? t("查看消息") : t("发消息"), 'yuzi-qq-secondary-button yuzi-qq-profile-action', {
            'data-qq-profile-message': conversation.conversationId,
        }));
        return renderProfileSurface({
            token,
            person: { ...conversation, formalName: contactFormalName(conversation) },
            statusText: conversation.status === 'readonly' ? t("已不是好友") : '',
            backgroundAssetId: asText(conversation.profileBackgroundAssetId),
            actions,
        });
    };

    const renderGroupMemberProfile = async (token, page) => {
        const conversation = await getConversation(page.conversationId);
        const person = asArray(conversation?.group?.members)
            .find((member) => member?.personId === page.personId);
        if (!conversation || conversation.kind !== 'group' || !person || !isActive(token)) {
            return makeSecondaryPage(t("群成员资料")).main;
        }
        const actions = createElement('div', 'yuzi-qq-profile-actions yuzi-qq-profile-action-bar yuzi-qq-profile-footer-actions');
        actions.setAttribute('data-phone-bottom-bar', '');
        // 编辑页同时承担群成员音色绑定，所以不再只对有管理动作的成员开放。
        actions.append(createButton(t("编辑资料"), 'yuzi-qq-primary-button yuzi-qq-profile-action', {
            'data-qq-group-member-edit': person.personId,
            'data-qq-group-conversation': conversation.conversationId,
        }));
        const role = groupRoleLabel(conversation.group, person.personId);
        return renderProfileSurface({
            token,
            person,
            statusText: role,
            backgroundAssetId: asText(person.profileBackgroundAssetId),
            actions,
            className: 'yuzi-qq-group-member-profile-view',
        });
    };

    const renderGroupMemberEditor = async (token, page) => {
        const conversation = await getConversation(page.conversationId);
        const person = asArray(conversation?.group?.members)
            .find((member) => member?.personId === page.personId);
        const { main, content } = makeSecondaryPage(t("编辑资料"), {
            className: 'phone-ios-grouped-page yuzi-qq-profile-editor-view yuzi-qq-group-member-editor-view',
        });
        if (!conversation || conversation.kind !== 'group' || !person || !isActive(token)) return main;
        const actions = groupMemberManagementActions(conversation.group, person.personId);
        const groups = createElement('div', 'yuzi-qq-profile-editor-list');
        const identity = createElement('div', 'yuzi-qq-group-member-editor-identity');
        identity.append(avatar(person, 'yuzi-qq-avatar yuzi-qq-avatar-large'));
        const copy = createElement('div', 'yuzi-qq-group-member-editor-copy');
        const name = createElement('strong', 'yuzi-qq-group-member-editor-name', asText(person.formalName) || t("未命名"));
        const role = createElement('span', 'yuzi-qq-group-member-editor-role');
        role.textContent = groupRoleLabel(conversation.group, person.personId) || t("普通成员");
        copy.append(name, role);
        identity.append(copy);
        const identityCard = appendProfileEditorGroup(groups, '', [identity]);
        identityCard.classList.add('yuzi-qq-group-member-editor-card');
        if (asText(person.personId) && person.personId !== '__self__') {
            let voiceId = asText(person.voiceId);
            const voice = person.voice || null;
            if (!voiceId && !voice && typeof facade.query.voiceBindings === 'function') {
                const bindings = await facade.query.voiceBindings().catch(() => null);
                if (!isActive(token)) return main;
                const matched = asArray(bindings?.bindings).find((item) => item?.personId === person.personId);
                if (matched) voiceId = asText(matched.effectiveVoiceId || matched.voiceId);
            }
            const voiceRow = profileVoiceRow({
                value: voiceId,
                voice,
                owner: 'person',
                personId: person.personId,
                token,
            });
            voiceRow.dataset.qqGroupMemberVoice = person.personId;
            appendProfileEditorGroup(groups, t("音色"), [voiceRow]).classList.add('yuzi-qq-group-member-editor-voice');
        }
        const labels = {
            'appoint-admin': t("任命管理员"),
            'revoke-admin': t("取消管理员"),
            mute: t("禁言"),
            unmute: t("解除禁言"),
            kick: t("移出群聊"),
            'transfer-owner': t("转让群主"),
        };
        if (actions.length > 0) {
            const buttons = actions.map((action) => createButton(labels[action] || action, [
                'phone-ios-row is-action yuzi-qq-group-member-editor-action',
                action === 'kick' || action === 'transfer-owner' ? 'is-danger' : '',
            ].filter(Boolean).join(' '), {
                'data-qq-group-member-action': action,
                'data-qq-group-conversation': conversation.conversationId,
                'data-qq-group-person': person.personId,
            }));
            appendProfileEditorGroup(groups, '', buttons).classList.add('yuzi-qq-group-member-editor-actions');
        }
        content.append(groups);
        return main;
    };

    const renderCurrentProfile = async (token) => {
        const [profileResult, context] = await Promise.all([
            facade.query.currentProfile(),
            getCurrentContext(),
        ]);
        if (!isActive(token)) return createElement('main', 'yuzi-qq-view yuzi-qq-profile-view yuzi-qq-profile-page yuzi-qq-current-profile-view');
        if (!profileResult?.ok) {
            const main = createElement('main', 'yuzi-qq-view yuzi-qq-profile-view yuzi-qq-profile-page yuzi-qq-current-profile-view');
            main.append(makeProfileTop());
            main.append(createElement('p', 'yuzi-qq-settings-status', profileResult?.error?.message || t("读取资料失败")));
            return main;
        }
        const profile = asObject(profileResult.profile);
        const displayName = currentProfileName(context);
        const actions = createElement('div', 'yuzi-qq-profile-actions yuzi-qq-profile-action-bar yuzi-qq-current-profile-actions');
        actions.setAttribute('data-phone-bottom-bar', '');
        actions.append(createButton(t("编辑资料"), 'yuzi-qq-primary-button yuzi-qq-profile-action yuzi-qq-current-profile-edit-action', {
            'data-qq-current-profile-edit': '1',
        }));
        return renderProfileSurface({
            token,
            person: {
                formalName: displayName,
                avatarAssetId: profile.avatarAssetId,
                avatarFrameAssetId: profile.avatarFrameAssetId,
                bubbleAssetId: profile.bubbleAssetId,
                messageTextColor: profile.messageTextColor,
                avatarUrl: context.user?.avatar,
                signature: profile.signature,
                gender: profile.gender,
                birthday: profile.birthday,
                voiceId: profile.voiceId,
            },
            backgroundAssetId: asText(profile.profileBackgroundAssetId),
            actions,
            className: 'yuzi-qq-current-profile-view',
        });
    };

    const PROFILE_FIELD_META = Object.freeze({
        formalName: Object.freeze({ label: t("名字"), maxLength: 120 }),
        signature: Object.freeze({ label: t("签名"), maxLength: 1000 }),
        gender: Object.freeze({ label: t("性别"), maxLength: 120 }),
        birthday: Object.freeze({ label: t("生日"), maxLength: 120 }),
        voiceId: Object.freeze({ label: t("音色 ID"), maxLength: 256 }),
    });

    const PROFILE_ASSET_META = Object.freeze({
        avatarAssetId: { label: t("头像"), library: 'avatar' },
        avatarFrameAssetId: { label: t("头像框"), library: 'avatar-frame' },
        bubbleAssetId: { label: t("气泡"), library: 'bubble' },
        profileBackgroundAssetId: { label: t("资料背景"), library: 'profile-background' },
        backgroundAssetId: { label: t("聊天背景"), library: 'chat-background' },
    });

    const profileEditRow = ({ field, value, owner, conversationId = '', characterId = '', label, readonly = false }) => {
        const meta = PROFILE_FIELD_META[field];
        const row = createElement('label', `phone-ios-row yuzi-qq-profile-edit-row yuzi-qq-profile-editor-row${readonly ? ' is-readonly' : ''}`);
        const labelNode = createElement('span', 'phone-ios-row-label yuzi-qq-field-label', label || meta.label);
        if (readonly) {
            const control = createElement('span', 'phone-ios-row-value yuzi-qq-profile-edit-value yuzi-qq-profile-editor-row-value');
            control.textContent = asText(value);
            row.append(labelNode, control);
            return row;
        }
        const input = createElement('input', 'phone-ios-inline-input yuzi-qq-profile-editor-input');
        input.type = 'text';
        input.name = field;
        input.value = asText(value);
        input.maxLength = meta.maxLength;
        input.autocomplete = 'off';
        input.dataset.qqProfileFieldInput = field;
        input.dataset.qqProfileFieldOwner = owner;
        if (conversationId) input.dataset.qqProfileFieldConversation = conversationId;
        if (characterId) input.dataset.qqProfileFieldCharacter = characterId;
        row.append(labelNode, input);
        return row;
    };

    const profileAssetRow = ({ field, value, owner, conversationId = '', characterId = '', avatarUrl = '', token }) => {
        const { label, library } = PROFILE_ASSET_META[field];
        const row = createButton('', 'phone-ios-row is-tappable yuzi-qq-profile-asset-row yuzi-qq-profile-editor-row', {
            'data-qq-profile-asset-menu': field,
            'data-qq-profile-field-owner': owner,
            'data-qq-profile-field-conversation': conversationId,
            'data-qq-profile-field-character': characterId,
            'data-qq-profile-asset-id': asText(value),
            'aria-label': label,
        });
        const labelNode = createElement('span', 'phone-ios-row-label yuzi-qq-field-label', label);
        const control = createElement('span', 'phone-ios-row-value yuzi-qq-profile-editor-row-value');
        const decoration = library === 'avatar-frame' || library === 'bubble';
        const background = library === 'profile-background' || library === 'chat-background';
        if (value || !decoration) {
            const thumb = createElement('span', `phone-ios-thumb yuzi-qq-profile-asset-thumb${library === 'avatar' ? ' is-round' : background ? ' is-tall' : ''}`);
            thumb.setAttribute('aria-hidden', 'true');
            thumb.textContent = t("无");
            control.append(thumb);
            const apply = (media) => {
                if (!media?.url || !isActive(token)) return;
                const image = createElement('img');
                image.alt = '';
                image.src = media.url;
                thumb.replaceChildren(image);
            };
            if (value) {
                const session = leaseSessionFor(token)?.[background ? 'background' : library === 'bubble' ? 'bubbles' : 'avatars'];
                const cached = session?.peek(value);
                if (cached) apply(cached);
                else void session?.load(value).then(apply).catch(() => {});
            } else if (library === 'avatar' && avatarUrl) apply({ url: avatarUrl });
        }
        if (decoration && !value) control.append(document.createTextNode(t("未设置")));
        control.append(createIcon('chevron-right', 'phone-ios-row-chevron'));
        row.append(labelNode, control);
        return row;
    };

    const profileVoiceRow = ({ value = '', voice = null, owner, conversationId = '', characterId = '', personId = '', token }) => {
        voice = normalizeQQContactVoice(voice);
        const row = createButton('', 'phone-ios-row is-tappable yuzi-qq-profile-editor-row yuzi-qq-profile-voice-row');
        const label = createElement('span', 'phone-ios-row-label', t("角色音色"));
        const selected = createElement('span', 'phone-ios-row-value', voice?.name || t("未配置"));
        const describe = async () => {
            if (voice) {
                if (isActive(token)) selected.textContent = voice.name;
                return;
            }
            const library = await facade.query.voiceLibrary?.();
            if (isActive(token)) selected.textContent = library?.entries?.find(entry => entry.voiceId === value)?.name || t("未配置");
        };
        void describe().catch(report);
        row.append(label, selected, createIcon('chevron-right', 'phone-ios-row-chevron'));
        row.addEventListener('click', () => {
            void pickQQVoice({
                facade, value, voice, runtime: layerRuntime, isCurrent: () => isActive(token),
                onSelect: async (voiceId) => {
                    if (!isActive(token)) return;
                    row.disabled = true;
                    try {
                        const result = owner === 'assistant'
                            ? await facade.intent.saveAssistantCharacter({ characterId, patch: { voiceId } })
                            : owner === 'current'
                                ? await facade.intent.updateCurrentProfile({ profile: { voiceId } })
                                : owner === 'person'
                                    ? await facade.intent.updatePersonVoice({ personId, voiceId })
                                    : await facade.intent.updatePrivateProfile({ conversationId, profile: { voiceId } });
                        if (!result?.ok) throw new Error(t("保存失败"));
                        value = voiceId;
                        voice = null;
                        await describe();
                    } catch (error) {
                        shell.showToast?.(t("保存失败"), true);
                        report(error);
                    } finally {
                        row.disabled = false;
                    }
                },
            }).catch(report);
        });
        return row;
    };

    const profileMessageTextColorRow = ({ value, owner, conversationId = '', characterId = '' }) => {
        const row = createElement('div', 'phone-ios-row yuzi-qq-profile-editor-row');
        const labelNode = createElement('span', 'phone-ios-row-label yuzi-qq-field-label', t("消息字色"));
        const select = createElement('select', 'yuzi-qq-profile-message-text-color');
        select.id = `qq-profile-message-color-${owner}`;
        select.name = 'messageTextColor';
        select.hidden = true;
        select.dataset.qqProfileMessageTextColor = '1';
        select.dataset.qqProfileFieldOwner = owner;
        select.dataset.qqProfileSavedValue = value;
        if (conversationId) select.dataset.qqProfileFieldConversation = conversationId;
        if (characterId) select.dataset.qqProfileFieldCharacter = characterId;
        const segment = createElement('div', 'phone-ios-seg');
        segment.dataset.settingsSeg = select.id;
        segment.setAttribute('role', 'group');
        segment.setAttribute('aria-label', t("消息字色"));
        [['white', t("白字")], ['black', t("黑字")]].forEach(([optionValue, optionLabel]) => {
            const option = createElement('option');
            option.value = optionValue;
            option.textContent = optionLabel;
            option.selected = optionValue === value;
            select.append(option);
            segment.append(createButton(optionLabel, 'phone-ios-seg-item', {
                'data-value': optionValue,
                'aria-pressed': String(optionValue === value),
            }));
        });
        row.append(labelNode, select, segment);
        return row;
    };

    const appendProfileEditorGroup = (container, title, rows) => {
        if (title) {
            container.append(createElement('h2', 'phone-ios-group-header yuzi-qq-profile-editor-group-header', title));
        }
        const group = createElement('section', 'phone-ios-group yuzi-qq-profile-editor-group');
        if (title) group.setAttribute('aria-label', title);
        group.append(...rows);
        container.append(group);
        return group;
    };

    const renderProfileEditorSurface = ({ token, profile, displayName, conversationId = '', current = false }) => {
        const { main, content } = makeSecondaryPage(t("编辑资料"), {
            className: `phone-ios-grouped-page yuzi-qq-profile-view yuzi-qq-profile-page yuzi-qq-profile-editor-view yuzi-qq-profile-edit-view${current ? ' yuzi-qq-current-profile-editor-view' : ''}`,
            headerClassName: `yuzi-qq-profile-editor-header${current ? ' yuzi-qq-current-profile-editor-header' : ''}`,
            titleClassName: 'yuzi-qq-profile-editor-title',
        });
        if (!isActive(token)) return main;
        const owner = current ? 'current' : 'private';
        const groups = createElement('div', 'yuzi-qq-profile-editor-groups yuzi-qq-profile-editor-list');
        const addGroup = (title, rows) => appendProfileEditorGroup(groups, title, rows);
        const assetRow = (field) => profileAssetRow({ field, value: asText(profile[field]), owner, conversationId, token });
        addGroup(t("形象"), [
            assetRow('avatarAssetId'),
            assetRow('avatarFrameAssetId'),
            assetRow('bubbleAssetId'),
            profileMessageTextColorRow({
                value: asText(profile.messageTextColor) || (current ? 'white' : 'black'),
                owner,
                conversationId,
            }),
            profileVoiceRow({ value: profile.voiceId, voice: profile.voice, owner, conversationId, token }),
        ]);
        addGroup(t("资料"), [
            profileEditRow({ field: 'formalName', value: displayName, owner, conversationId, readonly: current }),
            profileEditRow({ field: 'signature', value: profile.signature, owner, conversationId }),
            profileEditRow({ field: 'gender', value: profile.gender, owner, conversationId }),
            profileEditRow({ field: 'birthday', value: profile.birthday, owner, conversationId }),
        ]);
        addGroup(t("背景"), [assetRow('profileBackgroundAssetId')]);
        const status = createElement('p', 'yuzi-qq-form-error yuzi-qq-profile-editor-status');
        status.dataset.qqProfileEditorStatus = owner;
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        content.append(groups, status);
        bindSettingsGroupedControls(groups, null, () => isActive(token));
        return main;
    };

    const renderProfileEditor = async (token, page) => {
        const conversation = await getConversation(page.conversationId);
        if (!conversation || !isActive(token)) return makeSecondaryPage(t("编辑资料")).main;
        return renderProfileEditorSurface({
            token,
            profile: conversation,
            displayName: contactFormalName(conversation),
            conversationId: conversation.conversationId,
        });
    };

    const renderCurrentProfileEditor = async (token) => {
        const [profileResult, context] = await Promise.all([
            facade.query.currentProfile(),
            getCurrentContext(),
        ]);
        if (!isActive(token) || !profileResult?.ok) return makeSecondaryPage(t("编辑资料")).main;
        const profile = asObject(profileResult.profile);
        return renderProfileEditorSurface({
            token,
            profile,
            displayName: currentProfileName(context),
            current: true,
        });
    };

    const saveProfilePatch = ({ owner, conversationId = '', characterId = '' }, profile) => {
        if (owner === 'assistant') return facade.intent.saveAssistantCharacter({ characterId, patch: profile });
        if (owner === 'group') return facade.intent.updateGroupProfile({ conversationId, profile });
        if (owner === 'current') return facade.intent.updateCurrentProfile({ profile });
        return facade.intent.updatePrivateProfile({ conversationId, profile });
    };
    const profileChangeReason = (owner) => ({
        assistant: 'assistant-character-changed', group: 'group-profile-changed',
        current: 'current-profile-changed',
    })[owner] || 'private-profile-changed';

    const persistProfileEditorField = async (input) => {
        const field = input.dataset.qqProfileFieldInput;
        if (!PROFILE_FIELD_META[field]) return;
        const owner = input.dataset.qqProfileFieldOwner;
        const value = field === 'formalName' ? normalizeName(input.value) : asText(input.value);
        const result = await saveProfilePatch({
            owner,
            conversationId: input.dataset.qqProfileFieldConversation,
            characterId: input.dataset.qqProfileFieldCharacter,
        }, { [field]: value });
        const status = input.closest('.yuzi-qq-profile-editor-view')?.querySelector('[data-qq-profile-editor-status]');
        if (!result?.ok) {
            if (status) status.textContent = result?.error?.message || t("保存失败");
            return;
        }
        input.value = value;
        if (status) status.textContent = '';
    };

    const persistProfileMessageTextColor = async (input) => {
        const owner = input.dataset.qqProfileFieldOwner;
        const value = input.value === 'white' ? 'white' : 'black';
        const previous = input.dataset.qqProfileSavedValue;
        const buttons = [...input.parentElement.querySelectorAll('.phone-ios-seg-item')];
        const status = input.closest('.yuzi-qq-profile-editor-view')?.querySelector('[data-qq-profile-editor-status]');
        buttons.forEach((button) => { button.disabled = true; });
        try {
            const result = await saveProfilePatch({
                owner,
                conversationId: input.dataset.qqProfileFieldConversation,
                characterId: input.dataset.qqProfileFieldCharacter,
            }, { messageTextColor: value });
            if (!result?.ok) throw new Error(result?.error?.message || t("保存失败"));
            input.dataset.qqProfileSavedValue = value;
            if (status) status.textContent = '';
        } catch (error) {
            input.value = previous;
            if (status) status.textContent = error.message || t("保存失败");
        } finally {
            buttons.forEach((button) => {
                button.disabled = false;
                button.setAttribute('aria-pressed', String(button.dataset.value === input.value));
            });
        }
    };

    const renderConversationSettings = async (token, page) => {
        const [conversation, globalSettingsResult] = await Promise.all([
            getConversation(page.conversationId),
            facade.query.globalSettings(),
        ]);
        if (conversation?.assistantCharacterId) return assistantSettings(conversation, token);
        const isGroup = conversation?.kind === 'group';
        const { main, content } = makeSecondaryPage(isGroup ? t("群聊设置") : t("聊天设置"), {
            className: 'phone-ios-grouped-page yuzi-qq-profile-editor-view yuzi-qq-conversation-settings-view',
            headerClassName: 'yuzi-qq-conversation-settings-header',
            titleClassName: 'yuzi-qq-conversation-settings-title',
        });
        if (!conversation || !isActive(token)) return main;
        content.classList.add('yuzi-qq-profile-editor-list');
        const globalWorldbook = asObject(globalSettingsResult?.settings?.worldbook);
        const injection = asObject(conversation.injection);
        const form = createElement('form', 'yuzi-qq-form yuzi-qq-conversation-settings-form yuzi-qq-profile-editor-list');
        form.dataset.qqConversationSettingsForm = conversation.conversationId;
        const setDisabled = (row, disabled) => {
            row.classList.toggle('is-disabled', disabled);
            row.setAttribute('aria-disabled', String(disabled));
            row.querySelectorAll('input, select, button').forEach((control) => { control.disabled = disabled; });
        };
        if (isGroup) {
            const group = asObject(conversation.group);
            const [profileResult, context] = await Promise.all([
                facade.query.currentProfile(),
                getCurrentContext(),
            ]);
            if (!isActive(token)) return main;
            const membersCard = createElement('section', 'phone-ios-group yuzi-qq-profile-editor-group yuzi-qq-group-details');
            membersCard.setAttribute('aria-label', t("群资料"));
            const identity = createElement('div', 'yuzi-qq-group-details-identity');
            identity.append(groupAvatar(conversation, 'yuzi-qq-avatar yuzi-qq-avatar-large yuzi-qq-group-details-avatar'));
            const identityCopy = createElement('div', 'yuzi-qq-group-details-copy');
            const groupName = createElement('strong', 'yuzi-qq-group-details-name', chatTitle(conversation));
            const groupStatus = createElement('span', 'yuzi-qq-group-details-status', chatStatusText(conversation));
            identityCopy.append(groupName, groupStatus);
            identity.append(identityCopy);
            const members = createElement('div', 'phone-ios-icon-grid yuzi-qq-group-members');
            members.setAttribute('data-qq-group-members', conversation.conversationId);
            if (group.selfExited !== true) {
                const self = {
                    formalName: currentProfileName(context),
                    avatarAssetId: profileResult?.profile?.avatarAssetId,
                    avatarUrl: context?.user?.avatar,
                };
                const item = createElement('div', 'phone-ios-icon-cell yuzi-qq-group-member-tile is-self');
                item.append(identityAvatar(context, self, t("当前用户资料"), token));
                const name = createElement('span', 'phone-ios-icon-cell-label yuzi-qq-group-member-name', self.formalName);
                const role = createElement('small', `phone-ios-badge yuzi-qq-group-member-role${group.selfRole === 'owner' ? ' is-owner' : ''}`);
                role.textContent = group.selfRole === 'owner' ? t("群主") : group.selfRole === 'admin' ? t("管理员") : '';
                item.append(name);
                if (role.textContent) item.append(role);
                members.append(item);
            }
            asArray(group.members).forEach((person) => {
                const item = createButton('', 'phone-ios-icon-cell yuzi-qq-group-member-tile', {
                    'data-qq-group-member-profile': person.personId,
                    'data-qq-group-conversation': conversation.conversationId,
                });
                item.append(avatar(person, 'yuzi-qq-avatar yuzi-qq-group-member-avatar'));
                const name = createElement('span', 'phone-ios-icon-cell-label yuzi-qq-group-member-name');
                name.textContent = asText(person.formalName) || t("未命名");
                const role = createElement('small', `phone-ios-badge yuzi-qq-group-member-role${group.ownerId === person.personId ? ' is-owner' : ''}`);
                role.textContent = groupRoleLabel(group, person.personId);
                item.append(name);
                if (role.textContent) item.append(role);
                members.append(item);
            });
            if (
                group.status === 'active'
                && group.selfExited !== true
                && (group.selfRole === 'owner' || group.selfRole === 'admin')
            ) {
                const add = createButton('', 'phone-ios-icon-cell yuzi-qq-group-member-tile yuzi-qq-group-member-add', {
                    'data-qq-add-group-member': conversation.conversationId,
                });
                const art = createElement('span', 'phone-ios-icon-cell-art');
                art.append(createIcon('plus'));
                add.append(art);
                add.append(createElement('span', 'phone-ios-icon-cell-label yuzi-qq-group-member-name', t("添加成员")));
                members.append(add);
            }
            membersCard.append(identity, members);
            content.append(membersCard);
        }
        const identityField = qqSettingsInlineText(
            isGroup ? t("群名称") : t("备注"),
            isGroup ? 'groupName' : 'remark',
            isGroup ? conversation.group?.name : conversation.remark || '',
        );
        if (
            isGroup
            && (
                conversation.group?.status !== 'active'
                || conversation.group?.selfExited === true
                || !['owner', 'admin'].includes(conversation.group?.selfRole)
            )
        ) {
            setDisabled(identityField, true);
        }
        const backgroundRow = profileAssetRow({
            field: 'backgroundAssetId', value: asText(conversation.backgroundAssetId),
            owner: isGroup ? 'group' : 'private', conversationId: conversation.conversationId, token,
        });
        appendProfileEditorGroup(form, t("资料"), [identityField, backgroundRow]);
        const injectionEnabled = qqSettingsSwitch(t("启用会话世界书注入"), 'enabled', injection.enabled);
        const enabledInput = injectionEnabled.querySelector('input');
        setDisabled(injectionEnabled, globalWorldbook.enabled !== true);

        const useConversationLight = qqSettingsSwitch(t("使用本会话设置（灯色）"), 'useConversationLight', injection.useConversationLight === true);
        const light = qqSettingsSegment(t("灯色"), 'light', injection.light === 'green' ? 'green' : 'blue', [
            ['blue', t("蓝灯")],
            ['green', t("绿灯")],
        ], { inline: true });
        const useConversationDepth = qqSettingsSwitch(t("使用本会话设置（深度）"), 'useConversationDepth', injection.useConversationDepth === true);
        const depth = qqSettingsNumber(t("深度"), 'depth', injection.depth);
        const keywords = qqSettingsInlineText(t("关键词"), 'keywords', asArray(injection.keywords).join('\u3001'));
        keywords.setAttribute('data-qq-conversation-worldbook-keywords', '1');
        const status = createElement('p', 'yuzi-qq-settings-status');
        status.dataset.qqConversationSettingsStatus = conversation.conversationId;
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        const syncInjectionFields = () => {
            const localLight = useConversationLight.querySelector('input')?.checked === true;
            const localDepth = useConversationDepth.querySelector('input')?.checked === true;
            const currentLight = asText(light.querySelector('select')?.value);
            setDisabled(light, !localLight);
            setDisabled(depth, !localDepth);
            depth.querySelector('input').dispatchEvent(new Event('input', { bubbles: true }));
            const keywordsVisible = localLight && currentLight === 'green';
            keywords.hidden = !keywordsVisible;
            keywords.querySelector('input').disabled = !keywordsVisible;
        };
        const persist = async () => {
            const nextDepth = Number(depth.querySelector('input')?.value);
            if (!Number.isInteger(nextDepth) || nextDepth < 0) {
                status.textContent = t("深度必须是 0 或更大的整数");
                return;
            }
            let profileResult = { ok: true };
            if (isGroup) {
                const nameInput = identityField.querySelector('input');
                const nextName = asText(nameInput?.value);
                if (!nameInput?.disabled && !nextName) {
                    status.textContent = t("群名称不能为空");
                    return;
                }
                if (shouldRenameGroup(conversation.group, nextName)) {
                    profileResult = await facade.intent.manageGroup({
                        groupId: conversation.group.groupId,
                        action: 'rename',
                        value: nextName,
                    });
                }
            } else {
                profileResult = await facade.intent.updatePrivateProfile({
                    conversationId: conversation.conversationId,
                    profile: { remark: asText(identityField.querySelector('input')?.value) },
                });
            }
            if (!profileResult?.ok) {
                status.textContent = profileResult?.error?.message || t("保存失败");
                return;
            }
            const injectionResult = await facade.intent.setConversationInjection({
                conversationId: conversation.conversationId,
                injection: {
                    enabled: enabledInput.checked === true,
                    useConversationLight: useConversationLight.querySelector('input')?.checked === true,
                    useConversationDepth: useConversationDepth.querySelector('input')?.checked === true,
                    light: asText(light.querySelector('select')?.value) || 'blue',
                    depth: nextDepth,
                    keywords: settingKeywords(keywords.querySelector('input')?.value),
                },
            });
            status.textContent = injectionResult?.ok ? '' : (injectionResult?.error?.message || t("保存失败"));
        };
        [useConversationLight, useConversationDepth, light].forEach((field) => {
            field.querySelector('input, select')?.addEventListener('change', syncInjectionFields);
        });
        form.addEventListener('change', () => { void persist().catch(report); });
        syncInjectionFields();
        appendProfileEditorGroup(form, t("世界书"), [
            injectionEnabled, useConversationLight, light, useConversationDepth, depth, keywords,
        ]).classList.add('yuzi-qq-settings-group');
        const worldbookNote = createElement('p', 'phone-ios-group-footer', t("全局世界书注入未开启，在 QQ 设置 › 世界书注入中开启。"));
        worldbookNote.hidden = globalWorldbook.enabled === true;
        form.append(worldbookNote, status);
        if (!isGroup) {
            form.append(createElement('p', 'phone-ios-group-footer', t("删除会话：在消息列表中左滑该会话。")));
        }
        content.append(form);
        bindSettingsGroupedControls(form, null, () => isActive(token));
        bindQQSettingsNumberEditors(form);
        const lifecycleAction = isGroup ? groupLifecycleAction(conversation.group) : '';
        if (lifecycleAction) {
            const lifecycle = createButton(
                lifecycleAction === 'dissolve' ? t("解散群聊") : t("退出群聊"),
                'phone-ios-row is-action is-danger yuzi-qq-group-lifecycle',
                {
                    'data-qq-group-lifecycle': lifecycleAction,
                    'data-qq-group-conversation': conversation.conversationId,
                },
            );
            appendProfileEditorGroup(content, '', [lifecycle]).classList.add('yuzi-qq-group-lifecycle-group');
        }
        return main;
    };

    return {
        renderProfile, renderCurrentProfile, renderGroupMemberProfile, renderGroupMemberEditor,
        renderProfileEditor, renderCurrentProfileEditor, renderConversationSettings,
        PROFILE_ASSET_META, saveProfilePatch, profileChangeReason, persistProfileEditorField,
        persistProfileMessageTextColor,
        editor: {
            fieldRow: profileEditRow, assetRow: profileAssetRow, messageColorRow: profileMessageTextColorRow,
            voiceRow: profileVoiceRow, addGroup: appendProfileEditorGroup,
            bindControls: (root, token) => bindSettingsGroupedControls(root, null, () => isActive(token)),
        },
    };
}
