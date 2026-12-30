import { renderShujukuTemplate } from './shujuku-template-renderer.js';
import { entryEnabled, isQQProjection } from './catalog.js';
import { asArray, asObject, asText } from '../utils/value-coercion.js';

function normalizeWorldbookEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;

    const strategy = asObject(entry.strategy);
    const secondaryStrategy = asObject(strategy.keys_secondary);
    const position = asObject(entry.position);
    const recursion = asObject(entry.recursion);
    const normalized = { ...entry };

    if (normalized.constant === undefined && strategy.type !== undefined) {
        normalized.constant = strategy.type === 'constant';
    }
    if (normalized.selective === undefined && strategy.type !== undefined) {
        normalized.selective = strategy.type === 'selective';
    }
    if (normalized.key === undefined && normalized.keys === undefined && strategy.keys !== undefined) {
        normalized.key = strategy.keys;
    }
    if (normalized.keysecondary === undefined
        && normalized.secondary_keys === undefined
        && normalized.filters === undefined
        && secondaryStrategy.keys !== undefined) {
        normalized.keysecondary = secondaryStrategy.keys;
    }
    if (normalized.logic === undefined && secondaryStrategy.logic !== undefined) {
        normalized.logic = secondaryStrategy.logic;
    }
    if (normalized.depth === undefined && position.depth !== undefined) {
        normalized.depth = position.depth;
    }
    if (normalized.role === undefined && position.role !== undefined) {
        normalized.role = position.role;
    }
    if (normalized.excludeRecursion === undefined
        && normalized.exclude_recursion === undefined
        && recursion.prevent_incoming !== undefined) {
        normalized.excludeRecursion = recursion.prevent_incoming;
    }
    if (normalized.preventRecursion === undefined
        && normalized.prevent_recursion === undefined
        && recursion.prevent_outgoing !== undefined) {
        normalized.preventRecursion = recursion.prevent_outgoing;
    }

    return normalized;
}

function isSelected(selection, bookName, uid) {
    const bookSelection = asObject(asObject(selection)[bookName]);
    return bookSelection[String(uid)] !== false;
}

function entryKeys(entry) {
    return asArray(entry?.key ?? entry?.keys)
        .map((key) => String(key ?? '').trim())
        .filter(Boolean);
}

function secondaryEntryKeys(entry) {
    return asArray(entry?.keysecondary ?? entry?.secondary_keys ?? entry?.filters)
        .map((key) => String(key ?? '').trim())
        .filter(Boolean);
}

function selectiveLogic(entry) {
    const namedLogic = String(entry?.logic ?? '').trim().toLocaleLowerCase();
    const namedValues = {
        and_any: 0,
        not_all: 1,
        not_any: 2,
        and_all: 3,
    };
    return Object.hasOwn(namedValues, namedLogic)
        ? namedValues[namedLogic]
        : Number(entry?.selectiveLogic ?? 0);
}

function isSelectiveEntry(entry) {
    return entry?.selective === true || entry?.type === 'selective';
}

function isConstantEntry(entry) {
    return entry?.constant === true || entry?.type === 'constant';
}

function parseSlashRegex(value) {
    const match = String(value ?? '').match(/^\/((?:\\.|[^/])+)\/([dgimsuvy]*)$/u);
    if (!match) return null;
    try {
        return new RegExp(match[1], match[2]);
    } catch {
        return null;
    }
}

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildEntryMatcher(entry, keys, secondaryKeys) {
    const caseSensitive = entry?.caseSensitive === true || entry?.case_sensitive === true;
    const matchWholeWords = entry?.matchWholeWords === true || entry?.match_whole_words === true;
    const compile = key => {
        const regex = parseSlashRegex(key);
        if (regex) return ({ text }) => {
            regex.lastIndex = 0;
            return regex.test(text);
        };
        const needle = caseSensitive ? key : key.toLocaleLowerCase();
        const word = matchWholeWords && !/\s/u.test(needle)
            ? new RegExp(`(?:^|\\W)(${escapeRegex(needle)})(?:$|\\W)`, 'u') : null;
        return ({ text, getLowerText }) => {
            const haystack = caseSensitive ? text : getLowerText();
            return word ? word.test(haystack) : haystack.includes(needle);
        };
    };
    const primary = keys.map(compile);
    const secondary = isSelectiveEntry(entry) ? secondaryKeys.map(compile) : [];
    const logic = secondary.length ? selectiveLogic(entry) : 0;
    return scan => {
        const matches = test => test(scan);
        if (!primary.some(matches)) return false;
        if (!secondary.length) return true;
        if (logic === 1) return !secondary.every(matches);
        if (logic === 2) return !secondary.some(matches);
        if (logic === 3) return secondary.every(matches);
        return secondary.some(matches);
    };
}

function hostMessageText(message) {
    if (!message || typeof message !== 'object') return '';
    if (message.role === 'system' || message.isSystem === true || message.is_system === true) return '';
    if (message.isHidden === true || message.is_hidden === true) return '';
    if (message.extra?.type === 'narrator' || message[Symbol.for('ignore')] === true) return '';
    if (message.isSuccessful === false || message.is_successful === false) return '';
    return asText(message.content ?? message.mes);
}

function latestMessageTexts(messages, limit, readText) {
    const source = asArray(messages);
    const texts = [];
    for (let index = source.length - 1; index >= 0 && texts.length < limit; index -= 1) {
        const text = readText(source[index]);
        if (text) texts.push(text);
    }
    return texts.reverse();
}

function conversationMessageText(message) {
    if (typeof message === 'string') return message.trim();
    if (!message || typeof message !== 'object' || message.deleted === true || message.isDeleted === true || message.deletedAt) return '';
    return asText(message.content ?? message.text ?? message.mes);
}

function latestConversationMessageTexts(conversations) {
    return asArray(conversations).flatMap((conversation) => latestMessageTexts(
        conversation?.messages, 3, conversationMessageText,
    ));
}

async function loadCandidateEntries({ catalog, loadWorldbooks, readSelection, request }) {
    if (catalog && typeof catalog.load === 'function') {
        const snapshot = await catalog.load(request);
        return asArray(snapshot?.entries)
            .filter((item) => item?.enabled === true && item?.selected === true)
            .map((item) => ({
                bookName: String(item?.ref?.bookName ?? '').trim(),
                entry: normalizeWorldbookEntry(item?.value),
            }));
    }

    const [worldbooks, selection] = await Promise.all([
        loadWorldbooks(request),
        readSelection(request),
    ]);
    return asArray(worldbooks).flatMap((worldbook) => {
        const bookName = String(worldbook?.name ?? '').trim();
        return asArray(worldbook?.entries)
            .filter((entry) => entryEnabled(entry) && isSelected(selection, bookName, entry?.uid))
            .map((entry) => ({ bookName, entry: normalizeWorldbookEntry(entry) }));
    });
}

function candidateDedupeKey(candidate) {
    const bookName = String(candidate?.bookName ?? '').trim();
    const uid = String(candidate?.entry?.uid ?? '').trim();
    return bookName && uid ? `${bookName}\u0000${uid}` : null;
}

const KNOWN_DECORATORS = new Set([
    '@@activate',
    '@@dont_activate',
    '@@only_preload',
    '@@preprocessing',
    '@@if',
    '@@private',
    '@@initial_variables',
    '@@generate_before',
    '@@generate_after',
    '@@render_before',
    '@@render_after',
]);

function parseEntryDecorators(content) {
    const text = String(content ?? '');
    const decorators = [];
    let cursor = 0;

    while (text.startsWith('@@', cursor) && !text.startsWith('@@@', cursor)) {
        const lineEnd = text.indexOf('\n', cursor);
        const end = lineEnd === -1 ? text.length : lineEnd;
        const line = text.slice(cursor, end).replace(/\r$/u, '');
        const space = line.indexOf(' ');
        const name = space === -1 ? line : line.slice(0, space);
        if (!KNOWN_DECORATORS.has(name)) break;
        decorators.push({
            name,
            argument: space === -1 ? '' : line.slice(space + 1),
        });
        cursor = lineEnd === -1 ? text.length : lineEnd + 1;
    }

    return { decorators, content: text.slice(cursor) };
}

async function preprocessEntryCandidates(candidates, templateRuntime, mvuRuntime, request) {
    let contextPromise = null;
    async function prepareContext() {
        const context = await templateRuntime.prepareContext();
        if (context && typeof context === 'object' && typeof mvuRuntime?.readLatestStatData === 'function') {
            try {
                const statData = await mvuRuntime.readLatestStatData(request);
                if (statData != null) context.mvu = statData;
            } catch {
                // MVU is optional; ordinary EJS continues with its base context.
            }
        }
        return context;
    }
    const getContext = () => (contextPromise ??= prepareContext());
    const result = [];

    for (const candidate of candidates) {
        const entry = candidate.entry;
        if (isQQProjection(entry)) continue;
        const parsed = parseEntryDecorators(entry?.content);
        const decoratorNames = new Set(parsed.decorators.map(({ name }) => name));
        const comment = String(entry?.comment ?? '');
        const special = decoratorNames.has('@@initial_variables')
            || decoratorNames.has('@@only_preload')
            || decoratorNames.has('@@generate_before')
            || decoratorNames.has('@@generate_after')
            || decoratorNames.has('@@render_before')
            || decoratorNames.has('@@render_after')
            || comment.includes('[InitialVariables]')
            || comment.includes('@INJECT')
            || comment.includes('[GENERATE:')
            || comment.includes('[RENDER:');
        if (special || decoratorNames.has('@@dont_activate')) continue;
        const condition = parsed.decorators.find(({ name }) => name === '@@if');
        if (condition) {
            try {
                if (typeof templateRuntime?.evalTemplate !== 'function') continue;
                const context = await getContext();
                const evaluated = await templateRuntime.evalTemplate(
                    `<%- !!(${condition.argument}) %>`,
                    context,
                );
                if (String(evaluated ?? '').trim() !== 'true') continue;
            } catch {
                continue;
            }
        }
        let processedContent = parsed.content;
        let processedKeys = entryKeys(entry);
        let processedSecondaryKeys = secondaryEntryKeys(entry);
        if (decoratorNames.has('@@preprocessing')) {
            try {
                if (typeof templateRuntime?.evalTemplate !== 'function') continue;
                const context = await getContext();
                const rendered = await Promise.all([
                    templateRuntime.evalTemplate(processedContent, context),
                    ...processedKeys.map((key) => templateRuntime.evalTemplate(key, context)),
                    ...processedSecondaryKeys.map((key) => templateRuntime.evalTemplate(key, context)),
                ]);
                if (rendered.some((value) => value === null || value === undefined)) continue;
                processedContent = String(rendered[0]);
                processedKeys = rendered
                    .slice(1, 1 + processedKeys.length)
                    .map(value => asText(value)).filter(Boolean);
                processedSecondaryKeys = rendered
                    .slice(rendered.length - processedSecondaryKeys.length)
                    .map(value => asText(value)).filter(Boolean);
            } catch {
                continue;
            }
        }
        const always = decoratorNames.has('@@activate') || isConstantEntry(entry);
        result.push({
            dedupeKey: candidateDedupeKey(candidate),
            content: processedContent,
            excludeRecursion: entry?.excludeRecursion === true || entry?.exclude_recursion === true,
            preventRecursion: entry?.preventRecursion === true || entry?.prevent_recursion === true,
            matches: always ? null : buildEntryMatcher(entry, processedKeys, processedSecondaryKeys),
        });
    }

    return {
        candidates: result,
        async renderFinal(candidate) {
            const content = asText(candidate.content);
            if (!content || typeof templateRuntime?.evalTemplate !== 'function') return content;
            try {
                const context = await getContext();
                const rendered = await templateRuntime.evalTemplate(content, context);
                return rendered === null || rendered === undefined
                    ? content
                    : String(rendered).trim();
            } catch {
                return content;
            }
        },
    };
}

export function createWorldbookContextResolver({
    catalog,
    loadWorldbooks,
    readSelection,
    templateRuntime,
    mvuRuntime,
    shujukuRuntime,
}) {
    return Object.freeze({
        async resolve(request = {}) {
            let loadedCandidates;
            try {
                loadedCandidates = await loadCandidateEntries({
                    catalog,
                    loadWorldbooks,
                    readSelection,
                    request,
                });
            } catch {
                return '';
            }
            const templateSession = await preprocessEntryCandidates(
                loadedCandidates,
                templateRuntime,
                mvuRuntime,
                request,
            );
            const candidates = templateSession.candidates;
            const scanText = [
                ...latestMessageTexts(request.hostMessages, 2, hostMessageText),
                ...asArray(request.people),
                ...latestConversationMessageTexts(request.conversations),
            ].join('\n');
            const activatedKeys = new Set();
            const activatedCandidates = [];
            let recursiveScanText = scanText;

            for (let round = 0; round <= 10; round += 1) {
                let lowerScanText;
                const scan = {
                    text: recursiveScanText,
                    getLowerText: () => (lowerScanText ??= recursiveScanText.toLocaleLowerCase()),
                };
                const newlyActivated = [];
                for (const candidate of candidates) {
                    const dedupeKey = candidate.dedupeKey ?? candidate;
                    if (activatedKeys.has(dedupeKey)) continue;
                    if (round > 0 && candidate.excludeRecursion) continue;
                    if (candidate.matches && !candidate.matches(scan)) continue;
                    activatedKeys.add(dedupeKey);
                    newlyActivated.push(candidate);
                    activatedCandidates.push(candidate);
                }

                if (newlyActivated.length === 0) break;
                const recursionTexts = newlyActivated
                    .filter(candidate => !candidate.preventRecursion)
                    .map(candidate => asText(candidate.content))
                    .filter(Boolean);
                if (recursionTexts.length === 0) break;
                recursiveScanText = [recursiveScanText, ...recursionTexts].filter(Boolean).join('\n');
            }

            const ejsContents = [];
            for (const candidate of activatedCandidates) {
                const content = await templateSession.renderFinal(candidate);
                if (content) ejsContents.push(content);
            }
            const source = ejsContents.join('\n\n');
            if (!source.includes('<') && !source.includes('{[')) return source;

            const shujukuSession = typeof shujukuRuntime === 'function'
                ? await shujukuRuntime(request)
                : shujukuRuntime;
            const content = await renderShujukuTemplate(source, {
                ...asObject(shujukuSession),
                seedContent: scanText,
            });
            return String(content ?? '').trim();
        },
    });
}
