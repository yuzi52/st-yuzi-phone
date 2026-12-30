const RESERVED_VARIABLE_KEYS = new Set(['__proto__', 'constructor', 'prototype', '__misc__', '$internal']);

export function isVariableGroup(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isVariableKey(key) {
    return typeof key === 'string' && key.length > 0 && key === key.trim()
        && !/[.\[\]\r\n]/.test(key) && !RESERVED_VARIABLE_KEYS.has(key);
}

export function findVariableGroup(data, location) {
    let group = data;
    for (const key of location) {
        if (!isVariableGroup(group) || !Object.hasOwn(group, key)) return null;
        group = group[key];
    }
    return isVariableGroup(group) ? group : null;
}

export function isMvuTupleLeaf(value) {
    return Array.isArray(value)
        && value.length >= 1
        && value.length <= 2
        && (value.length === 1 || typeof value[1] === 'string');
}
