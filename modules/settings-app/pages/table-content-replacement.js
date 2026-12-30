import { t } from '../../i18n/index.js';
import { normalizeTableContentReplacementSettings } from '../../table-content-replacement/config.js';
import { buildTableContentReplacementPageHtml } from '../layout/frame.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { asArray, asRawText, asText, createCleanupBag, createUniqueId } from '../ui/page-helpers.js';

const cloneConfig = value => normalizeTableContentReplacementSettings(value);
const findTableRule = (config, mappingId) => config.tableRules.find(a => asText(a?.mappingId) === asText(mappingId)) || null;
const getRuleList = (config, scope, mappingId) => (scope === 'table' ? findTableRule(config, mappingId)?.rules || null : config.global.rules);

function createNewRule(prefix, existingRules = []) {
    return { id: createUniqueId(prefix, new Set(existingRules.map(r => asText(r?.id)).filter(Boolean))), source: '', target: '' };
}

function createNewMapping(table, existingMappings = []) {
    return {
        mappingId: createUniqueId('mapping', new Set(existingMappings.map(m => asText(m?.mappingId)).filter(Boolean))),
        sheetKey: asText(table?.sheetKey),
        tableNameSnapshot: asText(table?.tableName || table?.name),
        enabled: false,
        rules: [createNewRule('table_rule')],
    };
}

function clearScopeError(errors, scope, mappingId) {
    const next = { ...errors, global: scope === 'global' ? [] : errors.global, mappings: { ...(errors.mappings || {}) } };
    if (scope === 'table') delete next.mappings[asText(mappingId)];
    return next;
}

function mergeSavedScope(draft, savedConfig, kind, mappingId) {
    const next = cloneConfig(draft), saved = cloneConfig(savedConfig);
    if (kind === 'global') { next.global = saved.global; return next; }
    const safeId = asText(mappingId);
    const savedArea = findTableRule(saved, safeId);
    const index = next.tableRules.findIndex(a => asText(a?.mappingId) === safeId);
    if (savedArea && index >= 0) next.tableRules[index] = savedArea;
    else if (savedArea) next.tableRules.push(savedArea);
    return next;
}

function getResultErrorMessage(result, fallback) {
    const code = asText(result?.code);
    if (code === 'settings_save_failed') return t("设置保存失败，请稍后重试。");
    if (code === 'mapping_missing') return t("找不到要保存的单表区域。");
    if (code === 'apply_failed' || code === 'table_data_unavailable') return t("规则已保存，但当前表格暂时无法应用。");
    return asText(result?.message) || fallback;
}

export function createTableContentReplacementPage(ctx) {
    const service = ctx.tableContentReplacementSettingsService;
    const initialConfig = typeof service?.readConfig === 'function' ? service.readConfig() : normalizeTableContentReplacementSettings(null);
    const state = {
        status: 'loading', error: null, tables: [], tableRules: [],
        activeConfig: cloneConfig(initialConfig), draft: cloneConfig(initialConfig),
        errors: { global: [], mappings: {} }, busy: false,
    };
    const bag = createCleanupBag({ runtime: ctx.pageRuntime });
    let active = false, generation = 0;

    const isActive = token => active && (token === undefined || token === generation);
    const notify = (message, isError = false) => ctx.showToast?.(ctx.container, message, isError, ctx.pageRuntime);

    const repaint = () => {
        if (typeof ctx.rerenderTableContentReplacementKeepScroll === 'function') ctx.rerenderTableContentReplacementKeepScroll();
        else paint();
    };

    const mutateRules = (scope, mappingId, mutator) => {
        const rules = getRuleList(state.draft, scope, mappingId);
        if (!rules || mutator(rules) === false) return;
        state.errors = clearScopeError(state.errors, scope, mappingId);
        repaint();
    };

    const saveArea = async (kind, mappingId = '') => {
        if (!isActive() || state.busy) return;
        const area = kind === 'global' ? state.draft.global : findTableRule(state.draft, mappingId);
        if (!area) return;
        state.busy = true; repaint();
        let result;
        try { result = await service.saveArea({ kind, mappingId, config: cloneConfig(state.draft) }); }
        catch { result = { ok: false, code: 'settings_save_failed', errors: [] }; }
        if (!isActive()) return;
        state.busy = false;
        if (result?.config) {
            state.activeConfig = mergeSavedScope(state.activeConfig, result.config, kind, mappingId);
            state.draft = mergeSavedScope(state.draft, result.config, kind, mappingId);
        }
        if (result?.ok === true) {
            state.errors = clearScopeError(state.errors, kind === 'global' ? 'global' : 'table', mappingId);
            repaint();
            const count = Number(result.changedCellCount) || 0;
            if (count > 0) notify(t`已替换 ${count} 个单元格`);
            return;
        }
        if (result?.code === 'validation_failed') {
            const validationErrors = asArray(result.errors);
            state.errors = kind === 'global'
                ? { ...state.errors, global: validationErrors }
                : { ...state.errors, mappings: { ...(state.errors.mappings || {}), [asText(mappingId)]: { rules: validationErrors } } };
            repaint();
            return;
        }
        repaint();
        notify(getResultErrorMessage(result, t("保存表格内容替换规则失败。")), true);
    };

    const requestSave = (kind, mappingId = '') => {
        const area = kind === 'global' ? state.draft.global : findTableRule(state.draft, mappingId);
        if (!area) return;
        const emptyTargetCount = asArray(area.rules).filter(r => asRawText(r?.source).length > 0 && asRawText(r?.target).length === 0).length;
        if (emptyTargetCount <= 0) { void saveArea(kind, mappingId); return; }
        showConfirmDialog(
            ctx.container, t("确认删除匹配文本？"),
            t`本区域有 ${emptyTargetCount} 条规则的“替换为”为空，保存后会删除匹配到的文字。是否继续？`,
            () => void saveArea(kind, mappingId), t("继续保存"), t("取消"), ctx.pageRuntime,
        );
    };

    const deleteTable = (mappingId) => {
        if (state.busy) return;
        const area = findTableRule(state.draft, mappingId);
        if (!area) return;
        const safeId = asText(mappingId);
        showConfirmDialog(
            ctx.container, t("移除这张表的替换规则？"),
            t`将移除“${asText(area.tableNameSnapshot) || asText(area.sheetKey) || t("此表")}”的规则。已经替换的文字不会还原。`,
            async () => {
                if (!isActive() || state.busy) return;
                const nextDraft = cloneConfig(state.draft);
                nextDraft.tableRules = nextDraft.tableRules.filter(i => asText(i?.mappingId) !== safeId);
                state.busy = true; repaint();
                let result;
                try { result = await service.deleteArea({ mappingId, config: nextDraft }); }
                catch { result = { ok: false, code: 'settings_save_failed' }; }
                if (!isActive()) return;
                state.busy = false;
                if (result?.ok === true) {
                    if (result?.config) state.activeConfig = cloneConfig(result.config);
                    else {
                        const nextActive = cloneConfig(state.activeConfig);
                        nextActive.tableRules = nextActive.tableRules.filter(i => asText(i?.mappingId) !== safeId);
                        state.activeConfig = nextActive;
                    }
                    state.draft = nextDraft;
                    state.tableRules = state.tableRules.filter(i => asText(i?.mappingId) !== safeId);
                    state.errors = clearScopeError(state.errors, 'table', safeId);
                    repaint();
                    notify(t("单表替换区域已删除"));
                    return;
                }
                repaint();
                notify(getResultErrorMessage(result, t("删除单表替换区域失败。")), true);
            }, t("确认删除"), t("取消"), ctx.pageRuntime,
        );
    };

    const handleClick = (event) => {
        const target = event?.target;
        if (!target || typeof target.closest !== 'function') return;
        if (target.closest('.phone-nav-back')) { ctx.state.mode = 'home'; ctx.render(); return; }
        const control = target.closest('[data-action]');
        if (!control) return;
        const action = asText(control.dataset?.action);
        const scope = control.dataset?.areaScope === 'table' ? 'table' : 'global';
        const mappingId = asText(control.dataset?.mappingId), ruleId = asText(control.dataset?.ruleId);
        if (action === 'add-global-rule' || action === 'add-table-rule') {
            const targetScope = action === 'add-table-rule' ? 'table' : 'global';
            return mutateRules(targetScope, mappingId, rules => { rules.push(createNewRule(targetScope === 'table' ? 'table_rule' : 'global_rule', rules)); });
        }
        if (action === 'delete-rule') return mutateRules(scope, mappingId, (rules) => {
            const idx = rules.findIndex(r => asText(r?.id) === ruleId);
            if (idx < 0) return false;
            rules.splice(idx, 1);
        });
        if (action === 'move-rule-up' || action === 'move-rule-down') return mutateRules(scope, mappingId, (rules) => {
            const idx = rules.findIndex(r => asText(r?.id) === ruleId);
            const nextIdx = action === 'move-rule-up' ? idx - 1 : idx + 1;
            if (idx < 0 || nextIdx < 0 || nextIdx >= rules.length) return false;
            [rules[idx], rules[nextIdx]] = [rules[nextIdx], rules[idx]];
        });
        if (action === 'delete-table') return deleteTable(mappingId);
        if (action === 'save-global') return requestSave('global', '');
        if (action === 'save-table') return requestSave('table', mappingId);
    };

    const handleInput = (event) => {
        const control = event?.target?.closest?.('[data-action="update-rule"]');
        if (!control) return;
        const field = asText(control.dataset?.field);
        if (field !== 'source' && field !== 'target') return;
        const scope = control.dataset?.areaScope === 'table' ? 'table' : 'global';
        const mappingId = asText(control.dataset?.mappingId);
        const rule = getRuleList(state.draft, scope, mappingId)?.find(r => asText(r?.id) === asText(control.dataset?.ruleId));
        if (!rule) return;
        rule[field] = asRawText(event.target.value);
        state.errors = clearScopeError(state.errors, scope, mappingId);
    };

    const handleChange = (event) => {
        const target = event?.target;
        if (!target || typeof target.closest !== 'function') return;
        if (target.id === 'phone-table-content-replacement-table-select') {
            const sheetKey = asText(target.value);
            if (!sheetKey || state.busy || state.draft.tableRules.some(a => asText(a?.sheetKey) === sheetKey)) return;
            const table = state.tables.find(item => asText(item?.sheetKey) === sheetKey);
            if (!table || (asText(table.status) || 'available') !== 'available') return;
            const mapping = createNewMapping(table, state.draft.tableRules);
            state.draft.tableRules.push(mapping);
            ctx.render();
            ctx.container.querySelector(`#phone-table-content-replacement-mapping-enabled-${CSS.escape(mapping.mappingId)}`)?.focus();
            return;
        }
        const action = asText(target.dataset?.action);
        if (action === 'toggle-global') state.draft.global.enabled = target.checked === true;
        else if (action === 'toggle-table') {
            const area = findTableRule(state.draft, asText(target.dataset?.mappingId));
            if (area) area.enabled = target.checked === true;
        }
    };

    function paint() {
        if (!isActive()) return;
        bag.dispose();
        ctx.container.innerHTML = buildTableContentReplacementPageHtml({
            status: state.status, error: state.error, config: state.draft, activeConfig: state.activeConfig,
            tables: state.tables, tableRules: state.tableRules, errors: state.errors, busy: state.busy,
        });
        const sel = ctx.container.querySelector('#phone-table-content-replacement-table-select');
        if (sel) sel.selectedIndex = -1;
        bag.bind(ctx.container, 'click', handleClick);
        bag.bind(ctx.container, 'input', handleInput);
        bag.bind(ctx.container, 'change', handleChange);
        bag.add(bindSettingsGroupedControls(ctx.container, ctx.pageRuntime, () => isActive() && !state.busy));
    }

    async function load() {
        const token = ++generation;
        state.status = 'loading'; state.error = null; repaint();
        let viewModel;
        try { viewModel = await service.loadViewModel(); }
        catch (error) { viewModel = { status: 'error', error, config: state.draft, tables: [], tableRules: [], errors: {} }; }
        if (!isActive(token)) return;
        state.status = asText(viewModel?.status) || 'error';
        state.error = viewModel?.error || null;
        state.tables = asArray(viewModel?.tables);
        state.tableRules = asArray(viewModel?.tableRules);
        state.activeConfig = cloneConfig(viewModel?.config || state.activeConfig);
        state.draft = cloneConfig(state.activeConfig);
        state.errors = { global: [], mappings: {} };
        repaint();
    }

    return {
        mount() { active = true; paint(); void load(); },
        update() { paint(); },
        dispose() { active = false; generation += 1; bag.dispose(); },
    };
}

export function renderTableContentReplacementPage(ctx) {
    const page = createTableContentReplacementPage(ctx);
    page.mount();
    ctx.pageRuntime?.registerCleanup?.(() => page.dispose());
}
