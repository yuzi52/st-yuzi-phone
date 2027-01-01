import { t } from '../../i18n/index.js';
import { asArray } from '../../utils/value-coercion.js';
import { shouldSubmitComposerKey } from './composer.js';
import { QQ_PLATFORM_ID } from '../platforms.js';
import { GROUP_MUTE_DURATIONS } from './platform-chat-core.js';
import { createFriendEntry } from './friend-entry.js';
import { showToast } from '../../settings-app/ui/toast.js';
import { canCreateUserGroup, contactFormalName, groupFriendCandidates } from './conversation-model.js';
import { asText, createButton, createCancelButton, createElement } from './qq-elements.js';

export function createContactActions({
    scopeId,
    facade, report, getRoot, getRenderEpoch, isActive, getConversation, createDialogAvatars, createIcon,
    overlays, go, showRoot, onGroupChange, render,
}) {
    const { clearOverlay, showDialog, showAnchoredMenu, showOptions } = overlays;
    const listPrivateContacts = () => facade.query.conversations({ platform: QQ_PLATFORM_ID, kind: 'private' });

    const openAddContactForm = () => {
        const toast = message => { if (getRoot()) showToast(getRoot(), message); };
        const entry = createFriendEntry({
            facade, scopeId, platform: QQ_PLATFORM_ID, getRoot, dismiss: clearOverlay, showToast: toast,
            onPicked: () => showRoot('messages'), reportError: report,
        });
        const content = createElement('div', 'yuzi-qq-dialog-form yuzi-qq-add-contact-form');
        const input = createElement('input', 'yuzi-qq-add-contact-name-input');
        input.placeholder = t("联系人名字");
        input.maxLength = 128;
        input.setAttribute('aria-label', t("联系人名字"));
        const error = createElement('p', 'yuzi-qq-form-error yuzi-qq-add-contact-error');
        const confirm = createButton(t("创建联系人"), 'yuzi-qq-primary-button');
        confirm.disabled = true;
        const cancel = createCancelButton(clearOverlay);
        const syncEnabled = () => {
            confirm.disabled = input.value.trim().length === 0;
        };
        input.addEventListener('input', syncEnabled);
        input.addEventListener('keydown', (event) => {
            if (shouldSubmitComposerKey(event)) {
                event.preventDefault();
                if (!confirm.disabled) confirm.click();
            }
        });
        confirm.addEventListener('click', async () => {
            confirm.disabled = true;
            error.textContent = '';
            const result = await entry.add(input.value);
            if (result?.cancelled) {
                clearOverlay();
                return;
            }
            if (!result?.ok) {
                error.textContent = result?.error?.message || t("创建失败，请检查名字");
                syncEnabled();
                return;
            }
            clearOverlay();
            if (result.dialogueMessage) toast(result.dialogueMessage);
            if (!result.migrated && result.created === false && result.conversation?.conversationId) {
                return go({ type: 'profile', conversationId: result.conversation.conversationId });
            }
            await showRoot('messages');
        });
        content.append(input, entry.element, error);
        showDialog({ title: t("添加联系人"), content, actions: [cancel, confirm], className: 'yuzi-qq-add-contact-dialog' });
        input.focus();
    };

    const openCreateGroupDialog = async () => {
        const token = getRenderEpoch();
        const result = await listPrivateContacts();
        if (!isActive(token)) return;
        const candidates = groupFriendCandidates(result?.ok ? result.conversations : []);
        const portraits = createDialogAvatars();
        const content = createElement('div', 'yuzi-qq-dialog-form yuzi-qq-create-group-form');
        const name = createElement('input', 'yuzi-qq-create-group-name');
        name.placeholder = t("群名称");
        name.maxLength = 120;
        name.setAttribute('aria-label', t("群名称"));
        const members = createElement('div', 'phone-ios-group yuzi-qq-group-picker-list');
        candidates.forEach((conversation) => {
            const row = createElement('label', 'phone-ios-row yuzi-qq-group-picker-row');
            const checkbox = createElement('input', 'yuzi-qq-group-picker-checkbox');
            checkbox.type = 'checkbox';
            checkbox.value = conversation.personId;
            checkbox.dataset.qqGroupMemberChoice = conversation.personId;
            const label = createElement('span', 'yuzi-qq-person-picker-name', contactFormalName(conversation));
            const check = createElement('span', 'yuzi-qq-picker-check');
            check.setAttribute('aria-hidden', 'true');
            check.append(createIcon('check'));
            row.append(checkbox, portraits.render(conversation), label, check);
            members.append(row);
        });
        const error = createElement('p', 'yuzi-qq-form-error');
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t("创建群聊"), 'yuzi-qq-primary-button');
        const selectedIds = () => [...members.querySelectorAll('input:checked')].map((input) => input.value);
        const toggle = () => {
            confirm.disabled = !canCreateUserGroup(name.value, selectedIds());
        };
        name.addEventListener('input', toggle);
        members.addEventListener('change', toggle);
        confirm.addEventListener('click', async () => {
            confirm.disabled = true;
            const created = await facade.intent.createGroupConversation({
                name: name.value,
                memberIds: selectedIds(),
            });
            if (!created?.ok) {
                error.textContent = created?.error?.message || t("创建群聊失败");
                toggle();
                return;
            }
            clearOverlay();
            await showRoot('messages', created.result.conversation);
        });
        if (candidates.length < 2) error.textContent = t("至少需要两名已有 QQ 好友");
        content.append(name, members, error);
        showDialog({ title: t("创建群聊"), content, actions: [cancel, confirm], className: 'yuzi-qq-create-group-dialog yuzi-qq-person-picker-dialog', onClose: portraits.dispose });
        toggle();
        name.focus();
    };

    const openAddGroupMemberDialog = async (conversationId) => {
        const token = getRenderEpoch();
        const [conversation, result] = await Promise.all([
            getConversation(conversationId),
            listPrivateContacts(),
        ]);
        if (!conversation || conversation.kind !== 'group' || !isActive(token)) return;
        if (!result?.ok) throw new Error(result?.error?.message || t("读取联系人失败"));
        const candidates = groupFriendCandidates(result.conversations, conversation.group?.memberIds);
        if (candidates.length === 0) {
            const content = createElement('p', '', t("没有可添加的现有 QQ 好友"));
            const close = createCancelButton(clearOverlay);
            showDialog({ title: t("添加成员"), content, actions: [close] });
            return;
        }
        showOptions({
            title: t("添加成员"),
            options: candidates.map((candidate) => ({
                value: candidate.personId, label: contactFormalName(candidate),
            })),
            footer: t("只能添加已有的 QQ 好友，添加后对方立即出现在成员列表。"),
            onSelect: async (personId) => {
                if (!isActive(token)) return;
                try {
                    const added = await facade.intent.manageGroup({
                        groupId: conversation.group.groupId,
                        action: 'add',
                        targetPersonId: personId,
                    });
                    if (!added?.ok) throw new Error(added?.error?.message || t("添加成员失败"));
                    if (isActive(token)) await render();
                } catch (error) { report(error); }
            },
        });
    };

    const confirmGroupAction = (conversationId, { label, message, danger, change, className }) => {
        const content = createElement('div', className);
        const error = createElement('p', 'yuzi-qq-form-error');
        content.append(createElement('p', '', message), error);
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(label, danger ? 'yuzi-qq-danger-button' : 'yuzi-qq-primary-button');
        confirm.addEventListener('click', async () => {
            confirm.disabled = true;
            const result = await facade.intent.manageGroup(change);
            if (!result?.ok) {
                error.textContent = result?.error?.message || t`${label}失败`;
                confirm.disabled = false;
                return;
            }
            clearOverlay();
            await onGroupChange(conversationId, change.action);
        });
        showDialog({ title: label, content, actions: [cancel, confirm] });
    };

    const confirmGroupLifecycle = async (conversationId, action) => {
        const conversation = await getConversation(conversationId);
        if (!conversation || conversation.kind !== 'group') return;
        const label = action === 'dissolve' ? t("解散群聊") : t("退出群聊");
        confirmGroupAction(conversationId, {
            label, danger: true, className: 'yuzi-qq-confirm-copy',
            change: { groupId: conversation.group.groupId, action },
            message: action === 'dissolve'
                ? t("解散后所有成员都不能继续发言，历史消息会保留。")
                : t("退出后你不能继续发言，但仍可旁观群内后续消息。"),
        });
    };

    const openGroupMemberActionDialog = async (conversationId, personId, action, duration = '') => {
        const token = getRenderEpoch();
        const conversation = await getConversation(conversationId);
        const person = asArray(conversation?.group?.members).find((member) => member.personId === personId);
        if (!conversation || conversation.kind !== 'group' || !person) return;
        if (action === 'mute' && !isActive(token)) return;
        if (action === 'mute' && !duration) {
            showOptions({
                title: t("禁言时长"),
                options: GROUP_MUTE_DURATIONS.map((value) => ({ value, label: t(value) })),
                onSelect: (value) => {
                    if (!isActive(token)) return;
                    void openGroupMemberActionDialog(conversationId, personId, action, value).catch(report);
                },
            });
            return;
        }
        const labels = {
            'appoint-admin': t("任命管理员"),
            'revoke-admin': t("取消管理员"),
            mute: t("禁言"),
            unmute: t("解除禁言"),
            kick: t("移出群聊"),
            'transfer-owner': t("转让群主"),
        };
        const label = labels[action] || action;
        confirmGroupAction(conversationId, {
            label, danger: action === 'kick' || action === 'transfer-owner', className: 'yuzi-qq-dialog-form',
            message: `${label}：${asText(person.formalName) || t("未命名")}${action === 'mute' ? `（${t(duration)}）` : ''}`,
            change: {
                groupId: conversation.group.groupId, action, targetPersonId: personId,
                ...(action === 'mute' ? { duration } : {}),
            },
        });
    };

    const openAddContact = (anchor) => {
        const menu = createElement('div', 'yuzi-qq-dialog-menu yuzi-qq-message-add-menu');
        const rows = [
            [t("创建群聊"), 'message'],
            [t("创建频道"), 'hashtag'],
            [t("加好友"), 'user-plus'],
        ];
        rows.forEach(([label, iconName], index) => {
            const isGroupAction = index === 0;
            const isContactAction = index === rows.length - 1;
            const isAction = isGroupAction || isContactAction;
            const item = isAction
                ? createButton('', 'yuzi-qq-dialog-menu-item yuzi-qq-message-add-menu-item yuzi-qq-message-add-contact-action', {
                    ...(isGroupAction ? { 'data-qq-create-group': '1' } : { 'data-qq-add-contact-menu': '1' }),
                })
                : createElement('div', 'yuzi-qq-dialog-menu-item yuzi-qq-message-add-menu-item yuzi-qq-message-add-visual');
            const labelNode = createElement('span', 'yuzi-qq-message-add-menu-label', label);
            item.append(createIcon(iconName, 'yuzi-qq-message-add-menu-icon'), labelNode);
            if (isGroupAction) item.addEventListener('click', () => { void openCreateGroupDialog(); });
            else if (isContactAction) item.addEventListener('click', openAddContactForm);
            else item.setAttribute('aria-hidden', 'true');
            menu.append(item);
        });
        showAnchoredMenu(anchor, menu);
    };

    const confirmFriendRemoval = (conversationId) => {
        const content = createElement('div', 'yuzi-qq-confirm-copy yuzi-qq-remove-friend-copy');
        const illustration = createElement('span', 'yuzi-qq-dialog-illustration', '!');
        const copy = createElement('p', '', t("删除后将从联系人中移除，对话记录会保留为只读。"));
        content.append(illustration, copy);
        const cancel = createCancelButton(clearOverlay);
        const confirm = createButton(t("删除好友"), 'yuzi-qq-danger-button');
        confirm.addEventListener('click', async () => {
            confirm.disabled = true;
            const result = await facade.intent.removePrivateFriend({ conversationId });
            if (!result?.ok) {
                confirm.disabled = false;
                copy.textContent = t("删除失败，请重试");
                return;
            }
            clearOverlay();
            await showRoot('contacts');
        });
        showDialog({ title: t("删除好友"), content, actions: [cancel, confirm], className: 'yuzi-qq-confirm-dialog yuzi-qq-remove-friend-dialog' });
    };

    const restoreFriend = async (conversationId) => {
        const conversation = await getConversation(conversationId);
        const result = await facade.intent.createPrivateConversation({ name: contactFormalName(conversation) });
        if (!result?.ok) report(new Error(result?.error?.message || t("添加好友失败")));
        else go({ type: 'profile', conversationId: result.result.conversation.conversationId });
    };

    return {
        openAddContact, confirmFriendRemoval, restoreFriend,
        openAddGroupMemberDialog, confirmGroupLifecycle, openGroupMemberActionDialog,
    };
}
