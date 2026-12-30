import { t } from '../../../i18n/index.js';
import { getPhoneSettings, savePhoneSetting } from '../../../settings.js';
import { Logger } from '../../../error-handler.js';
import { showToast } from '../../ui/toast.js';
import { PHONE_CONTAINER_ID } from '../../ui/page-helpers.js';

const logger = Logger.withScope({ scope: 'settings-app/services/appearance-settings/theme-settings', feature: 'settings-app' });
const KEY = 'phoneThemeMode';
const ATTR = 'data-yuzi-phone-theme';
const OPTIONS = new Set(['light', 'dark']);
const CLEANUPS = new WeakMap();

export function normalizePhoneThemeMode(value) {
    const normalized = String(value ?? '').trim().toLowerCase();
    return OPTIONS.has(normalized) ? normalized : 'light';
}

export const getPhoneThemeModeValue = () => normalizePhoneThemeMode(getPhoneSettings()?.[KEY]);

export function applyPhoneThemeMode(mode = getPhoneThemeModeValue()) {
    const normalized = normalizePhoneThemeMode(mode);
    if (typeof document === 'undefined') return false;
    if (document.documentElement instanceof HTMLElement) document.documentElement.setAttribute(ATTR, normalized);
    const root = document.getElementById(PHONE_CONTAINER_ID);
    if (root instanceof HTMLElement) { root.setAttribute(ATTR, normalized); return true; }
    return false;
}

export function setupPhoneThemeModeSettings(container) {
    const selectEl = container?.querySelector?.('#phone-theme-mode-select');
    if (!(selectEl instanceof HTMLSelectElement)) return () => {};
    try { CLEANUPS.get(selectEl)?.(); } catch (error) { logger.warn('theme mode 重复绑定清理失败', error); } finally { CLEANUPS.delete(selectEl); }

    selectEl.value = getPhoneThemeModeValue();
    const onChange = () => {
        const prev = getPhoneThemeModeValue(), next = normalizePhoneThemeMode(selectEl.value);
        selectEl.value = next;
        if (!savePhoneSetting(KEY, next)) {
            selectEl.value = prev;
            applyPhoneThemeMode(prev);
            showToast(container, t("主题模式保存失败，已回滚"), true);
            return;
        }
        applyPhoneThemeMode(next);
        showToast(container, next === 'dark' ? t("已切换到夜间模式") : t("已切换到白天模式"));
    };
    selectEl.addEventListener('change', onChange);
    const cleanup = () => {
        try { selectEl.removeEventListener('change', onChange); }
        catch (error) { logger.warn('theme mode cleanup 执行失败', error); }
        finally { CLEANUPS.delete(selectEl); }
    };
    CLEANUPS.set(selectEl, cleanup);
    return cleanup;
}
