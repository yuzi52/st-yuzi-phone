import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { getTableLockState } from '../phone-core/data-api.js';
import { isTableSortDescending } from '../settings/table-sort.js';

const stateLogger = Logger.withScope({ scope: 'table-viewer/state', feature: 'table-viewer' });
const DIAGNOSTIC_STATE_KEYS = new Set([
    'mode', 'rowIndex', 'editMode', 'cellLockManageMode', 'saving',
    'lockManageMode', 'deleteManageMode', 'deletingRowIndex',
    'selectedDeleteRowIndexes', 'deletingSelection',
    'onlyShowReviewUpdates', 'pendingExternalTableUpdate',
]);

let sharedOnlyShowReviewUpdates = false;
export const getSharedOnlyShowReviewUpdates = () => sharedOnlyShowReviewUpdates;
export const setSharedOnlyShowReviewUpdates = (next) => { sharedOnlyShowReviewUpdates = next === true; };

export function normalizeRowIndexList(rowIndexes = [], descending = false) {
    const list = Array.from(new Set((Array.isArray(rowIndexes) ? rowIndexes : [rowIndexes])
        .map(Number)
        .filter(v => Number.isInteger(v) && v >= 0)));
    return list.sort((a, b) => (descending ? b - a : a - b));
}

const getClearedRowIndexList = (rowIndexes = []) => (normalizeRowIndexList(rowIndexes).length > 0 ? [] : rowIndexes);
const isRecordObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const getDraftValuesRecord = draftValues => (isRecordObject(draftValues) ? draftValues : {});
const getClearedDraftValues = (draftValues) => {
    const current = getDraftValuesRecord(draftValues);
    return Object.keys(current).length > 0 ? {} : current;
};

export class TableViewerState {
    constructor(initialState, options = {}) {
        this._state = { ...initialState };
        this._initialState = { ...initialState };
        this._allowedKeys = new Set(Object.keys(this._state));
        this._listeners = new Set();
        this._debug = options.debug || false;
    }

    get(key) {
        return this._state[key];
    }

    set(keyOrUpdates, value) {
        const updates = typeof keyOrUpdates === 'string' ? { [keyOrUpdates]: value } : keyOrUpdates;
        if (typeof updates !== 'object' || updates === null) {
            Logger.warn('[TableViewerState] set: 无效的更新参数');
            return this._state;
        }

        const changedKeys = [];
        const appliedUpdates = {};
        const invalidKeys = [];
        for (const [key, val] of Object.entries(updates)) {
            if (!this._allowedKeys.has(key)) {
                invalidKeys.push(key);
                continue;
            }
            appliedUpdates[key] = val;
            if (this._state[key] !== val) {
                changedKeys.push(key);
                this._state[key] = val;
            }
        }
        if (invalidKeys.length > 0) Logger.warn('[TableViewerState] set: 忽略未知状态键', invalidKeys);

        if (changedKeys.length > 0) {
            const changedUpdates = Object.fromEntries(changedKeys.map(key => [key, appliedUpdates[key]]));
            const diagnosticKeys = changedKeys.filter(key => DIAGNOSTIC_STATE_KEYS.has(key));
            if (diagnosticKeys.length > 0) {
                const s = this._state;
                stateLogger.info({
                    action: 'state.change',
                    message: t("表格查看器关键状态变更"),
                    context: {
                        changedKeys: diagnosticKeys,
                        updates: Object.fromEntries(diagnosticKeys.map(key => [key, changedUpdates[key]])),
                        snapshot: {
                            mode: s.mode, rowIndex: s.rowIndex, editMode: s.editMode,
                            cellLockManageMode: s.cellLockManageMode, saving: s.saving,
                            lockManageMode: s.lockManageMode, deleteManageMode: s.deleteManageMode,
                            deletingRowIndex: s.deletingRowIndex, selectedDeleteRowIndexes: s.selectedDeleteRowIndexes,
                            deletingSelection: s.deletingSelection, onlyShowReviewUpdates: s.onlyShowReviewUpdates,
                        },
                    },
                });
            }
            this._notifyListeners(changedKeys, changedUpdates);
            if (this._debug) Logger.debug('[TableViewerState] 状态变更:', changedKeys, changedUpdates);
        }
        return this._state;
    }

    batchUpdate(updates, refine) {
        if (typeof refine !== 'function') return this.set(updates);
        const snapshot = { ...this._state };
        const merged = isRecordObject(updates) ? { ...updates } : {};
        for (const [key, val] of Object.entries(merged)) {
            if (this._allowedKeys.has(key)) this._state[key] = val;
        }
        try {
            const extra = refine(this._state);
            if (isRecordObject(extra)) Object.assign(merged, extra);
        } finally {
            this._state = snapshot;
        }
        return this.set(merged);
    }

    reset(initialState = this._initialState) {
        const source = typeof initialState === 'object' && initialState !== null ? initialState : this._initialState;
        const invalidKeys = Object.keys(source).filter(key => !this._allowedKeys.has(key));
        const nextState = {};
        for (const key of this._allowedKeys) {
            nextState[key] = Object.prototype.hasOwnProperty.call(source, key) ? source[key] : this._initialState[key];
        }
        if (invalidKeys.length > 0) Logger.warn('[TableViewerState] reset: 忽略未知状态键', invalidKeys);
        this._state = nextState;
        this._notifyListeners(Object.keys(this._state), this._state);
        if (this._debug) Logger.debug('[TableViewerState] 状态重置');
    }

    subscribe(listener) {
        if (typeof listener !== 'function') return () => {};
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
    }

    syncLockState(lockState) {
        return this.set('lockState', lockState);
    }

    clearListManageModes() {
        return this.set({
            lockManageMode: false,
            deleteManageMode: false,
            selectedDeleteRowIndexes: getClearedRowIndexList(this._state.selectedDeleteRowIndexes),
            deletingSelection: false,
        });
    }

    setLockManageMode(enabled) {
        const nextEnabled = !!enabled;
        return this.set({
            lockManageMode: nextEnabled,
            deleteManageMode: nextEnabled ? false : this._state.deleteManageMode,
            selectedDeleteRowIndexes: nextEnabled ? getClearedRowIndexList(this._state.selectedDeleteRowIndexes) : this._state.selectedDeleteRowIndexes,
            deletingSelection: nextEnabled ? false : this._state.deletingSelection,
        });
    }

    setDeleteManageMode(enabled) {
        const nextEnabled = !!enabled;
        return this.set({
            deleteManageMode: nextEnabled,
            lockManageMode: nextEnabled ? false : this._state.lockManageMode,
            selectedDeleteRowIndexes: getClearedRowIndexList(this._state.selectedDeleteRowIndexes),
            deletingSelection: false,
        });
    }

    _transitionMode(mode, rowIndex) {
        return this.set({
            mode,
            rowIndex,
            editMode: false,
            draftValues: getClearedDraftValues(this._state.draftValues),
            lockManageMode: false,
            deleteManageMode: false,
            selectedDeleteRowIndexes: getClearedRowIndexList(this._state.selectedDeleteRowIndexes),
            deletingSelection: false,
            cellLockManageMode: false,
            saving: false,
            pendingExternalTableUpdate: null,
        });
    }

    enterDetailMode(rowIndex) {
        const nextRowIndex = Number(rowIndex);
        if (!Number.isInteger(nextRowIndex) || nextRowIndex < 0) {
            Logger.warn('[TableViewerState] enterDetailMode: 无效的行索引');
            return this._state;
        }
        return this._transitionMode('detail', nextRowIndex);
    }

    returnToListMode() {
        return this._transitionMode('list', -1);
    }

    setEditMode(enabled) {
        const nextEnabled = !!enabled;
        return this.set({
            editMode: nextEnabled,
            draftValues: nextEnabled ? this._state.draftValues : getClearedDraftValues(this._state.draftValues),
            cellLockManageMode: nextEnabled ? false : this._state.cellLockManageMode,
            pendingExternalTableUpdate: nextEnabled ? this._state.pendingExternalTableUpdate : null,
        });
    }

    setCellLockManageMode(enabled) {
        const nextEnabled = !!enabled;
        return this.set({
            cellLockManageMode: nextEnabled,
            editMode: nextEnabled ? false : this._state.editMode,
            draftValues: nextEnabled ? getClearedDraftValues(this._state.draftValues) : this._state.draftValues,
            pendingExternalTableUpdate: nextEnabled ? null : this._state.pendingExternalTableUpdate,
        });
    }

    setSaving(enabled) {
        return this.set('saving', !!enabled);
    }

    setPendingExternalTableUpdate(update = {}) {
        if (!isRecordObject(update)) {
            Logger.warn('[TableViewerState] setPendingExternalTableUpdate: 无效的外部更新摘要');
            return this._state;
        }
        return this.set('pendingExternalTableUpdate', { ...update });
    }

    clearPendingExternalTableUpdate() {
        return this._state.pendingExternalTableUpdate === null ? this._state : this.set('pendingExternalTableUpdate', null);
    }

    updateDraftValue(colIndex, value) {
        const idx = Number(colIndex);
        if (!Number.isInteger(idx) || idx < 0) {
            Logger.warn('[TableViewerState] updateDraftValue: 无效的列索引');
            return this._state;
        }
        const current = getDraftValuesRecord(this._state.draftValues);
        const key = String(idx);
        const nextValue = String(value ?? '');
        return current[key] === nextValue ? this._state : this.set('draftValues', { ...current, [key]: nextValue });
    }

    removeDraftValue(colIndex) {
        const idx = Number(colIndex);
        if (!Number.isInteger(idx) || idx < 0) {
            Logger.warn('[TableViewerState] removeDraftValue: 无效的列索引');
            return this._state;
        }
        const current = getDraftValuesRecord(this._state.draftValues);
        const key = String(idx);
        if (!Object.prototype.hasOwnProperty.call(current, key)) return this._state;
        const next = { ...current };
        delete next[key];
        return this.set('draftValues', Object.keys(next).length > 0 ? next : {});
    }

    clearDraftValues() {
        const current = getDraftValuesRecord(this._state.draftValues);
        const next = getClearedDraftValues(current);
        return next === current ? this._state : this.set('draftValues', next);
    }

    setSelectedDeleteRowIndexes(rowIndexes = []) {
        const next = normalizeRowIndexList(rowIndexes);
        const current = normalizeRowIndexList(this._state.selectedDeleteRowIndexes);
        if (next.length === current.length && next.every((v, i) => v === current[i])) return this._state;
        return this.set('selectedDeleteRowIndexes', next);
    }

    clearDeleteSelection() {
        return normalizeRowIndexList(this._state.selectedDeleteRowIndexes).length === 0
            ? this._state
            : this.set('selectedDeleteRowIndexes', []);
    }

    setDeletingSelection(enabled) {
        return this.set('deletingSelection', !!enabled);
    }

    reconcileAfterRowDelete(deletedRowIndex, remainingRowCount) {
        const deletedIdx = Number(deletedRowIndex);
        const remaining = Number(remainingRowCount);
        if (!Number.isInteger(deletedIdx) || deletedIdx < 0) {
            Logger.warn('[TableViewerState] reconcileAfterRowDelete: 无效的删除行索引');
            return this._state;
        }
        if (!Number.isInteger(remaining) || remaining < 0) {
            Logger.warn('[TableViewerState] reconcileAfterRowDelete: 无效的剩余行数');
            return this._state;
        }
        if (remaining === 0) return this.returnToListMode();
        const current = Number(this._state.rowIndex);
        if (!Number.isInteger(current) || current < 0) return this._state;
        const next = current === deletedIdx ? Math.min(current, remaining - 1) : (current > deletedIdx ? current - 1 : current);
        return next === current ? this._state : this.set('rowIndex', next);
    }

    _notifyListeners(changedKeys, updates) {
        for (const listener of this._listeners) {
            try { listener(changedKeys, updates); }
            catch (e) { Logger.warn('[TableViewerState] 监听器执行错误:', e); }
        }
    }

    setDebug(enabled) {
        this._debug = enabled;
    }
}

export function createTableViewerState(sheetKey) {
    const stateManager = new TableViewerState({
        mode: 'list',
        rowIndex: -1,
        editMode: false,
        cellLockManageMode: false,
        draftValues: {},
        lockState: getTableLockState(sheetKey),
        saving: false,
        lockManageMode: false,
        deleteManageMode: false,
        deletingRowIndex: -1,
        selectedDeleteRowIndexes: [],
        deletingSelection: false,
        listScrollTop: 0,
        detailScrollTop: 0,
        listSearchQuery: '',
        listSortDescending: isTableSortDescending(sheetKey),
        onlyShowReviewUpdates: getSharedOnlyShowReviewUpdates(),
        pendingExternalTableUpdate: null,
    });

    return new Proxy(stateManager, {
        get(target, prop) {
            if (prop in target) {
                const value = target[prop];
                return typeof value === 'function' ? value.bind(target) : value;
            }
            return target.get(String(prop));
        },
        set(target, prop, value) {
            target.set(String(prop), value);
            return true;
        },
    });
}
