import { capturePeopleScope } from '../../person-picker/directory.js';
import { addDialoguePeople } from '../../person-picker/dialogue.js';
import { dialogueOptionsHtml, readDialogueOptions, rememberDialogueOptions } from '../../person-picker/options.js';
import { openPersonPicker } from '../../person-picker/sheet.js';
import { iosEntryRow } from '../../settings-app/ui/ios-builders.js';
import { addOrMigratePrivateContact } from './platform-chat-core.js';

export function createFriendEntry({ facade, platform, scopeId, getRoot, dismiss, showToast, onPicked, reportError }) {
    const scope = capturePeopleScope();
    const element = document.createElement('div');
    element.className = 'phone-people-entry';
    element.innerHTML = iosEntryRow({ label: '从已有角色中选择' }) + dialogueOptionsHtml({ scope, platform });

    async function linkPeople(friends, options, selection) {
        if (!scope.card || !scope.current()) return '';
        rememberDialogueOptions(options);
        if (!options.link || !friends.length) return '';
        const entries = friends.map(person => ({ name: person.formalName, friend: { ...person, platform } }));
        try {
            return await addDialoguePeople(entries, options, scope, scope.current, selection);
        } catch (error) {
            return '好友已保存，正文未能添加。' + error.message;
        }
    }

    async function addOne(name, options, selection = null) {
        const result = await addOrMigratePrivateContact({
            facade, name, targetPlatform: platform, scopeId, container: getRoot(), onToast: showToast, current: scope.current,
        });
        if (result.ok && result.person) result.dialogueMessage = await linkPeople([result.person], options, selection);
        return result;
    }

    async function submit(entries, options) {
        const first = entries[0];
        let message;
        if (first.action) {
            const result = await addOne(first.name, options, entries);
            if (result.cancelled) return false;
            if (!result.ok) throw new Error(result.error?.message || '操作失败，请重新打开名单');
            message = [result.migrated ? '已迁移好友' : '已添加好友', result.dialogueMessage].filter(Boolean).join('，');
        } else {
            const result = await facade.intent.addPrivateFriends({ scopeId, platform, names: entries.map(e => e.name) });
            if (!result.ok) throw new Error(result.error?.message || '添加失败，请重新打开名单');
            const skipped = entries.length - result.added.length;
            message = '已添加 ' + result.added.length + ' 位好友' + (skipped ? '，跳过已有 ' + skipped + ' 位' : '');
            const linked = await linkPeople(result.added, options, entries);
            if (linked) message += '，' + linked;
        }
        return () => {
            if (scope.current()) void Promise.resolve(onPicked()).then(() => showToast(message)).catch(reportError);
        };
    }

    element.querySelector('button').addEventListener('click', () => {
        const initial = readDialogueOptions(element);
        dismiss();
        openPersonPicker({ platform, scope, initial, container: getRoot(), onSubmit: submit });
    });
    return { element, add: name => addOne(name, readDialogueOptions(element)) };
}
