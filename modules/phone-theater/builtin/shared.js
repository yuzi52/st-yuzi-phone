import { escapeHtml } from '../../utils/dom-escape.js';

export const clean = value => String(value ?? '').normalize('NFKC').trim();
export const split = value => clean(value).split(/[;；]/).map(clean).filter(Boolean);
export const icon = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
export const avatarSlot = name => `character-avatar-${encodeURIComponent(clean(name) || 'unnamed')}`;
export const initials = (name, fallback = '人') => {
    const source = clean(name).split(/[\s·•_-]+/).filter(Boolean)[0] || '';
    return [...source][0] || fallback;
};
export const escapeRecord = record => Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, typeof value === 'string' ? escapeHtml(value) : value]),
);

export function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) Object.assign(node, props);
    if (children.length) node.append(...children);
    return node;
}

export function extractRecords(state, fields, { slice, preserveRawFields, includeIndex = true } = {}) {
    const map = new Map((state?.headers || []).map((header, index) => [clean(header), index]));
    const rows = slice ? (state?.rows || []).slice(0, slice) : (state?.rows || []);
    return rows.map((row, index) => {
        const entry = includeIndex ? { index } : {};
        for (const field of fields) {
            const raw = String(row[map.get(field)] ?? '');
            entry[field] = preserveRawFields?.has(field) ? (raw.trim() ? raw : '') : clean(raw);
        }
        return entry;
    });
}

export function hydrateCharacterAvatars(nodes, getName, fallback, getUrl, isDisposed, { reset = false } = {}) {
    nodes.forEach((avatar) => {
        const name = clean(getName(avatar));
        if (reset) {
            avatar.dataset.hasImage = 'false';
            avatar.style.backgroundImage = '';
            avatar.textContent = initials(name, fallback);
        }
        if (!name) return;
        getUrl(avatarSlot(name)).then((url) => {
            if (isDisposed() || !avatar.isConnected) return;
            avatar.dataset.hasImage = url ? 'true' : 'false';
            avatar.style.backgroundImage = url ? `url("${url}")` : '';
            avatar.textContent = url ? '' : initials(name, fallback);
        }).catch(() => {});
    });
}
