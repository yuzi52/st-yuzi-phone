import { t } from '../../i18n/index.js';
import { asText, isPlainRecord, isRecord } from '../../utils/value-coercion.js';

const DB_NAME = 'yuzi-phone-qq-v2';
const DB_VERSION = 4;
const STORE_NAME = 'state';
const SCOPE_STORE_NAME = 'scopes';
const MEDIA_STORE_NAME = 'media';
const UX_SCOPE_STORE_NAME = 'ux_scopes';
const STATE_KEY = 'root';
const SHARED_RESOURCES_KEY = 'sharedResources';
const IMAGE_LIBRARY_KEY = 'imageLibraryAssets';
const STICKERS_KEY = 'qq-v2.resources.stickers';

function isBlob(value) {
    return typeof globalThis.Blob === 'function' && value instanceof globalThis.Blob;
}

function cloneFallback(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(cloneFallback);
    if (isBlob(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneFallback(item)]));
}

function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (typeof globalThis.structuredClone === 'function') {
        return globalThis.structuredClone(value);
    }
    return cloneFallback(value);
}

export function createEmptyQQV2State() {
    return {
        version: 2,
        scopes: {},
        sharedResources: {},
    };
}

function normalizeState(value, copy = true) {
    const state = isRecord(value) ? (copy ? clone(value) : value) : createEmptyQQV2State();
    if (!isRecord(state.scopes)) state.scopes = {};
    if (!isRecord(state.sharedResources)) state.sharedResources = {};
    state.version = 2;
    return state;
}

function visitRecordMap(map, prefix, visitor) {
    if (!isRecord(map)) return;
    Object.entries(map).forEach(([id, record]) => {
        if (isRecord(record)) visitor(record, `${prefix}${id}`);
    });
}

function visitSharedMediaRecords(sharedResources, visitor) {
    visitRecordMap(sharedResources?.[IMAGE_LIBRARY_KEY], 'shared:image:', visitor);
    const stickers = sharedResources?.[STICKERS_KEY]?.stickers;
    if (Array.isArray(stickers)) {
        stickers.forEach((sticker) => {
            if (isRecord(sticker)) visitor(sticker, `shared:sticker:${asText(sticker.id)}`);
        });
    }
}

function visitScopeMediaRecords(scopeId, scope, visitor) {
    visitRecordMap(scope?.assets, `scope:${scopeId}:asset:`, visitor);
    // Synthesized voice audio lives beside the scope assets so the same
    // atomic write persists it and the same sweep releases orphaned blobs.
    visitRecordMap(scope?.voiceAssets, `scope:${scopeId}:voice:`, visitor);
}

function collectBucketMediaKeys(visitBucket) {
    const keys = new Set();
    visitBucket((record) => {
        const key = asText(record.mediaKey);
        if (key) keys.add(key);
    });
    return keys;
}

function prepareBucketMedia(visitBucket, writes) {
    const keys = new Set();
    visitBucket((record, fallbackKey) => {
        const blob = isBlob(record.blob) ? record.blob : null;
        const key = asText(record.mediaKey) || fallbackKey;
        if (blob) writes.set(key, blob);
        if (blob || asText(record.mediaKey)) {
            record.mediaKey = key;
            record.size = Math.max(0, Number(blob?.size ?? record.size) || 0);
        }
        if (Object.hasOwn(record, 'blob')) delete record.blob;
        const preparedKey = asText(record.mediaKey);
        if (preparedKey) keys.add(preparedKey);
    });
    return keys;
}

function createMediaKeyIndex(state) {
    const sharedMediaKeys = collectBucketMediaKeys((visit) => visitSharedMediaRecords(state?.sharedResources, visit));
    const scopeMediaKeys = new Map();
    Object.entries(state?.scopes || {}).forEach(([scopeId, scope]) => {
        scopeMediaKeys.set(scopeId, collectBucketMediaKeys((visit) => visitScopeMediaRecords(scopeId, scope, visit)));
    });
    return { sharedMediaKeys, scopeMediaKeys };
}

function prepareStateForPersistence(value, copy = true) {
    const state = normalizeState(value, copy);
    const writes = new Map();
    const sharedMediaKeys = prepareBucketMedia((visit) => visitSharedMediaRecords(state.sharedResources, visit), writes);
    const scopeMediaKeys = new Map();
    Object.entries(state.scopes).forEach(([scopeId, scope]) => {
        scopeMediaKeys.set(scopeId, prepareBucketMedia((visit) => visitScopeMediaRecords(scopeId, scope, visit), writes));
    });
    return { state, writes, sharedMediaKeys, scopeMediaKeys };
}

function createLazyMapProxy(baseMap) {
    const cloned = new Map();
    const deleted = new Set();
    const dirty = new Set();
    const assigned = new Set();

    const setEntry = (prop, value) => {
        deleted.delete(prop);
        const sameRef = cloned.has(prop) && cloned.get(prop) === value;
        cloned.set(prop, value);
        dirty.add(prop);
        if (!sameRef) assigned.add(prop);
        return true;
    };

    const proxy = new Proxy({}, {
        get(target, prop, receiver) {
            if (typeof prop === 'symbol' || deleted.has(prop)) return Reflect.get(target, prop, receiver);
            if (cloned.has(prop)) return cloned.get(prop);
            if (Object.hasOwn(baseMap, prop)) {
                const raw = baseMap[prop];
                if (raw === null || typeof raw !== 'object') return raw;
                const copied = clone(raw);
                cloned.set(prop, copied);
                dirty.add(prop);
                return copied;
            }
            return Reflect.get(target, prop, receiver);
        },
        set(target, prop, value, receiver) {
            if (typeof prop === 'symbol') return Reflect.set(target, prop, value, receiver);
            return setEntry(prop, value);
        },
        deleteProperty(target, prop) {
            if (typeof prop === 'symbol') return Reflect.deleteProperty(target, prop);
            cloned.delete(prop);
            assigned.delete(prop);
            if (Object.hasOwn(baseMap, prop)) {
                deleted.add(prop);
                dirty.add(prop);
            } else {
                dirty.delete(prop);
            }
            return true;
        },
        has(target, prop) {
            if (typeof prop === 'symbol' || deleted.has(prop)) return Reflect.has(target, prop);
            return cloned.has(prop) || Object.hasOwn(baseMap, prop) || Reflect.has(target, prop);
        },
        ownKeys(target) {
            const keys = new Set();
            for (const key of Object.keys(baseMap)) {
                if (!deleted.has(key)) keys.add(key);
            }
            for (const key of cloned.keys()) keys.add(key);
            return [...keys, ...Reflect.ownKeys(target)];
        },
        getOwnPropertyDescriptor(target, prop) {
            if (typeof prop === 'symbol') return Reflect.getOwnPropertyDescriptor(target, prop);
            if (deleted.has(prop)) return undefined;
            if (cloned.has(prop)) {
                return { value: cloned.get(prop), writable: true, enumerable: true, configurable: true };
            }
            if (Object.hasOwn(baseMap, prop)) {
                return { value: baseMap[prop], writable: true, enumerable: true, configurable: true };
            }
            return undefined;
        },
        defineProperty(target, prop, descriptor) {
            if (typeof prop === 'symbol') return Reflect.defineProperty(target, prop, descriptor);
            if (Object.hasOwn(descriptor, 'value')) return setEntry(prop, descriptor.value);
            return Reflect.defineProperty(target, prop, descriptor);
        },
    });

    return { proxy, cloned, deleted, dirty, assigned };
}

function attachTrackedBucket(draft, key, baseMap) {
    const tracker = createLazyMapProxy(baseMap);
    let replaced = false;
    let replacedValue = null;

    Object.defineProperty(draft, key, {
        enumerable: true,
        configurable: true,
        get() {
            return replaced ? replacedValue : tracker.proxy;
        },
        set(value) {
            if (value === tracker.proxy) {
                replaced = false;
                replacedValue = null;
                return;
            }
            replaced = true;
            replacedValue = value;
        },
    });

    return {
        tracker,
        isReplaced: () => replaced || !Object.hasOwn(draft, key),
        getReplaced: () => (isRecord(replacedValue) ? replacedValue : {}),
    };
}

function createTransactionalDraft(baseState) {
    const draft = { version: 2 };
    const scopes = attachTrackedBucket(draft, 'scopes', baseState.scopes);
    const shared = attachTrackedBucket(draft, 'sharedResources', baseState.sharedResources);
    return { draft, scopes, shared };
}

// 只比较本次访问过的普通数据。媒体、特殊对象及过深的结构一律按变更处理。
function sameStoredValue(a, b, depth = 0) {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth >= 48) return false;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
    } else if (!isPlainRecord(a) || !isPlainRecord(b)) return false;
    const keys = Object.keys(a);
    const otherKeys = Object.keys(b);
    if (keys.length !== otherKeys.length) return false;
    // 消息通常追加在末尾，优先检查最近的记录。
    for (let i = keys.length - 1; i >= 0; i--) {
        const key = keys[i];
        if (key !== otherKeys[i] || !sameStoredValue(a[key], b[key], depth + 1)) return false;
    }
    return true;
}

function resolveTrackedMap(baseMap, bucket) {
    const { tracker } = bucket;
    const writes = new Map();
    const deletedIds = new Set();

    if (bucket.isReplaced()) {
        const rawReplaced = bucket.getReplaced();
        const nextMap = {};
        for (const oldKey of Object.keys(baseMap)) {
            if (!Object.hasOwn(rawReplaced, oldKey)) deletedIds.add(oldKey);
        }
        for (const [key, value] of Object.entries(rawReplaced)) {
            if (Object.hasOwn(baseMap, key) && value === baseMap[key]) {
                nextMap[key] = value;
            } else {
                const clonedValue = clone(value);
                nextMap[key] = clonedValue;
                writes.set(key, clonedValue);
            }
        }
        return { dirty: true, replaced: true, nextMap, writes, deletedIds };
    }

    if (tracker.dirty.size === 0) {
        return { dirty: false, replaced: false, nextMap: baseMap, writes, deletedIds };
    }

    let nextMap = baseMap;
    for (const key of tracker.dirty) {
        if (tracker.deleted.has(key)) {
            if (nextMap === baseMap) nextMap = { ...baseMap };
            delete nextMap[key];
            deletedIds.add(key);
        } else {
            let nextValue = tracker.cloned.get(key);
            if (Object.hasOwn(baseMap, key) && sameStoredValue(baseMap[key], nextValue)) continue;
            if (nextMap === baseMap) nextMap = { ...baseMap };
            if (tracker.assigned.has(key)) nextValue = clone(nextValue);
            nextMap[key] = nextValue;
            writes.set(key, nextValue);
        }
    }
    return { dirty: nextMap !== baseMap, replaced: false, nextMap, writes, deletedIds };
}

function isMediaKeyReferencedElsewhere(key, nextSharedMediaKeys, nextScopeMediaKeys) {
    if (nextSharedMediaKeys.has(key)) return true;
    for (const scopeKeys of nextScopeMediaKeys.values()) {
        if (scopeKeys.has(key)) return true;
    }
    return false;
}

function prepareIncrementalCommit(baseState, baseMediaIndex, draftSession) {
    const scopesDiff = resolveTrackedMap(baseState.scopes, draftSession.scopes);
    const sharedDiff = resolveTrackedMap(baseState.sharedResources, draftSession.shared);

    const mediaWrites = new Map();
    const candidateDeletes = new Set();
    const nextScopeMediaKeys = scopesDiff.dirty
        ? new Map(baseMediaIndex.scopeMediaKeys)
        : baseMediaIndex.scopeMediaKeys;

    for (const scopeId of scopesDiff.deletedIds) {
        const prevKeys = baseMediaIndex.scopeMediaKeys.get(scopeId);
        if (prevKeys) {
            for (const key of prevKeys) candidateDeletes.add(key);
        }
        nextScopeMediaKeys.delete(scopeId);
    }

    for (const [scopeId, nextScope] of scopesDiff.writes) {
        const prevKeys = baseMediaIndex.scopeMediaKeys.get(scopeId);
        const nextKeys = prepareBucketMedia((visit) => visitScopeMediaRecords(scopeId, nextScope, visit), mediaWrites);
        nextScopeMediaKeys.set(scopeId, nextKeys);
        if (prevKeys) {
            for (const key of prevKeys) {
                if (!nextKeys.has(key)) candidateDeletes.add(key);
            }
        }
    }

    const sharedMediaDirty = sharedDiff.replaced
        || sharedDiff.writes.has(IMAGE_LIBRARY_KEY)
        || sharedDiff.writes.has(STICKERS_KEY)
        || sharedDiff.deletedIds.has(IMAGE_LIBRARY_KEY)
        || sharedDiff.deletedIds.has(STICKERS_KEY);
    let nextSharedMediaKeys = baseMediaIndex.sharedMediaKeys;
    if (sharedMediaDirty) {
        nextSharedMediaKeys = prepareBucketMedia(
            (visit) => visitSharedMediaRecords(sharedDiff.nextMap, visit),
            mediaWrites,
        );
        for (const key of baseMediaIndex.sharedMediaKeys) {
            if (!nextSharedMediaKeys.has(key)) candidateDeletes.add(key);
        }
    }

    const mediaDeletes = new Set();
    for (const key of candidateDeletes) {
        if (mediaWrites.has(key)) continue;
        if (!isMediaKeyReferencedElsewhere(key, nextSharedMediaKeys, nextScopeMediaKeys)) {
            mediaDeletes.add(key);
        }
    }

    const hasMutations = scopesDiff.writes.size > 0
        || scopesDiff.deletedIds.size > 0
        || sharedDiff.dirty
        || mediaWrites.size > 0
        || mediaDeletes.size > 0;

    return {
        hasMutations,
        scopeWrites: scopesDiff.writes,
        deletedScopeIds: scopesDiff.deletedIds,
        sharedDirty: sharedDiff.dirty,
        mediaWrites,
        mediaDeletes,
        nextState: hasMutations
            ? { version: 2, scopes: scopesDiff.nextMap, sharedResources: sharedDiff.nextMap }
            : baseState,
        nextMediaIndex: hasMutations
            ? { sharedMediaKeys: nextSharedMediaKeys, scopeMediaKeys: nextScopeMediaKeys }
            : baseMediaIndex,
    };
}

function cloneTransactionResult(value, draftSession, nextState) {
    if (value === null || typeof value !== 'object') return value;
    if (value === draftSession.draft) return clone(nextState);
    if (value === draftSession.scopes.tracker.proxy) return clone(nextState.scopes);
    if (value === draftSession.shared.tracker.proxy) return clone(nextState.sharedResources);
    try {
        return clone(value);
    } catch {
        return cloneFallback(value);
    }
}

function createReadSliceMethod(getStore, read, getRawState) {
    return async function readSlice(selector) {
        if (typeof selector !== 'function') {
            throw new TypeError('QQ v2 state store readSlice needs a selector');
        }
        if (this && this !== getStore() && typeof this.read === 'function' && this.read !== read) {
            return clone(selector(await this.read()));
        }
        return clone(selector(await getRawState()));
    };
}

function sharedResourceKey(value) {
    const key = asText(value);
    if (!key) throw new TypeError('QQ v2 shared resource storage needs a key');
    return key;
}

/**
 * Extension-wide key-value storage backed by the same atomic v2 IndexedDB
 * document. Its bucket is explicitly outside `scopes`, so an API preset or
 * sticker library never belongs to one SillyTavern chat.
 */
export function createQQV2SharedResourceStorage(options = {}) {
    const stateStore = options.stateStore;
    if (!stateStore || typeof stateStore.read !== 'function' || typeof stateStore.transact !== 'function') {
        throw new TypeError('QQ v2 shared resource storage needs a state store');
    }

    const readSlice = async (key, select) => {
        const resourceKey = sharedResourceKey(key);
        const pick = state => select(state.sharedResources?.[resourceKey]);
        return typeof stateStore.readSlice === 'function' ? stateStore.readSlice(pick) : pick(await stateStore.read());
    };
    return Object.freeze({
        readSlice,
        get: key => readSlice(key, value => value),
        async set(key, value) {
            const resourceKey = sharedResourceKey(key);
            await stateStore.transact((state) => {
                if (!isRecord(state.sharedResources)) state.sharedResources = {};
                state.sharedResources[resourceKey] = clone(value);
            });
        },
        async delete(key) {
            const resourceKey = sharedResourceKey(key);
            return stateStore.transact((state) => {
                if (!isRecord(state.sharedResources)) state.sharedResources = {};
                if (!Object.hasOwn(state.sharedResources, resourceKey)) return false;
                delete state.sharedResources[resourceKey];
                return true;
            });
        },
    });
}

/** A test-friendly serial state store with the same public contract as IndexedDB. */
export function createMemoryQQV2StateStore(initialState = undefined) {
    const initial = prepareStateForPersistence(initialState);
    let state = initial.state;
    let mediaIndex = {
        sharedMediaKeys: initial.sharedMediaKeys,
        scopeMediaKeys: initial.scopeMediaKeys,
    };
    const media = new Map(initial.writes);
    const uxScopes = new Map();
    let pending = Promise.resolve();

    const read = async () => {
        await pending;
        return clone(state);
    };

    const store = Object.freeze({
        read,
        readSlice: createReadSliceMethod(() => store, read, async () => {
            await pending;
            return state;
        }),
        async readSharedResources() {
            await pending;
            return clone(state.sharedResources);
        },
        transact(mutator) {
            const task = pending.then(async () => {
                const draftSession = createTransactionalDraft(state);
                const result = await mutator(draftSession.draft);
                const commit = prepareIncrementalCommit(state, mediaIndex, draftSession);
                commit.mediaWrites.forEach((blob, key) => media.set(key, blob));
                commit.mediaDeletes.forEach((key) => media.delete(key));
                state = commit.nextState;
                mediaIndex = commit.nextMediaIndex;
                return cloneTransactionResult(result, draftSession, commit.nextState);
            });
            pending = task.catch(() => {});
            return task;
        },
        async readMedia(key) {
            await pending;
            return media.get(asText(key)) || null;
        },
        async readUxScope(scopeId) {
            const normalizedKey = asText(scopeId);
            if (!normalizedKey || !uxScopes.has(normalizedKey)) return null;
            return clone(uxScopes.get(normalizedKey));
        },
        async writeUxScope(scopeId, value) {
            const normalizedKey = asText(scopeId);
            if (!normalizedKey) return false;
            uxScopes.set(normalizedKey, clone(value));
            return true;
        },
        async deleteUxScope(scopeId) {
            const normalizedKey = asText(scopeId);
            if (!normalizedKey) return false;
            return uxScopes.delete(normalizedKey);
        },
        async close() {},
    });
    return store;
}

function requestResult(request, label) {
    return new Promise((resolve, reject) => {
        request.addEventListener('success', () => resolve(request.result), { once: true });
        request.addEventListener('error', () => reject(new Error(t`${label}失败`)), { once: true });
    });
}

function transactionDone(transaction, label) {
    return new Promise((resolve, reject) => {
        transaction.addEventListener('complete', resolve, { once: true });
        transaction.addEventListener('abort', () => reject(new Error(t`${label}已中止`)), { once: true });
        transaction.addEventListener('error', () => reject(new Error(t`${label}失败`)), { once: true });
    });
}

async function runTransaction(transaction, label, enqueue) {
    const done = transactionDone(transaction, label);
    let request;
    try {
        request = enqueue();
    } catch (error) {
        // put() 同步抛错不会取消已经排队的请求。
        transaction.abort();
        await done.catch(() => {});
        throw error;
    }
    if (!request) return done;
    const [value] = await Promise.all([requestResult(request, label), done]);
    return value;
}

function ensureStore(db, transaction, name, keyPath) {
    return db.objectStoreNames.contains(name)
        ? transaction.objectStore(name)
        : db.createObjectStore(name, { keyPath });
}

function migrateLegacyRoot(transaction, root) {
    const value = root?.value;
    // 常规读取允许补默认值，迁移时不能用空集合替换无法识别的旧数据。
    if (!isPlainRecord(value) || !isPlainRecord(value.scopes)
        || Object.values(value.scopes).some(scope => !isPlainRecord(scope))
        || (Object.hasOwn(value, 'sharedResources') && !isPlainRecord(value.sharedResources))) {
        throw new Error(t('QQ 旧数据结构异常，已取消升级并保留原数据'));
    }
    // get() 已返回独立副本，包含 v1 内嵌媒体时在同一事务拆出。
    const { state, writes } = prepareStateForPersistence(value, false);
    const media = transaction.objectStore(MEDIA_STORE_NAME);
    const scopes = transaction.objectStore(SCOPE_STORE_NAME);
    const shared = transaction.objectStore(STORE_NAME);
    writes.forEach((blob, id) => media.put({ id, blob }));
    for (const [scopeId, scope] of Object.entries(state.scopes)) scopes.put({ scopeId, value: scope });
    shared.put({ id: SHARED_RESOURCES_KEY, value: state.sharedResources });
    shared.delete(STATE_KEY);
}

function openDatabase(indexedDb) {
    return new Promise((resolve, reject) => {
        const request = indexedDb.open(DB_NAME, DB_VERSION);
        let upgradeError;

        request.addEventListener('upgradeneeded', (event) => {
            const db = request.result;
            const transaction = request.transaction;
            const stateStore = ensureStore(db, transaction, STORE_NAME, 'id');
            ensureStore(db, transaction, SCOPE_STORE_NAME, 'scopeId');
            ensureStore(db, transaction, MEDIA_STORE_NAME, 'id');
            ensureStore(db, transaction, UX_SCOPE_STORE_NAME, 'scopeId');

            if (!event.oldVersion || event.oldVersion >= 4) return;
            const legacy = stateStore.get(STATE_KEY);
            legacy.addEventListener('success', () => {
                if (legacy.result === undefined) return;
                try {
                    migrateLegacyRoot(transaction, legacy.result);
                } catch (error) {
                    upgradeError = error;
                    transaction.abort();
                }
            }, { once: true });
        });
        request.addEventListener('success', () => resolve(request.result), { once: true });
        request.addEventListener('error', () => reject(upgradeError || new Error(t("打开 QQ v2 本地数据库失败"))), { once: true });
    });
}

/**
 * Browser persistence for v2. Per-scope sharding keeps each chat scope in its
 * own IndexedDB record while one atomic transaction commits dirty scopes,
 * shared resources, and media blobs together.
 */
export function createIndexedDbQQV2StateStore(options = {}) {
    const indexedDb = options.indexedDB || globalThis.indexedDB;
    if (!indexedDb || typeof indexedDb.open !== 'function') {
        throw new Error(t("当前环境不支持 IndexedDB"));
    }
    let databasePromise = null;
    let cachedState = null;
    let cachedMediaIndex = null;
    let hasCachedState = false;
    let cacheGeneration = 0;
    let pendingStateRead = null;
    let pending = Promise.resolve();
    const uxPendingByScope = new Map();

    const database = () => {
        databasePromise ??= openDatabase(indexedDb).catch(error => {
            databasePromise = null;
            throw error;
        });
        return databasePromise;
    };
    const invalidateStateCache = () => {
        cacheGeneration += 1;
        pendingStateRead = null;
        cachedState = null;
        cachedMediaIndex = null;
        hasCachedState = false;
    };
    const enqueueUxScope = (scopeId, fn) => {
        const normalizedKey = asText(scopeId);
        const prev = uxPendingByScope.get(normalizedKey) || Promise.resolve();
        const task = prev.then(fn);
        const settled = task.catch(() => {}).finally(() => {
            if (uxPendingByScope.get(normalizedKey) === settled) {
                uxPendingByScope.delete(normalizedKey);
            }
        });
        uxPendingByScope.set(normalizedKey, settled);
        return task;
    };
    const loadRawState = async (generation) => {
        const db = await database();
        const transaction = db.transaction([STORE_NAME, SCOPE_STORE_NAME], 'readonly');
        const stateStore = transaction.objectStore(STORE_NAME);
        const scopesStore = transaction.objectStore(SCOPE_STORE_NAME);
        const done = transactionDone(transaction, '读取 QQ v2 状态');
        const [scopeRecords, sharedRecord, legacyRootRecord] = await Promise.all([
            requestResult(scopesStore.getAll(), '读取 QQ v2 作用域状态'),
            requestResult(stateStore.get(SHARED_RESOURCES_KEY), '读取 QQ v2 共享资源'),
            requestResult(stateStore.get(STATE_KEY), '读取 QQ v2 状态'),
            done,
        ]);

        let rawValue;
        if (scopeRecords.length > 0 || sharedRecord !== undefined) {
            const scopes = {};
            for (const row of scopeRecords) {
                if (row && typeof row.scopeId === 'string') scopes[row.scopeId] = row.value;
            }
            rawValue = {
                version: 2,
                scopes,
                sharedResources: isRecord(sharedRecord?.value) ? sharedRecord.value : {},
            };
        } else if (legacyRootRecord?.value) {
            rawValue = legacyRootRecord.value;
        } else {
            rawValue = createEmptyQQV2State();
        }

        // IndexedDB 已返回独立副本；旧 clone fallback 的类型转换仍需保留。
        const normalized = normalizeState(rawValue, typeof globalThis.structuredClone !== 'function');
        if (generation === cacheGeneration) {
            cachedState = normalized;
            cachedMediaIndex = createMediaKeyIndex(normalized);
            hasCachedState = true;
            return cachedState;
        }
        return normalized;
    };
    const readRawState = () => {
        if (hasCachedState) return cachedState;
        // 失效后旧请求仍可结束，但不能清理新代次正在读取的任务。
        if (!pendingStateRead) {
            const task = loadRawState(cacheGeneration).finally(() => {
                if (pendingStateRead === task) pendingStateRead = null;
            });
            pendingStateRead = task;
        }
        return pendingStateRead;
    };
    const enqueueCommit = (transaction, commit) => {
        if (commit.sharedDirty) {
            transaction.objectStore(STORE_NAME).put({
                id: SHARED_RESOURCES_KEY,
                value: commit.nextState.sharedResources,
            });
        }
        if (commit.scopeWrites.size > 0 || commit.deletedScopeIds.size > 0) {
            const scopesStore = transaction.objectStore(SCOPE_STORE_NAME);
            commit.scopeWrites.forEach((value, scopeId) => scopesStore.put({ scopeId, value }));
            commit.deletedScopeIds.forEach((scopeId) => scopesStore.delete(scopeId));
        }
        if (commit.mediaWrites.size > 0 || commit.mediaDeletes.size > 0) {
            const mediaStore = transaction.objectStore(MEDIA_STORE_NAME);
            commit.mediaWrites.forEach((blob, id) => mediaStore.put({ id, blob }));
            commit.mediaDeletes.forEach((id) => mediaStore.delete(id));
        }
    };
    const writeCommit = async (commit) => {
        if (!commit.hasMutations) return;
        const db = await database();
        const transaction = db.transaction([STORE_NAME, SCOPE_STORE_NAME, MEDIA_STORE_NAME], 'readwrite');
        return runTransaction(transaction, '保存 QQ v2 状态', () => enqueueCommit(transaction, commit));
    };
    const runSingleStoreTx = async (storeName, mode, label, operation) => {
        const db = await database();
        const transaction = db.transaction([storeName], mode);
        return runTransaction(transaction, label, () => operation(transaction.objectStore(storeName)));
    };
    const readMedia = async (key) => {
        const normalizedKey = asText(key);
        if (!normalizedKey) return null;
        const record = await runSingleStoreTx(MEDIA_STORE_NAME, 'readonly', '读取 QQ v2 媒体', (s) => s.get(normalizedKey));
        return isBlob(record?.blob) ? record.blob : null;
    };
    const readUxScopeRecord = async (scopeId) => {
        const normalizedKey = asText(scopeId);
        if (!normalizedKey) return null;
        const record = await runSingleStoreTx(UX_SCOPE_STORE_NAME, 'readonly', '读取 QQ v2 扩展状态', (s) => s.get(normalizedKey));
        if (!record || record.value === undefined || record.value === null) return null;
        return typeof globalThis.structuredClone === 'function' ? record.value : clone(record.value);
    };
    const writeUxScopeRecord = async (scopeId, value) => {
        const normalizedKey = asText(scopeId);
        if (!normalizedKey) return false;
        await runSingleStoreTx(UX_SCOPE_STORE_NAME, 'readwrite', '保存 QQ v2 扩展状态', (s) => {
            s.put({ scopeId: normalizedKey, value: clone(value) });
        });
        return true;
    };
    const deleteUxScopeRecord = async (scopeId) => {
        const normalizedKey = asText(scopeId);
        if (!normalizedKey) return false;
        await runSingleStoreTx(UX_SCOPE_STORE_NAME, 'readwrite', '删除 QQ v2 扩展状态', (s) => {
            s.delete(normalizedKey);
        });
        return true;
    };

    const read = async () => {
        await pending;
        return clone(hasCachedState ? cachedState : await readRawState());
    };

    const store = Object.freeze({
        read,
        readSlice: createReadSliceMethod(() => store, read, async () => {
            await pending;
            return readRawState();
        }),
        // 正文选图与 QQ 使用不同连接，不能复用上次选图的缓存。IndexedDB 已返回独立副本。
        async readSharedResources() {
            await pending;
            const record = await runSingleStoreTx(STORE_NAME, 'readonly', '读取 QQ v2 共享资源', s => s.get(SHARED_RESOURCES_KEY));
            return isRecord(record?.value) ? record.value : {};
        },
        transact(mutator) {
            const task = pending.then(async () => {
                const baseState = hasCachedState ? cachedState : await readRawState();
                const baseMediaIndex = cachedMediaIndex ?? createMediaKeyIndex(baseState);
                const generation = cacheGeneration;
                const draftSession = createTransactionalDraft(baseState);
                const result = await mutator(draftSession.draft);
                const commit = prepareIncrementalCommit(baseState, baseMediaIndex, draftSession);
                try {
                    await writeCommit(commit);
                } catch (error) {
                    invalidateStateCache();
                    throw error;
                }
                if (commit.hasMutations && generation === cacheGeneration) {
                    cacheGeneration += 1;
                    cachedState = commit.nextState;
                    cachedMediaIndex = commit.nextMediaIndex;
                    hasCachedState = true;
                }
                return cloneTransactionResult(result, draftSession, commit.nextState);
            });
            pending = task.catch(() => {});
            return task;
        },
        async readMedia(key) {
            await pending;
            return readMedia(key);
        },
        readUxScope(scopeId) {
            const normalizedKey = asText(scopeId);
            if (!normalizedKey) return Promise.resolve(null);
            return enqueueUxScope(normalizedKey, () => readUxScopeRecord(normalizedKey));
        },
        writeUxScope(scopeId, value) {
            const normalizedKey = asText(scopeId);
            if (!normalizedKey) return Promise.resolve(false);
            return enqueueUxScope(normalizedKey, () => writeUxScopeRecord(normalizedKey, value));
        },
        deleteUxScope(scopeId) {
            const normalizedKey = asText(scopeId);
            if (!normalizedKey) return Promise.resolve(false);
            return enqueueUxScope(normalizedKey, () => deleteUxScopeRecord(normalizedKey));
        },
        async close() {
            invalidateStateCache();
            if (!databasePromise) return;
            const db = await databasePromise.catch(() => null);
            if (!db) return;
            db.close();
            databasePromise = null;
        },
    });
    return store;
}
