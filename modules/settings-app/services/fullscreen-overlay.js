import { t } from '../../i18n/index.js';
import { getPhoneSettings as getStoredPhoneSettings, savePhoneSetting as persistPhoneSetting } from '../../settings.js';
import { getTableDataAsync } from '../../phone-core/data-api.js';
import { buildTableNavigationCatalog } from '../../table-navigation/catalog.js';
import {
    FULLSCREEN_OVERLAY_DEFAULTS,
    FULLSCREEN_OVERLAY_SETTING_KEY,
    SCROLLING_BARRAGE_MODEL_ID,
    TABLE_POPUP_MODEL_ID,
    normalizeFullscreenOverlaySettings,
} from '../../fullscreen-overlay/settings.js';
import { buildOverlaySourceCatalog } from '../../fullscreen-overlay/source-catalog.js';
import { createOverlaySourceRegistry } from '../../fullscreen-overlay/source-registry.js';
import { createLiveTableSourceAdapter } from '../../fullscreen-overlay/sources/live-table.js';
import { createQQFullscreenOverlaySourceAdapter } from '../../fullscreen-overlay/sources/qq.js';
import { createGenericTableSourceAdapter } from '../../fullscreen-overlay/sources/generic-table.js';
import { createContentPresetDisplaySourceAdapter } from '../../fullscreen-overlay/sources/content-preset-display.js';
import { asArray, asText, cloneJson, isPlainObject } from '../ui/page-helpers.js';

export {
    FULLSCREEN_OVERLAY_DEFAULTS,
    FULLSCREEN_OVERLAY_SETTING_KEY,
    SCROLLING_BARRAGE_MODEL_ID,
    TABLE_POPUP_MODEL_ID,
    normalizeFullscreenOverlaySettings,
};

const uniqueIds = value => [...new Set(asArray(value).map(v => asText(v)).filter(Boolean))];

function mergeOrder(requestedOrder, physicalOrder) {
    const allowed = new Set(uniqueIds(physicalOrder));
    const merged = uniqueIds(requestedOrder).filter(key => allowed.has(key));
    allowed.forEach((key) => { if (!merged.includes(key)) merged.push(key); });
    return merged;
}

function mergeCatalogWithNavigation(navigationCatalog, sourceEntries) {
    const navByKey = new Map(navigationCatalog.map(entry => [asText(entry?.sheetKey), entry]));
    const merged = [], seen = new Set();
    asArray(sourceEntries).forEach((entry) => {
        const sheetKey = asText(entry?.sheetKey);
        if (!sheetKey || seen.has(sheetKey)) return;
        const nav = navByKey.get(sheetKey) || {};
        merged.push({ ...nav, ...entry, sheetKey, tableName: asText(entry?.tableName || nav?.tableName) || sheetKey });
        seen.add(sheetKey);
    });
    navigationCatalog.forEach((nav) => { if (!seen.has(nav.sheetKey)) merged.push(nav); });
    return merged;
}

async function resolveSourceCatalog({ sourceCatalog, rawData, config, navigationCatalog, registry }) {
    const builder = typeof sourceCatalog === 'function'
        ? sourceCatalog
        : [sourceCatalog?.buildOverlaySourceCatalog, sourceCatalog?.buildSourceCatalog, sourceCatalog?.buildCatalog, sourceCatalog?.listSources]
            .find(fn => typeof fn === 'function') || null;
    if (builder) {
        try {
            const result = await builder.call(sourceCatalog, rawData, navigationCatalog, { settings: config, registry });
            const list = Array.isArray(result) ? result : (Array.isArray(result?.sources) ? result.sources : result?.tables);
            if (Array.isArray(list)) return mergeCatalogWithNavigation(navigationCatalog, list);
        } catch { /* fall back to default catalog */ }
    }
    return mergeCatalogWithNavigation(navigationCatalog, buildOverlaySourceCatalog(rawData, config, registry));
}

function resolveAvailability(entry) {
    const status = asText(entry?.status).toLowerCase();
    if (entry?.supported === true || status === 'available' || status === 'ready') return 'available';
    if (['format_mismatch', 'invalid_format', 'missing_fields'].includes(status) || asText(entry?.tableName) === '直播表') return 'format_mismatch';
    return 'unsupported';
}

function buildStatusLabel(entry, availability) {
    const custom = asText(entry?.statusLabel || entry?.label);
    if (custom) return custom;
    if (availability === 'available') return entry?.modelId === TABLE_POPUP_MODEL_ID ? t("普通表格弹窗") : t("横向滚动弹幕");
    return availability === 'format_mismatch' ? t("格式不匹配") : t("暂未适配");
}

function buildTableViewModels(sourceCatalog, normalizedConfig, sort = false) {
    const enabledMap = normalizedConfig.sourceEnabledBySheetKey || {};
    const modelMap = normalizedConfig.sourceModelBySheetKey || {};
    const models = asArray(sourceCatalog).map((entry) => {
        const availability = resolveAvailability(entry);
        const sheetKey = asText(entry?.sheetKey);
        const explicitEnabled = enabledMap[sheetKey];
        const modelIds = asArray(entry?.modelIds).map(v => asText(v)).filter(Boolean);
        const requestedModel = asText(modelMap[sheetKey]);
        const modelId = modelIds.includes(requestedModel) ? requestedModel : asText(entry?.modelId);
        const resolved = { ...entry, modelId, modelIds };
        return {
            ...resolved,
            sheetKey,
            tableName: asText(entry?.tableName) || sheetKey || t("未命名表格"),
            availability,
            enabled: availability === 'available' && (typeof explicitEnabled === 'boolean' ? explicitEnabled : entry?.enabled === true),
            statusLabel: buildStatusLabel(resolved, availability),
        };
    });
    return sort
        ? models.sort((a, b) => normalizedConfig.sourceOrder.indexOf(a.sheetKey) - normalizedConfig.sourceOrder.indexOf(b.sheetKey))
        : models;
}

function reconcileConfigWithCatalog(config, tables, physicalOrder) {
    const normalized = normalizeFullscreenOverlaySettings(config);
    const sourceEnabledBySheetKey = {};
    const sourceModelBySheetKey = {};
    tables.forEach((table) => {
        const explicit = normalized.sourceEnabledBySheetKey[table.sheetKey];
        sourceEnabledBySheetKey[table.sheetKey] = table.availability === 'available'
            && (typeof explicit === 'boolean' ? explicit : table.enabled === true);
        if (table.availability === 'available') {
            const modelIds = asArray(table.modelIds).map(v => asText(v)).filter(Boolean);
            const requested = asText(normalized.sourceModelBySheetKey[table.sheetKey]);
            sourceModelBySheetKey[table.sheetKey] = modelIds.includes(requested)
                ? requested : (asText(table.modelId) || modelIds[0] || TABLE_POPUP_MODEL_ID);
        }
    });
    return normalizeFullscreenOverlaySettings({
        ...normalized,
        sourceEnabledBySheetKey,
        sourceOrder: mergeOrder(normalized.sourceOrder, physicalOrder),
        sourceModelBySheetKey,
    });
}

const findAction = (actions, names) => names.map(name => actions?.[name]).find(fn => typeof fn === 'function') || null;
const buildErrorViewModel = (config, error) => ({
    status: 'error',
    error: { code: asText(error?.code) || 'table_data_unavailable', message: asText(error?.message) || t("当前无法读取表格目录。") },
    config: cloneJson(config),
    tables: [],
    eyeDropperSupported: typeof globalThis?.EyeDropper === 'function',
});

export function createFullscreenOverlaySettingsService(options = {}) {
    const getPhoneSettings = typeof options.getPhoneSettings === 'function' ? options.getPhoneSettings : getStoredPhoneSettings;
    const savePhoneSetting = typeof options.savePhoneSetting === 'function' ? options.savePhoneSetting : persistPhoneSetting;
    const tableReader = typeof options.tableReader === 'function' ? options.tableReader : getTableDataAsync;
    const registry = options.sourceRegistry || createOverlaySourceRegistry([
        createLiveTableSourceAdapter(),
        createQQFullscreenOverlaySourceAdapter(),
        createGenericTableSourceAdapter(),
        createContentPresetDisplaySourceAdapter(),
    ]);
    const sourceCatalog = options.sourceCatalog || null;
    const overlayActions = isPlainObject(options.overlayActions)
        ? options.overlayActions
        : (isPlainObject(options.runtimeActions) ? options.runtimeActions : {});
    let lastTables = [], lastPhysicalOrder = [], runtimeModulePromise = null;

    const readStoredConfig = () => normalizeFullscreenOverlaySettings(getPhoneSettings()?. [FULLSCREEN_OVERLAY_SETTING_KEY]);
    const normalizeAgainstCatalog = config => reconcileConfigWithCatalog(config, lastTables, lastPhysicalOrder);
    const loadRuntimeModule = () => (runtimeModulePromise ||= import('../../fullscreen-overlay/index.js').catch(() => null));

    const resolveRuntimeAction = async (injectedNames, moduleNames) => {
        const injected = findAction(overlayActions, injectedNames);
        if (injected) return { action: injected, owner: overlayActions };
        const runtimeModule = await loadRuntimeModule();
        const seam = runtimeModule?.fullscreenOverlayActions;
        const seamAction = findAction(seam, injectedNames);
        if (seamAction) return { action: seamAction, owner: seam };
        const fallback = findAction(runtimeModule, moduleNames);
        return fallback ? { action: fallback, owner: runtimeModule } : null;
    };

    async function loadViewModel() {
        const storedConfig = readStoredConfig();
        let rawData;
        try { rawData = await tableReader(); }
        catch (error) { return buildErrorViewModel(storedConfig, error); }
        if (!isPlainObject(rawData)) return buildErrorViewModel(storedConfig, null);

        const catalog = await resolveSourceCatalog({
            sourceCatalog, rawData, config: storedConfig,
            navigationCatalog: buildTableNavigationCatalog(rawData), registry,
        });
        const sourceOrder = catalog.map(source => source.sheetKey);
        const tables = buildTableViewModels(catalog, storedConfig);
        const config = reconcileConfigWithCatalog(storedConfig, tables, sourceOrder);
        lastTables = buildTableViewModels(tables, config, true);
        lastPhysicalOrder = sourceOrder;
        return {
            status: 'ready',
            error: null,
            config: cloneJson(config),
            tables: cloneJson(lastTables),
            eyeDropperSupported: typeof globalThis?.EyeDropper === 'function',
        };
    }

    async function saveConfig(config) {
        const normalized = normalizeAgainstCatalog(config);
        try {
            if (await savePhoneSetting(FULLSCREEN_OVERLAY_SETTING_KEY, normalized) === false) {
                return { ok: false, code: 'settings_save_failed', config: cloneJson(normalized) };
            }
            const refresh = await resolveRuntimeAction(['refreshSettings', 'refreshFullscreenOverlaySettings'], ['refreshFullscreenOverlaySettings']);
            try { await refresh?.action?.call(refresh.owner, normalized); } catch {}
            lastTables = buildTableViewModels(lastTables, normalized, true);
            return { ok: true, code: '', config: cloneJson(normalized), tables: cloneJson(lastTables) };
        } catch {
            return { ok: false, code: 'settings_save_failed', config: cloneJson(normalized) };
        }
    }

    async function testSelectedSources(config) {
        const normalized = normalizeAgainstCatalog(config);
        if (!normalized.enabled) return { ok: false, code: 'disabled', config: cloneJson(normalized) };
        const sourceSheetKeys = normalized.sourceOrder.filter(k => normalized.sourceEnabledBySheetKey[k] === true);
        if (!sourceSheetKeys.length) return { ok: false, code: 'no_enabled_sources', config: cloneJson(normalized) };
        const runtimeAction = await resolveRuntimeAction(['testSources', 'testSelectedSources', 'test'], ['testFullscreenOverlaySelectedSources']);
        if (!runtimeAction) return { ok: false, code: 'runtime_unavailable', config: cloneJson(normalized) };
        try {
            const result = await runtimeAction.action.call(runtimeAction.owner, { sourceSheetKeys, config: cloneJson(normalized), settings: cloneJson(normalized) });
            return { ok: result?.ok !== false, code: asText(result?.code || result?.reason), config: cloneJson(normalized) };
        } catch {
            return { ok: false, code: 'test_failed', config: cloneJson(normalized) };
        }
    }

    async function clearOverlay() {
        const runtimeAction = await resolveRuntimeAction(['clear', 'clearOverlay'], ['clearFullscreenOverlay']);
        if (!runtimeAction) return { ok: false, code: 'runtime_unavailable' };
        try {
            const result = await runtimeAction.action.call(runtimeAction.owner);
            return { ok: result?.ok !== false, code: asText(result?.code) };
        } catch {
            return { ok: false, code: 'clear_failed' };
        }
    }

    return Object.freeze({
        loadViewModel,
        saveConfig,
        testSelectedSources,
        clearOverlay,
        readConfig: () => normalizeAgainstCatalog(readStoredConfig()),
    });
}
