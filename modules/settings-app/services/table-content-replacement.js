import { t } from '../../i18n/index.js';
import { getPhoneSettings as getStoredPhoneSettings, savePhoneSetting as persistPhoneSetting } from '../../settings.js';
import { getSheetKeys, getTableDataAsync } from '../../phone-core/data-api.js';
import { normalizeTableContentReplacementSettings } from '../../table-content-replacement/config.js';
import { validateReplacementRules } from '../../table-content-replacement/rules.js';
import { asArray, asRawText, asText, cloneJson, isPlainObject } from '../ui/page-helpers.js';

const RULE_ERROR_MESSAGES = Object.freeze({
    source_empty: '原词不能为空；如果需要匹配空白，请至少输入一个空格或换行。',
    source_target_equal: '原词与替换词不能完全相同。',
    target_contains_source: '替换词不能包含原词，避免同一轮替换不断膨胀。',
    duplicate_source: '同一区域内不能重复使用相同原词。',
});

function buildTables(rawData) {
    let sheetKeys = [];
    try { sheetKeys = getSheetKeys(rawData); } catch {}
    return sheetKeys.map((sheetKey, orderIndex) => {
        const sheet = isPlainObject(rawData?.[sheetKey]) ? rawData[sheetKey] : {};
        const content = asArray(sheet.content);
        const hasHeaderRow = Array.isArray(content[0]);
        return {
            sheetKey,
            tableName: asText(sheet.name) || sheetKey,
            orderIndex,
            status: hasHeaderRow ? 'available' : 'missing_header_row',
            headers: hasHeaderRow ? content[0].map(asRawText) : [],
            rowCount: hasHeaderRow ? Math.max(0, content.length - 1) : 0,
        };
    });
}

function buildResolvedTableRules(config, tables) {
    const tableByKey = new Map(tables.map(table => [asText(table.sheetKey), table]));
    return config.tableRules.map((area) => {
        const table = tableByKey.get(asText(area.sheetKey)) || null;
        return {
            ...area,
            tableName: table?.tableName || area.tableNameSnapshot || area.sheetKey,
            status: table?.status || 'missing',
            headers: asArray(table?.headers).slice(),
            rowCount: Number.isFinite(Number(table?.rowCount)) ? Number(table.rowCount) : 0,
        };
    });
}

function mergeSelectedArea(currentConfig, draftConfig, kind, mappingId) {
    const nextConfig = normalizeTableContentReplacementSettings(currentConfig);
    const normalizedDraft = normalizeTableContentReplacementSettings(draftConfig);
    if (kind === 'global') {
        nextConfig.global = cloneJson(normalizedDraft.global);
        return nextConfig;
    }
    const safeId = asText(mappingId);
    const draftArea = normalizedDraft.tableRules.find(a => asText(a.mappingId) === safeId);
    if (!draftArea) return null;
    const index = nextConfig.tableRules.findIndex(a => asText(a.mappingId) === safeId);
    if (index < 0) nextConfig.tableRules.push(cloneJson(draftArea));
    else nextConfig.tableRules[index] = cloneJson(draftArea);
    return nextConfig;
}

const buildFailure = (code, errors = []) => ({
    ok: false,
    code,
    errors: asArray(errors).map(error => ({ ...error, message: RULE_ERROR_MESSAGES[error?.code] || t("规则内容无效。") })),
    changedCellCount: 0,
    tableCount: 0,
});

export function createTableContentReplacementSettingsService(options = {}) {
    const getPhoneSettings = typeof options.getPhoneSettings === 'function' ? options.getPhoneSettings : getStoredPhoneSettings;
    const savePhoneSetting = typeof options.savePhoneSetting === 'function' ? options.savePhoneSetting : persistPhoneSetting;
    const tableReader = typeof options.tableReader === 'function' ? options.tableReader : getTableDataAsync;
    const replacementService = isPlainObject(options.replacementService) ? options.replacementService : {};

    const readConfig = (override) => normalizeTableContentReplacementSettings(
        isPlainObject(override) ? override : getPhoneSettings()?.tableContentReplacement,
    );

    async function loadViewModel(input = {}) {
        const config = readConfig(input?.config);
        const fail = error => ({ status: 'error', error, config: cloneJson(config), tables: [], tableRules: buildResolvedTableRules(config, []), errors: {} });
        let rawData;
        try { rawData = await tableReader(); }
        catch (error) { return fail(error); }
        if (!isPlainObject(rawData)) return fail({ code: 'table_data_unavailable', message: t("当前无法读取表格目录。") });

        const tables = buildTables(rawData);
        const resolved = buildResolvedTableRules(config, tables);
        const viewConfig = normalizeTableContentReplacementSettings(config);
        viewConfig.tableRules = viewConfig.tableRules.map((area) => {
            const match = resolved.find(i => asText(i.mappingId) === asText(area.mappingId));
            return match?.status === 'available' && asText(match.tableName)
                ? { ...area, tableNameSnapshot: match.tableName } : area;
        });
        return {
            status: 'ready',
            error: null,
            config: cloneJson(viewConfig),
            tables,
            tableRules: buildResolvedTableRules(viewConfig, tables),
            errors: {},
        };
    }

    async function saveArea({ kind = 'global', mappingId = '', config } = {}) {
        const normalizedKind = kind === 'table' ? 'table' : 'global';
        const draftConfig = normalizeTableContentReplacementSettings(config);
        const selectedArea = normalizedKind === 'global'
            ? draftConfig.global
            : draftConfig.tableRules.find(a => asText(a.mappingId) === asText(mappingId));
        const selectedRules = selectedArea?.rules;
        if (normalizedKind === 'table' && !selectedRules) return buildFailure('mapping_missing');

        const validationErrors = validateReplacementRules(selectedRules || []);
        if (validationErrors.length > 0) return buildFailure('validation_failed', validationErrors);

        const nextConfig = mergeSelectedArea(readConfig(), draftConfig, normalizedKind, mappingId);
        if (!nextConfig) return buildFailure('mapping_missing');
        try {
            if (await savePhoneSetting('tableContentReplacement', nextConfig) === false) return buildFailure('settings_save_failed');
        } catch {
            return buildFailure('settings_save_failed');
        }

        let applied = { ok: true, changedCellCount: 0, tableCount: 0 };
        if (selectedArea?.enabled === true && asArray(selectedRules).length > 0 && typeof replacementService.applyArea === 'function') {
            try {
                applied = await replacementService.applyArea(
                    normalizedKind === 'global' ? { kind: 'global' } : { kind: 'table', mappingId: asText(mappingId) },
                );
            } catch {
                applied = { ok: false, code: 'apply_failed', changedCellCount: 0, tableCount: 0 };
            }
        }
        return {
            ...applied,
            ok: applied?.ok !== false,
            config: cloneJson(nextConfig),
            errors: applied?.ok === false ? [{ code: applied.code || 'apply_failed', message: t("应用替换失败。") }] : [],
        };
    }

    async function deleteArea({ mappingId = '' } = {}) {
        const safeId = asText(mappingId);
        if (!safeId) return buildFailure('mapping_missing');
        const nextConfig = normalizeTableContentReplacementSettings(readConfig());
        if (!nextConfig.tableRules.some(a => asText(a.mappingId) === safeId)) {
            return { ok: true, config: cloneJson(nextConfig), changedCellCount: 0, tableCount: 0 };
        }
        nextConfig.tableRules = nextConfig.tableRules.filter(a => asText(a.mappingId) !== safeId);
        try {
            if (await savePhoneSetting('tableContentReplacement', nextConfig) === false) return buildFailure('settings_save_failed');
            return { ok: true, config: cloneJson(nextConfig), changedCellCount: 0, tableCount: 0 };
        } catch {
            return buildFailure('settings_save_failed');
        }
    }

    return Object.freeze({ loadViewModel, saveArea, deleteArea, readConfig: () => readConfig() });
}
