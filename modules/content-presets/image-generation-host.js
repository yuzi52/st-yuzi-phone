import { createDefaultTableImageService } from '../image-generation/table-image-host.js';
import { getTableData } from '../phone-core/data-api.js';
import { resolveStableChatId } from '../integration/chat-identity.js';
import { getPhoneSettings, normalizeImageGenerationSettings, subscribePhoneSettingsUpdates } from '../settings.js';
import { buildTableNavigationCatalog } from '../table-navigation/catalog.js';
import { buildActiveContentPresetDisplayDirectory, contentPresetDisplayModelId } from './display-directory.js';
import { buildActiveContentPresetImageGenerationDirectory } from './image-generation-directory.js';
import { createContentPresetImageActions } from './image-actions.js';
import { getContentPresetIndexSnapshot } from './index-state.js';
import { listPresetCatalogRecords } from './repository.js';
import { getContentPresetGeneration } from './mutation-coordinator.js';
import { getTableImageSessionSignal } from '../image-generation/table-image-session.js';

const text = value => String(value ?? '').trim();
const asMap = value => (value instanceof Map ? value : new Map(Object.entries(value || {})));

function matchesTableItemBinding(binding, source) {
    const presetId = text(source?.presetId);
    const itemId = text(source?.itemId);
    return Boolean(presetId && itemId && binding?.kind !== 'builtin'
        && text(binding?.presetId) === presetId && text(binding?.itemId) === itemId);
}

function isSourceBindingActive(index, rawData, source) {
    if (source?.surface === 'bottom' || source?.kind === 'bottom') {
        const binding = asMap(index?.bottomByTable).get(source.originSheetKey);
        return matchesTableItemBinding(binding, source);
    }
    if (source?.kind === 'page') {
        const binding = asMap(index?.pageByTable || index?.activeByTable).get(source.originSheetKey);
        return matchesTableItemBinding(binding, source);
    }
    if (source?.kind === 'display') {
        const directory = buildActiveContentPresetDisplayDirectory(rawData, asMap(index?.popupByTable));
        const def = directory.byModelId.get(text(source.modelId) || contentPresetDisplayModelId(source.presetId, source.displayId));
        return Boolean(def && text(def.presetId) === text(source.presetId) && text(def.displayId) === text(source.displayId));
    }
    return false;
}

export function createContentPresetImageGenerationHost(options = {}) {
    const getSettings = options.getPhoneSettings || getPhoneSettings;
    const getIndex = options.getContentPresetIndexSnapshot || getContentPresetIndexSnapshot;
    const getRawData = options.getRawData || getTableData;
    const getChatScope = options.getChatScope || resolveStableChatId;
    const listRecords = options.listPresetCatalogRecords || options.listPresetRecords || listPresetCatalogRecords;
    const subscribeSettings = options.subscribeSettings || subscribePhoneSettingsUpdates;
    const imageGenerationService = options.imageGenerationService || createDefaultTableImageService({ ...options, getPhoneSettings: getSettings });

    const getConfig = () => normalizeImageGenerationSettings(getSettings()?.imageGeneration);
    const makeActions = (declaration, source, isCurrent) => createContentPresetImageActions({
        declaration,
        source: Object.freeze(source),
        getRawData,
        getChatScope,
        isCurrent,
        isSourceActive: async ({ source: src }) => isSourceBindingActive(getIndex?.() || {}, getRawData?.() || {}, src),
        isImageGenerationEnabled: async () => getConfig()?.enabled === true,
        isTableEnabled: async ({ sheetKey }) => {
            const choices = getConfig()?.tableDisplayEnabledBySheetKey;
            return !choices || typeof choices !== 'object' || choices[sheetKey] !== false;
        },
        subscribeSettings,
        getSessionSignal: options.getSessionSignal || getTableImageSessionSignal,
        getSourceGeneration: sheetKey => getContentPresetGeneration(source.originSheetKey || sheetKey),
        imageGenerationService,
    });

    return Object.freeze({
        createPageActions({ item, presetId, itemId, sheetKey, surface = 'page', isCurrent } = {}) {
            if (!item?.imageGeneration) return Object.freeze({});
            const resolvedSurface = text(surface) === 'bottom' ? 'bottom' : 'page';
            return makeActions(item, {
                kind: resolvedSurface === 'bottom' ? 'bottom' : 'page',
                surface: resolvedSurface,
                presetId: text(presetId),
                itemId: text(itemId),
                originSheetKey: text(sheetKey),
            }, isCurrent);
        },
        createInlineDisplayActions({ display, presetId, displayId, modelId, isCurrent } = {}) {
            if (display?.kind !== 'inline' || !display?.imageGeneration) return Object.freeze({});
            return makeActions(display, { kind: 'display', presetId: text(presetId), displayId: text(displayId), modelId: text(modelId) }, isCurrent);
        },
        async getTableDisplaySources({ rawData = getRawData?.() || {} } = {}) {
            let records;
            try { records = await listRecords(); } catch { return Object.freeze([]); }
            const index = getIndex?.() || {};
            const directory = buildActiveContentPresetImageGenerationDirectory(
                rawData, records, asMap(index.pageByTable || index.activeByTable), asMap(index.popupByTable), asMap(index.bottomByTable),
            );
            if (!directory.bySheetKey.size) return Object.freeze([]);
            const tableNames = new Map(buildTableNavigationCatalog(rawData).map(e => [e.sheetKey, e.tableName]));
            return Object.freeze([...directory.bySheetKey.entries()].map(([sheetKey, regs]) => Object.freeze({
                sheetKey, tableName: tableNames.get(sheetKey) || sheetKey, usageCount: regs.length,
            })));
        },
    });
}

export const contentPresetImageGenerationHost = createContentPresetImageGenerationHost();
