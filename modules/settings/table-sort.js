import { getPhoneSettings, savePhoneSetting, subscribePhoneSettingsUpdates } from '../settings.js';

// 沿用底部可视化原有的存储位置，两处按同一个物理表键读写。
const SETTING_KEY = 'bottomVisualization';

export function isTableSortDescending(sheetKey, config = getPhoneSettings()[SETTING_KEY]) {
    return config.sortDescendingBySheet[sheetKey] === true;
}

export function setTableSortDescending(sheetKey, descending) {
    const config = getPhoneSettings()[SETTING_KEY];
    return savePhoneSetting(SETTING_KEY, {
        ...config,
        sortDescendingBySheet: { ...config.sortDescendingBySheet, [sheetKey]: descending },
    });
}

export function subscribeTableSort(sheetKey, listener) {
    return subscribePhoneSettingsUpdates(({ key }) => {
        if (!key || key === SETTING_KEY) listener(isTableSortDescending(sheetKey));
    });
}
