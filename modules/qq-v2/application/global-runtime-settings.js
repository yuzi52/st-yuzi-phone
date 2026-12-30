import { t } from '../../i18n/index.js';
import { asObject, asText } from '../../utils/value-coercion.js';
import { QQ_V2_BUILT_IN_PROMPT_PRESET_IDS } from '../domain/prompt-preset-ids.js';
import { normalizeQQV2TagName, normalizeQQV2TagNames, parseQQV2TagInput } from '../domain/story-context-tags.js';
import { QQ_VOICE_SETTINGS_DEFAULTS, applyQQVoiceSettingsPatch, normalizeQQVoiceSettings } from '../voice/settings.js';
import { MESSAGING_PLATFORMS, tryParseMessagingPlatform } from '../platforms.js';

const ALL_PROACTIVE_PLATFORM_IDS = Object.freeze(MESSAGING_PLATFORMS.map((item) => item.id));
const DEFAULT_PROACTIVE_PLATFORMS = Object.freeze(['qq']);
const STORAGE_KEY = 'qq-v2.runtime-settings';
const LEGACY_WORLDBOOK_ENABLED_KEY = 'worldbookInjectionEnabled';
const WORLDBOOK_LIGHTS = new Set(['blue', 'green']);
const WORLDBOOK_TIME_UNITS = new Set(['hour', 'day', 'month', 'year']);
const DEFAULT_WORLDBOOK_INJECTION_COUNT = 30;
const PRESET_KEYS = Object.freeze([
    'assistantReplyPresetId', 'privateReplyPresetId', 'privateProactivePresetId', 'groupReplyPresetId', 'groupProactivePresetId',
]);
const GLOBAL_PRESET_DEFAULTS = Object.freeze({
    activeApiPresetId: '',
    assistantReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.assistantReply,
    privateReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateReply,
    privateProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.privateProactive,
    groupReplyPresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupReply,
    groupProactivePresetId: QQ_V2_BUILT_IN_PROMPT_PRESET_IDS.groupProactive,
});
const GLOBAL_RUNTIME_DEFAULTS = Object.freeze({
    sendButtonEnabled: false,
    hostContextTurns: 3,
    conversationHistoryLimit: 100,
    hostContextExtractTag: 'content',
    hostContextExcludeTags: Object.freeze([]),
    proactive: Object.freeze({ enabled: false, everyTurns: 5, privateWeight: 50 }),
    voice: QQ_VOICE_SETTINGS_DEFAULTS,
    worldbook: Object.freeze({
        enabled: false,
        timeWindow: Object.freeze({ mode: 'relative', value: 1, unit: 'month' }),
        injectionCount: DEFAULT_WORLDBOOK_INJECTION_COUNT,
        light: 'blue',
        depth: 999,
        keywords: Object.freeze([]),
    }),
});

function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (typeof globalThis.structuredClone === 'function') return globalThis.structuredClone(value);
    if (Array.isArray(value)) return value.map(clone);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
}

const normalizeEveryTurns = (value, fallback = 5) => {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : fallback;
};

const normalizeNonNegativeInteger = (value, fallback) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : fallback;
};

const requireNonNegInt = (value, message) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) throw new RangeError(message);
    return n;
};

function normalizeProactivePlatforms(value) {
    if (!Array.isArray(value)) return [...DEFAULT_PROACTIVE_PLATFORMS];
    const picked = new Set();
    for (const item of value) {
        const parsed = tryParseMessagingPlatform(item);
        if (parsed) picked.add(parsed);
    }
    return ALL_PROACTIVE_PLATFORM_IDS.filter((id) => picked.has(id));
}

const isDefaultSingleQQPlatforms = (platforms) => (
    Array.isArray(platforms) && platforms.length === 1 && platforms[0] === DEFAULT_PROACTIVE_PLATFORMS[0]
);

export function resolveProactiveTurnsFields(raw, fallbackEvery = 5) {
    const proactive = asObject(raw);
    const everyTurns = normalizeEveryTurns(proactive.everyTurns, fallbackEvery);
    if (!Object.hasOwn(proactive, 'minTurns') && !Object.hasOwn(proactive, 'maxTurns')) return { everyTurns };
    const minCandidate = normalizeEveryTurns(proactive.minTurns, everyTurns);
    const maxCandidate = normalizeEveryTurns(proactive.maxTurns, minCandidate);
    const [low, high] = [Math.min(minCandidate, maxCandidate), Math.max(minCandidate, maxCandidate)];
    return low === high ? { everyTurns: low } : { everyTurns: low, minTurns: low, maxTurns: high };
}

export function pickProactivePatchFields(raw) {
    const source = asObject(raw);
    const patch = {};
    if (Object.hasOwn(source, 'enabled')) patch.enabled = source.enabled === true;
    for (const key of ['everyTurns', 'minTurns', 'maxTurns', 'privateWeight', 'enabledPlatforms']) {
        if (Object.hasOwn(source, key)) patch[key] = source[key];
    }
    return patch;
}

function normalizeProactiveConfig(raw) {
    const proactive = asObject(raw);
    const privateWeight = Math.max(0, Math.min(100, normalizeNonNegativeInteger(
        proactive.privateWeight, GLOBAL_RUNTIME_DEFAULTS.proactive.privateWeight,
    )));
    const normalizedPlatforms = Object.hasOwn(proactive, 'enabledPlatforms') && Array.isArray(proactive.enabledPlatforms)
        ? normalizeProactivePlatforms(proactive.enabledPlatforms)
        : null;
    return {
        enabled: proactive.enabled === true,
        ...resolveProactiveTurnsFields(proactive),
        privateWeight,
        ...(normalizedPlatforms && !isDefaultSingleQQPlatforms(normalizedPlatforms) ? { enabledPlatforms: normalizedPlatforms } : {}),
    };
}

function normalizeTimeWindow(value, fallback = GLOBAL_RUNTIME_DEFAULTS.worldbook.timeWindow) {
    if (value?.mode === 'all') return { mode: 'all' };
    const n = Number(value?.value);
    return {
        mode: 'relative',
        value: Number.isInteger(n) && n > 0 ? n : fallback.value,
        unit: WORLDBOOK_TIME_UNITS.has(value?.unit) ? value.unit : fallback.unit,
    };
}

function normalizeKeywords(value) {
    const seen = new Set();
    return (Array.isArray(value) ? value : []).map((item) => asText(item, 160)).filter((item) => {
        const normalized = item.toLocaleLowerCase('zh-CN');
        if (!item || seen.has(normalized)) return false;
        seen.add(normalized);
        return true;
    });
}

function normalizeSettings(value) {
    const s = asObject(value);
    const wb = asObject(s.worldbook);
    return {
        sendButtonEnabled: s.sendButtonEnabled === true,
        activeApiPresetId: asText(s.activeApiPresetId, 256),
        ...Object.fromEntries(PRESET_KEYS.map((key) => [key, asText(s[key], 256) || GLOBAL_PRESET_DEFAULTS[key]])),
        hostContextTurns: normalizeNonNegativeInteger(s.hostContextTurns, GLOBAL_RUNTIME_DEFAULTS.hostContextTurns),
        conversationHistoryLimit: normalizeNonNegativeInteger(s.conversationHistoryLimit, GLOBAL_RUNTIME_DEFAULTS.conversationHistoryLimit),
        hostContextExtractTag: Object.hasOwn(s, 'hostContextExtractTag')
            && s.hostContextExtractTag !== undefined
            && s.hostContextExtractTag !== null
            ? (asText(s.hostContextExtractTag) ? normalizeQQV2TagName(s.hostContextExtractTag) || GLOBAL_RUNTIME_DEFAULTS.hostContextExtractTag : '')
            : GLOBAL_RUNTIME_DEFAULTS.hostContextExtractTag,
        hostContextExcludeTags: normalizeQQV2TagNames(s.hostContextExcludeTags),
        worldbook: {
            enabled: wb.enabled === true,
            timeWindow: normalizeTimeWindow(wb.timeWindow),
            injectionCount: normalizeNonNegativeInteger(wb.injectionCount, DEFAULT_WORLDBOOK_INJECTION_COUNT),
            light: WORLDBOOK_LIGHTS.has(wb.light) ? wb.light : GLOBAL_RUNTIME_DEFAULTS.worldbook.light,
            depth: normalizeNonNegativeInteger(wb.depth, GLOBAL_RUNTIME_DEFAULTS.worldbook.depth),
            keywords: normalizeKeywords(wb.keywords),
        },
        proactive: normalizeProactiveConfig(s.proactive),
        voice: normalizeQQVoiceSettings(s.voice),
    };
}

function ensureSharedResources(state) {
    if (!state.sharedResources || typeof state.sharedResources !== 'object' || Array.isArray(state.sharedResources)) {
        state.sharedResources = {};
    }
    return state.sharedResources;
}

function legacyScopeSettings(state, scopeId, sharedResources) {
    const scope = state.scopes?.[asText(scopeId, 512)] || Object.values(asObject(state.scopes))[0];
    const settings = asObject(scope?.settings);
    const worldbook = asObject(settings.worldbook);
    const enabled = Object.hasOwn(sharedResources, LEGACY_WORLDBOOK_ENABLED_KEY)
        ? sharedResources[LEGACY_WORLDBOOK_ENABLED_KEY] === true
        : worldbook.enabled === true;
    return { ...settings, worldbook: { ...worldbook, enabled } };
}

function fillMissing(source, fallback, keys) {
    const out = { ...source };
    for (const key of keys) {
        if (!Object.hasOwn(source, key)) out[key] = fallback[key];
    }
    return out;
}

function backfillSharedSettings(current, legacy) {
    const source = asObject(current);
    const fallback = asObject(legacy);
    return {
        ...fillMissing(source, fallback, ['hostContextTurns', 'conversationHistoryLimit', 'hostContextExtractTag', 'hostContextExcludeTags']),
        worldbook: fillMissing(asObject(source.worldbook), asObject(fallback.worldbook), ['enabled', 'timeWindow', 'injectionCount', 'light', 'depth', 'keywords']),
        proactive: fillMissing(asObject(source.proactive), asObject(fallback.proactive), ['enabled', 'everyTurns', 'privateWeight']),
    };
}

function resolveSettings(state, scopeId) {
    const sharedResources = asObject(state?.sharedResources);
    const legacy = legacyScopeSettings(state, scopeId, sharedResources);
    return Object.hasOwn(sharedResources, STORAGE_KEY)
        ? normalizeSettings(backfillSharedSettings(sharedResources[STORAGE_KEY], legacy))
        : normalizeSettings(legacy);
}

function readReadySettings(state, scopeId) {
    const sharedResources = asObject(state?.sharedResources);
    if (!Object.hasOwn(sharedResources, STORAGE_KEY)) return null;
    if (Object.values(asObject(state?.scopes)).some((scope) => Object.hasOwn(asObject(scope?.settings), 'proactive'))) return null;
    const resolved = resolveSettings(state, scopeId);
    return JSON.stringify(sharedResources[STORAGE_KEY]) === JSON.stringify(resolved) ? resolved : null;
}

function migrateSettings(state, scopeId) {
    const sharedResources = ensureSharedResources(state);
    sharedResources[STORAGE_KEY] = resolveSettings(state, scopeId);
    for (const scope of Object.values(asObject(state.scopes))) {
        const settings = scope?.settings;
        if (settings && typeof settings === 'object' && !Array.isArray(settings)) delete settings.proactive;
    }
    return sharedResources[STORAGE_KEY];
}

function applyPatch(current, patch) {
    const source = asObject(patch);
    const next = normalizeSettings(current);
    if (Object.hasOwn(source, 'sendButtonEnabled')) next.sendButtonEnabled = source.sendButtonEnabled === true;
    if (Object.hasOwn(source, 'activeApiPresetId')) next.activeApiPresetId = asText(source.activeApiPresetId, 256);
    for (const key of PRESET_KEYS) {
        if (Object.hasOwn(source, key)) next[key] = asText(source[key], 256) || GLOBAL_PRESET_DEFAULTS[key];
    }
    for (const key of ['hostContextTurns', 'conversationHistoryLimit']) {
        if (Object.hasOwn(source, key)) next[key] = requireNonNegInt(source[key], `${key} must be a non-negative integer`);
    }
    if (Object.hasOwn(source, 'hostContextExtractTag')) {
        const rawTag = asText(source.hostContextExtractTag);
        if (rawTag && !normalizeQQV2TagName(rawTag)) throw new RangeError('hostContextExtractTag must be a valid tag name');
        next.hostContextExtractTag = rawTag ? normalizeQQV2TagName(rawTag) : '';
    }
    if (Object.hasOwn(source, 'hostContextExcludeTags')) {
        const parsedTags = parseQQV2TagInput(source.hostContextExcludeTags);
        if (parsedTags.invalid.length > 0) throw new RangeError('hostContextExcludeTags must contain valid tag names');
        next.hostContextExcludeTags = parsedTags.tags;
    }
    const wb = asObject(source.worldbook);
    if (Object.hasOwn(wb, 'enabled')) next.worldbook.enabled = wb.enabled === true;
    if (Object.hasOwn(wb, 'timeWindow')) {
        const tw = wb.timeWindow;
        if (tw?.mode !== 'all' && (!WORLDBOOK_TIME_UNITS.has(tw?.unit) || !Number.isInteger(Number(tw?.value)) || Number(tw.value) <= 0)) {
            throw new RangeError('worldbook.timeWindow is invalid');
        }
        next.worldbook.timeWindow = normalizeTimeWindow(tw);
    }
    if (Object.hasOwn(wb, 'injectionCount')) {
        next.worldbook.injectionCount = requireNonNegInt(wb.injectionCount, 'worldbook.injectionCount must be a non-negative integer');
    }
    if (Object.hasOwn(wb, 'light')) {
        if (!WORLDBOOK_LIGHTS.has(wb.light)) throw new RangeError('worldbook.light is invalid');
        next.worldbook.light = wb.light;
    }
    if (Object.hasOwn(wb, 'depth')) next.worldbook.depth = requireNonNegInt(wb.depth, 'worldbook.depth must be a non-negative integer');
    if (Object.hasOwn(wb, 'keywords')) next.worldbook.keywords = normalizeKeywords(wb.keywords);

    const pr = asObject(source.proactive);
    if (Object.hasOwn(pr, 'enabled')) next.proactive.enabled = pr.enabled === true;
    if (Object.hasOwn(pr, 'everyTurns')) {
        const everyTurns = Number(pr.everyTurns);
        if (!Number.isInteger(everyTurns) || everyTurns <= 0) throw new RangeError(t('主动消息轮数必须是正整数'));
        next.proactive.everyTurns = everyTurns;
        if (!Object.hasOwn(pr, 'minTurns') && !Object.hasOwn(pr, 'maxTurns')) {
            delete next.proactive.minTurns;
            delete next.proactive.maxTurns;
        }
    }
    if (Object.hasOwn(pr, 'minTurns') || Object.hasOwn(pr, 'maxTurns')) {
        const minTurns = Object.hasOwn(pr, 'minTurns') ? Number(pr.minTurns) : Number(next.proactive.minTurns || next.proactive.everyTurns || 5);
        const maxTurns = Object.hasOwn(pr, 'maxTurns') ? Number(pr.maxTurns) : Number(next.proactive.maxTurns || minTurns);
        if (!Number.isInteger(minTurns) || minTurns <= 0 || !Number.isInteger(maxTurns) || maxTurns <= 0) {
            throw new RangeError(t('主动消息轮数区间必须是正整数'));
        }
        next.proactive.minTurns = minTurns;
        next.proactive.maxTurns = maxTurns;
    }
    if (Object.hasOwn(pr, 'privateWeight')) {
        const privateWeight = Number(pr.privateWeight);
        if (!Number.isInteger(privateWeight) || privateWeight < 0 || privateWeight > 100) {
            throw new RangeError(t('私聊主动回复占比必须是 0 到 100 的整数'));
        }
        next.proactive.privateWeight = privateWeight;
    }
    if (Object.hasOwn(pr, 'enabledPlatforms')) {
        const normalizedPlatforms = normalizeProactivePlatforms(pr.enabledPlatforms);
        if (isDefaultSingleQQPlatforms(normalizedPlatforms)) delete next.proactive.enabledPlatforms;
        else next.proactive.enabledPlatforms = normalizedPlatforms;
    }
    next.proactive = normalizeProactiveConfig(next.proactive);
    if (Object.hasOwn(source, 'voice')) next.voice = applyQQVoiceSettingsPatch(next.voice, source.voice);
    return next;
}

export function createQQV2GlobalRuntimeSettings(options = {}) {
    const stateStore = options.stateStore;
    if (!stateStore || typeof stateStore.read !== 'function' || typeof stateStore.transact !== 'function') {
        throw new TypeError('QQ v2 global runtime settings need a state store');
    }

    const assertScopeMutationCurrent = (scopeId, operationOptions = {}) => {
        if (operationOptions?.allowInactiveScope === true || !operationOptions?.scopeSession) return;
        const scopeSession = operationOptions.scopeSession;
        try {
            if (asText(scopeSession.scopeId, 512) !== asText(scopeId, 512)) throw new Error('scope mismatch');
            if (typeof scopeSession.assertCurrent === 'function') scopeSession.assertCurrent();
            else if (scopeSession.isCurrent?.() !== true) throw new Error('scope inactive');
            if (scopeSession.signal?.aborted === true) throw new Error('scope aborted');
        } catch {
            const error = new Error(t('QQ 作用域已失效'));
            error.code = 'scope_inactive';
            throw error;
        }
    };

    const readSlice = (selector) => (
        typeof stateStore.readSlice === 'function'
            ? stateStore.readSlice(selector)
            : stateStore.read().then((state) => clone(selector(state)))
    );

    const transactScoped = (scopeId, operationOptions, mutator) => stateStore.transact((state) => {
        assertScopeMutationCurrent(scopeId, operationOptions);
        return mutator(state);
    });

    return Object.freeze({
        async get(scopeId = '', operationOptions = {}) {
            assertScopeMutationCurrent(scopeId, operationOptions);
            const ready = await readSlice((state) => readReadySettings(state, scopeId));
            assertScopeMutationCurrent(scopeId, operationOptions);
            return ready || transactScoped(scopeId, operationOptions, (state) => clone(migrateSettings(state, scopeId)));
        },
        update: (scopeId = '', patch = {}, operationOptions = {}) => transactScoped(scopeId, operationOptions, (state) => {
            const current = migrateSettings(state, scopeId);
            const next = applyPatch(current, patch);
            const proactiveChanged = JSON.stringify(next.proactive) !== JSON.stringify(current.proactive);
            state.sharedResources[STORAGE_KEY] = next;
            return { settings: clone(next), proactiveChanged };
        }),
        async clearPresetReferences(scopeId = '', presetId, settingKeys = []) {
            const id = asText(presetId, 256);
            if (!id) return 0;
            return stateStore.transact((state) => {
                const settings = migrateSettings(state, scopeId);
                let cleared = 0;
                for (const key of settingKeys) {
                    if (!Object.hasOwn(GLOBAL_PRESET_DEFAULTS, key) || settings[key] !== id) continue;
                    settings[key] = GLOBAL_PRESET_DEFAULTS[key];
                    cleared += 1;
                }
                state.sharedResources[STORAGE_KEY] = normalizeSettings(settings);
                return cleared;
            });
        },
    });
}
