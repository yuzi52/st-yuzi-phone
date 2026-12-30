import { asArray, asObject, asText } from '../utils/value-coercion.js';

export function entryEnabled(entry) {
    return entry?.disable !== true && entry?.enabled !== false;
}

function normalizeBlockedKeywords(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(value
        .map((keyword) => String(keyword ?? '').trim())
        .filter(Boolean))];
}

function isEntryBlockedByKeyword(entry, blockedKeywords) {
    const comment = String(entry?.comment || entry?.name || '');
    return blockedKeywords.some((keyword) => comment.includes(keyword));
}

export function isQQProjection(entry) {
    return entry?.extensions?.yuziPhoneQQV2?.version === 2
        || String(entry?.comment || entry?.name || '').startsWith('YuziQQ｜');
}

export function createWorldbookReadingCatalog({ source, preferences, blockedKeywords } = {}) {
    return Object.freeze({
        async load(request = {}) {
            const [result, selection, rawBlockedKeywords] = await Promise.all([
                source.load(request),
                preferences.read(request),
                typeof blockedKeywords?.read === 'function' ? blockedKeywords.read(request) : [],
            ]);
            const normalizedBlockedKeywords = normalizeBlockedKeywords(rawBlockedKeywords);
            const books = [];
            const entries = [];

            for (const worldbook of asArray(result?.books ?? result)) {
                const bookName = asText(worldbook?.name);
                if (!bookName) continue;
                const sourceRole = worldbook?.sourceRole || 'additional';
                const bookPreferences = asObject(asObject(selection)[bookName]);
                books.push(Object.freeze({ name: bookName, sourceRole }));

                for (const value of asArray(worldbook?.entries)) {
                    if (isQQProjection(value)) continue;
                    const uid = asText(value?.uid);
                    if (!uid) continue;
                    const enabled = entryEnabled(value);
                    entries.push(Object.freeze({
                        ref: Object.freeze({ bookName, uid }),
                        sourceRole,
                        enabled,
                        selected: enabled && bookPreferences[uid] !== false && !isEntryBlockedByKeyword(value, normalizedBlockedKeywords),
                        value,
                    }));
                }
            }

            return Object.freeze({
                books: Object.freeze(books),
                entries: Object.freeze(entries),
                chatKey: result?.chatKey ?? '',
                readingSource: result?.readingSource,
                issues: Object.freeze(asArray(result?.issues)),
                blockedKeywords: Object.freeze(normalizedBlockedKeywords),
            });
        },
        async listBookNames() {
            return source.listBookNames();
        },
        async setSource(chatKey, choice) {
            return source.setSource(chatKey, choice);
        },
        async setSelected(refs, selected, request = {}) {
            const current = asObject(await preferences.read(request));
            const byBook = new Map(Object.entries(current).map(([name, values]) => [name, new Map(Object.entries(asObject(values)))]));
            for (const ref of asArray(refs)) {
                const bookName = asText(ref?.bookName);
                const uid = asText(ref?.uid);
                if (!bookName || !uid) continue;
                let entries = byBook.get(bookName);
                if (selected === false) {
                    if (!entries) byBook.set(bookName, entries = new Map());
                    entries.set(uid, false);
                } else if (selected === true && entries) {
                    entries.delete(uid);
                    if (!entries.size) byBook.delete(bookName);
                }
            }
            const next = Object.fromEntries([...byBook].map(([name, entries]) => [name, Object.fromEntries(entries)]));
            await preferences.write(next, request);
        },
        async setBlockedKeywords(value, request = {}) {
            if (typeof blockedKeywords?.write !== 'function') {
                throw new Error('保存世界书自动排除关键词失败');
            }
            await blockedKeywords.write(normalizeBlockedKeywords(value), request);
        },
        async subscribe(listener) {
            if (typeof listener !== 'function' || typeof source.subscribe !== 'function') {
                return () => {};
            }
            const dispose = await source.subscribe(listener);
            return typeof dispose === 'function' ? dispose : () => {};
        },
    });
}
