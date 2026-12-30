import { t } from '../../../i18n/index.js';
import { defaultSettings, getPhoneSettings, savePhoneSetting } from '../../../settings.js';
import { createDebouncedTask } from '../../../runtime-manager.js';
import { clampNumber } from '../../../utils/object.js';
import { Logger } from '../../../error-handler.js';
import { showToast } from '../../ui/toast.js';
import { createCleanupBag } from '../../ui/page-helpers.js';

const logger = Logger.withScope({ scope: 'settings-app/services/appearance-settings/layout-settings', feature: 'settings-app' });

const LAYOUT_FIELDS = [
    ['#phone-app-grid-columns', 'appGridColumns', 3, 6],
    ['#phone-app-icon-size', 'appIconSize', 40, 88],
    ['#phone-app-icon-radius', 'appIconRadius', 6, 26],
    ['#phone-app-grid-gap', 'appGridGap', 8, 24],
    ['#phone-dock-icon-size', 'dockIconSize', 32, 72],
];

function clampLayoutValue(raw, item) {
    if (item.key !== 'appGridGap') return clampNumber(raw, item.min, item.max, item.fallback);
    const value = Number(raw);
    return Number.isFinite(value) ? Math.max(item.min, Math.min(item.max, value)) : item.fallback;
}

export function setupIconLayoutSettings(container) {
    const bag = createCleanupBag({ logger, label: 'layout cleanup' });
    const addCleanup = bag.add;
    const addListener = bag.bind;

    LAYOUT_FIELDS.forEach(([id, key, min, max]) => {
        const input = container.querySelector(id);
        if (!input) return;
        const item = { id, key, min, max, fallback: defaultSettings[key] };
        const debouncedSave = createDebouncedTask(raw => savePhoneSetting(item.key, clampLayoutValue(raw, item)), 220);
        addCleanup(() => debouncedSave.flush?.());
        addListener(input, 'input', () => debouncedSave(input.value));
        addListener(input, 'change', () => {
            debouncedSave.cancel?.();
            const value = clampLayoutValue(input.value, item);
            input.value = String(value);
            savePhoneSetting(item.key, value);
            showToast(container, t("图标布局已更新"));
        });
    });

    return bag.dispose;
}

export function getLayoutValue(key, fallback, settings = getPhoneSettings()) {
    const n = Number(settings?.[key]);
    return Number.isFinite(n) ? String(n) : String(fallback);
}
