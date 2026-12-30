import { t } from '../../i18n/index.js';
import { createQQV2VoicePresetTransaction } from './voice-preset-transaction.js';
import { synthesizeQQVoice } from '../voice/fish-client.js';
import { loadQQVoiceModels } from '../voice/models.js';
import { resolveQQProfileVoice } from '../voice/contact-voice.js';
import { normalizeQQVoiceSettings } from '../voice/settings.js';
import { measureQQVoiceDurationMs, prepareQQVoiceText } from '../voice/service.js';
import { normalizeQQVoiceLibrary, parseQQVoiceImportSource } from '../voice/library.js';
import { SELF_ID, asObject, asText, safeRead, safeReadAsync, voiceSynthesisError } from './runtime-helpers.js';

export function createVoiceRuntime({
    options, resources, stateStore, globalRuntimeSettings, repository, host,
    failureLog, renderLeases, currentScopeId, notifySubscribers, assertReadyScopeSession,
}) {
    const getVoiceConfig = typeof options.getVoiceConfig === 'function' ? options.getVoiceConfig : null;
    const synthesizeVoiceAudio = typeof options.synthesizeVoiceAudio === 'function' ? options.synthesizeVoiceAudio : synthesizeQQVoice;
    const measureVoiceDuration = typeof options.measureVoiceDuration === 'function' ? options.measureVoiceDuration : measureQQVoiceDurationMs;
    const readVoiceApiKey = typeof resources.getVoiceApiKey === 'function' ? () => resources.getVoiceApiKey() : async () => '';
    const writeVoiceApiKey = typeof resources.setVoiceApiKey === 'function' ? (apiKey) => resources.setVoiceApiKey(apiKey) : async () => false;

    const hasApiKey = async () => Boolean(asText(await safeReadAsync(readVoiceApiKey, '')));
    const fishSettings = () => asObject(safeRead(() => host.readRawContext?.(), null)?.extensionSettings?.fish_dialogue_v1);
    const notify = (reason = 'voice-settings-changed') => notifySubscribers(currentScopeId(), { reason });

    let voicePresetsInitialization = null;
    const initializeVoicePresets = () => {
        if (typeof resources.initializeVoicePresets !== 'function') return Promise.resolve();
        if (!voicePresetsInitialization) {
            voicePresetsInitialization = (async () => {
                const settings = await globalRuntimeSettings.get();
                await resources.initializeVoicePresets(getVoiceConfig ? safeRead(getVoiceConfig, {}) : settings.voice);
            })().catch((error) => { voicePresetsInitialization = null; throw error; });
        }
        return voicePresetsInitialization;
    };
    const readVoiceConnection = async () => {
        await initializeVoicePresets();
        const connection = await resources.getVoiceConnection?.();
        if (connection) return connection;
        const settings = await globalRuntimeSettings.get();
        return {
            settings: normalizeQQVoiceSettings(getVoiceConfig ? safeRead(getVoiceConfig, {}) : settings.voice),
            apiKey: asText(await safeReadAsync(readVoiceApiKey, ''), 8192),
        };
    };
    // Injected resource/settings adapters retain ownership of their own storage.
    const transactVoicePresets = options.resources || options.sharedStorage || options.globalRuntimeSettings
        ? null
        : createQQV2VoicePresetTransaction({ stateStore, cryptoApi: options.cryptoApi });
    const mutateVoicePresets = async (operation) => {
        await initializeVoicePresets();
        let snapshot;
        if (transactVoicePresets) {
            snapshot = await transactVoicePresets(operation);
        } else {
            await operation(resources);
            const connection = await readVoiceConnection();
            await globalRuntimeSettings.update('', { voice: connection.settings });
            snapshot = await resources.listVoicePresets();
        }
        await notify();
        return snapshot;
    };

    const performVoicePackImport = async (payload = {}) => {
        const source = payload.source ?? payload.pack?.source ?? payload.pack ?? payload;
        const parsed = parseQQVoiceImportSource(source);
        if (!parsed.format) throw voiceSynthesisError(t('无法识别音色配置文件'), 'voice_pack_invalid');
        const applySettings = payload.applySettings !== false;
        const applyLibrary = payload.applyLibrary !== false;
        const result = { format: parsed.format, library: null, roles: null, settings: null, bindings: { applied: 0, skipped: [] }, apiKeyImported: false };

        const importedEntries = normalizeQQVoiceLibrary([
            ...parsed.entries,
            ...parsed.bindings.map((binding) => ({ name: binding.name, voiceId: binding.voiceId })),
        ]).entries;
        if (applyLibrary && importedEntries.length > 0) result.library = await resources.mergeVoiceEntries(importedEntries);
        if (applySettings && Object.keys(parsed.settings).length > 0) {
            await initializeVoicePresets();
            await resources.updateVoicePresetSettings?.(parsed.settings);
            result.settings = (await globalRuntimeSettings.update('', { voice: parsed.settings })).settings;
        }
        const apiKey = asText(payload.apiKey || payload.pack?.apiKey, 8192);
        if (applySettings && apiKey) {
            await writeVoiceApiKey(apiKey);
            result.apiKeyImported = true;
        }
        await notify(result.settings || result.apiKeyImported ? 'voice-settings-changed' : 'voice-library-changed');
        return result;
    };

    const synthesize = async ({ prepared, voice, apiKey, settings, attempt, scopeSession }) => {
        attempt.stage = 'request';
        const synthesized = await synthesizeVoiceAudio({
            text: prepared.text, voiceId: voice.voiceId, volume: voice.volume, apiKey,
            baseUrl: settings.baseUrl, model: settings.model, directFetch: settings.directFetch,
            timeoutMs: settings.timeoutMs, ...(scopeSession ? { signal: scopeSession.signal } : {}),
        });
        if (scopeSession) assertReadyScopeSession(scopeSession);
        const durationMs = await measureVoiceDuration(synthesized.blob).catch(() => 0);
        return { synthesized, durationMs };
    };

    const synthesizeMessage = async ({ message, profile, scopeSession, attempt }) => {
        const connection = await readVoiceConnection();
        const settings = normalizeQQVoiceSettings(connection.settings);
        attempt.model = settings.model;
        const voice = resolveQQProfileVoice(profile, await resources.listVoiceEntries());
        if (!voice?.voiceId) {
            const reason = message.senderId === SELF_ID ? t('当前用户资料里还没有绑定音色 ID') : t('该联系人尚未配置角色音色');
            throw voiceSynthesisError(reason, 'voice_id_missing');
        }
        const prepared = prepareQQVoiceText(message.content);
        assertReadyScopeSession(scopeSession);
        const apiKey = asText(connection.apiKey, 8192);
        attempt.apiKey = apiKey;
        if (!apiKey) throw voiceSynthesisError(t('尚未保存语音 API Key'), 'voice_api_key_missing');
        const audio = await synthesize({ prepared, voice, apiKey, settings, attempt, scopeSession });
        return { ...audio, tags: prepared.tags, voiceId: voice.voiceId, model: settings.model };
    };

    const commands = {
        async getVoiceSettings() {
            const connection = await readVoiceConnection();
            return { ...normalizeQQVoiceSettings(connection.settings), apiKeySaved: Boolean(asText(connection.apiKey)) };
        },
        async updateVoiceSettings({ settings } = {}) {
            await initializeVoicePresets();
            await resources.updateVoicePresetSettings?.(asObject(settings));
            const saved = await globalRuntimeSettings.update('', { voice: asObject(settings) });
            await notify();
            return { ...normalizeQQVoiceSettings(saved.settings.voice), apiKeySaved: await hasApiKey() };
        },
        async setVoiceApiKey({ apiKey } = {}) {
            await writeVoiceApiKey(asText(apiKey, 8192));
            await notify();
            return { hasApiKey: await hasApiKey() };
        },
        async getVoicePresets() {
            await initializeVoicePresets();
            return resources.listVoicePresets();
        },
        saveVoicePreset: ({ preset } = {}) => mutateVoicePresets((store) => store.saveVoicePreset(asObject(preset))),
        selectVoicePreset: ({ presetId } = {}) => mutateVoicePresets((store) => store.selectVoicePreset(asText(presetId, 256))),
        deleteVoicePreset: ({ presetId } = {}) => mutateVoicePresets((store) => store.deleteVoicePreset(asText(presetId, 256))),
        async loadVoiceModels({ draft, signal } = {}) {
            await initializeVoicePresets();
            const input = asObject(draft);
            const connection = await resources.getVoiceConnection?.(asText(input.presetId, 256));
            return loadQQVoiceModels({
                baseUrl: input.baseUrl, directFetch: input.directFetch === true,
                apiKey: asText(input.apiKey, 8192) || connection?.apiKey || '',
                fetchImpl: options.fetchImpl, signal,
            });
        },
        async previewVoice({ text, voiceId } = {}) {
            const attempt = failureLog.begin({ scopeId: currentScopeId(), source: t('TTS · 试听'), kind: 'tts' });
            try {
                const connection = await readVoiceConnection();
                const settings = normalizeQQVoiceSettings(connection.settings);
                attempt.model = settings.model;
                const apiKey = asText(connection.apiKey, 8192);
                attempt.apiKey = apiKey;
                if (!apiKey) throw voiceSynthesisError(t('尚未保存语音 API Key'), 'voice_api_key_missing');
                const resolvedVoiceId = asText(voiceId, 256);
                if (!resolvedVoiceId) throw voiceSynthesisError(t('请先填写音色 ID'), 'voice_id_missing');
                const voice = resolveQQProfileVoice({ voice: { voiceId: resolvedVoiceId } }, await resources.listVoiceEntries());
                renderLeases.assertVoicePreviewAvailable();
                const { synthesized, durationMs } = await synthesize({
                    prepared: prepareQQVoiceText(text), voice, apiKey, settings, attempt,
                });
                const { leaseId, url } = renderLeases.acquirePreviewLease(synthesized.blob);
                attempt.stage = 'completed';
                return { leaseId, url, durationMs, mimeType: synthesized.mimeType, byteLength: synthesized.byteLength };
            } catch (error) {
                failureLog.record(attempt, error);
                throw error;
            }
        },
        releaseVoicePreview: async ({ leaseId } = {}) => renderLeases.releasePreviewLease(leaseId),
        listVoiceLibrary: () => resources.listVoiceEntries(),
        async saveVoiceEntry({ entry } = {}) {
            const previous = (await resources.listVoiceEntries()).find((item) => item.entryId === entry?.entryId);
            const saved = await resources.saveVoiceEntry(asObject(entry));
            try {
                if (previous) await repository.replaceVoiceBindings(previous.voiceId, saved.voiceId);
            } catch (error) {
                await resources.saveVoiceEntry(previous);
                throw error;
            }
            await notify('voice-library-changed');
            return saved;
        },
        async deleteVoiceEntry({ entryId } = {}) {
            const previous = (await resources.listVoiceEntries()).find((item) => item.entryId === entryId);
            if (!previous) return false;
            const deleted = await resources.deleteVoiceEntry(entryId);
            try {
                if (deleted) await repository.replaceVoiceBindings(previous.voiceId);
            } catch (error) {
                await resources.mergeVoiceEntries([previous]);
                throw error;
            }
            await notify('voice-library-changed');
            return deleted;
        },
        async readFishVoicePack() {
            const fish = fishSettings();
            const pack = parseQQVoiceImportSource(fish);
            return {
                available: Object.keys(fish).length > 0,
                format: pack.format,
                libraryCount: pack.entries.length,
                bindingCount: pack.bindings.length,
                settings: pack.settings,
                hasApiKey: Boolean(asText(fish.savedApiKey, 8192)),
            };
        },
        importVoicePack: performVoicePackImport,
        async importFishVoiceSettings({ applySettings = true, applyLibrary = true, includeApiKey = false } = {}) {
            const fish = fishSettings();
            if (Object.keys(fish).length === 0) throw voiceSynthesisError(t('没有找到 FISH 对话音声的设置'), 'voice_pack_unavailable');
            return performVoicePackImport({ source: fish, apiKey: includeApiKey ? asText(fish.savedApiKey, 8192) : '', applySettings, applyLibrary });
        },
    };
    return { commands, synthesizeMessage, hasApiKey };
}
