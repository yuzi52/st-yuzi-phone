import { normalizeText, splitSemicolonText } from '../../phone-theater/core/table-index.js';
import {
    INLINE_TABLE_POPUP_MODEL_ID,
    SCROLLING_BARRAGE_MODEL_ID,
    TABLE_POPUP_MODEL_ID,
} from '../settings.js';
import {
    getGenericTableSignature,
    readGenericTableEvents,
    resolveTableContext,
    selectTableRows,
} from './generic-table.js';

const SOURCE_ID = 'live-table';
const TABLE_NAME = '直播表';
const BARRAGE_FIELDS = Object.freeze(['剧情弹幕串', '推角弹幕串', '对线弹幕串']);
const POPUP_MODELS = new Set([TABLE_POPUP_MODEL_ID, INLINE_TABLE_POPUP_MODEL_ID]);

function isLiveTable(table) {
    if (table.tableName !== TABLE_NAME) return false;
    const normalized = new Set(table.headers.map(normalizeText));
    return BARRAGE_FIELDS.every(header => normalized.has(header));
}

function forEachBarrageText(table, visit) {
    const columnIndexes = BARRAGE_FIELDS.map(header => (
        table.headers.findIndex(value => normalizeText(value) === header)
    ));
    selectTableRows(table, { defaultAll: true, strictRowId: true }).forEach(({ row, rowIndex }) => {
        BARRAGE_FIELDS.forEach((header, fieldIndex) => {
            const text = normalizeText(Array.isArray(row) ? row[columnIndexes[fieldIndex]] : '');
            if (!text) return;
            splitSemicolonText(text)
                .filter(item => item.toLowerCase() !== 'none')
                .forEach((item, itemIndex) => visit(item, rowIndex, header, itemIndex));
        });
    });
}

export function createLiveTableSourceAdapter() {
    return Object.freeze({
        id: SOURCE_ID,
        modelId: SCROLLING_BARRAGE_MODEL_ID,
        modelIds: Object.freeze([SCROLLING_BARRAGE_MODEL_ID, TABLE_POPUP_MODEL_ID, INLINE_TABLE_POPUP_MODEL_ID]),
        defaultEnabled: true,
        requiredHeaders: BARRAGE_FIELDS,
        matches: context => isLiveTable(resolveTableContext(context)),
        getSignature(context) {
            if (POPUP_MODELS.has(context?.modelId)) return getGenericTableSignature(context);
            const table = resolveTableContext(context);
            if (!isLiveTable(table)) return '';
            const texts = [];
            forEachBarrageText({ ...table, rowSelection: null }, text => texts.push(text));
            return JSON.stringify(texts);
        },
        readEvents(context) {
            if (POPUP_MODELS.has(context?.modelId)) return readGenericTableEvents(context, SOURCE_ID);
            const table = resolveTableContext(context);
            if (!isLiveTable(table)) return Object.freeze([]);
            const events = [];
            forEachBarrageText(table, (text, rowIndex, field, itemIndex) => {
                events.push(Object.freeze({ sourceId: SOURCE_ID, sheetKey: table.sheetKey, text, rowIndex, field, itemIndex }));
            });
            return Object.freeze(events);
        },
    });
}
