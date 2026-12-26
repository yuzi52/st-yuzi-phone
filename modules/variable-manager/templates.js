import { t } from '../i18n/index.js';
/**
 * 变量管理器 - HTML 模板
 * 使用项目现有的 phone-nav-bar / phone-app-page / phone-app-body 结构
 */

import {
    buildPhoneBackButton,
    buildPhoneNavBar,
} from '../phone-core/navigation-ui.js';
import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';

/**
 * 变量管理器页面主模板
 */
export function buildVariableManagerPageHtml(messageId, isMvu) {
    const floorLabel = messageId >= 0 ? t`第${messageId}楼` : t("无数据");
    const mvuBadge = isMvu ? '<span class="vm-mvu-badge">MVU</span>' : '';
    const navigationHtml = buildPhoneNavBar({
        className: 'vm-navbar',
        leadingHtml: buildPhoneBackButton({
            className: 'vm-nav-back',
            attributes: { 'data-vm-action': 'nav-back' },
        }),
        centerHtml: `
            <div class="phone-nav-title vm-nav-title">
                <span class="vm-nav-title-text">${t`变量管理器`}</span>
                ${mvuBadge}
            </div>
        `,
        trailingHtml: `
            <div class="vm-nav-right-group">
                <span class="vm-floor-label">${escapeHtml(floorLabel)}</span>
                <button type="button" class="vm-nav-refresh" data-vm-action="refresh" aria-label="${t`刷新`}">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="16" height="16">
                        <path d="M1 4v6h6"/><path d="M23 20v-6h-6"/>
                        <path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/>
                    </svg>
                </button>
            </div>
        `,
    });

    return `
        <div class="phone-app-page vm-page">
            ${navigationHtml}
            <div class="phone-app-body vm-body">
                <div class="vm-content"></div>
            </div>
            <button type="button" class="phone-entry-fab phone-list-fab vm-add-btn" data-vm-action="add-variable" aria-label="${t`添加变量`}" title="${t`添加变量`}" aria-haspopup="dialog" disabled>
                <i class="fa-solid fa-plus" aria-hidden="true"></i>
            </button>
            <div class="vm-delete-bar vm-delete-bar-hidden" data-phone-bottom-bar>
                <button type="button" class="vm-delete-cancel-btn" data-vm-action="exit-delete-mode">${t`完成`}</button>
                <button type="button" class="vm-delete-confirm-btn" data-vm-action="confirm-delete">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                    <span>${t`删除选中 (`}<span class="vm-delete-count">0</span>)</span>
                </button>
            </div>
        </div>
    `;
}

/**
 * 编辑态卡片 HTML — 文字全部显示，不省略
 */
export function buildEditCardHtml(path, key, displayValue, valueType) {
    return `
        <div class="vm-card vm-card-editing" data-var-path="${escapeHtmlAttr(path)}" data-var-type="${escapeHtmlAttr(valueType)}">
            <div class="vm-card-edit-inner">
                <div class="vm-card-edit-label">${escapeHtml(key)}</div>
                <textarea class="vm-edit-input" rows="2" autocomplete="off" spellcheck="false">${escapeHtml(displayValue)}</textarea>
                <div class="vm-edit-actions">
                    <button type="button" class="vm-edit-cancel" data-vm-action="cancel-edit">${t`取消`}</button>
                    <button type="button" class="vm-edit-save" data-vm-action="save-edit">${t`保存`}</button>
                </div>
            </div>
        </div>
    `;
}

/**
 * 确认弹窗 HTML
 */
export function buildConfirmDialogHtml(title, bodyHtml, confirmText = t("确认"), confirmClass = '') {
    return `
        <div class="vm-dialog-overlay">
            <div class="vm-dialog">
                <div class="vm-dialog-title">${escapeHtml(title)}</div>
                <div class="vm-dialog-body vm-dialog-body-confirm">${bodyHtml}</div>
                <div class="vm-dialog-buttons">
                    <button type="button" class="vm-dialog-btn vm-dialog-cancel" data-vm-dialog-action="cancel">${t`取消`}</button>
                    <button type="button" class="vm-dialog-btn vm-dialog-confirm ${escapeHtmlAttr(confirmClass)}" data-vm-dialog-action="confirm">${escapeHtml(confirmText)}</button>
                </div>
            </div>
        </div>
    `;
}
