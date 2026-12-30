const normalizePart = value => String(value || '').trim();

function keyOf(parts = {}) {
    const values = [parts.chatId, parts.sheetKey, parts.presetId, parts.itemId].map(normalizePart);
    return values.every(Boolean) ? JSON.stringify([parts.surface || 'page', ...values]) : '';
}

export function createContentPresetScrollRegistry(options = {}) {
    const maxEntries = Math.max(1, Number(options.maxEntries) || 100);
    const requestFrame = options.requestFrame || (cb => requestAnimationFrame(cb));
    const cancelFrame = options.cancelFrame || (id => cancelAnimationFrame(id));
    const values = new Map();
    const touch = (key, value) => { values.delete(key); values.set(key, value); };
    const read = (parts) => {
        const key = keyOf(parts);
        if (!key || !values.has(key)) return null;
        const value = values.get(key);
        touch(key, value);
        return value;
    };
    const removeWhere = (predicate) => {
        let removed = 0;
        for (const [key, value] of values) {
            if (predicate(value, key)) { values.delete(key); removed += 1; }
        }
        return removed;
    };

    return Object.freeze({
        read,
        write(parts, scrollTop) {
            const key = keyOf(parts);
            if (!key) return false;
            touch(key, { ...parts, scrollTop: Math.max(0, Number(scrollTop) || 0) });
            while (values.size > maxEntries) values.delete(values.keys().next().value);
            return true;
        },
        remove: parts => { const key = keyOf(parts); return key ? values.delete(key) : false; },
        clearByPreset(presetId) {
            const id = normalizePart(presetId);
            return id ? removeWhere(v => normalizePart(v.presetId) === id) : 0;
        },
        clearByBinding(parts = {}) {
            const [sheetKey, presetId, itemId] = [parts.sheetKey, parts.presetId, parts.itemId].map(normalizePart);
            if (!sheetKey || !presetId || !itemId) return 0;
            const surface = normalizePart(parts.surface || 'page');
            return removeWhere(v => normalizePart(v.sheetKey) === sheetKey
                && normalizePart(v.surface || 'page') === surface
                && normalizePart(v.presetId) === presetId && normalizePart(v.itemId) === itemId);
        },
        restore(root, parts, isCurrent = () => true, frames = 2) {
            const saved = read(parts);
            if (!saved || !root) return () => {};
            let cancelled = false;
            let frame = null;
            let remaining = Math.max(0, frames);
            const apply = () => {
                if (cancelled || !isCurrent()) return;
                root.scrollTop = Math.min(saved.scrollTop, Math.max(0, Number(root.scrollHeight || 0) - Number(root.clientHeight || 0)));
                if (remaining-- > 0) frame = requestFrame(apply);
            };
            frame = requestFrame(apply);
            return () => { cancelled = true; if (frame !== null) cancelFrame(frame); };
        },
        size: () => values.size,
        dispose: () => values.clear(),
    });
}

export const contentPresetScrollRegistry = createContentPresetScrollRegistry();
