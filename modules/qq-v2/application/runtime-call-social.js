import { t } from '../../i18n/index.js';
import { normalizeMessagingPlatform, resolveMessagingPlatformLabel } from '../platforms.js';
import {
    getGlobalUxSettings, getSocialPost, summarizeCallRecordById, updateSocialPostImage,
} from '../storage/ux-state-store.js';
import { buildCallRingMessages, buildCallTurnMessages, parseCallRingResponse, parseCallTurnResponse } from '../prompt/call-prompt.js';
import { buildQQV2StoryContext } from '../prompt/materializer.js';
import { formatQQV2MessageSemantic } from '../domain/message-semantics.js';
import {
    SELF_ID, asArray, asObject, asText, codedError, imageGenerationError,
    readConversationHistories, safeRead,
} from './runtime-helpers.js';

/**
 * Handles real-time voice/video call turns and multi-platform social feed prompts/images
 * within the QQ v2 production runtime.
 */
export function createCallAndSocialService({
    host, repository, backend, failureLog, ensureScope, withReadyScope,
    captureReadyScopeSession, assertReadyScopeSession, scopeSessionIsCurrent, scopeInactiveError,
    resolveRuntimeSettings, resolveApiPreset, resolvePromptContext, resolveWorldbookContent,
    formatWorldbookHistory, getUserName, getStoryTime, getPersonaName,
    runGeneratedImagePipeline, deleteStoredImage, hasImageComposer, hasImageStore,
}) {
    const runCallTurn = ({ scopeId, conversationId = '', mode = 'voice', phase = 'ring', statusHint = '', transcript = [], userLine = '', cameraOn = true } = {}) => (
        withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const scope = await repository.getScope(id, { contextOnly: true });
            const conversation = await repository.getConversation(id, asText(conversationId, 256));
            if (!conversation || conversation.kind !== 'private' || conversation.assistantCharacterId) {
                throw new Error(t('当前会话不支持发起通话'));
            }
            const settings = await resolveRuntimeSettings(id, scope, { scopeSession });
            const apiPreset = await resolveApiPreset(settings.activeApiPresetId);
            if (!apiPreset) throw new Error(t('请先在设置中配置聊天 API'));
            const history = await repository.listMessages(id, conversation.conversationId);
            const promptContext = await resolvePromptContext({ scopeId: id, scopeSession, scope, conversation, history, runtimeSettings: settings });
            assertReadyScopeSession(scopeSession);
            const person = await repository.getPerson(id, conversation.personId);
            const recentChatHistory = asArray(promptContext.history).slice(-16)
                .map((item) => (typeof item === 'string' ? item : item?.content || '')).filter(Boolean).join('\n');
            const commonInput = {
                contactName: asText(person?.formalName || conversation.title, 120) || '联系人',
                userName: getUserName() || '用户',
                platformName: promptContext.variables?.platformName || 'QQ',
                mode: mode === 'video' ? 'video' : 'voice',
                storyTime: promptContext.variables?.storyTime || getStoryTime(),
                worldbookContent: promptContext.variables?.worldbookContent || '',
                storyContext: promptContext.variables?.storyContext || '',
                groupMemory: promptContext.variables?.groupMemory || '',
                recentChatHistory,
            };
            const messages = phase === 'turn'
                ? buildCallTurnMessages({ ...commonInput, transcript, userLine, cameraOn })
                : buildCallRingMessages({ ...commonInput, statusHint });
            const response = await backend.generate({ preset: apiPreset, messages, signal: scopeSession.signal });
            assertReadyScopeSession(scopeSession);
            const rawText = asText(response?.content ?? response, 4000);
            const parsed = phase === 'turn' ? parseCallTurnResponse(rawText) : parseCallRingResponse(rawText);
            if (!parsed) throw new Error(phase === 'turn' ? t('对方通话响应为空，请重试') : t('通话接听响应为空，请重试'));
            return { ok: true, ...parsed };
        })
    );

    const runSocialFeedPrompt = async ({ scopeId, platform = 'wechat', candidateConversationIds = [], userPrompt = '', purpose = 'social-feed' } = {}) => {
        if (getGlobalUxSettings().socialFeedEnabled !== true) throw new Error('请先开启社交动态功能');
        const normalizedPlatform = normalizeMessagingPlatform(platform);
        const platformLabel = resolveMessagingPlatformLabel(normalizedPlatform);
        const attempt = failureLog.begin({
            scopeId: asText(scopeId, 512),
            source: `${platformLabel} · 社交动态(${asText(purpose, 32) || 'social-feed'})`,
            kind: 'qq',
        });
        try {
            const promptText = asText(userPrompt, 12000);
            if (!promptText) throw codedError('社交动态提示词不能为空', 'messages_missing');
            const scopeSession = captureReadyScopeSession(scopeId);
            const id = await ensureScope(scopeId, null, { scopeSession });
            attempt.scopeId = id;
            const scope = await repository.getScope(id, { contextOnly: true });
            assertReadyScopeSession(scopeSession);
            const settings = await resolveRuntimeSettings(id, scope, { scopeSession });
            assertReadyScopeSession(scopeSession);
            const activeApiPresetId = asText(settings.activeApiPresetId, 256);
            const apiPreset = activeApiPresetId ? await resolveApiPreset(activeApiPresetId) : null;
            if (!apiPreset) throw codedError('请先在「QQ、微信设置」中选择 AI API 预设', 'preset_missing');
            attempt.model = asText(apiPreset.model, 240);
            attempt.apiKey = asText(apiPreset.apiKey, 8192);

            const requestedIds = new Set(asArray(candidateConversationIds).map((cid) => asText(cid, 256)).filter(Boolean));
            const platformPrivateConvs = Object.values(asObject(scope?.conversations))
                .filter((c) => c && c.kind === 'private' && !c.assistantCharacterId && c.status === 'active'
                    && normalizeMessagingPlatform(c.platform) === normalizedPlatform)
                .sort((a, b) => (Number(b.lastSequence) || 0) - (Number(a.lastSequence) || 0));
            const selectedConvs = (requestedIds.size > 0 ? platformPrivateConvs.filter((c) => requestedIds.has(c.conversationId)) : platformPrivateConvs).slice(0, 6);

            const userName = getUserName() || '用户';
            const resolvePersonName = (pid) => asText(scope?.people?.[pid]?.formalName, 120);
            const candidateContexts = [];
            const histories = await readConversationHistories(repository, id, selectedConvs.map(c => c.conversationId), {
                limit: 12, optional: true,
            });
            for (const conv of selectedConvs) {
                const person = scope?.people?.[conv.personId] || null;
                const formalName = asText(person?.formalName, 120);
                if (!person || !formalName) continue;
                const visibleMessages = asArray(histories[conv.conversationId])
                    .filter((m) => m && ['text', 'voice', 'image'].includes(m.type) && m.senderType !== 'system' && m.senderId !== '__system__' && m.isTimeSeparator !== true)
                    .slice(-3);
                const summaries = visibleMessages.map((msg) => {
                    const who = (msg.senderId === SELF_ID || msg.senderType === 'self') ? userName : formalName;
                    const body = formatQQV2MessageSemantic(msg, {
                        selfName: userName, resolvePersonName, resolveCallSummary: (callId) => summarizeCallRecordById(id, callId),
                    });
                    const compact = String(body ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
                    return compact ? `${who}：${compact}` : '';
                }).filter(Boolean);
                candidateContexts.push({ person, formalName, recentMessages: visibleMessages, summaries });
            }
            assertReadyScopeSession(scopeSession);

            const storyMessages = safeRead(() => host.readStoryMessages(), []);
            const worldbookContent = await resolveWorldbookContent({
                scopeId: id, scopeSession, hostMessages: storyMessages,
                people: candidateContexts.map((item) => item.formalName),
                conversations: candidateContexts.map((item) => ({
                    messages: formatWorldbookHistory(item.recentMessages, new Map([[item.person.personId, item.person]])),
                })),
            });
            assertReadyScopeSession(scopeSession);

            const storyContext = buildQQV2StoryContext(storyMessages, settings.hostContextTurns, {
                extractTag: settings.hostContextExtractTag, excludeTags: settings.hostContextExcludeTags,
            });
            const storyTime = getStoryTime();
            const candidateSection = candidateContexts.length > 0
                ? candidateContexts.map((item) => {
                    const sig = asText(item.person.signature, 80);
                    const header = sig ? `- ${item.formalName}（签名：${sig}）` : `- ${item.formalName}`;
                    return item.summaries.length > 0 ? `${header}｜近期私聊：${item.summaries.join(' / ')}` : header;
                }).join('\n')
                : '无';

            const systemParts = [
                `你是手机「${platformLabel}」的社交动态引擎。严格遵守当前故事的世界观设定、角色人设、关系状态与平台信息隔离；仅限从提供的本软件候选好友中取材，严禁编造名单外角色。`,
                `【当前主角】${userName}`,
                storyTime ? `【当前故事时间】${storyTime}` : '',
                `【本软件（${platformLabel}）候选好友与近期私聊摘要】\n${candidateSection}`,
                worldbookContent && worldbookContent !== '无' ? `【世界书与人物设定】\n${worldbookContent}` : '',
                storyContext && storyContext !== '无' ? `【近期正文上下文】\n${storyContext}` : '',
            ].filter(Boolean);

            attempt.stage = 'request';
            const response = await backend.generate({
                preset: apiPreset,
                messages: Object.freeze([
                    Object.freeze({ role: 'system', content: systemParts.join('\n\n') }),
                    Object.freeze({ role: 'user', content: promptText }),
                ]),
                signal: scopeSession.signal,
            });
            if (!scopeSessionIsCurrent(scopeSession)) throw scopeInactiveError();

            const rawText = asText(response?.content ?? response, 8000);
            attempt.response = rawText;
            attempt.finishReason = asText(response?.finishReason, 128);
            if (!rawText) {
                const emptyError = codedError('AI 未返回社交动态内容', 'empty_response');
                emptyError.failureKind = 'empty';
                throw emptyError;
            }
            attempt.stage = 'completed';
            return { ok: true, text: rawText, content: rawText, platform: normalizedPlatform, storyTime };
        } catch (error) {
            failureLog.record(attempt, error);
            throw error;
        }
    };

    const generateSocialPostImage = async ({ scopeId, postId, authorName = '', isSelf = false, description = '' } = {}) => {
        if (!hasImageComposer()) throw imageGenerationError('QQ 人物提示词服务不可用', 'image_prompt_composer_unavailable');
        if (!hasImageStore()) throw imageGenerationError('生图服务不可用', 'image_generation_unavailable');
        return withReadyScope(scopeId, async ({ scopeId: id, scopeSession }) => {
            const pid = asText(postId, 128);
            const desc = asText(description, 1000);
            if (!pid) throw imageGenerationError('动态 ID 不能为空', 'social_post_required');
            if (!desc) throw imageGenerationError('配图描述不能为空', 'image_description_empty');
            const resolvedAuthor = isSelf === true
                ? (await getPersonaName({ scopeId: id, postId: pid })) || asText(authorName, 120)
                : asText(authorName, 120);
            assertReadyScopeSession(scopeSession);
            return runGeneratedImagePipeline({
                scopeSession, explicitNames: resolvedAuthor ? [resolvedAuthor] : [], description: desc, filenamePrefix: `social-${pid}`,
                async commit(_generated, generatedPath) {
                    if (!scopeSessionIsCurrent(scopeSession)) throw scopeInactiveError();
                    const existingPost = getSocialPost(id, pid);
                    const previousImagePath = asText(existingPost?.generatedImagePath, 2048);
                    const updatedPost = existingPost ? updateSocialPostImage(id, pid, generatedPath) : null;
                    if (previousImagePath && previousImagePath !== generatedPath) await deleteStoredImage(previousImagePath);
                    return { postId: pid, path: generatedPath, generatedImagePath: generatedPath, previousImagePath, post: updatedPost };
                },
            });
        });
    };

    return Object.freeze({
        runCallTurn,
        runSocialFeedPrompt,
        generateSocialPostImage,
    });
}
