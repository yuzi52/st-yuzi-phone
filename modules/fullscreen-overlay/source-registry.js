const normalizeAdapterId = value => (typeof value === 'string' ? value.trim() : '');
const REQUIRED_METHODS = ['matches', 'getSignature', 'readEvents'];

function listMissingAdapterMembers(adapter) {
    const missing = [];
    if (!normalizeAdapterId(adapter?.id)) missing.push('id');
    if (!normalizeAdapterId(adapter?.modelId)) missing.push('modelId');
    for (const method of REQUIRED_METHODS) {
        if (typeof adapter?.[method] !== 'function') missing.push(method);
    }
    return missing;
}

export function createOverlaySourceRegistry(adapters = []) {
    const registered = [];
    const adapterById = new Map();

    for (const adapter of (Array.isArray(adapters) ? adapters : [])) {
        if (adapter === null || adapter === undefined) continue;
        const id = normalizeAdapterId(adapter?.id);
        const missing = listMissingAdapterMembers(adapter);
        if (missing.length > 0) {
            throw new Error(`invalid overlay source adapter "${id || '<unknown>'}": missing ${missing.join(', ')}`);
        }
        if (adapterById.has(id)) throw new Error(`duplicate overlay source adapter id: ${id}`);
        adapterById.set(id, adapter);
        registered.push(adapter);
    }

    const snapshot = Object.freeze([...registered]);

    return Object.freeze({
        list: () => snapshot,
        get: adapterId => adapterById.get(normalizeAdapterId(adapterId)) || null,
        match(context) {
            for (const adapter of snapshot) {
                try { if (adapter.matches(context)) return adapter; } catch {}
            }
            return null;
        },
    });
}
