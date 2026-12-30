import { getAppearanceIconDisplayName } from './icon-slots.js';
import { collectAppearanceIconSlots } from './icon-slots.js';
import { normalizeHiddenTableApps } from '../../../phone-home/home-data.js';
import { t } from '../../../i18n/index.js';
import { getTableData } from '../../../phone-core/data-api.js';
import { getPhoneSettings, savePhoneSetting } from '../../../settings.js';
import { escapeHtmlAttr } from '../../../utils/dom-escape.js';
import { Logger } from '../../../error-handler.js';
import { showToast } from '../../ui/toast.js';
import { iosEmptyRow, iosSwitchRow } from '../../ui/ios-builders.js';
import { createCleanupBag } from '../../ui/page-helpers.js';

const logger = Logger.withScope({ scope: 'settings-app/services/appearance-settings/visibility-settings', feature: 'settings-app' });

export function setupAppearanceToggles(container) {
    const badgeToggle = container.querySelector('#phone-hide-table-count-badge');
    if (!badgeToggle) return () => {};
    const onChange = () => {
        savePhoneSetting('hideTableCountBadge', !!badgeToggle.checked);
        showToast(container, badgeToggle.checked ? t("已隐藏数量徽标") : t("已显示数量徽标"));
    };
    badgeToggle.addEventListener('change', onChange);
    return () => badgeToggle.removeEventListener('change', onChange);
}

export function renderHiddenTableAppsList(listEl, options = {}) {
    if (!listEl) return () => {};
    const hiddenMap = normalizeHiddenTableApps(getPhoneSettings().hiddenTableApps);
    const bag = createCleanupBag({ logger, label: 'visibility cleanup' });
    const allItems = (Array.isArray(options.items) ? options.items : collectAppearanceIconSlots(getTableData()))
        .filter(item => item.type !== 'dock');

    if (allItems.length === 0) {
        listEl.innerHTML = iosEmptyRow(t("暂无表格可配置"));
        return () => {};
    }

    listEl.innerHTML = allItems.map(item => iosSwitchRow({
        id: `phone-table-app-visible-${item.key}`,
        label: getAppearanceIconDisplayName(item),
        checked: !hiddenMap[item.key],
        role: 'switch',
        rowClass: 'phone-appearance-check-item',
        rowAttrs: `data-sheet-key="${escapeHtmlAttr(item.key)}"`,
    })).join('');

    bag.bind(listEl, 'change', (event) => {
        const checkbox = event.target;
        if (!(checkbox instanceof HTMLInputElement) || checkbox.type !== 'checkbox') return;
        const sheetKey = checkbox.closest('.phone-appearance-check-item')?.getAttribute('data-sheet-key') || '';
        if (!sheetKey) return;
        const current = normalizeHiddenTableApps(getPhoneSettings().hiddenTableApps);
        if (checkbox.checked) delete current[sheetKey];
        else current[sheetKey] = true;
        savePhoneSetting('hiddenTableApps', current);
        showToast(listEl, checkbox.checked ? t("已在首页显示") : t("已从首页隐藏"));
    });
    return bag.dispose;
}
