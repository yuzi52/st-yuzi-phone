import { t } from '../../i18n/index.js';
import { asText } from '../../utils/value-coercion.js';
import { isPendingUserMessage } from '../domain/message-semantics.js';
import { buildProactiveQQV2Request, buildQQV2ProactiveSections } from '../prompt/materializer.js';
import { createQQMessageReferences } from '../prompt/history.js';
import { buildQQV2StickerCatalog } from '../prompt/sticker-catalog.js';
import { normalizeMessagingPlatform, QQ_PLATFORM_ID, resolveMessagingPlatformLabel } from '../platforms.js';
import { resolveProactiveTurnsFields } from '../application/global-runtime-settings.js';
import { normalizeEnabledPlatforms, readConversationHistories, truncateConversationHistory } from '../application/runtime-helpers.js';

export class QQV2ProactiveError extends Error {
    constructor(message, code = 'proactive_failed') {
        super(message);
        this.name = 'QQV2ProactiveError';
        this.code = code;
    }
}

function cloneState(state) {
    const privateWeight = Number(state?.privateWeight);
    return Object.freeze({
        enabled: state?.enabled === true,
        ...resolveProactiveTurnsFields(state),
        privateWeight: Number.isInteger(privateWeight) && privateWeight >= 0 && privateWeight <= 100 ? privateWeight : 50,
        enabledPlatforms: Object.freeze(normalizeEnabledPlatforms(state?.enabledPlatforms)),
    });
}

function requireFunction(value, label) {
    if (typeof value !== 'function') throw new QQV2ProactiveError(`QQ 主动周期缺少 ${label}`, 'dependency_missing');
    return value;
}

function createProactiveMessageReferences(candidates) {
    const messageReferences = {};
    for (const candidate of candidates) Object.assign(messageReferences, createQQMessageReferences(candidate.messages, candidate.referenceId));
    return messageReferences;
}

const formatRefHeading = (refId, title, platform, forceLabel = false) => {
    const pf = platform ? normalizeMessagingPlatform(platform) : '';
    return pf && (pf !== QQ_PLATFORM_ID || forceLabel)
        ? `${refId}：${title}（${resolveMessagingPlatformLabel(pf)}）`
        : `${refId}：${title}`;
};

const buildPrivateProactiveIdentity = (candidates) => (
    candidates.map((c) => formatRefHeading(c.referenceId, c.title, c.platform)).join('\n') || '无'
);

function buildGroupIdentity(candidates, friendReferences = []) {
    const groups = candidates.map((c) => {
        const lines = [
            formatRefHeading(c.referenceId, c.title, c.platform),
            `成员：${c.members.join('、') || '无'}`,
            `群主：${c.ownerName || '无'}`,
            `管理员：${c.adminNames.join('、') || '无'}`,
            `用户：${c.selfExited ? '已退出' : '在群内'}`,
            `禁言：${Object.entries(c.mutes || {}).map(([id, until]) => `${c.peopleById?.[id] || (id === '__self__' ? 'user' : id)}（${until}）`).join('、') || '无'}`,
        ];
        if (c.reinviteOnly) lines.push('当前用户已退出；只能先重新邀请用户，再发送后续消息。');
        return lines.join('\n');
    }).join('\n\n') || '无';
    const hasNonQq = friendReferences.some((ref) => ref?.platform && normalizeMessagingPlatform(ref.platform) !== QQ_PLATFORM_ID);
    const friends = friendReferences.map((ref) => (ref ? formatRefHeading(ref.referenceId, ref.title, ref.platform, hasNonQq) : '')).join('、') || '无';
    return `${groups}\n\n可用于新建群聊的已有好友：${friends}`;
}

const createProjectionSignature = (c) => JSON.stringify({
    title: c?.title || '',
    personId: c?.personId || '',
    memberIds: Array.isArray(c?.memberIds) ? c.memberIds : [],
    ownerId: c?.ownerId || '',
    adminIds: Array.isArray(c?.adminIds) ? c.adminIds : [],
    reinviteOnly: c?.reinviteOnly === true,
    peopleById: c?.peopleById || {},
    messages: Array.isArray(c?.messages) ? c.messages : [],
});

/**
 * QQ 主动周期的应用服务。网络、协议和投影在后续执行切片中经公开 seam 注入。
 */
export function createQQV2ProactiveService(options = {}) {
    const { repository, requestService } = options;
    if (!repository || typeof repository !== 'object') throw new TypeError(t('QQ v2 主动周期需要有效的 repository'));
    if (!requestService || typeof requestService.cancelProactive !== 'function' || typeof requestService.enqueueProactive !== 'function') {
        throw new TypeError(t('QQ v2 主动周期需要主动请求仲裁接口'));
    }

    const configRevisionByScope = new Map();
    const privateOnly = options.privateOnly === true;
    const random = typeof options.random === 'function' ? options.random : Math.random;
    const ensureScope = typeof repository.ensureScope === 'function' ? repository.ensureScope.bind(repository) : async () => {};
    const captureScopeSession = typeof options.captureScopeSession === 'function'
        ? options.captureScopeSession
        : (scopeId) => Object.freeze({ scopeId, isCurrent: () => true, isReady: () => true });

    const isUsableScopeSession = (s) => {
        try { return typeof s?.isCurrent === 'function' && typeof s?.isReady === 'function' && s.isCurrent() === true && s.isReady() === true; }
        catch { return false; }
    };
    const captureUsableScopeSession = (scopeId) => {
        try { const s = captureScopeSession(scopeId); return isUsableScopeSession(s) ? s : null; }
        catch { return null; }
    };

    const listStickers = typeof options.listStickers === 'function' ? options.listStickers : async () => [];
    const getStoryTime = typeof options.getStoryTime === 'function' ? options.getStoryTime : () => '';
    const getPromptContext = typeof options.getPromptContext === 'function' ? options.getPromptContext : async () => ({});
    const getUserName = typeof options.getUserName === 'function' ? options.getUserName : () => '';
    const runtimeSettingsResolver = typeof options.runtimeSettingsResolver === 'function'
        ? options.runtimeSettingsResolver
        : async (_scopeId, scope) => scope?.settings || {};
    const buildProactiveRequest = typeof options.buildProactiveRequest === 'function' ? options.buildProactiveRequest : buildProactiveQQV2Request;
    const buildSections = typeof options.buildProactiveSections === 'function' ? options.buildProactiveSections : buildQQV2ProactiveSections;
    const syncWorldbook = typeof options.syncWorldbook === 'function' ? options.syncWorldbook : async () => {};
    const onMessagesCommitted = typeof options.onMessagesCommitted === 'function' ? options.onMessagesCommitted : null;
    const onProjectionError = typeof options.onProjectionError === 'function' ? options.onProjectionError : () => {};
    const isConversationMuted = typeof options.isConversationMuted === 'function' ? options.isConversationMuted : () => false;

    const resolveCommitActions = () => {
        if (typeof options.commitActions === 'function') return options.commitActions;
        if (typeof options.actionService?.execute === 'function') {
            return (input) => options.actionService.execute({
                scopeId: input.scopeId, response: input.response, diagnostic: input.diagnostic, scenario: input.scenario,
                references: input.references, personReferences: input.personReferences, protocolNames: input.protocolNames,
                messageReferences: input.messageReferences, visibleMessageRefs: input.visibleMessageRefs, stickers: input.stickers,
                stickerReferences: input.stickerReferences, stickerDescriptions: input.stickerDescriptions,
                storyTime: input.storyTime, parseOptions: input.parseOptions, scopeSession: input.scopeSession, isCurrent: input.isCurrent,
            });
        }
        return null;
    };

    const resolveCandidates = async (scopeId, kind, historyLimit, sendButtonEnabled = false, enabledPlatformSet = null) => {
        const conversations = await requireFunction(repository.listConversations, 'repository.listConversations')(scopeId);
        const getPerson = requireFunction(repository.getPerson, 'repository.getPerson');
        const candidates = [];
        let filteredOutCount = 0;

        const isAllowedConv = (conv, countFilter = true) => {
            const platform = normalizeMessagingPlatform(conv.platform);
            if ((enabledPlatformSet && !enabledPlatformSet.has(platform)) || isConversationMuted(scopeId, conv.conversationId) === true) {
                if (countFilter) filteredOutCount += 1;
                return null;
            }
            return platform;
        };
        const waitingForSend = (conv, messages) => sendButtonEnabled && messages.some((m) => isPendingUserMessage(m, conv));

        const getGroup = kind === 'group' ? requireFunction(repository.getGroup, 'repository.getGroup') : null;
        const eligible = [];
        for (const conv of conversations) {
            if (conv.kind !== kind || (kind === 'private' && (conv.assistantCharacterId || conv.status !== 'active'))) continue;
            const platform = isAllowedConv(conv);
            if (!platform) continue;
            if (kind === 'private') {
                const person = await getPerson(scopeId, conv.personId);
                if (person) eligible.push({ conv, platform, person });
            } else {
                const group = await getGroup(scopeId, conv.groupId);
                if (group?.status === 'active') eligible.push({ conv, platform, group });
            }
        }
        // 待发送判断和世界书匹配使用完整历史，只有提示词按条数裁剪。
        const histories = await readConversationHistories(repository, scopeId, eligible.map(({ conv }) => conv.conversationId));
        if (kind === 'private') {
            for (const { conv, platform, person } of eligible) {
                const history = histories[conv.conversationId];
                if (waitingForSend(conv, history)) continue;
                const title = asText(person.formalName, 120);
                candidates.push({
                    referenceId: `P${candidates.length + 1}`, conversationId: conv.conversationId, platform, personId: person.personId,
                    title, members: [], ownerName: '', adminNames: [], reinviteOnly: false,
                    peopleById: { [person.personId]: title },
                    messages: truncateConversationHistory(history, historyLimit),
                });
            }
            return {
                candidates, histories,
                filteredOutCount,
                personReferences: Object.fromEntries(candidates.map((c) => [c.referenceId, c.personId])),
                friendReferences: [],
            };
        }

        const peopleById = new Map();
        const privateFriends = [];
        const friendPlatformByPersonId = new Map();
        for (const conv of conversations) {
            if (conv.assistantCharacterId || conv.kind !== 'private' || !['active', 'contact'].includes(conv.status)) continue;
            const convPlatform = isAllowedConv(conv, false);
            if (!convPlatform) continue;
            const person = await getPerson(scopeId, conv.personId);
            if (!person || peopleById.has(person.personId)) continue;
            peopleById.set(person.personId, person);
            friendPlatformByPersonId.set(person.personId, convPlatform);
            privateFriends.push(person);
        }

        const referenceByPersonId = new Map();
        const referencedPeople = [];
        const assignPersonRef = (person) => {
            if (!person?.personId) return null;
            let ref = referenceByPersonId.get(person.personId);
            if (!ref) {
                ref = { referenceId: `N${referencedPeople.length + 1}`, personId: person.personId, title: asText(person.formalName, 120) };
                referenceByPersonId.set(person.personId, ref);
                referencedPeople.push(ref);
            }
            return ref;
        };
        const resolveGroupPerson = async (personId) => {
            if (peopleById.has(personId)) return peopleById.get(personId);
            const person = await getPerson(scopeId, personId);
            if (person) peopleById.set(person.personId, person);
            return person;
        };
        for (const { conv, platform, group } of eligible) {
            const memberPeople = (await Promise.all((group.memberIds || []).map(resolveGroupPerson))).filter(Boolean);
            const labelsById = new Map(memberPeople.map((p) => { const r = assignPersonRef(p); return [p.personId, `${r.referenceId}：${r.title}`]; }));
            const labelFor = (id) => labelsById.get(id) || (id === '__self__' ? '用户' : asText(id, 120));
            const history = histories[conv.conversationId];
            if (waitingForSend(conv, history)) continue;
            candidates.push({
                referenceId: `G${candidates.length + 1}`, conversationId: conv.conversationId, platform, personId: '',
                title: asText(group.name, 120),
                members: (group.memberIds || []).map(labelFor),
                ownerName: labelFor(group.ownerId),
                adminNames: (group.adminIds || []).map(labelFor),
                memberIds: [...(group.memberIds || [])],
                ownerId: group.ownerId || '',
                adminIds: [...(group.adminIds || [])],
                selfExited: group.selfExited === true,
                mutes: { ...group.mutes },
                referenceByPersonId: new Map([...referenceByPersonId].map(([id, ref]) => [id, ref.referenceId])),
                reinviteOnly: false,
                peopleById: Object.fromEntries(memberPeople.map((p) => [p.personId, asText(p.formalName, 120)])),
                messages: truncateConversationHistory(history, historyLimit),
            });
        }
        const friendReferences = privateFriends.map((p) => {
            const ref = assignPersonRef(p);
            return ref ? { ...ref, platform: friendPlatformByPersonId.get(p.personId) || QQ_PLATFORM_ID } : null;
        }).filter(Boolean);
        return {
            candidates, histories,
            filteredOutCount,
            personReferences: Object.fromEntries(referencedPeople.map((p) => [p.referenceId, p.personId])),
            friendReferences,
        };
    };

    const executeCycle = async ({ scopeId, kind, configRevision, scopeSession, signal, isCurrent, diagnostic = {} }) => {
        diagnostic.source = kind === 'group' ? 'QQ · 群聊主动消息' : 'QQ · 私聊主动消息';
        if (privateOnly && kind !== 'private') return { status: 'cancelled' };
        const current = () => configRevisionByScope.get(scopeId) === configRevision && !signal?.aborted
            && isUsableScopeSession(scopeSession) && (typeof isCurrent !== 'function' || isCurrent());
        if (!current()) return { status: 'cancelled' };
        const scope = await requireFunction(repository.getScope, 'repository.getScope')(scopeId, { contextOnly: true });
        if (!scope || !current()) return { status: 'cancelled' };
        const runtimeSettings = await runtimeSettingsResolver(scopeId, scope, { scopeSession }) || scope.settings || {};
        if (!current()) return { status: 'cancelled' };

        const activePlatformIds = normalizeEnabledPlatforms(runtimeSettings?.proactive?.enabledPlatforms);
        const enabledPlatformSet = new Set(activePlatformIds);
        if (enabledPlatformSet.size === 0) return { status: 'succeeded', skipped: 'no-enabled-platforms' };
        const multiPlatform = activePlatformIds.some((id) => id !== QQ_PLATFORM_ID);
        const apiPresetId = asText(runtimeSettings.activeApiPresetId, 256);
        const promptPresetId = asText(kind === 'group' ? runtimeSettings.groupProactivePresetId : runtimeSettings.privateProactivePresetId, 256);
        if (!apiPresetId || !promptPresetId) throw new QQV2ProactiveError('QQ API 或主动消息指令预设未选择', 'preset_missing');

        const apiPresetResolver = requireFunction(options.apiPresetResolver, 'apiPresetResolver');
        const promptPresetResolver = requireFunction(options.promptPresetResolver, 'promptPresetResolver');
        if (!options.backend || typeof options.backend.generate !== 'function') throw new QQV2ProactiveError('QQ 主动周期缺少 backend.generate', 'dependency_missing');
        const commitActions = resolveCommitActions();
        if (!commitActions) throw new QQV2ProactiveError('QQ 主动周期缺少动作提交入口', 'dependency_missing');

        const [apiPreset, promptPreset, candidateData, stickers] = await Promise.all([
            apiPresetResolver(apiPresetId), promptPresetResolver(promptPresetId),
            resolveCandidates(scopeId, kind, runtimeSettings.conversationHistoryLimit, runtimeSettings.sendButtonEnabled, enabledPlatformSet),
            listStickers(),
        ]);
        if (!apiPreset || !promptPreset) throw new QQV2ProactiveError('所选 QQ API 或主动消息指令预设已不存在', 'preset_missing');
        if (!current()) return { status: 'cancelled' };

        const { candidates, personReferences, friendReferences } = candidateData;
        if (kind === 'group' && candidates.length === 0 && friendReferences.length < 2) {
            return { status: 'succeeded', skipped: 'no-eligible-candidates' };
        }
        Object.assign(diagnostic, {
            apiKey: apiPreset.apiKey, model: apiPreset.model,
            conversation: candidates.map((item) => item.title || item.name || item.conversationId).join('、'),
        });
        const signaturesBefore = new Map(candidates.map((c) => [c.conversationId, createProjectionSignature(c)]));
        const storyTime = asText(getStoryTime(), 128);
        const sections = buildSections({ kind, conversations: candidates });
        const stickerCatalog = buildQQV2StickerCatalog(stickers);
        const promptContext = await getPromptContext({
            scopeId, scopeSession, kind, scope, runtimeSettings, candidates, histories: candidateData.histories, friendReferences, storyTime,
        }) || {};
        if (!current()) return { status: 'cancelled' };

        const fallbackChannel = runtimeSettings.worldbook?.channelName || 'QQ';
        const platformName = multiPlatform
            ? (activePlatformIds.map((id) => resolveMessagingPlatformLabel(id, fallbackChannel)).join('／') || resolveMessagingPlatformLabel(QQ_PLATFORM_ID, fallbackChannel))
            : 'QQ';
        const defaultNewPlatform = !enabledPlatformSet.has(QQ_PLATFORM_ID) ? (activePlatformIds[0] || '') : '';
        const variables = {
            ...promptContext,
            platformName,
            privatePerson: '无',
            privateProactivePeople: kind === 'private' ? buildPrivateProactiveIdentity(candidates) : '无',
            groupMembers: kind === 'group' ? buildGroupIdentity(candidates, friendReferences) : '无',
            privateProactiveHistory: kind === 'private' ? sections : '无',
            groupHistory: kind === 'group' ? sections : '无',
            storyTime: asText(promptContext.storyTime || storyTime, 128),
            availableStickers: stickerCatalog.text,
        };
        const promptMessages = await buildProactiveRequest({ scopeId, kind, scope, candidates, preset: promptPreset, variables, multiPlatform });
        if (!current()) return { status: 'cancelled' };

        diagnostic.stage = 'request';
        const response = await options.backend.generate({ preset: apiPreset, messages: promptMessages, signal });
        Object.assign(diagnostic, { response: response?.content ?? response, model: response?.model || apiPreset.model, finishReason: response?.finishReason, stage: 'protocol' });
        if (!current()) return { status: 'cancelled' };

        const references = Object.fromEntries(candidates.map((c) => [c.referenceId, c.conversationId]));
        const messageReferences = createProactiveMessageReferences(candidates);
        const actionResult = await commitActions({
            diagnostic, scopeId, kind, response: response?.content ?? response, scenario: `${kind}-proactive`,
            references, personReferences,
            protocolNames: {
                people: Object.fromEntries([
                    ...candidates.flatMap((c) => Object.entries(c.peopleById || {})),
                    ...(friendReferences || []).map((p) => [p.personId, p.title]),
                ]),
                conversations: Object.fromEntries(candidates.map((c) => [c.referenceId, c.title])),
            },
            messageReferences,
            visibleMessageRefs: new Set(Object.keys(messageReferences)),
            stickers: new Set(Object.keys(stickerCatalog.references)),
            stickerReferences: stickerCatalog.references,
            stickerDescriptions: stickerCatalog.descriptions,
            storyTime,
            parseOptions: { ...(defaultNewPlatform ? { defaultPlatform: defaultNewPlatform } : {}), enabledPlatforms: activePlatformIds },
            enabledPlatforms: activePlatformIds,
            scopeSession,
            isCurrent: current,
        });
        if (!current()) return { status: 'cancelled' };
        diagnostic.stage = 'completed';

        const appliedActions = Array.isArray(actionResult?.applied) ? actionResult.applied : [];
        const createdConversationIds = Array.isArray(actionResult?.createdConversationIds) ? actionResult.createdConversationIds : [];
        if (createdConversationIds.length === 0 && appliedActions.every((a) => ['none', 'read'].includes(a?.type))) {
            return { status: 'succeeded' };
        }
        const affectedConversationIds = new Set(createdConversationIds);
        const committedMessageConversationIds = new Set();
        const committedMessageIds = new Set();
        const appliedMessageIds = new Set(appliedActions.filter((a) => ['message', 'transfer'].includes(a?.type)).map((a) => asText(a?.messageId, 256)).filter(Boolean));
        if (appliedMessageIds.size > 0) {
            const candidateIds = [...new Set([...candidates.map((c) => c.conversationId), ...createdConversationIds])];
            const recordMessages = (cid, msgs) => {
                if (msgs.some((m) => appliedMessageIds.has(asText(m?.messageId, 256)))) affectedConversationIds.add(cid);
                msgs.forEach((m) => {
                    const mid = asText(m?.messageId, 256);
                    if (!appliedMessageIds.has(mid) || m?.senderType !== 'person') return;
                    committedMessageConversationIds.add(cid);
                    committedMessageIds.add(mid);
                });
            };
            if (typeof repository.findMessageFacts === 'function') {
                const byConv = new Map();
                for (const m of await repository.findMessageFacts(scopeId, [...appliedMessageIds])) {
                    const list = byConv.get(m.conversationId) || [];
                    list.push(m);
                    byConv.set(m.conversationId, list);
                }
                candidateIds.forEach((cid) => recordMessages(cid, byConv.get(cid) || []));
            } else {
                const listMessages = requireFunction(repository.listMessages, 'repository.listMessages');
                await Promise.all(candidateIds.map(async (cid) => recordMessages(cid, await listMessages(scopeId, cid))));
            }
        }
        if (onMessagesCommitted && committedMessageConversationIds.size > 0) {
            try {
                await onMessagesCommitted({
                    scopeId, scopeSession, conversationIds: [...committedMessageConversationIds], messageIds: [...committedMessageIds], storyTime,
                });
            } catch { /* Side-channel observers must not fail committed proactive batches. */ }
        }
        if (appliedActions.some((a) => !['none', 'read', 'message', 'transfer', 'create-private', 'create-group'].includes(a?.type))) {
            const nextData = await resolveCandidates(scopeId, kind, runtimeSettings.conversationHistoryLimit, runtimeSettings.sendButtonEnabled, enabledPlatformSet);
            if (!current()) return { status: 'cancelled' };
            const signaturesAfter = new Map(nextData.candidates.map((c) => [c.conversationId, createProjectionSignature(c)]));
            for (const cid of new Set([...signaturesBefore.keys(), ...signaturesAfter.keys()])) {
                if (signaturesBefore.get(cid) !== signaturesAfter.get(cid)) affectedConversationIds.add(cid);
            }
        }
        const conversationIds = [...affectedConversationIds];
        if (conversationIds.length === 0) return { status: 'succeeded' };
        if (!current()) return { status: 'cancelled' };
        try {
            await syncWorldbook({ scopeId, scopeSession, conversationIds, storyTime, userName: asText(getUserName(), 256), actionResult });
        } catch (error) {
            if (!current()) return { status: 'cancelled' };
            try { onProjectionError(error, { scopeId, conversationIds, storyTime, actionResult }); } catch { /* isolate */ }
        }
        return current() ? { status: 'succeeded' } : { status: 'cancelled' };
    };

    return Object.freeze({
        async getState(scopeId, opts = {}) {
            const normalizedScopeId = asText(scopeId, 512);
            if (!normalizedScopeId) throw new QQV2ProactiveError('QQ 作用域 ID 不能为空', 'scope_required');
            const opOpts = opts?.scopeSession ? { scopeSession: opts.scopeSession } : {};
            const scope = await ensureScope(normalizedScopeId, null, { ...opOpts, settingsOnly: true });
            const runtimeSettings = await runtimeSettingsResolver(normalizedScopeId, scope, opOpts);
            return cloneState(runtimeSettings?.proactive);
        },
        async enqueueProactiveCycle(input = {}) {
            const scopeId = asText(input.scopeId, 512);
            if (!scopeId) throw new QQV2ProactiveError('QQ 作用域 ID 不能为空', 'scope_required');
            const scopeSession = isUsableScopeSession(input.scopeSession) ? input.scopeSession : captureUsableScopeSession(scopeId);
            if (!scopeSession) return Object.freeze({ triggered: false, queued: false, skipped: 'scope-session-inactive' });
            const scope = await ensureScope(scopeId, null, { scopeSession, settingsOnly: true });
            if (!isUsableScopeSession(scopeSession)) return Object.freeze({ triggered: false, queued: false, skipped: 'scope-session-inactive' });
            const configRevision = configRevisionByScope.get(scopeId) ?? 0;
            configRevisionByScope.set(scopeId, configRevision);
            const runtimeSettings = await runtimeSettingsResolver(scopeId, scope, { scopeSession });
            if (configRevisionByScope.get(scopeId) !== configRevision) return Object.freeze({ triggered: false, queued: false, skipped: 'configuration-changed' });
            if (!isUsableScopeSession(scopeSession)) return Object.freeze({ triggered: false, queued: false, skipped: 'scope-session-inactive' });
            if (input.manual !== true && runtimeSettings?.proactive?.enabled !== true) return Object.freeze({ triggered: false, queued: false, skipped: 'disabled' });
            if (normalizeEnabledPlatforms(runtimeSettings?.proactive?.enabledPlatforms).length === 0) {
                return Object.freeze({ triggered: false, queued: false, skipped: 'no-enabled-platforms' });
            }
            const requestedKind = ['private', 'group'].includes(input.kind) ? input.kind : '';
            const privateWeight = Math.max(0, Math.min(100, Number(runtimeSettings?.proactive?.privateWeight) || 0));
            const cycleKind = privateOnly ? 'private' : (requestedKind || (Number(random()) < privateWeight / 100 ? 'private' : 'group'));
            const queued = await requestService.enqueueProactive({
                scopeId,
                execute: (request) => executeCycle({ ...request, kind: cycleKind, configRevision, scopeSession }),
            });
            return Object.freeze({ triggered: true, cycleKind, queued: queued?.queued === true, skipped: asText(queued?.skipped, 128) });
        },
        cancelScope(input = {}) {
            const scopeId = asText(typeof input === 'string' ? input : input.scopeId, 512);
            if (!scopeId) return 0;
            configRevisionByScope.set(scopeId, (configRevisionByScope.get(scopeId) || 0) + 1);
            return requestService.cancelProactive({ scopeId });
        },
    });
}
