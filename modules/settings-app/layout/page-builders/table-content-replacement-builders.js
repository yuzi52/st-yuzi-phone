import { t } from '../../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../../utils/dom-escape.js';
import { buildSettingsPageFrame } from '../primitives.js';
import { validateReplacementRules } from '../../../table-content-replacement/rules.js';
import {
    CHEVRON_HTML,
    iosActionRow,
    iosGroup,
    iosMiniBtn,
    iosOptionsHtml,
    iosSwitchRow,
} from '../../ui/ios-builders.js';
import { asArray, asObject, asRawText, asText } from '../../ui/page-helpers.js';

const asId = (value, fallback = '') => asText(value) || fallback;

function getRunnableRules(rules) {
    const safeRules = asArray(rules);
    const invalidIndexes = new Set(validateReplacementRules(safeRules).map(e => Number(e?.index)));
    return safeRules.filter((_, index) => !invalidIndexes.has(index));
}

function formatRunningRuleValue(value) {
    const text = asRawText(value);
    return text.length === 0 ? t("（空白）") : text.replace(/\r\n|\r|\n/gu, '↵').replace(/\t/gu, '⇥').replace(/ /gu, '·');
}

function buildRunningRulesSummaryHtml({ config = {}, resolvedTableRules = [] } = {}) {
    const safeConfig = asObject(config);
    const global = asObject(safeConfig.global);
    const groups = [];
    const globalRules = global.enabled === true ? getRunnableRules(global.rules) : [];
    if (globalRules.length > 0) groups.push({ scope: 'global', label: t("全局替换"), rules: globalRules });

    asArray(safeConfig.tableRules).forEach((area) => {
        if (area?.enabled !== true) return;
        const rules = getRunnableRules(area.rules);
        if (!rules.length) return;
        const resolved = asArray(resolvedTableRules).find(i => asId(i?.mappingId) === asId(area?.mappingId));
        groups.push({
            scope: 'table',
            mappingId: asId(area.mappingId),
            label: asText(resolved?.tableName || area.tableNameSnapshot || area.sheetKey) || t("未命名表格"),
            rules,
        });
    });

    const totalRuleCount = groups.reduce((sum, g) => sum + g.rules.length, 0);
    const bodyHtml = groups.length > 0
        ? groups.map(({ scope, mappingId = '', label, rules }) => `
            <div class="phone-ios-row is-block" data-running-rule-scope="${escapeHtmlAttr(scope)}"${scope === 'table' ? ` data-mapping-id="${escapeHtmlAttr(mappingId)}"` : ''}>
                <div class="phone-table-content-replacement-running-group-head">
                    <span class="phone-ios-row-label">${escapeHtml(label)}</span>
                    <span class="phone-ios-row-sub">${t`${rules.length} 条`}</span>
                </div>
                <ol class="phone-table-content-replacement-running-list">${rules.map((rule, index) => `
                    <li class="phone-table-content-replacement-running-item">
                        <span class="phone-table-content-replacement-running-index">${index + 1}</span>
                        <code class="phone-table-content-replacement-running-value">${escapeHtml(formatRunningRuleValue(rule?.source))}</code>
                        <span class="phone-table-content-replacement-running-arrow" aria-hidden="true">→</span>
                        <code class="phone-table-content-replacement-running-value">${escapeHtml(formatRunningRuleValue(rule?.target))}</code>
                    </li>`).join('')}</ol>
            </div>`).join('')
        : `<div class="phone-ios-row"><span class="phone-ios-row-sub">${t("暂无已生效规则。")}</span></div>`;

    return iosGroup({
        header: t`已生效规则`,
        body: `<div class="phone-ios-row"><span class="phone-ios-row-label">${t`合计`}</span><span class="phone-ios-row-value">${t`${totalRuleCount}条`}</span></div>${bodyHtml}`,
    });
}

function buildRuleErrorHtml(error, id = '') {
    if (Array.isArray(error)) return error.map(e => buildRuleErrorHtml(e)).join('');
    const message = asText(error?.message || error?.text);
    return message ? `<div class="phone-table-content-replacement-error"${id ? ` id="${escapeHtmlAttr(id)}"` : ''}>${escapeHtml(message)}</div>` : '';
}

function buildRuleHtml({ rule = {}, index = 0, scope = 'global', mappingId = '', disabled = false, error = null } = {}) {
    const safeScope = scope === 'table' ? 'table' : 'global';
    const ruleId = asId(rule.id, `rule_${index + 1}`);
    const scopeAttr = safeScope === 'table' ? ` data-area-scope="table" data-mapping-id="${escapeHtmlAttr(mappingId)}"` : '';
    const errorId = `replacement-error-${safeScope}-${mappingId}-${ruleId}`;
    const errorHtml = buildRuleErrorHtml(error, errorId);
    const errorAttrs = errorHtml ? ` aria-invalid="true" aria-describedby="${escapeHtmlAttr(errorId)}"` : '';
    const field = (name, label, value) => `<label class="phone-table-content-replacement-field">
        <span class="phone-ios-field-label">${label}</span>
        <textarea class="phone-ios-field" rows="1" data-action="update-rule" data-field="${name}" data-rule-id="${escapeHtmlAttr(ruleId)}"${scopeAttr}${disabled ? ' disabled' : ''}${errorAttrs}>
${escapeHtml(asRawText(value))}</textarea></label>`;

    return `<article class="phone-ios-row is-block phone-table-content-replacement-rule" data-rule-id="${escapeHtmlAttr(ruleId)}" data-rule-index="${index}" data-rule-scope="${safeScope}">
        <div class="phone-table-content-replacement-rule-head">
            <span class="phone-ios-row-label">${t`规则 ${index + 1}`}</span>
            <div class="phone-ios-row-actions">
                ${iosMiniBtn({ label: '↑', disabled: disabled || index <= 0, attrs: `data-action="move-rule-up" data-rule-id="${escapeHtmlAttr(ruleId)}"${scopeAttr} aria-label="${t`上移规则`}"` })}
                ${iosMiniBtn({ label: '↓', disabled, attrs: `data-action="move-rule-down" data-rule-id="${escapeHtmlAttr(ruleId)}"${scopeAttr} aria-label="${t`下移规则`}"` })}
                ${iosMiniBtn({ label: t`删除`, danger: true, disabled, attrs: `data-action="delete-rule" data-rule-id="${escapeHtmlAttr(ruleId)}"${scopeAttr}` })}
            </div>
        </div>
        <div class="phone-table-content-replacement-rule-fields">
            ${field('source', t`原词`, rule.source)}
            <span class="phone-table-content-replacement-running-arrow" aria-hidden="true">→</span>
            ${field('target', t`替换为`, rule.target)}
        </div>
        ${errorHtml}
    </article>`;
}

function buildRulesEditorHtml({ rules = [], scope = 'global', mappingId = '', errors = [], disabled = false } = {}) {
    const safeRules = asArray(rules);
    const errorByIndex = new Map(asArray(errors).map(e => [Number(e?.index), e]));
    const rulesHtml = safeRules.length > 0
        ? safeRules.map((rule, index) => buildRuleHtml({ rule, index, scope, mappingId, disabled, error: errorByIndex.get(index) })).join('')
        : `<div class="phone-ios-row"><span class="phone-ios-row-sub">${t("暂无规则。")}</span></div>`;
    const isTable = scope === 'table';
    return `${rulesHtml}${iosActionRow({
        label: t`添加规则`,
        disabled,
        attrs: `data-action="${isTable ? 'add-table-rule' : 'add-global-rule'}"${isTable ? ` data-area-scope="table" data-mapping-id="${escapeHtmlAttr(mappingId)}"` : ''}`,
    })}`;
}

function buildAreaSwitchHtml({ id, enabled, scope, mappingId = '', disabled = false, sub = '' } = {}) {
    const isTable = scope === 'table';
    return iosSwitchRow({
        id: id || `${isTable ? 'table' : 'global'}-enabled`,
        label: isTable ? t("启用此表替换") : t("启用全局替换"),
        sub,
        checked: enabled === true,
        disabled,
        role: 'switch',
        inputClass: isTable ? 'phone-table-content-replacement-mapping-enabled' : 'phone-table-content-replacement-global-enabled',
        inputAttrs: `data-action="${isTable ? 'toggle-table' : 'toggle-global'}"${isTable ? ` data-area-scope="table" data-mapping-id="${escapeHtmlAttr(mappingId)}"` : ''}`,
    });
}

function buildTableAreaHtml({ area = {}, table = null, errors = {}, busy = false } = {}) {
    const mappingId = asId(area.mappingId, 'mapping_1');
    const unavailable = asId(table?.status, table ? 'available' : 'missing') !== 'available';
    const title = asText(table?.tableName) || asText(area.tableNameSnapshot || area.tableName) || asText(table?.name || area.sheetKey) || t("未命名表格");
    return iosGroup({
        rawHeader: `${escapeHtml(title)}${unavailable ? `<span class="phone-ios-badge is-danger">${t("当前不可用")}</span>` : ''}`,
        groupAttrs: `data-mapping-id="${escapeHtmlAttr(mappingId)}"`,
        footer: unavailable ? t("表格暂不可用，规则保留，恢复后继续生效。") : '',
        body: buildAreaSwitchHtml({ id: `phone-table-content-replacement-mapping-enabled-${mappingId}`, enabled: area.enabled, scope: 'table', mappingId, disabled: busy })
            + buildRulesEditorHtml({ rules: area.rules, scope: 'table', mappingId, errors: asArray(errors?.rules), disabled: busy })
            + iosActionRow({ label: t`保存并应用`, disabled: busy, attrs: `data-action="save-table" aria-describedby="phone-table-content-write-note" data-mapping-id="${escapeHtmlAttr(mappingId)}"` })
            + iosActionRow({ label: t`移除配置`, danger: true, disabled: busy, attrs: `data-action="delete-table" data-mapping-id="${escapeHtmlAttr(mappingId)}"` }),
    });
}

export function buildTableContentReplacementPageHtml(viewModel = {}) {
    const config = asObject(viewModel?.config);
    const activeConfig = viewModel?.activeConfig && typeof viewModel.activeConfig === 'object' ? viewModel.activeConfig : config;
    const global = asObject(config.global);
    const tables = asArray(viewModel.tables);
    const resolvedTableRules = asArray(viewModel.tableRules);
    const tableRules = asArray(config.tableRules).map((area) => {
        const resolved = resolvedTableRules.find(item => asId(item?.mappingId) === asId(area?.mappingId));
        return resolved ? { ...area, tableName: resolved.tableName, status: resolved.status, headers: resolved.headers, rowCount: resolved.rowCount } : area;
    });
    const errors = asObject(viewModel?.errors);
    const busy = viewModel.busy === true;
    const status = asId(viewModel.status, 'ready');
    const mappedKeys = new Set(tableRules.map(a => asId(a?.sheetKey)).filter(Boolean));
    const availableTables = tables.filter(table => !mappedKeys.has(asId(table?.sheetKey)));
    const selectDisabled = !availableTables.some(table => asId(table?.status, 'available') === 'available');
    const globalErrors = asArray(errors.global);

    const statusHtml = status === 'loading'
        ? `<p class="phone-ios-group-footer" role="status">${t("正在读取表格目录…")}</p>`
        : status === 'error'
            ? `<p class="phone-ios-group-footer phone-table-content-replacement-error" role="alert">${t("当前无法读取表格目录；已保存的规则仍会保留。")}</p>`
            : '';

    const tableOptionsHtml = iosOptionsHtml(availableTables.filter(tb => asId(tb?.sheetKey)).map((tb) => {
        const sheetKey = asId(tb.sheetKey);
        const available = asId(tb.status, 'available') === 'available';
        return { value: sheetKey, label: `${asText(tb.tableName || tb.name || sheetKey) || sheetKey}${available ? '' : t("（当前不可用）")}`, disabled: !available, selected: false };
    }));

    const bodyHtml = [
        statusHtml,
        buildRunningRulesSummaryHtml({ config: activeConfig, resolvedTableRules }),
        iosGroup({
            header: t("全局替换"),
            id: 'phone-table-content-replacement-global-section',
            footer: t`启用后，保存会直接替换原表中的文字。关闭或移除规则不会还原原文。`,
            footerId: 'phone-table-content-write-note',
            body: buildAreaSwitchHtml({
                id: 'phone-table-content-replacement-global-enabled',
                enabled: global.enabled,
                scope: 'global',
                disabled: busy,
                sub: t("适用于当前及后续可用的普通数据表，先于单表规则执行。"),
            }) + buildRuleErrorHtml(globalErrors.filter(e => !Number.isInteger(Number(e?.index))))
                + buildRulesEditorHtml({ rules: global.rules, scope: 'global', errors: globalErrors, disabled: busy })
                + iosActionRow({ label: t`保存并应用`, disabled: busy, attrs: 'data-action="save-global" aria-describedby="phone-table-content-write-note"' }),
        }),
        iosGroup({
            header: t("单表替换"),
            id: 'phone-table-content-replacement-table-section',
            footer: t("仅作用于指定表格。"),
            body: `<button type="button" class="phone-ios-row is-tappable" data-settings-select="phone-table-content-replacement-table-select" data-sheet-title="${escapeHtmlAttr(t("选择表格"))}" aria-haspopup="dialog"${selectDisabled || busy ? ' disabled' : ''}>
                <span class="phone-ios-row-label">${t`添加表格`}</span>
                <span class="phone-ios-row-value">${selectDisabled ? t("没有可添加的表格") : CHEVRON_HTML}</span>
            </button><select id="phone-table-content-replacement-table-select" class="phone-settings-select"${selectDisabled || busy ? ' disabled' : ''} hidden>${tableOptionsHtml}</select>`,
        }),
        tableRules.length > 0
            ? tableRules.map(area => buildTableAreaHtml({
                area,
                table: tables.find(tb => asId(tb?.sheetKey) === asId(area?.sheetKey)) || null,
                errors: errors.mappings?.[area.mappingId] || {},
                busy,
            })).join('')
            : iosGroup({ body: `<div class="phone-ios-row"><span class="phone-ios-row-sub">${t("暂无单表配置。")}</span></div>` }),
    ].join('');

    return buildSettingsPageFrame({
        title: t("表格内容词汇替换"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page phone-table-content-replacement-page',
        bodyHtml,
    });
}
