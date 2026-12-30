import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { getTavernHelper } from '../integration/tavern-helper-bridge.js';
import {
    findVariableGroup,
    isMvuTupleLeaf as isMvuTupleLeafValue,
    isVariableGroup,
    isVariableKey,
} from './variable-path.js';

const logger = Logger.withScope ? Logger.withScope({ scope: 'variable-manager/api' }) : Logger;
const DEFAULT_MVU_READ_OPTIONS = Object.freeze({ waitMvu: true, timeoutMs: 1200, retryIntervalMs: 120 });
const messageScope = (messageId) => ({ type: 'message', message_id: messageId });

export function isMvuAvailable() {
    try {
        return typeof window !== 'undefined' && typeof window.Mvu?.getMvuData === 'function';
    } catch {
        return false;
    }
}

export function getLastMessageId() {
    const helper = getTavernHelper();
    if (typeof helper?.getLastMessageId !== 'function') return -1;
    try {
        return helper.getLastMessageId();
    } catch (error) {
        logger.error?.({ action: 'getLastMessageId', message: '获取最新楼层号失败', error });
        return -1;
    }
}

function normalizeMessageId(messageId = 'latest') {
    const resolvedId = messageId === 'latest' ? getLastMessageId() : Number(messageId);
    return Number.isFinite(resolvedId) ? Math.trunc(resolvedId) : -1;
}

function normalizePlainObject(value) {
    return isVariableGroup(value) ? value : {};
}

function toSafeNumber(value, fallback, strictPositive = false) {
    const num = Number(value);
    return Number.isFinite(num) && (strictPositive ? num > 0 : num >= 0) ? num : fallback;
}

function delay(ms) {
    return new Promise((resolve) => globalThis.setTimeout(resolve, toSafeNumber(ms, 0)));
}

function resolveWaitGlobalInitialized() {
    if (typeof globalThis !== 'undefined' && typeof globalThis.waitGlobalInitialized === 'function') {
        return globalThis.waitGlobalInitialized.bind(globalThis);
    }
    if (typeof window !== 'undefined' && typeof window.waitGlobalInitialized === 'function') {
        return window.waitGlobalInitialized.bind(window);
    }
    return null;
}

async function waitForMvuInitialized(timeoutMs) {
    const waitGlobalInitialized = resolveWaitGlobalInitialized();
    if (typeof waitGlobalInitialized !== 'function') return false;
    const safeTimeout = toSafeNumber(timeoutMs, DEFAULT_MVU_READ_OPTIONS.timeoutMs, true);
    try {
        await Promise.race([
            Promise.resolve().then(() => waitGlobalInitialized('Mvu')),
            delay(safeTimeout).then(() => { throw new Error(t`等待 MVU 初始化超时: ${safeTimeout}ms`); }),
        ]);
        return true;
    } catch (error) {
        logger.warn?.({ action: 'waitForMvuInitialized', message: '等待 MVU 初始化失败，将继续使用有限重试', error });
        return false;
    }
}

async function readMvuDataWithRetry(messageId, options = {}) {
    const opts = { ...DEFAULT_MVU_READ_OPTIONS, ...(isVariableGroup(options) ? options : {}) };
    const timeoutMs = toSafeNumber(opts.timeoutMs, DEFAULT_MVU_READ_OPTIONS.timeoutMs);
    const retryIntervalMs = toSafeNumber(opts.retryIntervalMs, DEFAULT_MVU_READ_OPTIONS.retryIntervalMs, true);
    const maxAttempts = Math.max(1, Math.ceil(Math.max(timeoutMs, retryIntervalMs) / retryIntervalMs));
    const waitedMvu = opts.waitMvu === true ? await waitForMvuInitialized(timeoutMs) : false;

    let lastMvuData = null;
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (!isMvuAvailable()) break;
        try {
            const mvuData = window.Mvu.getMvuData(messageScope(messageId));
            lastMvuData = mvuData || null;
            if (isVariableGroup(mvuData?.stat_data) && Object.keys(mvuData.stat_data).length > 0) {
                return { mvuData, waitedMvu, attempts: attempt, error: null };
            }
        } catch (error) {
            lastError = error;
            logger.warn?.({ action: 'readMvuDataWithRetry.read', message: '读取 MVU 数据失败，将继续有限重试', error });
        }
        if (attempt < maxAttempts) await delay(retryIntervalMs);
    }
    return { mvuData: lastMvuData, waitedMvu, attempts: maxAttempts, error: lastError };
}

function buildReadResult(status, data, isMvu, raw, messageId, meta = {}, error = undefined) {
    return {
        status,
        data: normalizePlainObject(data),
        isMvu: !!isMvu,
        raw: raw || {},
        messageId,
        meta: { source: 'none', waitedMvu: false, attempts: 0, ...meta },
        ...(error ? { error } : {}),
    };
}

function readTavernHelperVariables(messageId, fallbackError = null, meta = {}) {
    const helper = getTavernHelper();
    if (typeof helper?.getVariables !== 'function') {
        return buildReadResult(fallbackError ? 'error' : 'unavailable', {}, false, {}, messageId, { source: 'none', ...meta }, fallbackError || undefined);
    }
    try {
        const vars = helper.getVariables(messageScope(messageId));
        const data = normalizePlainObject(vars);
        return buildReadResult(Object.keys(data).length > 0 ? 'ready' : 'empty', data, false, vars || {}, messageId, { source: 'tavern-helper', ...meta });
    } catch (error) {
        logger.error?.({ action: 'readTavernHelperVariables', message: '获取楼层变量失败', error });
        return buildReadResult('error', {}, false, {}, messageId, { source: 'tavern-helper', ...meta }, error);
    }
}

export async function getFloorVariablesAsync(messageId = 'latest', options = {}) {
    const resolvedId = normalizeMessageId(messageId);
    if (resolvedId < 0) return buildReadResult('unavailable', {}, false, {}, resolvedId, { source: 'none' });

    const opts = { ...DEFAULT_MVU_READ_OPTIONS, ...(isVariableGroup(options) ? options : {}) };
    const mvuInitiallyAvailable = isMvuAvailable();
    let waitedMvu = false;
    let mvuAvailableAfterWait = mvuInitiallyAvailable;

    if (!mvuInitiallyAvailable && opts.waitMvu !== false) {
        waitedMvu = await waitForMvuInitialized(opts.timeoutMs);
        mvuAvailableAfterWait = isMvuAvailable();
    }

    const availabilityMeta = { waitedMvu, mvuInitiallyAvailable, mvuAvailableAfterWait };

    if (mvuInitiallyAvailable || mvuAvailableAfterWait) {
        const result = await readMvuDataWithRetry(resolvedId, {
            ...options,
            waitMvu: mvuInitiallyAvailable && opts.waitMvu === true,
        });
        const mvuMeta = {
            source: 'mvu',
            waitedMvu: waitedMvu || result.waitedMvu,
            attempts: result.attempts,
            mvuInitiallyAvailable,
            mvuAvailableAfterWait,
        };
        if (result.mvuData) {
            const data = normalizePlainObject(result.mvuData.stat_data);
            if (Object.keys(data).length > 0) {
                return buildReadResult('ready', data, true, result.mvuData, resolvedId, { ...mvuMeta });
            }
            const fallback = readTavernHelperVariables(resolvedId, result.error, availabilityMeta);
            // TavernHelper may expose the MVU envelope itself, even before there are any variables.
            if (fallback.status === 'ready' && !isVariableGroup(fallback.data.stat_data)) return fallback;
            return buildReadResult('empty', data, true, result.mvuData, resolvedId, { ...mvuMeta }, result.error || undefined);
        }
        if (result.error) {
            const fallback = readTavernHelperVariables(resolvedId, result.error, availabilityMeta);
            if (fallback.status !== 'unavailable') return fallback;
            return buildReadResult('error', {}, true, {}, resolvedId, mvuMeta, result.error);
        }
    }

    return readTavernHelperVariables(resolvedId, null, availabilityMeta);
}

export async function setFloorVariable(messageId, path, newValue) {
    if (messageId < 0 || !path) return false;
    if (isMvuAvailable()) {
        try {
            const mvuData = window.Mvu.getMvuData(messageScope(messageId));
            if (mvuData) {
                const oldValue = getNestedValue(mvuData.stat_data, path);
                const oldDescription = isMvuTupleLeafValue(oldValue) && typeof oldValue[1] === 'string' ? oldValue[1] : '';
                const updated = await window.Mvu.setMvuVariable(mvuData, path, newValue, { reason: '变量管理器手动修改' });
                if (updated === false) return false;
                if (oldDescription) {
                    const updatedValue = getNestedValue(mvuData.stat_data, path);
                    if (!isMvuTupleLeafValue(updatedValue) || updatedValue[1] !== oldDescription) {
                        setNestedValue(mvuData.stat_data, path, [newValue, oldDescription]);
                    }
                }
                const written = await window.Mvu.replaceMvuData(mvuData, { type: 'message', message_id: messageId });
                return written !== false;
            }
        } catch (error) {
            logger.warn?.({ action: 'setFloorVariable.mvu', message: 'MVU 设置失败，降级到通用接口', error });
        }
    }

    const helper = getTavernHelper();
    if (typeof helper?.updateVariablesWith !== 'function') return false;
    try {
        await helper.updateVariablesWith((vars) => {
            if (typeof _ !== 'undefined' && typeof _.set === 'function') _.set(vars, path, newValue);
            else setNestedValue(vars, path, newValue);
            return vars;
        }, messageScope(messageId));
        return true;
    } catch (error) {
        logger.error?.({ action: 'setFloorVariable', message: '设置变量失败', error });
        return false;
    }
}

export async function deleteFloorVariable(messageId, path) {
    if (messageId < 0 || !path) return false;
    if (isMvuAvailable()) {
        try {
            const mvuData = window.Mvu.getMvuData(messageScope(messageId));
            if (mvuData?.stat_data) {
                if (typeof _ !== 'undefined' && typeof _.unset === 'function') {
                    _.unset(mvuData.stat_data, path);
                    _.unset(mvuData.display_data, path);
                    _.unset(mvuData.delta_data, path);
                } else {
                    deleteMvuVariablePath(mvuData, path);
                }
                await window.Mvu.replaceMvuData(mvuData, messageScope(messageId));
                return true;
            }
        } catch (error) {
            logger.warn?.({ action: 'deleteFloorVariable.mvu', message: 'MVU 删除失败，降级到通用接口', error });
        }
    }

    const helper = getTavernHelper();
    if (typeof helper?.deleteVariable !== 'function') return false;
    try {
        await helper.deleteVariable(path, messageScope(messageId));
        return true;
    } catch (error) {
        logger.error?.({ action: 'deleteFloorVariable', message: '删除变量失败', error });
        return false;
    }
}

export async function addFloorVariable(messageId, { source, location, name, value, isCurrent }) {
    if (!isVariableKey(name) || !location.every(isVariableKey)) {
        throw new Error(t("变量名称不能含有点号、方括号、换行或使用保留名称。"));
    }

    const assertCurrent = () => { if (!isCurrent()) throw new Error(t("聊天或楼层已变化，请关闭弹窗并刷新。")); };
    const read = () => getFloorVariablesAsync(messageId, { waitMvu: false, timeoutMs: 0 });
    const scope = messageScope(messageId);
    const insert = (data) => {
        assertCurrent();
        const next = { ...data };
        let parent = next;
        for (const key of location) {
            if (!Object.hasOwn(parent, key) || !isVariableGroup(parent[key])) {
                throw new Error(t("所选分组已不存在，请换个位置或刷新。"));
            }
            parent[key] = { ...parent[key] };
            parent = parent[key];
        }
        if (Object.hasOwn(parent, name)) {
            throw Object.assign(new Error(t`「${name}」已存在，请换个名字。`), { code: 'duplicate' });
        }
        parent[name] = value;
        return next;
    };

    assertCurrent();
    const current = await read();
    assertCurrent();
    if (current.meta?.source !== source || !['ready', 'empty'].includes(current.status)) {
        throw new Error(t("变量来源已变化或无法读取，请关闭弹窗并刷新。"));
    }

    const helper = source === 'tavern-helper' ? getTavernHelper() : null;
    let written;
    if (source === 'mvu' && typeof window.Mvu?.replaceMvuData === 'function') {
        written = await window.Mvu.replaceMvuData({
            initialized_lorebooks: {},
            ...current.raw,
            stat_data: insert(current.data),
        }, scope);
    } else if (typeof helper?.updateVariablesWith === 'function') {
        written = await helper.updateVariablesWith(insert, scope);
    } else {
        throw new Error(t("当前变量来源不支持新增。"));
    }
    assertCurrent();
    if (written === false) throw new Error(t("当前变量来源拒绝了新增。"));

    const result = await read();
    assertCurrent();
    const group = findVariableGroup(result.data, location);
    if (result.meta?.source !== source || !group || !Object.hasOwn(group, name)) {
        throw new Error(t("没有读到新变量。当前角色卡可能不允许新增。"));
    }
    if (!hasAddedValue(group[name], value)) {
        throw new Error(t("新变量的内容和填写的不一致，请刷新核对。"));
    }
    return { result, path: [...location, name].join('.') };
}

function hasAddedValue(actual, expected) {
    if (actual === expected) return true;
    if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object'
        || Array.isArray(actual) !== Array.isArray(expected)) return false;
    const keys = Object.keys(expected);
    return Object.keys(actual).length === keys.length
        && keys.every(key => Object.hasOwn(actual, key) && hasAddedValue(actual[key], expected[key]));
}

function resolveNestedParent(obj, path, createMissing = false) {
    const keys = path.split('.');
    let current = obj;
    for (let i = 0; i < keys.length - 1; i++) {
        const key = keys[i];
        if (!current[key] || typeof current[key] !== 'object') {
            if (!createMissing) return null;
            current[key] = {};
        }
        current = current[key];
    }
    return { parent: current, leafKey: keys[keys.length - 1] };
}

function getNestedValue(obj, path) {
    if (!obj || typeof obj !== 'object' || !path) return undefined;
    if (typeof _ !== 'undefined' && typeof _.get === 'function') return _.get(obj, path);
    const resolved = resolveNestedParent(obj, path, false);
    return resolved ? resolved.parent[resolved.leafKey] : undefined;
}

function setNestedValue(obj, path, value) {
    if (!obj || typeof obj !== 'object' || !path) return;
    const resolved = resolveNestedParent(obj, path, true);
    if (resolved) resolved.parent[resolved.leafKey] = value;
}

function deleteMvuVariablePath(mvuData, path) {
    deleteNestedValue(mvuData?.stat_data, path);
    deleteNestedValue(mvuData?.display_data, path);
    deleteNestedValue(mvuData?.delta_data, path);
}

function deleteNestedValue(obj, path) {
    if (!obj || typeof obj !== 'object') return;
    const resolved = resolveNestedParent(obj, path, false);
    if (resolved) delete resolved.parent[resolved.leafKey];
}
