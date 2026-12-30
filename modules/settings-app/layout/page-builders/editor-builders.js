import { t } from '../../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../../utils/dom-escape.js';
import { buildSettingsPageFrame } from '../primitives.js';
import { iosActionRow, iosEmptyRow, iosGroup, iosMiniBtn, iosSelectRow } from '../../ui/ios-builders.js';
import { asArray } from '../../ui/page-helpers.js';

const isSelected = (active, candidate, app) => (app === 'popup'
    ? active?.presetId === candidate?.presetId
    : active?.presetId === candidate?.presetId && active?.itemId === candidate?.itemId);

function buildApplicationSelect({ application, label, emptyLabel, sheetKey, candidates, active, builtinSceneId = '', tableName = sheetKey }) {
    const isPopup = application === 'popup';
    const available = asArray(candidates);
    const activeCandidate = available.find(c => isSelected(active, c, application));
    const builtinSelected = Boolean(builtinSceneId && active?.kind === 'builtin' && active.sceneId === builtinSceneId);
    const currentValue = builtinSelected ? `builtin:${builtinSceneId}`
        : activeCandidate ? (isPopup ? activeCandidate.presetId : `${activeCandidate.presetId}:${activeCandidate.itemId}`) : '';
    const candidateLabel = (c) => {
        const displayCount = isPopup ? asArray(c.displays).length : 0;
        const itemName = isPopup
            ? (displayCount > 1 ? t`${displayCount} 款展示样式` : (c.item?.name || t("自定义展示")))
            : (c.item?.name || c.itemId);
        return `${c.preset?.name || c.presetId} / ${itemName}`;
    };
    const options = available.map(c => `<option value="${escapeHtmlAttr(isPopup ? c.presetId : `${c.presetId}:${c.itemId}`)}" data-preset-id="${escapeHtmlAttr(c.presetId)}"${isPopup ? '' : ` data-item-id="${escapeHtmlAttr(c.itemId)}"`}${isSelected(active, c, application) ? ' selected' : ''}>${escapeHtml(candidateLabel(c))}</option>`).join('');
    const selectId = `phone-beautify-${application}-${sheetKey}`;
    const valueText = builtinSelected ? t("内置美化") : activeCandidate ? candidateLabel(activeCandidate) : emptyLabel;
    const title = `${tableName} · ${label}`;
    return {
        row: iosSelectRow({ selectId, label, valueText, sheetTitle: title, ariaLabel: title, deferSync: true, hiddenSelect: false }),
        control: `<select id="${escapeHtmlAttr(selectId)}" class="phone-settings-select" hidden data-content-preset-application="${escapeHtmlAttr(application)}" data-sheet-key="${escapeHtmlAttr(sheetKey)}" data-content-preset-current-value="${escapeHtmlAttr(currentValue)}" aria-label="${escapeHtmlAttr(label)}">
            <option value=""${activeCandidate || builtinSelected ? '' : ' selected'}>${escapeHtml(emptyLabel)}</option>
            ${builtinSceneId ? `<option value="builtin:${escapeHtmlAttr(builtinSceneId)}" data-builtin-scene="${escapeHtmlAttr(builtinSceneId)}"${builtinSelected ? ' selected' : ''}>${t("内置美化")}</option>` : ''}
            ${options}
        </select>`,
    };
}

export function buildBeautifyTemplatePageHtml(viewModel = {}) {
    const presets = asArray(viewModel.presets);
    const tables = asArray(viewModel.tables);
    const status = String(viewModel.status || 'loading');
    const statusHtml = status === 'loading'
        ? `<p class="phone-ios-group-footer" role="status">${t("正在读取模板仓库…")}</p>`
        : status === 'unavailable' || status === 'error'
            ? `<p class="phone-ios-group-footer" role="alert">${t`模板仓库不可用：${escapeHtml(viewModel.error?.message || t("未知错误"))}`}</p>`
            : '';

    const presetCardsHtml = presets.length > 0
        ? presets.map((preset) => {
            const issues = asArray(preset.issues);
            const idAttr = `data-preset-id="${escapeHtmlAttr(preset.id)}"`;
            return `<div class="phone-ios-row">
                <div class="phone-ios-row-label"><span class="phone-ios-row-title" title="${escapeHtmlAttr(preset.name || preset.id)}">${escapeHtml(preset.name || preset.id)}</span>
                    <span class="phone-ios-row-sub">${t`${Number(preset.items?.length || 0)}个模板项`} · ${escapeHtml(preset.id)}</span>
                    ${issues.length ? `<ul class="phone-ios-row-issues">${issues.map(i => `<li><strong>${escapeHtml(i.code || 'issue')}</strong>：${escapeHtml(i.message || '')}</li>`).join('')}</ul>` : ''}
                </div>
                <div class="phone-ios-row-actions">
                    ${iosMiniBtn({ label: t`导出`, attrs: `data-action="export" ${idAttr}` })}
                    ${iosMiniBtn({ label: t`一键应用`, attrs: `data-action="apply-preset" ${idAttr}` })}
                    ${iosMiniBtn({ label: t`删除`, danger: true, attrs: `data-action="delete" ${idAttr} aria-haspopup="dialog"` })}
                </div>
            </div>`;
        }).join('')
        : iosEmptyRow(t("尚未导入玉子美化预设。"));

    const tableCardsHtml = tables.length > 0
        ? tables.map((table) => {
            const pageCandidates = asArray(table.pageCandidates ?? table.candidates);
            const apps = [
                buildApplicationSelect({ application: 'page', label: t("表格美化应用"), emptyLabel: t("默认页面"), sheetKey: table.sheetKey, candidates: pageCandidates, active: table.pageActive ?? table.active, tableName: table.tableName }),
                buildApplicationSelect({ application: 'popup', label: t("弹窗应用"), emptyLabel: t("内置展示"), sheetKey: table.sheetKey, candidates: asArray(table.popupCandidates), active: table.popupActive, tableName: table.tableName }),
                buildApplicationSelect({ application: 'bottom', label: t("底部可视化美化"), emptyLabel: t("默认"), sheetKey: table.sheetKey, candidates: pageCandidates, active: table.bottomActive, builtinSceneId: table.presentation === 'theater' ? table.sceneId : '', tableName: table.tableName }),
            ];
            return iosGroup({
                body: `<div class="phone-ios-row"><strong class="phone-ios-row-label">${escapeHtml(table.tableName || table.sheetKey)}</strong></div>`
                    + apps.map(a => a.row).join('') + apps.map(a => a.control).join(''),
            });
        }).join('')
        : iosGroup({ body: iosEmptyRow(t("没有可配置的真实表。")) });

    const qq = viewModel.qq || { bindings: {}, presets: [] };
    const qqApps = ['theme', 'popup'].map((kind) => {
        const label = kind === 'theme' ? t('主题应用') : t('弹窗应用');
        const fallback = kind === 'theme' ? t('默认主题（保留个人装饰）') : t('内置通知样式');
        const candidates = asArray(qq.presets).filter(p => p.qq?.[kind]);
        const active = candidates.find(p => qq.bindings?.[kind] === p.id);
        const selectId = `phone-beautify-qq-${kind}`;
        const options = candidates.map(p => `<option value="${escapeHtmlAttr(p.id)}"${active === p ? ' selected' : ''}>${escapeHtml(p.name || p.id)}</option>`).join('');
        return {
            row: iosSelectRow({ selectId, label, valueText: active?.name || active?.id || fallback, sheetTitle: `QQ · ${label}`, ariaLabel: `QQ · ${label}`, deferSync: true, hiddenSelect: false }),
            control: `<select id="${selectId}" class="phone-settings-select" hidden data-qq-preset-application="${kind}" data-content-preset-current-value="${escapeHtmlAttr(active?.id || '')}" aria-label="QQ ${label}"><option value=""${active ? '' : ' selected'}>${fallback}</option>${options}</select>`,
        };
    });

    const bodyHtml = [
        statusHtml,
        iosGroup({ header: t("完整预设"), body: iosActionRow({ label: t`导入预设`, attrs: 'data-action="import"' }) }),
        iosGroup({ body: presetCardsHtml, footer: t("可一键应用预设，也可在下方分别选择美化；未涉及的应用保持不变。") }),
        `<h2 class="phone-ios-group-header">${t("表格应用")}</h2>`,
        tableCardsHtml,
        iosGroup({
            body: `<div class="phone-ios-row"><strong class="phone-ios-row-label">QQ</strong></div>`
                + qqApps.map(a => a.row).join('') + qqApps.map(a => a.control).join(''),
            footer: t('主题与通知独立应用；恢复默认不清除个人装饰。'),
        }),
        iosGroup({
            body: iosActionRow({ label: t`全部恢复页面默认`, danger: true, attrs: 'data-action="clear-all-page" aria-haspopup="dialog"' })
                + iosActionRow({ label: t`全部清空弹窗应用`, danger: true, attrs: 'data-action="clear-all-popup" aria-haspopup="dialog"' })
                + iosActionRow({ label: t`全部恢复底部默认`, danger: true, attrs: 'data-action="clear-all-bottom" aria-haspopup="dialog"' }),
            footer: t("底部可视化美化独立选择，重开面板后生效。"),
        }),
    ].join('');

    return buildSettingsPageFrame({
        title: t("模板工坊"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page',
        bodyHtml,
    });
}
