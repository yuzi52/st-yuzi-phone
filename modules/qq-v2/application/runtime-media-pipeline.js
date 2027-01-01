import { t } from '../../i18n/index.js';
import { normalizeImageGenerationSettings } from '../../settings/schema.js';
import { createImageGenerationOrchestrator } from '../../image-generation/orchestration.js';
import {
    SELF_ID, asArray, asObject, asText, currentContext, imageGenerationError,
    safeRead, safeReadAsync, voiceBindingsForRead, voiceSynthesisError,
} from './runtime-helpers.js';

/**
 * Coordinates AI image generation, image storage cleanup, and TTS voice synthesis
 * / render leases for the QQ v2 production runtime.
 */
export function createRuntimeMediaPipeline({
    options, host, repository, resources, renderLeases, getVoiceRuntime, failureLog,
    getImageGenerationConfig, resolveImagePromptTranslation, getUserName,
    withWritableConversation, findConversationMessage, assertReadyScopeSession,
    notifySubscribers, queryExistingScope,
}) {
    const composeCharacterImagePrompt = typeof options.composeCharacterImagePrompt === 'function'
        ? options.composeCharacterImagePrompt
        : typeof options.promptComposer?.composeCharacterImagePrompt === 'function'
            ? options.promptComposer.composeCharacterImagePrompt.bind(options.promptComposer)
            : null;
    const imageGenerationService = options.imageGenerationService;
    const now = typeof options.now === 'function' ? options.now : Date.now;
    const imageGenerationOrchestrator = typeof options.imageGenerationOrchestrator?.generate === 'function'
        ? options.imageGenerationOrchestrator
        : createImageGenerationOrchestrator({
            translateImagePrompt: resolveImagePromptTranslation,
            generateAndStore: typeof imageGenerationService?.generateAndStore === 'function'
                ? imageGenerationService.generateAndStore.bind(imageGenerationService)
                : null,
            now,
        });

    const getPersonaName = async (input) => (
        typeof options.getPersonaName === 'function'
            ? asText(await options.getPersonaName(input), 256) || getUserName()
            : getUserName()
    );

    const deleteStoredImage = async (path) => {
        const normalizedPath = asText(path, 2048);
        if (!normalizedPath || typeof imageGenerationService?.deleteStoredImage !== 'function') return;
        try {
            await imageGenerationService.deleteStoredImage({ path: normalizedPath });
        } catch (error) {
            options.logger?.warn?.('[QQ v2] 清理生成图片失败', { path: normalizedPath, error });
        }
    };

    const deleteStoredImages = async (paths) => {
        for (const path of [...new Set(asArray(paths).map((item) => asText(item, 2048)).filter(Boolean))]) {
            await deleteStoredImage(path);
        }
    };

    const runGeneratedImagePipeline = async ({ scopeSession, explicitNames, description, filenamePrefix, commit }) => {
        const promptResult = await composeCharacterImagePrompt({ explicitNames, description, scanDescription: true });
        const naturalPrompt = asText(typeof promptResult === 'string' ? promptResult : promptResult?.prompt);
        if (!naturalPrompt) throw imageGenerationError('最终生图提示词为空', 'image_prompt_empty');
        assertReadyScopeSession(scopeSession);

        const cfg = normalizeImageGenerationSettings(safeRead(getImageGenerationConfig, {}));
        let generatedPath = '';
        let committed = false;
        try {
            const generated = asObject(await imageGenerationOrchestrator.generate({
                naturalPrompt,
                timeoutMs: cfg.timeoutMs,
                ...(cfg.promptTranslationEnabled ? {
                    translation: { apiPresetId: cfg.promptTranslationApiPresetId, imageGenerationPresetId: cfg.promptTranslationPresetId },
                } : {}),
                filterSettings: cfg,
                width: null,
                height: null,
                folder: 'yuzi-phone-generated',
                filename: `${filenamePrefix}-${Math.trunc(Number(now()) || Date.now())}`,
                signal: scopeSession.signal,
            }));
            generatedPath = asText(generated.path, 2048);
            if (generated.ok === false || !generatedPath) {
                throw imageGenerationError(
                    asText(generated.error?.message || generated.message, 1000) || '图片生成失败',
                    asText(generated.error?.code || generated.status, 128) || 'image_generation_failed',
                );
            }
            const out = await commit(generated, generatedPath);
            committed = true;
            return out;
        } catch (error) {
            if (generatedPath && !committed) await deleteStoredImage(generatedPath);
            throw error;
        }
    };

    const generateMessageImage = async ({ scopeId, conversationId, messageId }) => {
        if (!composeCharacterImagePrompt) throw imageGenerationError('QQ 人物提示词服务不可用', 'image_prompt_composer_unavailable');
        if (typeof imageGenerationService?.generateAndStore !== 'function') throw imageGenerationError('生图服务不可用', 'image_generation_unavailable');
        return withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid, conversation }) => {
            const mid = asText(messageId, 256);
            if (!conversation) throw imageGenerationError('QQ 会话不存在', 'conversation_not_found');
            const message = await findConversationMessage(id, cid, mid);
            if (!message) throw imageGenerationError('QQ 消息不存在', 'message_not_found');
            if (message.type !== 'image') throw imageGenerationError('只有图片消息可以生成图片', 'message_type_invalid');
            const senderName = message.senderId === SELF_ID
                ? await getPersonaName({ scopeId: id, conversationId: cid, messageId: mid })
                : asText((await repository.getPerson(id, message.senderId))?.formalName, 256);
            if (!senderName) throw imageGenerationError('无法确定图片消息发送者', 'image_sender_not_found');
            assertReadyScopeSession(scopeSession);
            return runGeneratedImagePipeline({
                scopeSession, explicitNames: [senderName], description: String(message.content ?? ''), filenamePrefix: `qq-${mid}`,
                async commit(generated, generatedPath) {
                    assertReadyScopeSession(scopeSession);
                    const generatedAtValue = Number(generated.generatedAt);
                    const result = await repository.replaceGeneratedMessageImage(id, cid, mid, {
                        path: generatedPath,
                        generatedAt: Number.isFinite(generatedAtValue) && generatedAtValue > 0 ? Math.trunc(generatedAtValue) : Math.trunc(Number(now()) || Date.now()),
                    }, { scopeSession });
                    await notifySubscribers(id, { reason: 'message-image-generated', conversationId: cid });
                    await deleteStoredImages(result.releasedGeneratedImagePaths);
                    return result;
                },
            });
        });
    };

    const synthesizeVoice = async ({ scopeId, conversationId, messageId }) => {
        const attempt = failureLog.begin({ scopeId, source: t('TTS · 语音消息'), kind: 'tts' });
        try {
            return await withWritableConversation(scopeId, conversationId, async ({ scopeId: id, scopeSession, conversationId: cid, conversation }) => {
                const mid = asText(messageId, 256);
                if (!conversation) throw voiceSynthesisError('QQ 会话不存在', 'conversation_not_found');
                const message = await findConversationMessage(id, cid, mid);
                if (!message) throw voiceSynthesisError('QQ 消息不存在', 'message_not_found');
                if (message.type !== 'voice') throw voiceSynthesisError('只有语音消息可以生成语音', 'message_type_invalid');
                if (message.voice?.assetId) return { message, durationMs: message.voice.durationMs, voiceId: message.voice.voiceId };
                const profile = message.senderId !== SELF_ID
                    ? await repository.getPerson(id, message.senderId)
                    : typeof repository.getCurrentProfile === 'function'
                        ? await repository.getCurrentProfile(id)
                        : (await repository.getScope(id))?.selfProfile;
                const { synthesized, durationMs, voiceId, model, tags } = await getVoiceRuntime().synthesizeMessage({
                    message, profile, scopeSession, attempt,
                });
                assertReadyScopeSession(scopeSession);
                attempt.stage = 'save';
                const result = await repository.saveMessageVoice(id, cid, mid, {
                    blob: synthesized.blob, mimeType: synthesized.mimeType, size: synthesized.byteLength,
                    durationMs, voiceId, model, generatedAt: Math.trunc(Number(now()) || Date.now()),
                }, { scopeSession });
                await notifySubscribers(id, { reason: 'message-voice-synthesized', conversationId: cid });
                attempt.stage = 'completed';
                return { ...result, durationMs, voiceId, tags };
            });
        } catch (error) {
            failureLog.record(attempt, error);
            throw error;
        }
    };

    const acquireVoiceRender = async ({ scopeId, assetId }) => {
        const normalizedScopeId = asText(scopeId, 512);
        const normalizedAssetId = asText(assetId, 256);
        if (!normalizedScopeId || !normalizedAssetId) return null;
        const record = await queryExistingScope(normalizedScopeId, null, (id) => repository.getVoiceAsset(id, normalizedAssetId));
        if (!record?.blob) return null;
        const { leaseId, url } = renderLeases.acquireVoiceLease({ scopeId: normalizedScopeId, assetId: normalizedAssetId, blob: record.blob });
        return {
            assetId: normalizedAssetId,
            conversationId: asText(record.asset?.conversationId, 256),
            kind: 'voice',
            mimeType: asText(record.asset?.mimeType, 64),
            size: Math.max(0, Number(record.asset?.size) || 0),
            durationMs: Math.max(0, Number(record.asset?.durationMs) || 0),
            leaseId,
            url,
        };
    };

    const releaseVoiceRender = async ({ scopeId, leaseId }) => renderLeases.releaseMediaLease(leaseId, { scopeId, kind: 'voice' });

    const listVoiceBindings = async ({ scopeId } = {}) => {
        const data = await queryExistingScope(scopeId, null, id => repository.getVoiceProfiles(id));
        const library = await safeReadAsync(() => resources.listVoiceEntries(), []);
        return {
            bindings: voiceBindingsForRead(data?.selfProfile, data?.people || [], library, currentContext(host, null).user.name),
        };
    };

    return Object.freeze({
        hasImageComposer: () => Boolean(composeCharacterImagePrompt),
        hasImageStore: () => typeof imageGenerationService?.generateAndStore === 'function',
        getPersonaName,
        deleteStoredImage,
        deleteStoredImages,
        runGeneratedImagePipeline,
        generateMessageImage,
        synthesizeVoice,
        acquireVoiceRender,
        releaseVoiceRender,
        listVoiceBindings,
    });
}
