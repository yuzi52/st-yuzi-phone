import { asText } from '../../utils/value-coercion.js';
import { QQ_OUTPUT_PROTOCOLS } from '../prompt/output-protocols.js';
import { createAssistantPromptPreset } from '../prompt/assistant-preset.js';
import { createChatPromptPresets } from '../prompt/chat-presets.js';
import { normalizeQQV2OpenAIBaseUrl } from '../api-endpoint-policy.js';
import { createQQV2ApiKeyStore } from './api-key-store.js';
import { createQQVoicePresetStore } from '../voice/presets.js';
import { QQ_VOICE_API_KEY_ID } from '../voice/settings.js';
import { QQ_VOICE_LIBRARY_STORAGE_KEY, mergeQQVoiceLibrary, normalizeQQVoiceEntry, normalizeQQVoiceLibrary } from '../voice/library.js';

const API_PRESETS_STORAGE_KEY = 'qq-v2.resources.api-presets';
const PROMPT_PRESETS_STORAGE_KEY = 'qq-v2.resources.prompt-presets-v3';
const STICKERS_STORAGE_KEY = 'qq-v2.resources.stickers';
const IMAGE_GENERATION_PRESETS_STORAGE_KEY = 'qq-v2.resources.image-generation-presets';
const PROMPT_MESSAGE_ROLES = new Set(['system', 'user', 'assistant']);
const IMAGE_GENERATION_PRESET_KEYS = new Set(['entries']);
const IMAGE_GENERATION_ENTRY_KEYS = new Set(['id', 'name', 'role', 'content', 'enabled', 'triggerMode', 'triggerWords', 'andTriggerWords']);
const IMAGE_GEN_OPT_STRINGS = ['id', 'name', 'triggerMode', 'triggerWords', 'andTriggerWords'];

const BUILT_IN_PROMPT_PRESETS = Object.freeze([
    ...createChatPromptPresets(QQ_OUTPUT_PROTOCOLS),
    createAssistantPromptPreset(QQ_OUTPUT_PROTOCOLS.assistantReply),
]);

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isBlob = (v) => typeof globalThis.Blob === 'function' && v instanceof globalThis.Blob;
const orderedStickers = (stickers) => [...stickers].sort((a, b) => a.order - b.order);

function resourceError(code, message) {
    const error = new Error(message);
    error.name = 'QQV2ResourceError';
    error.code = code;
    return error;
}

function clonePromptMessages(messages) {
    if (!Array.isArray(messages)) throw resourceError('invalid_prompt_messages', 'Prompt preset messages must be an array');
    return messages.map((block) => {
        const role = asText(block?.role);
        if (!PROMPT_MESSAGE_ROLES.has(role)) throw resourceError('invalid_prompt_message_role', 'Prompt message role is not supported');
        return { id: String(block?.id ?? ''), name: String(block?.name ?? ''), role, content: String(block?.content ?? '') };
    });
}

function requireStorage(storage) {
    if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function' || typeof storage.delete !== 'function') {
        throw new TypeError('QQ v2 resource service needs async get, set, and delete storage methods');
    }
    return storage;
}

const createId = (cryptoApi) => (typeof cryptoApi?.randomUUID === 'function'
    ? cryptoApi.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

function normalizeApiEndpoint(value) {
    try { return normalizeQQV2OpenAIBaseUrl(value, { allowPublicHttp: true }); }
    catch (error) { throw resourceError('invalid_api_endpoint', error?.message || 'API 地址无效'); }
}

const suppliedApiKey = (input) => {
    if (input?.apiKey === undefined || input?.apiKey === null) return null;
    const value = String(input.apiKey);
    return value.trim() ? value : null;
};

const publicApiPreset = (r) => Object.freeze({
    id: r.id, name: r.name, endpoint: r.endpoint, model: r.model,
    temperature: r.temperature, maxOutput: r.maxOutput, hasApiKey: r.hasApiKey,
});

const publicPromptPreset = (r) => Object.freeze({
    id: r.id, name: r.name, isBuiltIn: r.isBuiltIn,
    messages: Object.freeze(r.messages.map((block) => Object.freeze({ ...block }))),
});

const clonePromptPreset = (r) => ({ id: r.id, name: r.name, isBuiltIn: r.isBuiltIn, messages: r.messages.map((b) => ({ ...b })) });

const cloneImageGenerationEntry = (e) => ({
    id: String(e?.id ?? ''), name: String(e?.name ?? ''), role: String(e?.role ?? ''), content: String(e?.content ?? ''),
    enabled: e?.enabled !== false, triggerMode: String(e?.triggerMode ?? 'always'),
    triggerWords: String(e?.triggerWords ?? ''), andTriggerWords: String(e?.andTriggerWords ?? ''),
});

const publicImageGenerationPreset = (r) => Object.freeze({
    id: r.id, name: r.name, entries: Object.freeze(r.entries.map((e) => Object.freeze(cloneImageGenerationEntry(e)))),
});

const cloneImageGenerationPreset = (r) => ({
    id: String(r?.id ?? ''), name: String(r?.name ?? ''),
    entries: Array.isArray(r?.entries) ? r.entries.map(cloneImageGenerationEntry) : [],
});

const publicSticker = (r) => Object.freeze({
    id: r.id, description: r.description, mimeType: r.mimeType, size: r.size, order: r.order,
});

function validateImageGenerationPresetSource(source) {
    if (!isPlain(source)) throw resourceError('invalid_image_generation_preset_import', '生图预设导入必须是 st-chatu8 顶层预设对象');
    const names = Object.keys(source);
    if (names.length === 0) throw resourceError('invalid_image_generation_preset_import', '生图预设导入至少需要一份预设');

    return names.map((name) => {
        const preset = source[name];
        const normalizedName = asText(name);
        if (!normalizedName || ['__proto__', 'constructor', 'prototype'].includes(normalizedName)
            || !isPlain(preset) || !Array.isArray(preset.entries)
            || Object.keys(preset).some((k) => !IMAGE_GENERATION_PRESET_KEYS.has(k))) {
            throw resourceError('invalid_image_generation_preset_import', '生图预设必须包含合法的 entries 数组');
        }
        const entries = preset.entries.map((entry) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                throw resourceError('invalid_image_generation_preset_import', '生图预设消息块必须是对象');
            }
            if (!isPlain(entry) || Object.keys(entry).some((k) => !IMAGE_GENERATION_ENTRY_KEYS.has(k))) {
                throw resourceError('invalid_image_generation_preset_import', '生图预设消息块包含未知字段');
            }
            const role = asText(entry.role);
            if (!PROMPT_MESSAGE_ROLES.has(role) || typeof entry.content !== 'string'
                || IMAGE_GEN_OPT_STRINGS.some((k) => entry[k] !== undefined && typeof entry[k] !== 'string')) {
                throw resourceError('invalid_image_generation_preset_import', '生图预设消息块的 role 或 content 无效');
            }
            if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
                throw resourceError('invalid_image_generation_preset_import', '生图预设消息块的 enabled 必须是布尔值');
            }
            return { ...cloneImageGenerationEntry(entry), role, content: entry.content };
        });
        return { name: normalizedName, entries };
    });
}

function nextPresetCopyName(requestedName, presets, fallback) {
    const baseName = asText(requestedName) || fallback;
    const usedNames = new Set(presets.map((p) => asText(p?.name)));
    if (!usedNames.has(baseName)) return baseName;
    let n = 1;
    let candidate = `${baseName} (copy)`;
    while (usedNames.has(candidate)) {
        n += 1;
        candidate = `${baseName} (copy ${n})`;
    }
    return candidate;
}

function uniquePromptPresetName(value, presets, ignoredId = '') {
    const name = asText(value);
    if (!name) throw resourceError('prompt_preset_name_required', 'AI 指令预设名称不能为空');
    const conflicts = (list) => list.some((p) => p.id !== ignoredId && asText(p.name) === name);
    if (conflicts(presets) || conflicts(BUILT_IN_PROMPT_PRESETS)) {
        throw resourceError('prompt_preset_name_conflict', '已经存在同名 AI 指令预设');
    }
    return name;
}

/**
 * Extension-wide QQ v2 resources. Storage is intentionally injected so the
 * future IndexedDB adapter stays outside this domain service.
 */
export function createQQV2ResourceService(options = {}) {
    const storage = requireStorage(options.storage);
    const readMedia = typeof options.readMedia === 'function' ? options.readMedia : async () => null;
    const cryptoApi = options.cryptoApi ?? globalThis.crypto;
    const apiKeys = createQQV2ApiKeyStore({ storage, cryptoApi });
    const voicePresets = createQQVoicePresetStore({ storage, apiKeys, cryptoApi });

    const readArrayState = async (key, field, mapItem, fallbackItems = []) => {
        const stored = await storage.get(key);
        const list = stored && typeof stored === 'object' && Array.isArray(stored[field]) ? stored[field] : fallbackItems;
        return { [field]: list.map(mapItem) };
    };
    const readPresetNames = async (key, defaults = []) => {
        const select = stored => (Array.isArray(stored?.presets) ? stored.presets : defaults).map(({ id, name }) => ({ id, name }));
        const names = storage.readSlice ? await storage.readSlice(key, select) : select(await storage.get(key));
        return Object.freeze(names.map(Object.freeze));
    };
    const readApiState = () => readArrayState(API_PRESETS_STORAGE_KEY, 'presets', (p) => p);
    const readPromptState = (mapPreset = clonePromptPreset) => readArrayState(PROMPT_PRESETS_STORAGE_KEY, 'presets', mapPreset, BUILT_IN_PROMPT_PRESETS);
    const readStickerState = () => readArrayState(STICKERS_STORAGE_KEY, 'stickers', (s) => ({ ...s }));
    const readImageGenState = async () => {
        const stored = await storage.get(IMAGE_GENERATION_PRESETS_STORAGE_KEY);
        const list = stored && typeof stored === 'object' && Array.isArray(stored.presets) ? stored.presets : [];
        return { presets: list.filter((p) => p && typeof p === 'object').map(cloneImageGenerationPreset) };
    };

    const readVoiceApiKey = async () => {
        const connection = await voicePresets.connection();
        if (connection) return connection.apiKey;
        try { return await apiKeys.get(QQ_VOICE_API_KEY_ID); }
        catch (error) { if (error?.code === 'api_key_reentry_required') return ''; throw error; }
    };

    const deleteStickerRecords = async (ids) => {
        if (!Array.isArray(ids)) throw resourceError('invalid_sticker_batch', 'Sticker batch must be an array');
        const requestedIds = [...new Set(ids.map((id) => asText(id)).filter(Boolean))];
        if (requestedIds.length === 0) return { deletedStickerIds: [] };
        const state = await readStickerState();
        const existingIds = new Set(state.stickers.map((s) => s.id));
        const deletedStickerIds = requestedIds.filter((id) => existingIds.has(id));
        if (deletedStickerIds.length === 0) return { deletedStickerIds };
        const deleted = new Set(deletedStickerIds);
        state.stickers = orderedStickers(state.stickers.filter((s) => !deleted.has(s.id))).map((s, order) => ({ ...s, order }));
        await storage.set(STICKERS_STORAGE_KEY, state);
        return { deletedStickerIds };
    };

    const saveStickerIntoState = (input, state) => {
        const requestedId = asText(input?.id);
        const idx = requestedId ? state.stickers.findIndex((s) => s.id === requestedId) : -1;
        if (requestedId && idx === -1) throw resourceError('sticker_not_found', 'Sticker does not exist');
        const existing = idx === -1 ? null : state.stickers[idx];
        const description = asText(input?.description ?? existing?.description);
        if (!description) throw resourceError('sticker_description_required', 'Sticker description is required');
        const blob = isBlob(input?.blob) ? input.blob : null;
        if (!blob && !existing?.mediaKey && !isBlob(existing?.blob)) throw resourceError('invalid_sticker_blob', 'Sticker must contain a Blob');
        const storedBlob = blob || (isBlob(existing?.blob) ? existing.blob : null);
        const record = {
            id: existing?.id ?? createId(cryptoApi),
            description,
            mimeType: storedBlob?.type || existing?.mimeType || '',
            size: Math.max(0, Number(storedBlob?.size ?? existing?.size) || 0),
            order: existing?.order ?? state.stickers.length,
            ...(existing?.mediaKey ? { mediaKey: existing.mediaKey } : {}),
            ...(storedBlob ? { blob: storedBlob } : {}),
        };
        if (idx === -1) state.stickers.push(record);
        else state.stickers[idx] = record;
        return record;
    };

    return Object.freeze({
        listStickers: async () => Object.freeze(orderedStickers((await readStickerState()).stickers).map(publicSticker)),
        async saveSticker(input) {
            const state = await readStickerState();
            const record = saveStickerIntoState(input, state);
            await storage.set(STICKERS_STORAGE_KEY, state);
            return publicSticker(record);
        },
        async saveStickers(inputs) {
            if (!Array.isArray(inputs)) throw resourceError('invalid_sticker_batch', 'Sticker batch must be an array');
            const state = await readStickerState();
            const records = inputs.map((input) => saveStickerIntoState(input, state));
            await storage.set(STICKERS_STORAGE_KEY, state);
            return Object.freeze(records.map(publicSticker));
        },
        async getStickerBlob(id) {
            const sticker = (await readStickerState()).stickers.find((item) => item.id === id);
            if (!sticker) return null;
            return isBlob(sticker.blob) ? sticker.blob : readMedia(sticker.mediaKey);
        },
        async moveSticker(id, targetIndex) {
            const state = await readStickerState();
            const stickers = orderedStickers(state.stickers);
            const sourceIndex = stickers.findIndex((s) => s.id === id);
            if (sourceIndex === -1) return null;
            if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= stickers.length) {
                throw resourceError('invalid_sticker_order', 'Sticker target order is out of range');
            }
            const [moved] = stickers.splice(sourceIndex, 1);
            stickers.splice(targetIndex, 0, moved);
            state.stickers = stickers.map((s, order) => ({ ...s, order }));
            await storage.set(STICKERS_STORAGE_KEY, state);
            return publicSticker(state.stickers[targetIndex]);
        },
        deleteSticker: async (id) => (await deleteStickerRecords([id])).deletedStickerIds.length > 0,
        deleteStickers: (ids) => deleteStickerRecords(ids),
        listPromptPresets: async options => options?.presetNamesOnly
            ? readPresetNames(PROMPT_PRESETS_STORAGE_KEY, BUILT_IN_PROMPT_PRESETS)
            : Object.freeze((await readPromptState(publicPromptPreset)).presets),
        getPromptPreset: async (id) => {
            const record = (await readPromptState()).presets.find((p) => p.id === id);
            return record ? publicPromptPreset(record) : null;
        },
        async savePromptPreset(input) {
            const state = await readPromptState();
            const requestedId = asText(input?.id);
            const idx = requestedId ? state.presets.findIndex((p) => p.id === requestedId) : -1;
            if (requestedId && idx === -1) throw resourceError('prompt_preset_not_found', 'Prompt preset does not exist');
            const existing = idx === -1 ? null : state.presets[idx];
            const record = {
                id: existing?.id ?? createId(cryptoApi),
                name: uniquePromptPresetName(input?.name ?? existing?.name, state.presets, existing?.id),
                isBuiltIn: existing?.isBuiltIn ?? false,
                messages: Array.isArray(input?.messages) ? clonePromptMessages(input.messages) : existing?.messages.map((b) => ({ ...b })) ?? [],
            };
            if (idx === -1) state.presets.push(record);
            else state.presets[idx] = record;
            await storage.set(PROMPT_PRESETS_STORAGE_KEY, state);
            return publicPromptPreset(record);
        },
        async restoreBuiltInPromptPreset(id) {
            const factoryPreset = BUILT_IN_PROMPT_PRESETS.find((p) => p.id === id);
            if (!factoryPreset) throw resourceError('built_in_prompt_preset_not_found', 'Built-in prompt preset does not exist');
            const state = await readPromptState();
            uniquePromptPresetName(factoryPreset.name, state.presets, id);
            const record = clonePromptPreset(factoryPreset);
            const idx = state.presets.findIndex((p) => p.id === id);
            if (idx === -1) state.presets.push(record);
            else state.presets[idx] = record;
            await storage.set(PROMPT_PRESETS_STORAGE_KEY, state);
            return publicPromptPreset(record);
        },
        async restoreAllBuiltInPromptPresets() {
            const state = await readPromptState();
            const custom = state.presets.filter((p) => !p.isBuiltIn);
            const restored = BUILT_IN_PROMPT_PRESETS.map(clonePromptPreset);
            restored.forEach((p) => uniquePromptPresetName(p.name, custom, p.id));
            state.presets = [...restored, ...custom];
            await storage.set(PROMPT_PRESETS_STORAGE_KEY, state);
            return Object.freeze(restored.map(publicPromptPreset));
        },
        async importPromptPresets(source) {
            const list = Array.isArray(source) ? source : (Array.isArray(source?.presets) ? source.presets : null);
            if (!list) throw resourceError('invalid_prompt_import', 'Prompt preset import must contain presets');
            const state = await readPromptState();
            const imported = list.map((preset) => {
                const record = {
                    id: createId(cryptoApi),
                    name: nextPresetCopyName(preset?.name, state.presets, 'Imported preset'),
                    isBuiltIn: false,
                    messages: Array.isArray(preset?.messages) ? clonePromptMessages(preset.messages) : [],
                };
                state.presets.push(record);
                return record;
            });
            await storage.set(PROMPT_PRESETS_STORAGE_KEY, state);
            return Object.freeze(imported.map(publicPromptPreset));
        },
        exportPromptPreset: async (id) => {
            const record = (await readPromptState()).presets.find((p) => p.id === id);
            return record ? publicPromptPreset(record) : null;
        },
        exportAllPromptPresets: async () => Object.freeze((await readPromptState(publicPromptPreset)).presets),
        async deletePromptPreset(id) {
            const state = await readPromptState();
            const idx = state.presets.findIndex((p) => p.id === id);
            if (idx === -1) return false;
            if (state.presets[idx].isBuiltIn) throw resourceError('built_in_prompt_preset', 'Built-in prompt presets cannot be deleted');
            state.presets.splice(idx, 1);
            await storage.set(PROMPT_PRESETS_STORAGE_KEY, state);
            return true;
        },
        listImageGenerationPresets: async () => Object.freeze((await readImageGenState()).presets.map(publicImageGenerationPreset)),
        async getImageGenerationPreset(id) {
            const norm = asText(id);
            const record = norm ? (await readImageGenState()).presets.find((p) => p.id === norm) : null;
            return record ? publicImageGenerationPreset(record) : null;
        },
        async importImageGenerationPresets(source) {
            const importedSource = validateImageGenerationPresetSource(source);
            const state = await readImageGenState();
            const imported = importedSource.map((preset) => {
                const record = {
                    id: createId(cryptoApi),
                    name: nextPresetCopyName(preset.name, state.presets, 'Imported image preset'),
                    entries: preset.entries.map(cloneImageGenerationEntry),
                };
                state.presets.push(record);
                return record;
            });
            await storage.set(IMAGE_GENERATION_PRESETS_STORAGE_KEY, state);
            return Object.freeze(imported.map(publicImageGenerationPreset));
        },
        async exportImageGenerationPreset(id) {
            const norm = asText(id);
            const record = norm ? (await readImageGenState()).presets.find((p) => p.id === norm) : null;
            return record ? { [record.name]: { entries: record.entries.map(cloneImageGenerationEntry) } } : null;
        },
        async deleteImageGenerationPreset(id) {
            const norm = asText(id);
            if (!norm) return false;
            const state = await readImageGenState();
            const idx = state.presets.findIndex((p) => p.id === norm);
            if (idx === -1) return false;
            state.presets.splice(idx, 1);
            await storage.set(IMAGE_GENERATION_PRESETS_STORAGE_KEY, state);
            return true;
        },
        listApiPresets: async options => options?.presetNamesOnly
            ? readPresetNames(API_PRESETS_STORAGE_KEY)
            : Object.freeze((await readApiState()).presets.map(publicApiPreset)),
        async saveApiPreset(input) {
            const state = await readApiState();
            const requestedId = asText(input?.id);
            const idx = requestedId ? state.presets.findIndex((p) => p.id === requestedId) : -1;
            if (requestedId && idx === -1) throw resourceError('api_preset_not_found', 'API preset does not exist');
            const existing = idx === -1 ? null : state.presets[idx];
            const apiKey = suppliedApiKey(input);
            const id = existing?.id ?? createId(cryptoApi);
            const record = {
                id,
                name: String(input?.name ?? existing?.name ?? ''),
                endpoint: normalizeApiEndpoint(input?.endpoint ?? existing?.endpoint),
                model: String(input?.model ?? existing?.model ?? ''),
                temperature: input?.temperature === undefined ? (existing?.temperature ?? 1) : Number(input.temperature),
                maxOutput: input?.maxOutput === undefined ? (existing?.maxOutput ?? 4096) : Number(input.maxOutput),
                hasApiKey: apiKey !== null ? true : Boolean(existing?.hasApiKey),
                ...(apiKey === null && existing?.iv && existing?.ciphertext ? { iv: existing.iv, ciphertext: existing.ciphertext } : {}),
            };
            if (apiKey !== null) await apiKeys.set(id, apiKey);
            if (idx === -1) state.presets.push(record);
            else state.presets[idx] = record;
            await storage.set(API_PRESETS_STORAGE_KEY, state);
            return publicApiPreset(record);
        },
        getApiPreset: async (id) => {
            const record = (await readApiState()).presets.find((p) => p.id === id);
            return record ? publicApiPreset(record) : null;
        },
        async getApiPresetForRequest(id) {
            const state = await readApiState();
            const record = state.presets.find((p) => p.id === id);
            if (!record) return null;
            if (!record.hasApiKey) return Object.freeze({ ...publicApiPreset(record), apiKey: '' });
            const apiKey = await apiKeys.get(record.id, record);
            if (record.iv || record.ciphertext) {
                delete record.iv;
                delete record.ciphertext;
                await storage.set(API_PRESETS_STORAGE_KEY, state);
            }
            return Object.freeze({ ...publicApiPreset(record), apiKey });
        },
        async deleteApiPreset(id) {
            const state = await readApiState();
            const idx = state.presets.findIndex((p) => p.id === id);
            if (idx === -1) return false;
            state.presets.splice(idx, 1);
            await storage.set(API_PRESETS_STORAGE_KEY, state);
            await apiKeys.delete(id);
            return true;
        },
        getVoiceApiKey: () => readVoiceApiKey(),
        hasVoiceApiKey: async () => Boolean(await readVoiceApiKey()),
        setVoiceApiKey: (apiKey) => voicePresets.setApiKey(apiKey),
        initializeVoicePresets: voicePresets.initialize,
        listVoicePresets: voicePresets.snapshot,
        getVoiceConnection: voicePresets.connection,
        saveVoicePreset: voicePresets.save,
        selectVoicePreset: voicePresets.select,
        deleteVoicePreset: voicePresets.delete,
        updateVoicePresetSettings: voicePresets.updateSettings,
        async listVoiceEntries() {
            const library = normalizeQQVoiceLibrary(await storage.get(QQ_VOICE_LIBRARY_STORAGE_KEY));
            return Object.freeze(library.entries.map((e) => Object.freeze({ ...e })));
        },
        async saveVoiceEntry(input = {}) {
            const library = normalizeQQVoiceLibrary(await storage.get(QQ_VOICE_LIBRARY_STORAGE_KEY));
            const entry = normalizeQQVoiceEntry(input);
            if (!entry) throw resourceError('voice_entry_invalid', '音色 ID 不能为空');
            const requestedId = asText(input?.entryId);
            const idx = requestedId ? library.entries.findIndex((i) => i.entryId === requestedId) : -1;
            if (requestedId && idx === -1) throw resourceError('voice_entry_not_found', '音色不存在');
            const dup = library.entries.findIndex((i) => i.voiceId === entry.voiceId && i.entryId !== requestedId);
            if (dup !== -1) {
                if (requestedId) throw resourceError('voice_entry_duplicate', '仓库中已有这个音色 ID');
                library.entries[dup] = { ...library.entries[dup], name: entry.name, category: entry.category, note: entry.note, volume: entry.volume };
                await storage.set(QQ_VOICE_LIBRARY_STORAGE_KEY, library);
                return Object.freeze({ ...library.entries[dup] });
            }
            if (idx === -1) library.entries.push(entry);
            else library.entries[idx] = { ...entry, entryId: library.entries[idx].entryId };
            await storage.set(QQ_VOICE_LIBRARY_STORAGE_KEY, library);
            return Object.freeze({ ...(idx === -1 ? entry : library.entries[idx]) });
        },
        async deleteVoiceEntry(entryId) {
            const id = asText(entryId);
            const library = normalizeQQVoiceLibrary(await storage.get(QQ_VOICE_LIBRARY_STORAGE_KEY));
            const next = library.entries.filter((e) => e.entryId !== id);
            if (next.length === library.entries.length) return false;
            await storage.set(QQ_VOICE_LIBRARY_STORAGE_KEY, { entries: next });
            return true;
        },
        async mergeVoiceEntries(entries) {
            const library = normalizeQQVoiceLibrary(await storage.get(QQ_VOICE_LIBRARY_STORAGE_KEY));
            const merged = mergeQQVoiceLibrary(library, entries);
            await storage.set(QQ_VOICE_LIBRARY_STORAGE_KEY, { entries: merged.entries });
            return Object.freeze({
                entries: Object.freeze(merged.entries.map((e) => Object.freeze({ ...e }))),
                added: merged.added,
                updated: merged.updated,
            });
        },
    });
}
