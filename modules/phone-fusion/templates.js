import { t } from '../i18n/index.js';
import {
    buildPhoneBackButton,
    buildPhoneNavBar,
    buildPhoneNavTitleSwitcher,
} from '../phone-core/navigation-ui.js';
import { PHONE_ICONS } from '../phone-home/icons.js';
import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';

export function buildFusionPageHtml() {
    const navigationHtml = buildPhoneNavBar({
        leadingHtml: buildPhoneBackButton(),
        centerHtml: buildPhoneNavTitleSwitcher({ title: t("模板缝合") }),
    });
    return `
        <div class="phone-app-page phone-fusion-page">
            ${navigationHtml}
            <div class="phone-app-body phone-fusion-body">
                <div class="phone-fusion-desc">
                    ${t`A、B 各选一个来源，再勾选要保留的表。`}
                </div>
                <div class="phone-fusion-import-row">
                    <div class="phone-fusion-import-card" id="phone-source-a">
                        ${PHONE_ICONS.upload}
                        <span>${t`模板 A 来源`}</span>
                        <button type="button" class="phone-fusion-source-action" id="phone-use-builtin-a">${t`使用内置小剧场+纪要表`}</button>
                        <button type="button" class="phone-fusion-source-action" id="phone-import-a">${t`导入本地 JSON`}</button>
                        <span class="phone-fusion-file-name" id="phone-fname-a"></span>
                    </div>
                    <div class="phone-fusion-import-card" id="phone-source-b">
                        ${PHONE_ICONS.upload}
                        <span>${t`模板 B 来源`}</span>
                        <button type="button" class="phone-fusion-source-action" id="phone-use-current-db-b">${t`选择当前表格`}</button>
                        <button type="button" class="phone-fusion-source-action" id="phone-import-b">${t`导入本地 JSON`}</button>
                        <span class="phone-fusion-file-name" id="phone-fname-b"></span>
                    </div>
                </div>
                <div id="phone-fusion-compare" class="phone-fusion-compare"></div>
                <div id="phone-fusion-actions" class="phone-fusion-actions" style="display:none;">
                    <div class="phone-fusion-template-options" aria-label="${t`导入为模板/预设选项`}">
                        <label class="phone-fusion-template-option" for="phone-fusion-template-scope">
                            <span>${t`导入范围`}</span>
                            <select id="phone-fusion-template-scope">
                                <option value="chat" selected>${t`当前聊天`}</option>
                                <option value="global">${t`全局`}</option>
                            </select>
                        </label>
                        <label class="phone-fusion-template-option" for="phone-fusion-template-preset-name">
                            <span>${t`预设名称`}</span>
                            <input id="phone-fusion-template-preset-name" type="text" maxlength="64" placeholder="${t`可选，留空使用默认名称`}">
                        </label>
                    </div>
                    <button type="button" class="phone-fusion-merge-btn" id="phone-fusion-merge">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>
                        <span>${t`合并选中的表格`}</span>
                    </button>
                    <button type="button" class="phone-fusion-secondary-btn" id="phone-fusion-import-template" title="${t`将合并结果导入为数据库模板/预设`}">
                        <span>${t`导入为模板/预设`}</span>
                    </button>
                </div>
                <div id="phone-fusion-result" class="phone-fusion-result"></div>
            </div>
        </div>
    `;
}

export function buildFusionCompareRowHtml({ id, key, name, cols, source, sourceClass, conflict, selected = true, sourceOptions = [] }) {
    const rowAttrs = `data-id="${escapeHtmlAttr(id || key)}" data-key="${escapeHtmlAttr(key)}"`;
    const sourceHtml = conflict
        ? `<select class="phone-fusion-source-select" data-key="${escapeHtmlAttr(key)}">
                ${sourceOptions.map(option => `<option value="${escapeHtmlAttr(option.id)}"${option.selected ? ' selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}
            </select>`
        : escapeHtml(source);
    return `
        <div class="phone-fusion-table-row${conflict ? ' phone-fusion-conflict' : ''}" ${rowAttrs}>
            <label>
                <span class="phone-fusion-col-check">
                    <input type="checkbox" class="phone-fusion-check"${selected ? ' checked' : ''}>
                </span>
                <span class="phone-fusion-col-name">${escapeHtml(name)}</span>
            </label>
            <span class="phone-fusion-col-source ${sourceClass}">${sourceHtml}</span>
            <span class="phone-fusion-col-cols">${cols}</span>
        </div>
    `;
}

export function buildFusionCompareHtml(rowsHtml) {
    return `
        <div class="phone-fusion-table">
            <div class="phone-fusion-table-header">
                <span class="phone-fusion-col-check"></span>
                <span class="phone-fusion-col-name">${t`表格名称`}</span>
                <span class="phone-fusion-col-source">${t`来源`}</span>
                <span class="phone-fusion-col-cols">${t`列数`}</span>
            </div>
            ${rowsHtml}
        </div>
    `;
}

export function buildFusionEmptyResultHtml() {
    return `<div class="phone-empty-msg">${t`未选中任何表格`}</div>`;
}

export function buildFusionSuccessResultHtml(activeUrl, sheetCount) {
    return `
        <div class="phone-fusion-success">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="32" height="32" stroke-linecap="round"><path d="M5 12l5 5L19 7"/></svg>
            <div class="phone-fusion-success-text">
                <strong>${t`合并完成`}</strong>
                <span>${t`${sheetCount} 个表格已合并`}</span>
            </div>
            <a class="phone-fusion-download-btn" href="${activeUrl}" download="merged_template.json">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16" stroke-linecap="round"><path d="M12 4v12M12 16l-4-4M12 16l4-4"/><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg>
                <span>${t`下载合并模板`}</span>
            </a>
        </div>
    `;
}
