import { t } from '../i18n/index.js';
import { getSheetKeys, getTableData } from '../phone-core/data-api.js';
import { resolveTableViewerContext } from '../table-viewer/context.js';
import { escapeHtml as html, escapeHtmlAttr as attr } from '../utils/dom-escape.js';
import { isAutoManagedRowIdColumn, shouldHideLeadingPlaceholderColumn } from '../utils/table-column-metadata.js';
import { createDdlFieldMetadata, getDdlFieldMetadataForIndex } from '../table-viewer/ddl-field-metadata.js';
import { buildDetailEditControlHtml } from '../table-viewer/detail-edit-field.js';
import { detectGenericTemplateForTable } from '../phone-beautify-templates/matcher.js';
import { createGenericTemplateStylePayload } from '../table-viewer/generic-style-payload.js';

export function iconButton(action, label, path, disabled = false) {
    return `<button type="button" class="yuzi-bottom-icon" data-action="${action}" title="${attr(label)}" aria-label="${attr(label)}"${disabled ? ' disabled' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg></button>`;
}
export const controls = () => iconButton('collapse', t('收起'), 'm6 9 6 6 6-6')
    + iconButton('settings', t('设置'), 'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0');

export function buildNavigation(raw, active = '', sheetKeys = getSheetKeys(raw)) {
    return [{ key: 'review', name: t('审核') }, ...sheetKeys.map(key => ({ key, name: raw?.[key]?.name || key }))]
        .map(({ key, name }) => `<button type="button" class="yuzi-bottom-tab" data-sheet="${attr(key)}" aria-pressed="${key === active}" title="${attr(name)}"><span>${html(name)}</span></button>`).join('');
}

export function buildTableContent(raw, key, descending = false, editor = null, deletion = null) {
    const rawData = raw || getTableData();
    const sheet = rawData?.[key];
    if (!Array.isArray(sheet?.content) || !sheet.content.length) return null;
    return {
        title: sheet.name || key,
        count: sheet.content.length - 1,
        get html() {
            const context = resolveTableViewerContext(key, { initialTableData: rawData });
            return context ? buildTableCardsHtml(context, key, descending, editor, deletion) : '';
        },
    };
}

export function formatDeleteRowButtonMeta(label, { selected = false, locked = false } = {}) {
    const actionLabel = locked ? t('条目已锁定') : selected ? t('取消选择') : t('选择删除');
    return {
        ariaPressed: String(Boolean(selected)),
        ariaLabel: `${actionLabel} ${label}`,
        text: `${selected ? '✓ ' : ''}${label}${locked ? ` · ${t('条目已锁定')}` : ''}`,
    };
}

function buildTableCardsHtml(context, key, descending, editor, deletion) {
    const { headers, rawHeaders, rows, tableName } = context;
    const entries = rows.map((row, index) => ({ row: Array.isArray(row) ? row : [], index }));
    if (descending) entries.reverse();
    if (editor?.active) {
        const ddlFieldMetadata = createDdlFieldMetadata({ ddl: context.sheet.sourceData?.ddl, headers, rawHeaders });
        const style = createGenericTemplateStylePayload(detectGenericTemplateForTable({ sheetKey: key, tableName, headers }), 'detail');
        const fields = headers.flatMap((header, col) => isAutoManagedRowIdColumn(headers, rawHeaders, col)
            ? [] : [{ header, col, metadata: getDdlFieldMetadataForIndex(ddlFieldMetadata, col) }]);
        const cards = entries.map(({ row, index }) => {
            const hideLeadingPlaceholder = shouldHideLeadingPlaceholderColumn(rawHeaders, row);
            return `
            <article class="yuzi-bottom-card yuzi-bottom-edit-card phone-generic-root ${style.className || 'phone-generic-template-scope'}" ${style.dataAttrs} style="${style.styleAttr}" data-sheet="${attr(key)}" data-row-index="${index}" data-row="${attr(String(row[0] ?? index))}">
                <header class="yuzi-bottom-card-heading"><span>#${html(String(row[0] ?? index + 1))}</span></header>
                <div class="phone-row-detail-card phone-generic-slot-detail phone-generic-detail-flow-list">
                    ${fields.map(({ header, col, metadata }) => {
                        if (col === 0 && hideLeadingPlaceholder) return '';
                        return `<div class="phone-row-detail-kv phone-generic-slot-detail-field">
                            <div class="phone-generic-field-header"><span class="phone-row-detail-key">${html(header)}</span></div>
                            ${buildDetailEditControlHtml({
                                key: header, value: editor.value(key, index, col, row[col]), rawColIndex: col,
                                fieldMetadata: metadata,
                                isLocked: editor.saving,
                            })}
                        </div>`;
                    }).join('')}
                </div>
            </article>`;
        }).join('');
        return (style.scopedCss ? `<style>${style.scopedCss}</style>` : '') + (cards || `<p class="yuzi-bottom-empty">${t('暂无数据')}</p>`);
    }
    const rowLocks = deletion?.active && entries.length ? deletion.lockedRows() : null;
    const deleteControl = (row, index) => {
        const label = `#${String(row[0] ?? index + 1)}`;
        if (!deletion?.active) return `<span>${html(label)}</span>`;
        const locked = rowLocks.has(index), selected = deletion.has(index);
        const meta = formatDeleteRowButtonMeta(label, { selected, locked });
        return `<button type="button" class="phone-ios-mini-btn" data-action="toggle-delete-row" data-row-index="${index}" data-row-label="${attr(label)}" aria-pressed="${meta.ariaPressed}" aria-label="${attr(meta.ariaLabel)}"${deletion.deleting || locked ? ' disabled' : ''}>${html(meta.text)}</button>`;
    };
    const fieldHeaders = headers.slice(1);
    return entries.map(({ row, index }) => `
        <article class="yuzi-bottom-card" data-row="${attr(String(row[0] ?? index))}">
            <header class="yuzi-bottom-card-heading">${deleteControl(row, index)}</header>
            <dl>${fieldHeaders.map((header, i) => {
                const value = String(row[i + 1] ?? '');
                return value.trim() ? `<div><dt>${html(header)}</dt><dd>${html(value)}</dd></div>` : '';
            }).join('')}</dl>
        </article>`).join('') || `<p class="yuzi-bottom-empty">${t('暂无数据')}</p>`;
}

export function getOptionTexts(raw, sheetKeys = getSheetKeys(raw)) {
    const key = sheetKeys.find(key => String(raw?.[key]?.name || '').includes('选项'));
    const rows = raw?.[key]?.content;
    if (!key || !Array.isArray(rows)) return [];
    return rows.slice(1)
        .flatMap(row => Array.isArray(row) ? row.slice(1) : [])
        .map(value => String(value ?? '').trim()).filter(Boolean);
}
