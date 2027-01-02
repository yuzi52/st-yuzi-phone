import { t } from '../i18n/index.js';
import { getTableData } from '../phone-core/data-api.js';
import { isContentPresetFullPageRuntimeEnabled } from './activation-gate.js';
import { buildContentPresetCatalog } from './catalog.js';
import { importContentPreset, serializeContentPreset } from './import-export.js';
import { getContentPresetIndexSnapshot, subscribeContentPresetIndex } from './index-state.js';
import { invalidateContentPresetInstances } from './instance-coordinator.js';
import { enqueueContentPresetMutation } from './mutation-coordinator.js';
import { convergeCurrentContentPresetRoute } from './route-convergence.js';
import { contentPresetScrollRegistry } from './scroll-registry.js';
import * as repository from './repository.js';

// The adapter uses QQ's public intent. It does not write QQ's database directly.
async function importQQPresetResources(preset) {
    if (!preset.qq?.resources?.length) return;
    const { initializeQQV2Runtime, getQQV2Facade } = await import('../qq-v2/runtime/default-runtime.js');
    if (!getQQV2Facade()) await initializeQQV2Runtime();
    const result = await getQQV2Facade()?.intent?.importBeautifyPreset({ preset });
    if (!result?.ok) throw new Error(result?.error?.message || 'QQ 装饰素材入库失败，请重试');
}

const DEFAULT_WORKSHOP_DEPS = Object.freeze({
    importQQPresetResources,
    buildContentPresetCatalog,
    contentPresetScrollRegistry,
    convergeCurrentContentPresetRoute,
    enqueueContentPresetMutation,
    getContentPresetIndexSnapshot,
    importContentPreset,
    invalidateContentPresetInstances,
    isContentPresetFullPageRuntimeEnabled,
    serializeContentPreset,
    subscribeContentPresetIndex,
    loadQQBindings: repository.loadQQBindings,
    setQQBinding: repository.setQQBinding,
    clearAllPageActiveBindings: repository.clearAllPageActiveBindings,
    clearAllPopupActiveBindings: repository.clearAllPopupActiveBindings,
    clearPageActiveBinding: repository.clearPageActiveBinding,
    clearPopupActiveBinding: repository.clearPopupActiveBinding,
    deletePresetRecord: repository.deletePresetRecord,
    getPresetExportRecord: repository.getPresetExportRecord,
    getPresetRecord: repository.getPresetRecord,
    listPresetCatalogRecords: repository.listPresetCatalogRecords,
    listPresetRecords: repository.listPresetRecords,
    replacePresetRecord: repository.replacePresetRecord,
    setPageActiveBinding: repository.setPageActiveBinding,
    setPresetActiveBindings: repository.setPresetActiveBindings,
    setPopupActiveBindings: repository.setPopupActiveBindings,
    setPopupActiveBinding: repository.setPopupActiveBinding,
    setBottomActiveBinding: repository.setBottomActiveBinding,
    clearBottomActiveBinding: repository.clearBottomActiveBinding,
    clearAllBottomActiveBindings: repository.clearAllBottomActiveBindings,
});

const metadataOf = r => Object.freeze({ id: r.id, name: r.name, version: r.version, author: r.author, itemCount: r.items?.length || 0, issues: r.issues || [], importedAt: r.importedAt });
const capturePostCommitFailure = async (task) => { try { await task(); } catch {} };
const pageBindings = snapshot => new Map(snapshot.pageByTable || snapshot.activeByTable || []);
const popupBindings = snapshot => new Map(snapshot.popupByTable || []);
const clearAffected = (map, keys) => { const next = new Map(map); keys.forEach(k => next.delete(k)); return next; };
const withoutPreset = (map, presetId) => new Map([...(map || [])].filter(([, b]) => b.presetId !== presetId));
const affectedPageSheets = (current, presetId) => [...pageBindings(current)].filter(([, b]) => b.presetId === presetId).map(([k]) => k);

function withCommittedMutation(runtimeDeps, operation, buildPatch, afterCommit) {
    let affectedSheetKeys = [];
    return runtimeDeps.enqueueContentPresetMutation(operation, (result, current) => {
        const patch = buildPatch(result, current);
        affectedSheetKeys = patch.affectedSheetKeys || [];
        return patch;
    }, (result, current, patch) => capturePostCommitFailure(() => afterCommit?.(result, current, patch)))
        .then(async (result) => {
            await capturePostCommitFailure(() => runtimeDeps.invalidateContentPresetInstances(affectedSheetKeys));
            await capturePostCommitFailure(() => runtimeDeps.convergeCurrentContentPresetRoute(affectedSheetKeys));
            return result;
        });
}

export function createUnavailableContentPresetWorkshopService() {
    const error = new Error(t("模板工坊将在完整页面运行时启用后可用"));
    const snapshot = Object.freeze({ status: 'unavailable', error, metadata: new Map(), pageByTable: new Map(), popupByTable: new Map(), bottomByTable: new Map(), activeByTable: new Map(), revision: 0 });
    const viewModel = Object.freeze({ status: 'unavailable', error, revision: 0, presets: Object.freeze([]), tables: Object.freeze([]) });
    const unavailable = () => Promise.reject(error);
    return Object.freeze({
        getSnapshot: () => snapshot, subscribe: () => () => {}, getViewModel: async () => viewModel,
        prepareImport: unavailable, importPrepared: unavailable, exportPreset: unavailable, deletePreset: unavailable,
        setQQActive: unavailable, applyPreset: unavailable,
        setBottomActive: unavailable, clearBottomActive: unavailable, clearAllBottomActive: unavailable,
        setPageActive: unavailable, clearPageActive: unavailable, clearAllPageActive: unavailable,
        setPopupActive: unavailable, clearPopupActive: unavailable, clearAllPopupActive: unavailable,
        setActive: unavailable, clearActive: unavailable, clearAllActive: unavailable,
    });
}

function createContentPresetWorkshopServiceWithDeps(options = {}, overrides = {}) {
    const runtimeDeps = { ...DEFAULT_WORKSHOP_DEPS, ...overrides };
    if (overrides.listPresetRecords && !overrides.listPresetCatalogRecords) runtimeDeps.listPresetCatalogRecords = overrides.listPresetRecords;
    if (overrides.setActiveBinding && !overrides.setPageActiveBinding) runtimeDeps.setPageActiveBinding = overrides.setActiveBinding;
    if (overrides.clearActiveBinding && !overrides.clearPageActiveBinding) runtimeDeps.clearPageActiveBinding = overrides.clearActiveBinding;
    if (overrides.clearAllActiveBindings && !overrides.clearAllPageActiveBindings) runtimeDeps.clearAllPageActiveBindings = overrides.clearAllActiveBindings;
    if (overrides.setPopupActiveBinding && !overrides.setPopupActiveBindings) {
        runtimeDeps.setPopupActiveBindings = bindings => Promise.all(bindings.map(b => runtimeDeps.setPopupActiveBinding(b.sheetKey, b.presetId)));
    }
    if (!runtimeDeps.isContentPresetFullPageRuntimeEnabled()) return createUnavailableContentPresetWorkshopService();

    const readTableData = options.getTableData || getTableData;
    const getViewModel = async () => {
        const [presets, rawData] = await Promise.all([runtimeDeps.listPresetCatalogRecords(), Promise.resolve(readTableData())]);
        const index = runtimeDeps.getContentPresetIndexSnapshot();
        return Object.freeze({
            status: index.status, error: index.error, revision: index.revision, presets: Object.freeze(presets),
            qq: { bindings: presets.some(p => p.qq) ? await runtimeDeps.loadQQBindings() : { theme: '', popup: '' }, presets: presets.filter(p => p.qq) },
            tables: runtimeDeps.buildContentPresetCatalog(rawData || {}, presets, pageBindings(index), popupBindings(index), index.bottomByTable),
        });
    };

    const clearScroll = (current, sheetKey) => {
        const previous = pageBindings(current).get(sheetKey);
        if (previous) runtimeDeps.contentPresetScrollRegistry.clearByBinding(previous);
    };

    const setPageActive = (sheetKey, presetId, itemId) => withCommittedMutation(runtimeDeps, async () => {
        const table = (await getViewModel()).tables.find(entry => entry.sheetKey === sheetKey);
        const candidates = table?.pageCandidates || table?.candidates || [];
        if (!table || !candidates.find(entry => entry.presetId === presetId && entry.itemId === itemId)) throw new Error(t("目标表或页面美化预设项不可绑定"));
        return { record: await runtimeDeps.setPageActiveBinding(sheetKey, presetId, itemId), affectedSheetKeys: [sheetKey] };
    }, (result, current) => {
        const pageByTable = pageBindings(current);
        pageByTable.set(sheetKey, result.record);
        return { affectedSheetKeys: result.affectedSheetKeys, indexPatch: { pageByTable, activeByTable: pageByTable } };
    }, (_result, current) => clearScroll(current, sheetKey));

    const clearPageActive = sheetKey => withCommittedMutation(runtimeDeps, async () => {
        await runtimeDeps.clearPageActiveBinding(sheetKey);
        return { affectedSheetKeys: [sheetKey] };
    }, (result, current) => {
        const pageByTable = clearAffected(pageBindings(current), result.affectedSheetKeys);
        return { affectedSheetKeys: result.affectedSheetKeys, indexPatch: { pageByTable, activeByTable: pageByTable } };
    }, (_result, current) => clearScroll(current, sheetKey));

    const clearAllPageActive = () => withCommittedMutation(runtimeDeps, async () => {
        await runtimeDeps.clearAllPageActiveBindings();
        return { affectedSheetKeys: [...pageBindings(runtimeDeps.getContentPresetIndexSnapshot()).keys()] };
    }, result => ({ affectedSheetKeys: result.affectedSheetKeys, indexPatch: { pageByTable: new Map(), activeByTable: new Map() } }),
    (_result, current) => { for (const binding of pageBindings(current).values()) runtimeDeps.contentPresetScrollRegistry.clearByBinding(binding); });

    const setBottomActive = async (sheetKey, binding) => {
        const table = (await getViewModel()).tables.find(entry => entry.sheetKey === sheetKey);
        if (!table || (binding?.kind === 'builtin'
            ? table.presentation !== 'theater'
            : !table.pageCandidates.some(e => e.presetId === binding?.presetId && e.itemId === binding?.itemId))) {
            throw new Error(t("目标表或底部美化不可绑定"));
        }
        const selection = binding.kind === 'builtin' ? { kind: 'builtin', sceneId: table.sceneId } : binding;
        return runtimeDeps.enqueueContentPresetMutation(
            () => runtimeDeps.setBottomActiveBinding(sheetKey, selection),
            (record, current) => {
                const bottomByTable = new Map(current.bottomByTable);
                bottomByTable.set(sheetKey, record);
                return { indexPatch: { bottomByTable } };
            },
        );
    };

    const applyPreset = presetId => withCommittedMutation(runtimeDeps, async () => {
        const viewModel = await getViewModel();
        const preset = viewModel.presets.find(r => r.id === String(presetId || '').trim());
        if (!preset) throw new Error(t`预设不存在：${presetId}`);
        const plan = { pages: [], popups: [], bottoms: [], qqKinds: ['theme', 'popup'].filter(kind => preset.qq?.[kind]) };
        const matchedItems = new Set();
        const matchedDisplays = new Set();
        const pick = (candidates, active) => candidates.find(c => c.itemId === active?.itemId && active?.presetId === preset.id) || candidates[0];
        for (const table of viewModel.tables) {
            const candidates = (table.pageCandidates || table.candidates || []).filter(c => c.presetId === preset.id);
            candidates.forEach(c => matchedItems.add(c.itemId));
            if (candidates.length) {
                plan.pages.push({ sheetKey: table.sheetKey, itemId: pick(candidates, table.pageActive).itemId });
                plan.bottoms.push({ sheetKey: table.sheetKey, itemId: pick(candidates, table.bottomActive).itemId });
            }
            const popup = (table.popupCandidates || []).find(c => c.presetId === preset.id);
            if (popup) {
                const displays = popup.displays.map(c => c.display || c.item || c);
                displays.forEach(d => matchedDisplays.add(d.id));
                plan.popups.push({ sheetKey: table.sheetKey, displays });
            }
        }
        const skippedCount = (preset.items || []).filter(i => !matchedItems.has(i.id)).length
            + (preset.displays || []).filter(d => !matchedDisplays.has(d.id)).length;
        if (!plan.pages.length && !plan.popups.length && !plan.qqKinds.length) {
            throw new Error(skippedCount ? t`该预设当前没有可应用的美化；${skippedCount} 项未匹配或不可用` : t("该预设当前没有可应用的美化"));
        }
        const stored = await runtimeDeps.setPresetActiveBindings(preset.id, plan);
        const popups = stored.popups.map(r => Object.freeze({ ...r, displays: Object.freeze(plan.popups.find(b => b.sheetKey === r.sheetKey).displays) }));
        return {
            presetId: preset.id, ...stored, popups,
            pageCount: stored.pages.length, popupCount: stored.popups.length, bottomCount: stored.bottoms.length, qqCount: stored.qq.length, skippedCount,
            affectedSheetKeys: [...new Set([...stored.pages, ...stored.popups, ...stored.qq].map(b => b.sheetKey))],
        };
    }, (result, current) => {
        const pageByTable = pageBindings(current);
        const popupByTable = popupBindings(current);
        const bottomByTable = new Map(current.bottomByTable);
        result.pages.forEach(r => pageByTable.set(r.sheetKey, r));
        result.popups.forEach(r => popupByTable.set(r.sheetKey, r));
        result.bottoms.forEach(r => bottomByTable.set(r.sheetKey, r));
        return { affectedSheetKeys: result.affectedSheetKeys, indexPatch: { pageByTable, activeByTable: pageByTable, popupByTable, bottomByTable } };
    }, (result, current) => result.pages.forEach(r => clearScroll(current, r.sheetKey)));

    const planPopupApplication = async (sheetKey, presetId) => {
        const viewModel = await getViewModel();
        const table = viewModel.tables.find(e => e.sheetKey === sheetKey);
        const candidate = table?.popupCandidates.find(e => e.presetId === presetId);
        if (!candidate) throw new Error(t("目标表或弹窗美化来源不可绑定"));
        const needed = new Set([sheetKey]);
        for (const descriptor of candidate.displays || []) {
            const display = descriptor?.display || descriptor?.item || descriptor;
            if (!Array.isArray(display?.targets) || display.targets.length < 2) continue;
            display.targets.forEach((target) => {
                const matched = viewModel.tables.filter(e => e.tableName === target.tableName && (target.fields || []).every(f => (e.headers || []).includes(f)));
                if (matched.length !== 1) throw new Error(t`组合展示依赖表不可用：${target.tableName}`);
                needed.add(matched[0].sheetKey);
            });
        }
        const currentBindings = popupBindings(runtimeDeps.getContentPresetIndexSnapshot());
        const bindings = [...needed].map((requiredSheetKey) => {
            const reqTable = viewModel.tables.find(e => e.sheetKey === requiredSheetKey);
            const reqCand = reqTable?.popupCandidates.find(e => e.presetId === presetId);
            if (!reqCand) throw new Error(t`组合展示依赖表未匹配同一美化来源：${reqTable?.tableName || requiredSheetKey}`);
            return Object.freeze({
                sheetKey: requiredSheetKey, presetId,
                displays: Object.freeze((reqCand.displays || []).map(i => i?.display || i?.item || i).filter(Boolean)),
            });
        });
        const conflicts = bindings
            .map(b => ({ binding: b, previous: currentBindings.get(b.sheetKey) || null }))
            .filter(({ previous }) => previous?.presetId && previous.presetId !== presetId)
            .map(({ binding, previous }) => Object.freeze({ sheetKey: binding.sheetKey, previousPresetId: previous.presetId }));
        return Object.freeze({ sheetKey, presetId, bindings: Object.freeze(bindings), conflicts: Object.freeze(conflicts) });
    };

    const setPopupActive = (sheetKey, presetId, options = {}) => withCommittedMutation(runtimeDeps, async () => {
        const plan = await planPopupApplication(sheetKey, presetId);
        if (plan.conflicts.length > 0 && options?.replace !== true) {
            const error = new Error(t("组合展示会替换其他表的弹窗美化来源，需要确认"));
            error.code = 'CONTENT_PRESET_POPUP_REPLACE_CONFIRMATION_REQUIRED';
            error.conflicts = plan.conflicts;
            error.plan = plan;
            throw error;
        }
        const stored = await runtimeDeps.setPopupActiveBindings(plan.bindings);
        const records = stored.map(r => Object.freeze({ ...r, displays: plan.bindings.find(b => b.sheetKey === r.sheetKey)?.displays || Object.freeze([]) }));
        return { record: records.find(r => r.sheetKey === sheetKey) || records[0], records: Object.freeze(records), affectedSheetKeys: records.map(r => r.sheetKey) };
    }, (result, current) => {
        const popupByTable = popupBindings(current);
        result.records.forEach(r => popupByTable.set(r.sheetKey, r));
        return { affectedSheetKeys: result.affectedSheetKeys, indexPatch: { popupByTable } };
    });

    return Object.freeze({
        applyPreset,
        setQQActive: (kind, presetId) => withCommittedMutation(runtimeDeps, async () => {
            await runtimeDeps.setQQBinding(kind, presetId);
            return { affectedSheetKeys: [`qq:${kind}`] };
        }, result => ({ affectedSheetKeys: result.affectedSheetKeys, indexPatch: {} })),
        getSnapshot: runtimeDeps.getContentPresetIndexSnapshot,
        subscribe: runtimeDeps.subscribeContentPresetIndex,
        getViewModel,
        async prepareImport(input) {
            const record = runtimeDeps.importContentPreset(input);
            return Object.freeze({ record, replacesExisting: !!await runtimeDeps.getPresetRecord(record.id) });
        },
        async importPrepared(prepared, allowReplace = false) {
            const record = prepared?.record;
            if (!record?.id) throw new Error(t("待导入预设无效"));
            return withCommittedMutation(runtimeDeps, async () => {
                const existing = await runtimeDeps.getPresetRecord(record.id);
                if (existing && !allowReplace) {
                    const error = new Error(t`预设 ${record.id} 已存在，需要确认覆盖`);
                    error.code = 'CONTENT_PRESET_REPLACE_CONFIRMATION_REQUIRED';
                    throw error;
                }
                if (record.qq?.resources?.length) await runtimeDeps.importQQPresetResources(record);
                try { return { ...await runtimeDeps.replacePresetRecord(record), replaced: !!existing }; }
                catch (error) {
                    if (record.qq?.resources?.length) throw new Error(`QQ 素材已保留，但预设保存失败；可安全重试：${error.message}`, { cause: error });
                    throw error;
                }
            }, (_result, current) => {
                const metadata = new Map(current.metadata);
                metadata.set(record.id, metadataOf(record));
                return {
                    affectedSheetKeys: affectedPageSheets(current, record.id),
                    indexPatch: {
                        status: 'ready', error: null, metadata,
                        pageByTable: withoutPreset(pageBindings(current), record.id),
                        popupByTable: withoutPreset(popupBindings(current), record.id),
                        bottomByTable: withoutPreset(current.bottomByTable, record.id),
                        changedPresetIds: [record.id],
                    },
                };
            }, result => { if (result.replaced) runtimeDeps.contentPresetScrollRegistry.clearByPreset(record.id); });
        },
        async exportPreset(presetId) {
            const record = await runtimeDeps.getPresetExportRecord(presetId);
            if (!record) throw new Error(t`预设不存在：${presetId}`);
            return Object.freeze({ filename: `${record.id}.yuzi-beautify.json`, text: runtimeDeps.serializeContentPreset(record), mimeType: 'application/json' });
        },
        deletePreset: presetId => withCommittedMutation(runtimeDeps, () => runtimeDeps.deletePresetRecord(presetId), (result, current) => {
            const metadata = new Map(current.metadata);
            metadata.delete(result.presetId);
            return {
                affectedSheetKeys: affectedPageSheets(current, result.presetId),
                indexPatch: {
                    metadata,
                    pageByTable: withoutPreset(pageBindings(current), result.presetId),
                    popupByTable: withoutPreset(popupBindings(current), result.presetId),
                    bottomByTable: withoutPreset(current.bottomByTable, result.presetId),
                    changedPresetIds: [result.presetId],
                },
            };
        }, result => runtimeDeps.contentPresetScrollRegistry.clearByPreset(result.presetId)),
        setPageActive, setBottomActive, clearPageActive, clearAllPageActive,
        clearBottomActive: sheetKey => runtimeDeps.enqueueContentPresetMutation(
            () => runtimeDeps.clearBottomActiveBinding(sheetKey),
            (_result, current) => { const bottomByTable = new Map(current.bottomByTable); bottomByTable.delete(sheetKey); return { indexPatch: { bottomByTable } }; },
        ),
        clearAllBottomActive: () => runtimeDeps.enqueueContentPresetMutation(
            () => runtimeDeps.clearAllBottomActiveBindings(),
            () => ({ indexPatch: { bottomByTable: new Map() } }),
        ),
        setPopupActive, planPopupApplication,
        clearPopupActive: sheetKey => withCommittedMutation(runtimeDeps, async () => {
            await runtimeDeps.clearPopupActiveBinding(sheetKey);
            return { affectedSheetKeys: [sheetKey] };
        }, (result, current) => ({ affectedSheetKeys: result.affectedSheetKeys, indexPatch: { popupByTable: clearAffected(popupBindings(current), result.affectedSheetKeys) } })),
        clearAllPopupActive: () => withCommittedMutation(runtimeDeps, async () => {
            await runtimeDeps.clearAllPopupActiveBindings();
            return { affectedSheetKeys: [...popupBindings(runtimeDeps.getContentPresetIndexSnapshot()).keys()] };
        }, result => ({ affectedSheetKeys: result.affectedSheetKeys, indexPatch: { popupByTable: new Map() } })),
        setActive: setPageActive,
        clearActive: clearPageActive,
        clearAllActive: clearAllPageActive,
    });
}

export const createContentPresetWorkshopService = (options = {}) => createContentPresetWorkshopServiceWithDeps(options);
export const __test__createContentPresetWorkshopService = (overrides = {}, options = {}) => createContentPresetWorkshopServiceWithDeps(options, overrides);
