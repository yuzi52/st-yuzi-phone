import { t } from '../i18n/index.js';
import { getTableData } from '../phone-core/data-api.js';
import { buildPhoneBackButton, buildPhoneNavBar, buildPhoneNavTitleSwitcher } from '../phone-core/navigation-ui.js';
import { escapeHtml } from '../utils/dom-escape.js';

export function resolveTableViewerContext(sheetKey, options = {}) {
    const rawData = options.initialTableData || getTableData();
    const sheet = rawData?.[sheetKey];
    if (!sheet || !Array.isArray(sheet.content) || sheet.content.length === 0) return null;
    const rawHeaders = Array.isArray(sheet.content[0]) ? sheet.content[0] : [];
    return {
        rawData,
        sheet,
        sheetKey,
        rawHeaders,
        headers: rawHeaders.map((header, index) => String(header || '').trim() || t`列${index + 1}`),
        rows: sheet.content.slice(1),
        tableName: sheet.name || sheetKey,
    };
}

export function renderTableViewerLoadError(container, options = {}) {
    if (!(container instanceof HTMLElement)) return false;
    const {
        sheetKey = '',
        title = sheetKey,
        message = t("无法加载表格数据"),
        navigateBack,
        runtime = null,
    } = options;

    container.innerHTML = `<div class="phone-app-page">
        ${buildPhoneNavBar({ leadingHtml: buildPhoneBackButton(), centerHtml: buildPhoneNavTitleSwitcher({ title: String(title || sheetKey || '') }) })}
        <div class="phone-app-body"><div class="phone-empty-msg">${escapeHtml(String(message || t("无法加载表格数据")))}</div></div>
    </div>`;

    const backButton = container.querySelector('.phone-nav-back');
    if (backButton instanceof HTMLElement && typeof navigateBack === 'function') {
        if (runtime?.addEventListener && typeof runtime.isDisposed === 'function' && !runtime.isDisposed()) {
            runtime.addEventListener(backButton, 'click', navigateBack);
        } else {
            backButton.addEventListener('click', navigateBack);
        }
    }
    return true;
}
