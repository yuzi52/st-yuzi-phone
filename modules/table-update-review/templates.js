import { t } from '../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';
import {
    buildPhoneBackButton,
    buildPhoneNavBar,
    buildPhoneNavTitleSwitcher,
} from '../phone-core/navigation-ui.js';
import { TABLE_UPDATE_REVIEW_APP_NAME } from './constants.js';

function formatCount(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

function formatChangeType(type) {
    if (type === 'insert') return t("新增");
    if (type === 'delete') return t("删除");
    return t("修改");
}

function isReviewIdentityField(fieldName) {
    const normalized = String(fieldName ?? '').trim().toLowerCase();
    return normalized === 'row_id' || normalized === 'id' || normalized === '行号';
}

function getVisibleReviewFields(fields = []) {
    return (Array.isArray(fields) ? fields : []).filter((field) => !isReviewIdentityField(field?.field));
}

function formatAiReplyFloorText(floorId) {
    const realFloorId = Number(floorId);
    if (!Number.isInteger(realFloorId) || realFloorId < 0) return t("最近 AI 回复");
    return t`AI 回复第 ${Math.floor(realFloorId / 2) + 1} 楼`;
}

function formatReviewFieldValue(value) {
    const text = String(value ?? '');
    return text === '' ? t("空") : text;
}

function buildFieldSummaryHtml(fields = [], changeType = 'update') {
    const displayFields = getVisibleReviewFields(fields);
    return displayFields.map((field) => {
        const fieldName = field.field || t("字段");
        if (changeType === 'insert') {
            const value = formatReviewFieldValue(field.after);
            return `
                <span class="tur-field-block is-insert is-single-value" title="${escapeHtmlAttr(`${fieldName}: ${value}`)}">
                    <span class="tur-field-name">${escapeHtml(fieldName)}</span>
                    <span class="tur-field-value tur-field-after">${escapeHtml(value)}</span>
                </span>
            `;
        }
        if (changeType === 'delete') {
            const value = formatReviewFieldValue(field.before);
            return `
                <span class="tur-field-block is-delete is-single-value" title="${escapeHtmlAttr(`${fieldName}: ${value}`)}">
                    <span class="tur-field-name">${escapeHtml(fieldName)}</span>
                    <span class="tur-field-value tur-field-before">${escapeHtml(value)}</span>
                </span>
            `;
        }
        const before = formatReviewFieldValue(field.before);
        const after = formatReviewFieldValue(field.after);
        return `
            <span class="tur-field-block is-update" title="${escapeHtmlAttr(`${fieldName}: ${before} → ${after}`)}">
                <span class="tur-field-name">${escapeHtml(fieldName)}</span>
                <span class="tur-field-label">${t("原")}</span>
                <span class="tur-field-value tur-field-before">${escapeHtml(before)}</span>
                <span class="tur-field-arrow">→</span>
                <span class="tur-field-label">${t("现")}</span>
                <span class="tur-field-value tur-field-after">${escapeHtml(after)}</span>
            </span>
        `;
    }).join('');
}

function buildChangeItemHtml(change = {}, readOnly = false) {
    const typeText = formatChangeType(change.type);
    const rowLabel = t`第 ${formatCount(change.rowIndex) + 1} 行`;
    const title = change.rowTitle || rowLabel;
    if (change.type === 'delete') {
        return `
            <article class="tur-change-item is-delete" data-change-type="delete">
                <span class="tur-change-type is-delete">${typeText}</span>
                <span class="tur-change-main">
                    <strong class="tur-row-title" title="${escapeHtmlAttr(title)}">${escapeHtml(title)}</strong>
                    <small>${t`${escapeHtml(rowLabel)} · 已删除，仅展示净变化`}</small>
                </span>
                <span class="tur-change-fields">${buildFieldSummaryHtml(change.fields, change.type)}</span>
            </article>
        `;
    }
    return `
        <${readOnly ? 'article' : 'button type="button"'} class="tur-change-item is-${escapeHtmlAttr(change.type || 'update')}" ${readOnly ? '' : 'data-action="open-review-change"'}
            data-sheet-key="${escapeHtmlAttr(change.sheetKey)}"
            data-row-id="${escapeHtmlAttr(change.rowId || '')}"
            data-row-index="${escapeHtmlAttr(String(change.rowIndex ?? -1))}"
            data-change-type="${escapeHtmlAttr(change.type || '')}">
            <span class="tur-change-type is-${escapeHtmlAttr(change.type || 'update')}">${typeText}</span>
            <span class="tur-change-main">
                <strong class="tur-row-title" title="${escapeHtmlAttr(title)}">${escapeHtml(title)}</strong>
                <small>${escapeHtml(rowLabel)}</small>
            </span>
            <span class="tur-change-fields">${buildFieldSummaryHtml(change.fields, change.type)}</span>
        </${readOnly ? 'article' : 'button'}>
    `;
}

function buildTableGroupHtml(table, { readOnly, open }) {
    const changes = Array.isArray(table.changes) ? table.changes : [];
    return `
        <details class="tur-table-card" data-sheet-key="${escapeHtmlAttr(table.sheetKey || '')}"${open ? ' open' : ''}>
            <summary class="tur-table-summary tur-table-header">
                <div>
                    <h3>${escapeHtml(table.tableName || table.sheetKey || t("未命名表格"))}</h3>
                    <p>${t`${formatCount(table.insertCount)} 新增 · ${formatCount(table.updateCount)} 修改 · ${formatCount(table.deleteCount)} 删除`}</p>
                </div>
                <span class="tur-table-count">${formatCount(table.changeCount)}</span>
            </summary>
            <div class="tur-change-list">${changes.map(change => buildChangeItemHtml(change, readOnly)).join('')}</div>
        </details>
    `;
}

export function buildTableUpdateReviewPageHtml(state = {}) {
    const navigationHtml = buildPhoneNavBar({
        className: 'tur-nav',
        leadingHtml: buildPhoneBackButton({
            className: 'tur-nav-back',
            attributes: { 'data-action': 'nav-back' },
        }),
        centerHtml: buildPhoneNavTitleSwitcher({ title: t(TABLE_UPDATE_REVIEW_APP_NAME) }),
    });
    return `
        <div class="phone-app-page tur-page">
            ${navigationHtml}
            <div class="phone-app-body tur-body">
                <div class="tur-content">${buildTableUpdateReviewContentHtml(state)}</div>
            </div>
        </div>
    `;
}

export function buildTableUpdateReviewContentHtml(state = {}, { readOnly = false } = {}) {
    const tables = Array.isArray(state.tables) ? state.tables : [];
    const message = state.error?.message || state.message || (tables.length ? t("审核") : t("正在等待本楼的表格更新"));
    if (!tables.length) {
        return `<div class="tur-empty" role="${state.status === 'error' ? 'alert' : 'status'}">${escapeHtml(message)}</div>`;
    }
    const open = !readOnly && tables.length === 1 && tables[0]?.changes?.length === 1;
    const statusClass = state.status === 'error' ? 'is-error' : state.changeCount > 0 ? 'is-ready' : 'is-empty';
    const floorText = formatAiReplyFloorText(state.floorId);
    const gapText = Number.isInteger(state.unupdatedFloorCount) && state.unupdatedFloorCount >= 0
        ? t`已连续 ${state.unupdatedFloorCount} 楼未更新` : t("待记录");
    return `
        <section class="tur-summary ${statusClass}">
            <div class="tur-summary-heading"><span class="tur-kicker">${escapeHtml(floorText)}</span><span class="tur-update-gap">${escapeHtml(gapText)}</span></div>
            <h2>${escapeHtml(message)}</h2>
        </section>
        <div class="tur-table-list">${tables.map(table => buildTableGroupHtml(table, { readOnly, open })).join('')}</div>
    `;
}
