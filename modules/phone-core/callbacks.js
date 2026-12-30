import { Logger } from '../error-handler.js';
import { getDB } from './db-bridge.js';
import { getPhoneCoreState, markPhoneRouteRefreshPending } from './state.js';

const logger = Logger.withScope({ scope: 'phone-core/callbacks', feature: 'callbacks' });
let viewingSheetOwnerCounter = 0;

function createTableSignal({ register, unregister, stateKey, action, label, withData = false }) {
    const subscribers = new Set();
    // 部分宿主只能注册，切回同一 API 时复用它原来的回调。
    const callbacks = new WeakMap();
    let owner = null;
    let unsubscribeLegacy = null;

    function detach() {
        const api = owner;
        if (!api) return;
        owner = null;
        getPhoneCoreState()[stateKey] = null;
        if (typeof api[unregister] !== 'function') return;
        try {
            api[unregister](callbacks.get(api));
            callbacks.delete(api);
            logger.debug({ action: action + '.unregister', message: label + '底层回调已注销' });
        } catch (error) {
            logger.warn({ action: action + '.unregister', message: '注销' + label + '底层回调失败', error });
        }
    }

    function ensure(api) {
        if (!subscribers.size) return false;
        if (owner !== api) detach();
        if (!api || typeof api[register] !== 'function') return false;
        const state = getPhoneCoreState();
        owner = api;
        if (callbacks.has(api)) {
            state[stateKey] = callbacks.get(api);
            return true;
        }

        const dispatch = (data) => {
            if (api !== owner || callbacks.get(api) !== dispatch || api !== getDB()) return;
            for (const subscriber of [...subscribers]) {
                try {
                    if (withData) subscriber(data);
                    else subscriber();
                } catch (error) {
                    logger.warn({ action: action + '.subscriber-error', message: label + '订阅回调执行失败', error });
                }
            }
        };
        // 宿主可能在注册过程中同步通知。
        callbacks.set(api, dispatch);
        state[stateKey] = dispatch;
        try {
            api[register](dispatch);
            logger.debug({ action: action + '.register', message: label + '底层回调已注册' });
            return true;
        } catch (error) {
            callbacks.delete(api);
            if (owner === api) {
                owner = null;
                state[stateKey] = null;
            }
            logger.warn({ action: action + '.register', message: '注册' + label + '底层回调失败', error });
            return false;
        }
    }

    function subscribe(callback) {
        if (typeof callback !== 'function') return null;
        const alreadySubscribed = subscribers.has(callback);
        subscribers.add(callback);
        if (!ensureTableSignals(signal)) {
            if (!alreadySubscribed) subscribers.delete(callback);
            return null;
        }
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            subscribers.delete(callback);
        };
    }

    function registerListener(callback) {
        if (typeof callback !== 'function') return false;
        unsubscribeLegacy?.();
        unsubscribeLegacy = subscribe(callback);
        return !!unsubscribeLegacy;
    }

    function unregisterListener() {
        unsubscribeLegacy?.();
        unsubscribeLegacy = null;
        if (!subscribers.size) detach();
    }

    const signal = { ensure, subscribe, registerListener, unregisterListener };
    return signal;
}

const updates = createTableSignal({
    register: 'registerTableUpdateCallback', unregister: 'unregisterTableUpdateCallback',
    stateKey: 'registeredTableUpdateCallback', action: 'table-update', label: '表格更新', withData: true,
});
const fills = createTableSignal({
    register: 'registerTableFillStartCallback', unregister: 'unregisterTableFillStartCallback',
    stateKey: 'registeredTableFillStartCallback', action: 'table-fill-start', label: '填表开始',
});

function ensureTableSignals(requested) {
    const api = getDB();
    const fillReady = fills.ensure(api);
    const updateReady = updates.ensure(api);
    return requested === fills ? fillReady : updateReady;
}

export function ensureTableUpdateListenerCurrent() {
    return ensureTableSignals(updates);
}

export function subscribeTableUpdate(callback) {
    return updates.subscribe(callback);
}

export function subscribeTableFillStart(callback) {
    return fills.subscribe(callback);
}

export const registerTableUpdateListener = updates.registerListener;
export const unregisterTableUpdateListener = updates.unregisterListener;
export const registerTableFillStartListener = fills.registerListener;
export const unregisterTableFillStartListener = fills.unregisterListener;

export function setCurrentViewingSheet(sheetKey) {
    const state = getPhoneCoreState();
    state.viewingSheetOwners.length = 0;
    state.currentViewingSheetKey = String(sheetKey ?? '').trim() || null;
    state.lastDataVersion = null;
}

export function getCurrentViewingSheet() {
    return getPhoneCoreState().currentViewingSheetKey;
}

export function acquireCurrentViewingSheet(sheetKey) {
    const normalizedSheetKey = String(sheetKey ?? '').trim();
    if (!normalizedSheetKey) return null;
    const owner = Object.freeze({
        id: ++viewingSheetOwnerCounter,
        sheetKey: normalizedSheetKey,
    });
    const state = getPhoneCoreState();
    state.viewingSheetOwners.push(owner);
    state.currentViewingSheetKey = normalizedSheetKey;
    state.lastDataVersion = null;
    return owner;
}

export function releaseCurrentViewingSheet(owner) {
    // 新旧页面会短暂共存，取消候选页时恢复尚未释放的查看者。
    const state = getPhoneCoreState();
    const owners = state.viewingSheetOwners;
    const index = owners.indexOf(owner);
    if (index < 0) return false;
    const wasActive = index === owners.length - 1;
    owners.splice(index, 1);
    if (!wasActive) return false;
    state.currentViewingSheetKey = owners.at(-1)?.sheetKey ?? null;
    state.lastDataVersion = null;
    return true;
}

export function isCurrentViewingSheetOwner(owner) {
    return !!owner && getPhoneCoreState().viewingSheetOwners.at(-1) === owner;
}

function computeDataVersion(data) {
    if (!data || typeof data !== 'object') return '';

    try {
        const jsonStr = JSON.stringify(data);
        let hash = 0;
        for (let i = 0; i < jsonStr.length; i++) {
            const char = jsonStr.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash &= hash;
        }
        return String(hash);
    } catch {
        return '';
    }
}

function resolveUpdatedSheetData(newData, sheetKey) {
    if (!newData || typeof newData !== 'object') return null;
    if (Object.prototype.hasOwnProperty.call(newData, sheetKey)) {
        return newData[sheetKey];
    }
    if (Array.isArray(newData?.content)) {
        return newData;
    }
    return null;
}

function shouldSkipSmartRefresh(state, sheetKey, newVersion) {
    if (!sheetKey) {
        logger.debug({
            action: 'smart-refresh.skip',
            message: 'smart refresh 跳过：当前无查看表',
            context: { reason: 'no-viewing-sheet' },
        });
        return true;
    }

    if (newVersion === state.lastDataVersion) {
        logger.debug({
            action: 'smart-refresh.skip',
            message: 'smart refresh 跳过：数据版本未变化',
            context: {
                reason: 'same-version',
                sheetKey,
                version: newVersion,
            },
        });
        return true;
    }

    return false;
}

function dispatchSmartRefreshEvent(sheetKey, newVersion) {
    const detail = {
        sheetKey,
        version: newVersion,
    };

    window.dispatchEvent(new CustomEvent('yuzi-phone-table-updated', { detail }));
    logger.debug({
        action: 'smart-refresh.dispatch',
        message: 'smart refresh 事件已派发',
        context: {
            sheetKey: detail.sheetKey,
            version: detail.version,
        },
    });
}

export function initSmartRefreshListener() {
    logger.debug({
        action: 'smart-refresh.setup',
        message: '开始注册 smart refresh 监听器',
    });

    const registered = registerTableUpdateListener((newData) => {
        const state = getPhoneCoreState();
        if (state.isPhoneActive === false) {
            // QQ owns its own data and visibility refresh; a table event must not rebuild its page stack.
            if (state.currentRoute !== 'qq' && !String(state.currentRoute).startsWith('qq:')) {
                markPhoneRouteRefreshPending('table-update', state);
            }
            return;
        }

        const sheetKey = String(state.currentViewingSheetKey || '').trim();
        if (!sheetKey) {
            shouldSkipSmartRefresh(state, sheetKey, '');
            return;
        }

        const sheetData = resolveUpdatedSheetData(newData, sheetKey);
        const newVersion = computeDataVersion(sheetData);
        if (shouldSkipSmartRefresh(state, sheetKey, newVersion)) return;

        state.lastDataVersion = newVersion;
        dispatchSmartRefreshEvent(sheetKey, newVersion);
    });

    if (!registered) {
        logger.debug({
            action: 'smart-refresh.setup',
            message: 'smart refresh 监听器注册失败（可选 API 缺失，已降级）',
        });
        return false;
    }

    logger.debug({
        action: 'smart-refresh.setup',
        message: 'smart refresh 监听器已注册',
    });
    return true;
}

export function resetDataVersion() {
    getPhoneCoreState().lastDataVersion = null;
}
