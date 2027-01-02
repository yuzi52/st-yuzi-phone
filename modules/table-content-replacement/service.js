import { getPhoneSettings, subscribePhoneSettingsUpdates } from '../settings.js';
import { getTableData, executeSqlMutationViaApi } from '../phone-core/data-api.js';
import { subscribeTableFillStart, subscribeTableUpdate } from '../phone-core/callbacks.js';
import { asArray, asObject, asText, clampInt, isRecord } from '../utils/value-coercion.js';
import { applyLiteralRulesToTableContent, getValidReplacementRules, isIdentityHeader } from './rules.js';
import { normalizeTableContentReplacementSettings } from './config.js';
import { buildTableReplacementMutation } from './sql.js';

const DEFAULT_DEBOUNCE_MS = 600;

function isSheetEntry(sheetKey, sheet) {
    return asText(sheetKey).startsWith('sheet_')
        && isRecord(sheet)
        && Array.isArray(sheet.content)
        && Array.isArray(sheet.content[0]);
}

function getTrackedKeys(rawData, tracksSheet) {
    if (!isRecord(rawData)) return [];
    return Object.keys(rawData).filter(key => key.startsWith('sheet_')
        && tracksSheet(key, asText(rawData[key]?.name)) && isSheetEntry(key, rawData[key]));
}

function getTableSignature(sheet) {
    if (!isRecord(sheet)) return '';
    try {
        return JSON.stringify({ name: sheet.name ?? '', content: asArray(sheet.content) });
    } catch {
        return '';
    }
}

function getTableSignatures(rawData, tracksSheet) {
    return new Map(getTrackedKeys(rawData, tracksSheet).map(key => [key, getTableSignature(rawData[key])]));
}

function getChangedSheetKeys(previous, next) {
    return Array.from(new Set([...previous.keys(), ...next.keys()]))
        .filter(sheetKey => (previous.get(sheetKey) ?? '') !== (next.get(sheetKey) ?? ''));
}

function getTextColumnIndexes(content) {
    if (!Array.isArray(content) || !Array.isArray(content[0])) return [];
    const rows = content.slice(1).filter(Array.isArray);
    if (rows.length === 0) return [];
    return content[0].reduce((indexes, header, columnIndex) => {
        if (asText(header) && !isIdentityHeader(header) && rows.some(row => typeof row[columnIndex] === 'string')) {
            indexes.push(columnIndex);
        }
        return indexes;
    }, []);
}

function resolveTableEntry(rawData, sheetKey = '', tableNameSnapshot = '') {
    if (!isRecord(rawData)) return null;
    const directKey = asText(sheetKey);
    if (directKey && isSheetEntry(directKey, rawData[directKey])) {
        return { sheetKey: directKey, sheet: rawData[directKey] };
    }
    const expectedName = asText(tableNameSnapshot);
    if (!expectedName) return null;
    const match = Object.entries(rawData).find(([key, sheet]) => (
        isSheetEntry(key, sheet) && asText(sheet.name) === expectedName
    ));
    return match ? { sheetKey: match[0], sheet: match[1] } : null;
}

function getExplicitSheetKeys(event) {
    return isRecord(event) ? [event.sheetKey, event.tableKey, event.key].map(v => asText(v)).filter(Boolean) : [];
}

function safeReadTableData(getter) {
    try {
        const rawData = getter?.();
        return isRecord(rawData) ? rawData : null;
    } catch {
        return null;
    }
}

function mergeSingleSheetEvent(readRawData, event) {
    const explicitSheetKeys = getExplicitSheetKeys(event);
    if (explicitSheetKeys.length === 0 || !Array.isArray(event?.content)) {
        return isRecord(event) && Object.keys(event).some(key => isSheetEntry(key, event[key]))
            ? event : safeReadTableData(readRawData);
    }
    const nextRawData = { ...asObject(safeReadTableData(readRawData)) };
    nextRawData[explicitSheetKeys[0]] = { ...asObject(nextRawData[explicitSheetKeys[0]]), ...event };
    return nextRawData;
}

function createSheetFilter(config) {
    const enabled = area => area.enabled && getValidReplacementRules(area.rules).length > 0;
    if (enabled(config.global)) return () => true;
    const active = new Set(config.tableRules.filter(enabled));
    if (!active.size) return null;
    return (key, name) => active.has(findTableMapping(config, key, name));
}

function findTableMapping(config, sheetKey, tableName) {
    return config.tableRules.find(mapping => (
        asText(mapping?.sheetKey) === sheetKey
        || (asText(mapping?.tableNameSnapshot) !== '' && asText(mapping?.tableNameSnapshot) === tableName)
    )) || null;
}

function mergeReplacementRules(globalRules = [], tableRules = []) {
    if (tableRules.length === 0) return [...globalRules];
    if (globalRules.length === 0) return [...tableRules];
    const overriddenSources = new Set(tableRules.map(rule => rule.source));
    return [
        ...globalRules.filter(rule => !overriddenSources.has(rule.source)),
        ...tableRules,
    ];
}

function safeCall(fn, ...args) {
    try {
        return fn?.(...args);
    } catch {
        return undefined;
    }
}

function safeSubscribe(subscribe, callback) {
    const disposer = safeCall(subscribe, callback);
    return typeof disposer === 'function' ? disposer : null;
}

const defaultDeps = Object.freeze({
    getSettings: () => getPhoneSettings(),
    subscribeSettings: subscribePhoneSettingsUpdates,
    getTableData: () => getTableData(),
    executeSqlMutation: (...args) => executeSqlMutationViaApi(...args),
    subscribeTableUpdate: callback => subscribeTableUpdate(callback),
    subscribeTableFillStart: callback => subscribeTableFillStart(callback),
    setTimeout: (...args) => globalThis.setTimeout(...args),
    clearTimeout: (...args) => globalThis.clearTimeout(...args),
});

export function createTableContentReplacementService(options = {}) {
    let deps = { ...defaultDeps, ...options };
    const debounceMs = clampInt(options.debounceMs, DEFAULT_DEBOUNCE_MS, 0);
    const runtime = {
        started: false,
        generation: 0,
        fillVersion: 0,
        fillActive: false,
        debounceTimer: null,
        unsubscribeSettings: null,
        unsubscribeUpdate: null,
        unsubscribeFillStart: null,
        lastTableSignatures: null, // null 表示未跟踪；空 Map 仍是已启用的空表基线。
        tracksSheet: null,
        pendingSheetKeys: new Set(),
        selfWrittenSignatures: new Map(),
    };
    let executionTail = Promise.resolve();

    function clearDebounceTimer() {
        if (runtime.debounceTimer === null) return;
        safeCall(deps.clearTimeout, runtime.debounceTimer);
        runtime.debounceTimer = null;
    }

    function enqueueSheetRun(sheetKeys) {
        const { generation, fillVersion } = runtime;
        const canWrite = () => generation === runtime.generation && fillVersion === runtime.fillVersion && !runtime.fillActive;
        const next = executionTail.then(() => runForSheetKeys(sheetKeys, canWrite));
        executionTail = next.catch(() => undefined);
        return next;
    }

    function readConfig() {
        return normalizeTableContentReplacementSettings(safeCall(deps.getSettings)?.tableContentReplacement);
    }

    async function runForSheetKeys(sheetKeys, canWrite) {
        if (!canWrite()) return { ok: false, changedCellCount: 0, tableCount: 0, code: 'cancelled' };
        const rawData = safeReadTableData(deps.getTableData);
        if (!rawData) return { ok: false, changedCellCount: 0, tableCount: 0, code: 'table_data_unavailable' };

        const config = readConfig();
        let changedCellCount = 0;
        let tableCount = 0;
        let globalRules;

        for (const requestedSheetKey of sheetKeys) {
            const preMapping = findTableMapping(config, requestedSheetKey, asText(rawData[requestedSheetKey]?.name));
            const entry = resolveTableEntry(rawData, requestedSheetKey, preMapping?.tableNameSnapshot);
            if (!entry) continue;

            globalRules ??= config.global.enabled ? getValidReplacementRules(config.global.rules) : [];
            const mapping = findTableMapping(config, asText(entry.sheetKey), asText(entry.sheet?.name));
            const tableRules = mapping?.enabled ? getValidReplacementRules(mapping.rules) : [];
            const rules = mergeReplacementRules(globalRules, tableRules);
            if (rules.length === 0) continue;

            const content = entry.sheet.content;
            const expected = applyLiteralRulesToTableContent(content, rules);
            if (expected.changedCellCount <= 0) continue;

            const mutation = buildTableReplacementMutation({
                tableName: entry.sheetKey,
                headers: content[0],
                textColumnIndexes: getTextColumnIndexes(content),
                ddl: entry.sheet.sourceData?.ddl,
                rules,
            });
            if (!mutation) continue;

            let result;
            try {
                result = await deps.executeSqlMutation(mutation.sql, mutation.params, {
                    targetSheetKeys: [entry.sheetKey],
                    silent: true,
                }, canWrite);
            } catch {
                return { ok: false, changedCellCount, tableCount, code: 'mutation_failed' };
            }
            if (!result?.ok) {
                return { ok: false, changedCellCount, tableCount, code: result?.code || 'mutation_failed' };
            }

            changedCellCount += expected.changedCellCount;
            tableCount += 1;
            sheetKeys.delete(requestedSheetKey);
            if (!canWrite()) return { ok: false, changedCellCount, tableCount, code: 'cancelled' };
            if (runtime.lastTableSignatures) {
                const writtenSignature = getTableSignature({ ...entry.sheet, content: expected.content });
                runtime.selfWrittenSignatures.set(entry.sheetKey, writtenSignature);
                runtime.lastTableSignatures.set(entry.sheetKey, writtenSignature);
            }
        }

        return { ok: true, changedCellCount, tableCount };
    }

    function schedulePendingRun() {
        if (!runtime.started || runtime.fillActive || runtime.pendingSheetKeys.size === 0) return false;
        clearDebounceTimer();
        try {
            runtime.debounceTimer = deps.setTimeout(() => {
                runtime.debounceTimer = null;
                flushPendingRun();
            }, debounceMs);
            return true;
        } catch {
            runtime.debounceTimer = null;
            return false;
        }
    }

    function flushPendingRun() {
        if (!runtime.started || runtime.fillActive || runtime.pendingSheetKeys.size === 0) return;
        const { generation, fillVersion, pendingSheetKeys: sheetKeys } = runtime;
        runtime.pendingSheetKeys = new Set();

        void enqueueSheetRun(sheetKeys)
            .then((result) => {
                if (!runtime.started || runtime.generation !== generation) return;
                if (result?.code === 'cancelled' && runtime.fillVersion !== fillVersion) {
                    // 新一轮填表打断排队时，仅重算尚未写入的表。
                    sheetKeys.forEach(key => runtime.pendingSheetKeys.add(key));
                }
                schedulePendingRun();
            })
            .catch(() => {
                if (runtime.started && runtime.generation === generation) runtime.pendingSheetKeys.clear();
            });
    }

    function handleFillStart() {
        if (!runtime.lastTableSignatures) return;
        runtime.fillVersion++;
        runtime.fillActive = true;
        clearDebounceTimer();
    }

    function handleTableUpdate(event) {
        if (!runtime.lastTableSignatures) return;
        const nextRawData = mergeSingleSheetEvent(deps.getTableData, event);
        const nextSignatures = getTableSignatures(nextRawData, runtime.tracksSheet);
        const candidateSheetKeys = new Set([
            ...getChangedSheetKeys(runtime.lastTableSignatures, nextSignatures),
            ...getExplicitSheetKeys(event),
        ]);

        candidateSheetKeys.forEach((sheetKey) => {
            if (!nextSignatures.has(sheetKey)) return;
            const signature = nextSignatures.get(sheetKey);
            if (signature && runtime.selfWrittenSignatures.get(sheetKey) === signature) {
                runtime.selfWrittenSignatures.delete(sheetKey);
                return;
            }
            runtime.pendingSheetKeys.add(sheetKey);
        });

        runtime.lastTableSignatures = nextSignatures;
        runtime.fillActive = false;
        schedulePendingRun();
    }

    function resetPendingWork() {
        runtime.generation += 1;
        runtime.fillActive = false;
        clearDebounceTimer();
        runtime.pendingSheetKeys.clear();
        runtime.selfWrittenSignatures.clear();
        runtime.lastTableSignatures?.clear();
    }

    function stopTrackingTables() {
        resetPendingWork();
        runtime.lastTableSignatures = null;
        runtime.tracksSheet = null;
        const { unsubscribeUpdate, unsubscribeFillStart } = runtime;
        runtime.unsubscribeUpdate = runtime.unsubscribeFillStart = null;
        safeCall(unsubscribeUpdate);
        safeCall(unsubscribeFillStart);
    }

    function syncTableTracking({ key } = {}) {
        if (!runtime.started || (key && key !== 'tableContentReplacement')) return;
        runtime.tracksSheet = createSheetFilter(readConfig());
        if (!runtime.tracksSheet) {
            if (runtime.lastTableSignatures) stopTrackingTables();
            return;
        }
        if (runtime.lastTableSignatures) return;
        runtime.lastTableSignatures = getTableSignatures(safeReadTableData(deps.getTableData), runtime.tracksSheet);
        runtime.unsubscribeFillStart = safeSubscribe(deps.subscribeTableFillStart, handleFillStart);
        runtime.unsubscribeUpdate = safeSubscribe(deps.subscribeTableUpdate, handleTableUpdate);
    }

    function start() {
        if (runtime.started) return true;
        runtime.started = true;
        runtime.generation += 1;
        runtime.unsubscribeSettings = safeSubscribe(deps.subscribeSettings, syncTableTracking);
        syncTableTracking();
        return true;
    }

    function stop() {
        runtime.started = false;
        const { unsubscribeSettings } = runtime;
        runtime.unsubscribeSettings = null;
        safeCall(unsubscribeSettings);
        stopTrackingTables();
    }

    function handleChatChanged() {
        if (!runtime.started) return false;
        resetPendingWork();
        return true;
    }

    async function applyArea(area = {}) {
        const config = readConfig();
        const tracksSheet = createSheetFilter(config);
        if (!tracksSheet) return { ok: true, changedCellCount: 0, tableCount: 0 };
        const rawData = safeReadTableData(deps.getTableData);
        if (!rawData) return { ok: false, changedCellCount: 0, tableCount: 0, code: 'table_data_unavailable' };

        let sheetKeys;
        if (area.kind === 'global') {
            sheetKeys = getTrackedKeys(rawData, tracksSheet);
        } else {
            const mappingId = asText(area.mappingId);
            const mapping = config.tableRules.find(item => asText(item?.mappingId) === mappingId);
            const entry = resolveTableEntry(rawData, mapping?.sheetKey, mapping?.tableNameSnapshot);
            sheetKeys = entry ? [entry.sheetKey] : [];
        }
        return sheetKeys.length === 0 ? { ok: true, changedCellCount: 0, tableCount: 0 } : enqueueSheetRun(new Set(sheetKeys));
    }

    function getState() {
        return {
            started: runtime.started,
            generation: runtime.generation,
            fillActive: runtime.fillActive,
            pendingSheetKeys: Array.from(runtime.pendingSheetKeys),
            hasDebounceTimer: runtime.debounceTimer !== null,
        };
    }

    function setDeps(overrides = {}) {
        stop();
        deps = { ...defaultDeps, ...overrides };
    }

    return Object.freeze({ start, stop, handleChatChanged, applyArea, getState, setDeps });
}

export const __test__tableContentReplacement = Object.freeze({
    getChangedSheetKeys,
    getTextColumnIndexes,
    mergeReplacementRules,
    resolveTableEntry,
});
