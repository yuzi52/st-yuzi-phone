import { t } from '../i18n/index.js';
import { copyReviewChanges } from './diff-engine.js';
const subscribers = new Set();

const EMPTY_REVIEW_STATE = Object.freeze({
    status: 'empty',
    sessionKey: '',
    chatKey: '',
    floorId: -1,
    unupdatedFloorCount: null,
    createdAt: 0,
    updatedAt: 0,
    tableCount: 0,
    changeCount: 0,
    message: '',
    tables: [],
    error: null,
});

let currentState = { ...EMPTY_REVIEW_STATE };

function cloneTable(table = {}) {
    return {
        ...table,
        updatedRowIndexes: Array.isArray(table.updatedRowIndexes) ? [...table.updatedRowIndexes] : [],
        updatedRowIds: Array.isArray(table.updatedRowIds) ? [...table.updatedRowIds] : [],
        changes: copyReviewChanges(table.changes),
    };
}

function cloneError(error) {
    return error && typeof error === 'object' ? { ...error } : error;
}

function cloneState(state = currentState) {
    return {
        ...state,
        tables: Array.isArray(state.tables) ? state.tables.map(cloneTable) : [],
        error: cloneError(state.error),
    };
}

function notifySubscribers() {
    if (subscribers.size === 0) return;
    const entries = Array.from(subscribers);
    const needsSnapshot = entries.some((entry) => entry.notifyOnly !== true);
    const snapshot = needsSnapshot ? cloneState() : undefined;
    entries.forEach((entry) => {
        try {
            if (entry.notifyOnly === true) entry.callback();
            else entry.callback(snapshot);
        } catch {}
    });
}

export function getReviewState() {
    return cloneState();
}

function normalizeText(value) {
    return String(value ?? '').trim();
}

export function setReviewState(nextState = {}) {
    const source = nextState && typeof nextState === 'object' ? nextState : {};
    currentState = {
        ...EMPTY_REVIEW_STATE,
        ...source,
        sessionKey: normalizeText(source.sessionKey),
        chatKey: normalizeText(source.chatKey),
        tables: Array.isArray(source.tables) ? source.tables.map(cloneTable) : [],
        updatedAt: Date.now(),
    };
    notifySubscribers();
    return getReviewState();
}

export function setUnupdatedFloorCount(unupdatedFloorCount) {
    if (currentState.unupdatedFloorCount === unupdatedFloorCount) return;
    // 表与字段在写入时已复制；错误对象沿用原有的快照隔离。
    currentState = {
        ...currentState,
        error: cloneError(currentState.error),
        unupdatedFloorCount,
        updatedAt: Date.now(),
    };
    notifySubscribers();
}

export function resetReviewState(message = t("正在等待本楼的表格更新"), overrides = {}) {
    const source = overrides && typeof overrides === 'object' ? overrides : {};
    return setReviewState({
        ...EMPTY_REVIEW_STATE,
        ...source,
        message,
        updatedAt: Date.now(),
    });
}

export function subscribeReviewState(callback, options = {}) {
    if (typeof callback !== 'function') return () => {};
    const entry = { callback, notifyOnly: options?.notifyOnly === true };
    subscribers.add(entry);
    return () => subscribers.delete(entry);
}

function findReviewTableBySheetKey(sheetKey) {
    const key = String(sheetKey || '').trim();
    if (!key) return null;
    return currentState.tables.find((table) => table.sheetKey === key) || null;
}

export function getReviewTableBySheetKey(sheetKey) {
    const table = findReviewTableBySheetKey(sheetKey);
    return table ? cloneTable(table) : null;
}

export function getUpdatedRowsForSheet(sheetKey, { includeChanges = true } = {}) {
    const table = findReviewTableBySheetKey(sheetKey);
    if (!table) return { rowIndexes: new Set(), rowIds: new Set(), changes: [] };
    return {
        rowIndexes: new Set(table.updatedRowIndexes || []),
        rowIds: new Set((table.updatedRowIds || []).map((value) => String(value))),
        changes: includeChanges ? copyReviewChanges(table.changes) : [],
    };
}

export function hasReviewUpdatesForRow(sheetKey, rowIndex, rowId = '') {
    const table = findReviewTableBySheetKey(sheetKey);
    if (!table) return false;
    const normalizedRowId = String(rowId ?? '').trim();
    if (normalizedRowId) {
        return table.updatedRowIds.some(value => String(value) === normalizedRowId);
    }

    const normalizedRowIndex = Number(rowIndex);
    return Number.isInteger(normalizedRowIndex) && normalizedRowIndex >= 0 && table.updatedRowIndexes.includes(normalizedRowIndex);
}
