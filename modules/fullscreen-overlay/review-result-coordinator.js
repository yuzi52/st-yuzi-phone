const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1000, 2000, 5000]);
const CHRONICLE_TABLE_NAMES = new Set(['纪要表', '纪要']);
const CHRONICLE_TODAY_RELATION_FIELDS = new Set(['与今天的关系', 'today_relation']);

const normalizeText = value => String(value ?? '').trim();

function normalizeRowIndex(value) {
    if (value === null || value === undefined || value === '') return -1;
    const rowIndex = Number(value);
    return Number.isInteger(rowIndex) && rowIndex >= 0 ? rowIndex : -1;
}

function isPlainSnapshot(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function buildChangeIdentity(change) {
    const rowKey = normalizeText(change?.rowKey);
    if (rowKey) return `row-key:${rowKey}`;
    const rowId = normalizeText(change?.rowId);
    if (rowId) return `row-id:${rowId}`;
    const rowIndex = normalizeRowIndex(change?.rowIndex);
    return rowIndex >= 0 ? `row-index:${rowIndex}` : `unidentified:${normalizeText(change?.type)}`;
}

function createChangeRecords(changes = []) {
    const counts = new Map();
    return (Array.isArray(changes) ? changes : [])
        .map(change => ({
            type: normalizeText(change?.type),
            rowKey: normalizeText(change?.rowKey),
            rowId: normalizeText(change?.rowId),
            rowIndex: normalizeRowIndex(change?.rowIndex),
            fields: (Array.isArray(change?.fields) ? change.fields : [])
                .map(f => ({ field: normalizeText(f?.field), before: String(f?.before ?? ''), after: String(f?.after ?? '') }))
                .sort((a, b) => a.field.localeCompare(b.field) || a.before.localeCompare(b.before) || a.after.localeCompare(b.after)),
        }))
        .map(change => ({ change, signature: JSON.stringify(change) }))
        .sort((a, b) => a.signature.localeCompare(b.signature))
        .map(({ change, signature }) => {
            const base = buildChangeIdentity(change);
            const occurrence = counts.get(base) ?? 0;
            counts.set(base, occurrence + 1);
            return { change, identity: `${base}\u001f${occurrence}`, signature };
        });
}

function normalizeReadyTables(result) {
    if (normalizeText(result?.status) !== 'ready') return [];
    const sessionKey = normalizeText(result?.sessionKey);
    const chatKey = normalizeText(result?.chatKey);
    if (!sessionKey) return [];
    return (Array.isArray(result?.tables) ? result.tables : [])
        .map(table => ({ table, sheetKey: normalizeText(table?.sheetKey) }))
        .filter(({ table, sheetKey }) => sheetKey && Array.isArray(table?.changes) && table.changes.length > 0)
        .map(({ table, sheetKey }) => {
            const changeRecords = createChangeRecords(table.changes);
            return {
                table,
                sheetKey,
                changeRecords,
                signatureKey: `${chatKey}\u001f${sessionKey}\u001f${sheetKey}`,
                signature: JSON.stringify({ sessionKey, chatKey, sheetKey, changes: changeRecords.map(r => r.change) }),
            };
        });
}

function isChronicleTodayRelationOnlyUpdate(table, change) {
    const fields = Array.isArray(change?.fields) ? change.fields : [];
    return CHRONICLE_TABLE_NAMES.has(normalizeText(table?.tableName))
        && normalizeText(change?.type) === 'update'
        && fields.length > 0
        && fields.every(f => CHRONICLE_TODAY_RELATION_FIELDS.has(normalizeText(f?.field)));
}

function hasConsumableChangedSheet(snapshot, sheetKey) {
    if (!isPlainSnapshot(snapshot) || !Object.prototype.hasOwnProperty.call(snapshot, sheetKey)) return false;
    const sheet = snapshot[sheetKey];
    return isPlainSnapshot(sheet) && Array.isArray(sheet.content) && Array.isArray(sheet.content[0]);
}

function buildChangedRowsBySheetKey(tables) {
    return Object.fromEntries(tables.map(({ sheetKey, table, deltaChanges }) => {
        const changes = Array.isArray(deltaChanges) ? deltaChanges : table.changes;
        if (changes.some(c => normalizeText(c?.type) === 'delete' && !normalizeText(c?.rowId))) {
            return [sheetKey, { rowIndexes: [], rowIds: [] }];
        }
        const rowIndexes = new Set();
        const rowIds = new Set();
        for (const change of changes) {
            if (isChronicleTodayRelationOnlyUpdate(table, change)) continue;
            const type = normalizeText(change?.type);
            if (type !== 'insert' && type !== 'update') continue;
            const rowIndex = normalizeRowIndex(change?.rowIndex);
            if (rowIndex >= 0) rowIndexes.add(rowIndex);
            const rowId = normalizeText(change?.rowId);
            if (rowId) rowIds.add(rowId);
        }
        return [sheetKey, {
            rowIndexes: [...rowIndexes].sort((a, b) => a - b),
            rowIds: [...rowIds].sort((a, b) => a.localeCompare(b)),
        }];
    }));
}

export function createReviewResultCoordinator(deps = {}) {
    const setTimeoutFn = typeof deps.setTimeout === 'function' ? deps.setTimeout : (...args) => globalThis.setTimeout(...args);
    const clearTimeoutFn = typeof deps.clearTimeout === 'function' ? deps.clearTimeout : (...args) => globalThis.clearTimeout(...args);

    const acceptedSignatures = new Map();
    const acceptedChangeBaseline = new Map();
    let started = false;
    let suspended = true;
    let suspensionMode = 'initial';
    let initialSuspendObserved = false;
    let generation = 0;
    let unsubscribe = null;
    let pending = null;
    let processingOwner = null;
    let retryTimer = null;
    let retryAttempt = 0;
    let nextRetryDelayMs = null;
    let acceptedSessionKey = '';
    let acceptedChatKey = '';
    let expectedChatKey = '';

    const resetAcceptedState = () => {
        acceptedSignatures.clear();
        acceptedChangeBaseline.clear();
        acceptedSessionKey = '';
        acceptedChatKey = '';
    };

    const clearRetryTimer = () => {
        const timer = retryTimer;
        retryTimer = null;
        nextRetryDelayMs = null;
        if (timer !== null) {
            try { clearTimeoutFn(timer); } catch {}
        }
    };

    const scheduleRetry = () => {
        if (!started || suspended || !pending || retryTimer !== null) return false;
        const delayMs = DEFAULT_RETRY_DELAYS_MS[Math.min(retryAttempt, DEFAULT_RETRY_DELAYS_MS.length - 1)];
        retryAttempt += 1;
        nextRetryDelayMs = delayMs;
        retryTimer = setTimeoutFn(() => {
            retryTimer = null;
            nextRetryDelayMs = null;
            void processPending();
        }, delayMs);
        return true;
    };

    const isTaskActive = (current, currentGeneration) => (
        started && !suspended && currentGeneration === generation && pending === current
    );

    async function processPending() {
        if (!started || suspended || processingOwner !== null || !pending) return false;
        const current = pending;
        const currentGeneration = generation;
        const taskOwner = {};
        processingOwner = taskOwner;

        try {
            if (!isTaskActive(current, currentGeneration)) return false;
            const accepted = await deps.onStableSnapshot?.(current.changedSnapshot, {
                changedSheetKeys: current.changedSheetKeys,
                changedRowsBySheetKey: current.changedRowsBySheetKey,
                reviewResult: current.result,
            });
            if (!isTaskActive(current, currentGeneration)) return false;
            if (accepted !== true) {
                scheduleRetry();
                return false;
            }
            acceptedSignatures.clear();
            current.signatures.forEach((sig, key) => acceptedSignatures.set(key, sig));
            acceptedChangeBaseline.clear();
            current.changeBaseline.forEach((changes, key) => acceptedChangeBaseline.set(key, new Map(changes)));
            acceptedSessionKey = current.sessionKey;
            acceptedChatKey = current.chatKey;
            pending = null;
            retryAttempt = 0;
            clearRetryTimer();
            return true;
        } catch {
            if (isTaskActive(current, currentGeneration)) scheduleRetry();
            return false;
        } finally {
            if (processingOwner === taskOwner) {
                processingOwner = null;
                if (started && !suspended && pending && pending !== current && retryTimer === null) {
                    void processPending();
                }
            }
        }
    }

    function acceptResult(result) {
        if (!started) return false;
        const sessionKey = normalizeText(result?.sessionKey);
        if (!sessionKey) return false;
        const chatKey = normalizeText(result?.chatKey);
        if (suspended && suspensionMode !== 'initial'
            && (suspensionMode !== 'chat' || !expectedChatKey || !chatKey || chatKey !== expectedChatKey)) {
            return false;
        }
        const status = normalizeText(result?.status);
        if (status === 'empty') {
            if (pending?.sessionKey === sessionKey && pending?.chatKey === chatKey) {
                generation += 1;
                clearRetryTimer();
                pending = null;
                retryAttempt = 0;
            }
            if (acceptedSessionKey === sessionKey && acceptedChatKey === chatKey) resetAcceptedState();
            return true;
        }
        if (status !== 'ready') return false;

        const tables = normalizeReadyTables(result);
        if (tables.length === 0) return false;
        const supplied = result?.changedSnapshot;
        if (tables.some(({ table, sheetKey }) => (
            table.changes.some(c => normalizeText(c?.type) === 'insert' || normalizeText(c?.type) === 'update')
            && !hasConsumableChangedSheet(supplied, sheetKey)
        ))) {
            return false;
        }
        const changedSnapshot = isPlainSnapshot(supplied) ? supplied : {};
        const signatures = new Map(tables.map(t => [t.signatureKey, t.signature]));
        const semanticSignature = JSON.stringify({
            sessionKey,
            chatKey,
            tables: tables.map(({ sheetKey, signature }) => [sheetKey, signature])
                .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])),
        });
        const sameAcceptedContext = acceptedSessionKey === sessionKey && acceptedChatKey === chatKey;
        if (pending?.semanticSignature === semanticSignature) return false;
        if (sameAcceptedContext && acceptedSignatures.size === signatures.size
            && [...acceptedSignatures].every(([k, s]) => Object.is(signatures.get(k), s))) {
            return false;
        }

        const changedTables = sameAcceptedContext
            ? tables.filter(({ signatureKey, signature }) => !Object.is(acceptedSignatures.get(signatureKey), signature))
            : tables;
        const playbackTables = changedTables.map((table) => {
            const baseline = sameAcceptedContext ? acceptedChangeBaseline.get(table.signatureKey) : null;
            const deltaChanges = sameAcceptedContext
                ? table.changeRecords.filter(r => !baseline || !Object.is(baseline.get(r.identity), r.signature)).map(r => r.change)
                : table.changeRecords.map(r => r.change);
            return { ...table, deltaChanges };
        });

        generation += 1;
        clearRetryTimer();
        retryAttempt = 0;
        pending = {
            result,
            sessionKey,
            chatKey,
            changedSnapshot,
            changedSheetKeys: changedTables.map(t => t.sheetKey),
            changedRowsBySheetKey: buildChangedRowsBySheetKey(playbackTables),
            signatures,
            changeBaseline: new Map(tables.map(t => [t.signatureKey, new Map(t.changeRecords.map(r => [r.identity, r.signature]))])),
            semanticSignature,
        };
        if (!suspended) void processPending();
        return true;
    }

    return Object.freeze({
        start() {
            if (started) return true;
            const disposer = deps.subscribeResults?.(acceptResult);
            if (typeof disposer !== 'function') return false;
            unsubscribe = disposer;
            started = true;
            suspended = true;
            suspensionMode = 'initial';
            initialSuspendObserved = false;
            expectedChatKey = '';
            generation += 1;
            return true;
        },
        stop() {
            started = false;
            suspended = true;
            suspensionMode = 'stopped';
            initialSuspendObserved = false;
            generation += 1;
            clearRetryTimer();
            pending = null;
            processingOwner = null;
            retryAttempt = 0;
            resetAcceptedState();
            expectedChatKey = '';
            const disposer = unsubscribe;
            unsubscribe = null;
            if (typeof disposer === 'function') {
                try { disposer(); } catch {}
            }
            return true;
        },
        suspendForChatChange(chatKey = null) {
            if (!started) return false;
            const requested = normalizeText(chatKey);
            const preservingInitial = suspensionMode === 'initial' && !initialSuspendObserved && !requested;
            initialSuspendObserved = true;
            suspended = true;
            suspensionMode = preservingInitial ? 'initial' : 'chat';
            expectedChatKey = preservingInitial ? '' : requested;
            generation += 1;
            clearRetryTimer();
            retryAttempt = 0;
            if (!preservingInitial) {
                pending = null;
                resetAcceptedState();
            }
            return true;
        },
        async resumeWithBaseline() {
            if (!started) return false;
            suspended = false;
            suspensionMode = 'active';
            expectedChatKey = '';
            generation += 1;
            clearRetryTimer();
            retryAttempt = 0;
            if (pending) void processPending();
            return true;
        },
        invalidateBaseline() {
            if (!started) return false;
            resetAcceptedState();
            return true;
        },
        getState: () => ({
            started,
            suspended,
            suspensionMode,
            processing: processingOwner !== null,
            hasPendingResult: Boolean(pending),
            hasRetryTimer: retryTimer !== null,
            retryAttempt,
            nextRetryDelayMs,
            acceptedSignatureCount: acceptedSignatures.size,
            acceptedSessionKey,
            acceptedChatKey,
            expectedChatKey,
        }),
    });
}
