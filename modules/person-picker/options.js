import { getPhoneSettings, savePhoneSetting } from '../settings.js';
import { iosSwitchRow, iosSwitchControl } from '../settings-app/ui/ios-builders.js';

const setting = 'createDialoguePeopleWithFriends';

export function dialogueOptionsHtml({ platform, scope, initial = {}, copyable }) {
    if (platform && !scope.card) return '';
    const choice = (key, label) => {
        const manual = copyable && !copyable.includes(key);
        return `<label>${iosSwitchControl({
            checked: !manual && initial[key] !== false, disabled: manual,
            attrs: `data-transfer="${key}"`, ariaLabel: label,
        })}${label}</label>`;
    };
    return `<div class="phone-people-options">
        ${platform ? iosSwitchRow({ label: '同时创建正文人物', checked: initial.link ?? getPhoneSettings()[setting],
            inputAttrs: 'data-transfer="link"' }) : ''}
        <div class="phone-ios-row phone-people-copy">
            <span class="phone-ios-row-label">带入好友</span>${choice('avatar', '头像')}${choice('voice', '音色')}
        </div>
    </div>`;
}

export function readDialogueOptions(root) {
    const checked = key => Boolean(root.querySelector(`[data-transfer="${key}"]`)?.checked);
    return { link: checked('link'), avatar: checked('avatar'), voice: checked('voice') };
}

export function rememberDialogueOptions(options) {
    if (getPhoneSettings()[setting] !== options.link) savePhoneSetting(setting, options.link);
}
