import { t } from '../i18n/index.js';
import { asText, isRecord } from '../utils/value-coercion.js';
import {
    BUILTIN_THEATER_TEMPLATE_SHA256,
    BUILTIN_THEATER_TEMPLATE_SOURCE_PATH,
    createBuiltinTheaterTemplate,
} from './builtin-theater-template.js';

export const FUSION_SOURCE_TYPES = Object.freeze({
    LOCAL: 'local',
    BUILTIN_THEATER: 'builtin-theater',
    DATABASE_CURRENT: 'database-current',
});

const KNOWN_FUSION_SOURCE_TYPES = new Set(Object.values(FUSION_SOURCE_TYPES));

function createJsonCloneResult(value) {
    try {
        if (value === undefined) return { ok: true, value: undefined };
        const serialized = JSON.stringify(value);
        return { ok: true, value: serialized === undefined ? undefined : JSON.parse(serialized) };
    } catch (error) {
        return { ok: false, value: undefined, error };
    }
}

const cloneJsonValue = value => createJsonCloneResult(value).value;

function getSheetKeys(rawData) {
    if (!isRecord(rawData)) return [];
    return Object.keys(rawData)
        .filter(key => key.startsWith('sheet_'))
        .sort((left, right) => {
            const leftOrder = Number.isFinite(rawData[left]?.orderNo) ? rawData[left].orderNo : Infinity;
            const rightOrder = Number.isFinite(rawData[right]?.orderNo) ? rawData[right].orderNo : Infinity;
            return leftOrder !== rightOrder ? leftOrder - rightOrder : left.localeCompare(right);
        });
}

function getSheetInvalidReason(sheet) {
    if (!isRecord(sheet)) return 'sheet_not_object';
    if (!asText(sheet.name)) return 'sheet_missing_name';
    if (!isRecord(sheet.sourceData)) return 'sheet_missing_source_data';
    if (!Array.isArray(sheet.content)) return 'sheet_content_not_array';
    if (!sheet.content.every(Array.isArray)) return 'sheet_content_not_2d_array';
    if (!Array.isArray(sheet.content[0]) || sheet.content[0].length === 0) return 'sheet_missing_header';
    return '';
}

function validateSheet(sheet, key) {
    const invalidReason = getSheetInvalidReason(sheet);
    return {
        key,
        name: asText(sheet?.name) || key,
        orderNo: Number.isFinite(sheet?.orderNo) ? sheet.orderNo : null,
        cols: Array.isArray(sheet?.cols) ? cloneJsonValue(sheet.cols) : [],
        header: Array.isArray(sheet?.content?.[0]) ? cloneJsonValue(sheet.content[0]) : [],
        sheet: isRecord(sheet) ? cloneJsonValue(sheet) : sheet,
        valid: !invalidReason,
        invalidReason,
    };
}

function createSourceModel(rawData, options = {}) {
    const type = options.type ?? FUSION_SOURCE_TYPES.LOCAL;
    const name = options.name ?? options.fileName ?? type;
    const rawClone = createJsonCloneResult(rawData);
    const sheetKeys = getSheetKeys(rawData);
    const sheets = isRecord(rawData) && rawClone.ok
        ? sheetKeys.map(key => validateSheet(rawData[key], key))
        : [];
    const validSheetCount = sheets.filter(sheet => sheet.valid).length;
    const invalidSheetCount = sheets.length - validSheetCount;

    let invalidReason = '';
    if (!KNOWN_FUSION_SOURCE_TYPES.has(type)) invalidReason = 'source_unknown_type';
    else if (!rawClone.ok) invalidReason = 'source_not_json_serializable';
    else if (!isRecord(rawData)) invalidReason = 'source_not_object';
    else if (!isRecord(rawData.mate) || rawData.mate.type !== 'chatSheets') invalidReason = 'source_not_chat_sheets';
    else if (sheetKeys.length === 0) invalidReason = 'source_no_sheets';
    else if (validSheetCount === 0) invalidReason = 'source_no_valid_sheets';

    const sourceUsable = invalidReason === '';
    const allSheetsValid = sheets.length > 0 && invalidSheetCount === 0;
    return {
        type,
        id: options.id ?? `${type}:${options.fileName ?? options.scope ?? options.sourcePath ?? name}`,
        name,
        valid: sourceUsable,
        invalidReason,
        sourceUsable,
        hasValidSheets: validSheetCount > 0,
        hasInvalidSheets: invalidSheetCount > 0,
        allSheetsValid,
        templateImportable: sourceUsable && allSheetsValid,
        rawData: rawClone.value,
        mate: isRecord(rawData?.mate) ? cloneJsonValue(rawData.mate) : {},
        sheetCount: sheets.length,
        validSheetCount,
        invalidSheetCount,
        sheets,
        meta: {
            fileName: options.fileName ?? '',
            sourcePath: options.sourcePath ?? '',
            sha256: options.sha256 ?? '',
            scope: options.scope ?? '',
        },
    };
}

export const validateFusionTemplate = (rawData, options = {}) => createSourceModel(rawData, options);

export function normalizeFusionSource(input, options = {}) {
    return options.type === FUSION_SOURCE_TYPES.BUILTIN_THEATER
        ? createBuiltinTheaterSourceModel()
        : createSourceModel(input, options);
}

export function createLocalJsonSourceModel(rawData, fileName = '') {
    return createSourceModel(rawData, {
        type: FUSION_SOURCE_TYPES.LOCAL,
        fileName,
        name: fileName || t('本地 JSON'),
    });
}

export function createBuiltinTheaterSourceModel() {
    return createSourceModel(createBuiltinTheaterTemplate(), {
        type: FUSION_SOURCE_TYPES.BUILTIN_THEATER,
        id: FUSION_SOURCE_TYPES.BUILTIN_THEATER,
        name: t('内置小剧场+纪要表'),
        sourcePath: BUILTIN_THEATER_TEMPLATE_SOURCE_PATH,
        sha256: BUILTIN_THEATER_TEMPLATE_SHA256,
    });
}

export function createDatabaseCurrentSourceModel(rawData, options = {}) {
    return createSourceModel(rawData, {
        ...options,
        type: FUSION_SOURCE_TYPES.DATABASE_CURRENT,
        name: options.name ?? t('当前数据库表格'),
        scope: options.scope ?? 'current-database',
    });
}
