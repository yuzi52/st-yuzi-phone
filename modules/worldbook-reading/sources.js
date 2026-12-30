import { asArray, asObject, asText } from '../utils/value-coercion.js';

export function uniqueBookNames(names) {
    return [...new Set(asArray(names).filter(name => typeof name === 'string').map(name => name.trim()).filter(Boolean))];
}

export function normalizeReadingSource(source) {
    if (source?.mode === 'custom') {
        const names = uniqueBookNames(source.names);
        if (names.length) return { mode: 'custom', names };
    }
    if (source?.mode === 'chat' || source?.mode === 'combined') return { mode: source.mode };
    return { mode: 'character' };
}

export function normalizeReadingSources(raw) {
    const sources = {};
    for (const [key, value] of Object.entries(asObject(raw))) {
        const source = normalizeReadingSource(value);
        if (key.startsWith('st:') && source.mode !== 'character') sources[key] = source;
    }
    return sources;
}

// 按来源顺序去重，让同一本书保留第一个来源的标题和条目顺序。
export async function resolveReadingBooks(source, host, options) {
    const refs = new Map();
    const issues = [];
    const add = (value, role) => {
        const name = asText(value);
        if (name && !refs.has(name)) refs.set(name, role);
    };
    if (source.mode === 'character' || source.mode === 'combined') {
        try {
            const binding = await host.getCurrentCharacterWorldbooks(options);
            add(binding?.primary, 'primary');
            for (const name of asArray(binding?.additional)) add(name, 'additional');
        } catch {
            issues.push({ code: 'character' });
        }
    }
    if (source.mode === 'chat' || source.mode === 'combined') {
        try {
            const name = asText(await host.getCurrentChatWorldbook(options));
            if (name) add(name, 'chat');
            else issues.push({ code: 'unbound' });
        } catch {
            issues.push({ code: 'chat' });
        }
    }
    if (source.mode === 'custom') {
        for (const name of source.names) add(name, 'custom');
    }
    const books = [];
    const results = await Promise.allSettled([...refs].map(async ([name, sourceRole]) => ({
        name, sourceRole, entries: await host.getWorldbook(name, options),
    })));
    let index = 0;
    for (const name of refs.keys()) {
        const result = results[index++];
        if (result.status === 'fulfilled') books.push(result.value);
        else issues.push({ code: 'book', name });
    }
    return { books, issues };
}
