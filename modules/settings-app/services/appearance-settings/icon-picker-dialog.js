import { t } from '../../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../../utils/dom-escape.js';
import { showSettingsActionSheet, showSettingsSheet } from '../../ui/settings-layer.js';
import { asArray } from '../../ui/page-helpers.js';

export function showAppearanceIconSourceMenu({
    packName = '', iconName = '', previewHtml = '', onLocalUpload, onPackSelect, onReset, runtime = null,
} = {}) {
    const actions = [
        typeof onPackSelect === 'function' && { label: t`从「${packName || t("当前美化包")}」中选择`, onSelect: onPackSelect },
        { label: t`从本地上传图片`, onSelect: onLocalUpload },
        typeof onReset === 'function' && { label: t`恢复默认图标`, danger: true, onSelect: onReset },
    ].filter(Boolean);
    return showSettingsActionSheet({
        title: iconName ? t`更换「${iconName}」图标` : t`更换图标`,
        captionHtml: previewHtml ? `<span class="phone-ios-icon-cell-art" aria-hidden="true">${previewHtml}</span>` : '',
        actions,
        runtime,
    });
}

const normalizeMatchName = value => String(value || '').trim().toLowerCase();

export function showAppearancePackIconPicker({ packName, icons, slotName = '', onSelect, runtime = null } = {}) {
    const items = asArray(icons).filter(icon => icon?.dataUrl);
    if (!items.length) return null;
    const matchName = normalizeMatchName(slotName);
    const gridHtml = items.map((icon, index) => {
        const isMatch = Boolean(matchName && normalizeMatchName(icon.name) === matchName);
        return `<button type="button" class="phone-ios-icon-cell${isMatch ? ' is-match' : ''}" role="option" data-pack-icon-index="${index}" aria-label="${escapeHtmlAttr(t`使用 ${icon.name}`)}">
            <span class="phone-ios-icon-cell-art"><img src="${escapeHtmlAttr(icon.dataUrl)}" alt=""></span>
            <span class="phone-ios-icon-cell-label">${escapeHtml(icon.name)}</span>
        </button>`;
    }).join('');
    const sheet = showSettingsSheet({
        title: t`选择图标`,
        subtitle: t`${packName || t("当前美化包")} · ${items.length} 个图标`,
        bodyHtml: `<div class="phone-ios-group"><div class="phone-ios-icon-grid" role="listbox" aria-label="${escapeHtmlAttr(t`美化包图标`)}">${gridHtml}</div></div>`,
        footer: matchName ? t`带描边的是与当前图标位同名的图标，点按即替换。` : '',
        runtime,
    });
    if (!sheet) return null;
    sheet.bind(sheet.overlay, 'click', (event) => {
        const button = event.target?.closest?.('[data-pack-icon-index]');
        const icon = button ? items[Number(button.getAttribute('data-pack-icon-index'))] : null;
        if (!icon) return;
        sheet.close();
        onSelect?.(icon);
    });
    return sheet.close;
}
