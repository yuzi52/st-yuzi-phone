import { t } from '../../../i18n/index.js';
import { getPhoneSettings, savePhoneSetting } from '../../../settings.js';
import { createDebouncedTask } from '../../../runtime-manager.js';
import { clampNumber } from '../../../utils/object.js';
import { Logger } from '../../../error-handler.js';
import { showToast } from '../../ui/toast.js';
import { createCleanupBag, resolvePhoneContainer } from '../../ui/page-helpers.js';

const logger = Logger.withScope({ scope: 'settings-app/services/appearance-settings/readable-text-scale-settings', feature: 'settings-app' });
const KEY = 'phoneReadableTextScalePercent';
const normalizePercent = value => clampNumber(value, 80, 160, 100);

export function getReadableTextScalePercentValue() {
    return normalizePercent(getPhoneSettings()?.[KEY]);
}

export function applyReadableTextScale(root = null, percent = getReadableTextScalePercentValue()) {
    const container = resolvePhoneContainer(root);
    if (!(container instanceof HTMLElement)) return false;
    const normalized = normalizePercent(percent);
    container.style.setProperty('--yuzi-phone-readable-text-scale', String(normalized / 100));
    container.setAttribute('data-yuzi-phone-readable-text-scale', String(normalized));
    return true;
}

export function setupReadableTextScaleSettings(container) {
    const rangeInput = container?.querySelector?.('#phone-readable-text-scale-range');
    if (!(rangeInput instanceof HTMLInputElement)) return () => {};
    const numberInput = container?.querySelector?.('#phone-readable-text-scale-input');
    const valueLabel = container?.querySelector?.('#phone-readable-text-scale-value');
    const bag = createCleanupBag({ logger, label: 'readable text scale cleanup' });

    const syncControls = (percent) => {
        const value = String(normalizePercent(percent));
        rangeInput.value = value;
        if (numberInput instanceof HTMLInputElement) numberInput.value = value;
        if (valueLabel instanceof HTMLElement) valueLabel.textContent = `${value}%`;
    };
    const saveScale = (raw) => {
        const value = normalizePercent(raw);
        savePhoneSetting(KEY, value);
        return value;
    };
    const debouncedSave = createDebouncedTask(saveScale, 220);
    bag.add(() => debouncedSave.flush?.());

    syncControls(getReadableTextScalePercentValue());
    applyReadableTextScale(null, rangeInput.value);

    const handleInput = (e) => {
        const value = normalizePercent((e?.target instanceof HTMLInputElement ? e.target : rangeInput).value);
        syncControls(value); applyReadableTextScale(null, value); debouncedSave(value);
    };
    const handleChange = (e) => {
        debouncedSave.cancel?.();
        const value = saveScale((e?.target instanceof HTMLInputElement ? e.target : rangeInput).value);
        syncControls(value); applyReadableTextScale(null, value);
        showToast(container, t("主要内容字体大小已更新"));
    };

    [rangeInput, numberInput].forEach((el) => { bag.bind(el, 'input', handleInput); bag.bind(el, 'change', handleChange); });
    return bag.dispose;
}
