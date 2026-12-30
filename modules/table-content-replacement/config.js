import { asArray, asObject, asText, isRecord } from '../utils/value-coercion.js';
import { normalizeReplacementRule } from './rules.js';

export const TABLE_CONTENT_REPLACEMENT_DEFAULTS = Object.freeze({
    global: Object.freeze({
        enabled: false,
        rules: Object.freeze([]),
    }),
    tableRules: Object.freeze([]),
});

function normalizeRuleList(value) {
    return asArray(value).map((rule, index) => ({
        ...normalizeReplacementRule(rule),
        id: asText(rule?.id) || `rule_${index + 1}`,
    }));
}

function normalizeTableRuleList(value) {
    const seenMappingIds = new Set();
    const seenSheetKeys = new Set();
    const normalized = [];
    asArray(value).forEach((area, index) => {
        const source = asObject(area);
        const mappingId = asText(source.mappingId || source.id) || `mapping_${index + 1}`;
        const sheetKey = asText(source.sheetKey);
        if (seenMappingIds.has(mappingId) || (sheetKey && seenSheetKeys.has(sheetKey))) return;
        seenMappingIds.add(mappingId);
        if (sheetKey) seenSheetKeys.add(sheetKey);
        normalized.push({
            mappingId,
            sheetKey,
            tableNameSnapshot: asText(source.tableNameSnapshot ?? source.tableName),
            enabled: Boolean(source.enabled),
            rules: normalizeRuleList(source.rules),
        });
    });
    return normalized;
}

export function normalizeTableContentReplacementSettings(value) {
    if (!isRecord(value)) {
        return { global: { enabled: false, rules: [] }, tableRules: [] };
    }
    const global = asObject(value.global);
    return {
        global: {
            enabled: Boolean(global.enabled),
            rules: normalizeRuleList(global.rules),
        },
        tableRules: normalizeTableRuleList(value.tableRules),
    };
}

export const cloneTableContentReplacementSettings = normalizeTableContentReplacementSettings;
