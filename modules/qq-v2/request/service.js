import { asObject, asText } from '../../utils/value-coercion.js';
import { isPendingUserMessage } from '../domain/message-semantics.js';
import { buildQQV2StickerCatalog, mapQQV2StickerActionReferences } from '../prompt/sticker-catalog.js';

const SELF_ID = '__self__';
const MANUAL_COALESCING_DELAY_MS = 1000;

export class QQV2RequestError extends Error {
    constructor(message, code = 'request_failed') {
        super(message);
        this.name = 'QQV2RequestError';
        this.code = code;
    }
}

const requestKey = (scopeId, conversationId) => `${scopeId}\u0000${conversationId}`;
const canReply = (conversation) => ['private', 'group'].includes(conversation?.kind) && conversation.status === 'active';

const cloneState = (state) => Object.freeze({
    phase: state?.phase || 'idle',
    pendingUserMessageCount: Number(state?.pendingUserMessageCount) || 0,
    error: asText(state?.error, 1000),
});

const cloneModelState = (state) => Object.freeze({
    phase: state?.phase || 'idle',
    models: Object.freeze([...(state?.models || [])]),
    manualModel: asText(state?.manualModel, 240),
    error: asText(state?.error, 1000),
});

const cloneModelLoadDraft = (value, hasExplicitEndpoint = false) => {
    const s = asObject(value);
    return { hasExplicitEndpoint, endpoint: asText(s.endpoint, 2048), apiKey: asText(s.apiKey, 8192), model: asText(s.model, 240) };
};

function resolveModelLoadConnection(apiPresetId, preset, draft) {
    const saved = asObject(preset);
    const endpoint = draft.hasExplicitEndpoint ? draft.endpoint : asText(saved.endpoint, 2048);
    const apiKey = draft.apiKey || asText(saved.apiKey, 8192);
    if (!endpoint) {
        throw new QQV2RequestError(
            apiPresetId ? 'Selected QQ API preset has no API endpoint' : 'QQ API endpoint is required to load models',
            apiPresetId ? 'preset_endpoint_missing' : 'endpoint_missing',
        );
    }
    if (!apiKey) {
        throw new QQV2RequestError(
            apiPresetId ? 'Selected QQ API preset has no API key' : 'QQ API key is required to load models',
            apiPresetId ? 'preset_api_key_missing' : 'api_key_missing',
        );
    }
    return { endpoint, apiKey };
}

function redactText(value, secrets) {
    let text = String(value ?? '');
    for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]');
    return text;
}

function requireFunction(value, label) {
    if (typeof value !== 'function') throw new TypeError(`QQ v2 request service needs ${label}`);
    return value;
}

const asReferenceSet = (value, fallback = () => []) => (value instanceof Set || Array.isArray(value) ? new Set(value) : new Set(fallback()));

function normalizeManualRequestBuild(value) {
    if (Array.isArray(value)) {
        return { messages: value, references: {}, personReferences: {}, messageReferences: {}, visibleMessageRefs: null, stickerReferences: null, stickerDescriptions: null, protocolNames: {} };
    }
    const r = asObject(value);
    if (!Array.isArray(r.messages)) throw new QQV2RequestError('QQ manual prompt builder returned invalid messages', 'invalid_prompt_messages');
    return {
        messages: r.messages,
        references: asObject(r.references),
        personReferences: asObject(r.personReferences),
        messageReferences: asObject(r.messageReferences),
        visibleMessageRefs: r.visibleMessageRefs,
        stickerReferences: Object.hasOwn(r, 'stickerReferences') ? asObject(r.stickerReferences) : null,
        stickerDescriptions: Object.hasOwn(r, 'stickerDescriptions') ? asObject(r.stickerDescriptions) : null,
        protocolNames: asObject(r.protocolNames),
    };
}

function assertManualActionsTargetConversation(actions, conversationId) {
    if (!Array.isArray(actions)) throw new QQV2RequestError('QQ action batch is invalid', 'invalid_action_batch');
    for (const action of actions) {
        if (!action || typeof action !== 'object') throw new QQV2RequestError('QQ action batch is invalid', 'invalid_action_batch');
        if (action.type === 'none') continue;
        if (!['message', 'read', 'unread', 'pace', 'transfer', 'group'].includes(action.type)) {
            throw new QQV2RequestError('Manual QQ response contains an unsupported action', 'manual_action_invalid');
        }
        if (asText(action.conversation, 256) !== conversationId) {
            throw new QQV2RequestError('Manual QQ response cannot mutate another current conversation', 'manual_action_cross_conversation');
        }
    }
}

function requireScopeConversation(input) {
    const scopeId = asText(input?.scopeId, 512);
    const conversationId = asText(input?.conversationId, 256);
    if (!scopeId || !conversationId) throw new QQV2RequestError('QQ scope and conversation are required', 'invalid_request');
    return { scopeId, conversationId, key: requestKey(scopeId, conversationId) };
}

/**
 * The request-facing QQ application service. It owns transient network work;
 * QQ facts remain solely in the injected repository.
 */
export function createQQV2RequestService(options = {}) {
    const { repository, failureLog, backend } = options;
    if (!repository || ['appendMessages', 'getScope', 'getConversation', 'listMessages', 'listConversations', 'applyAIActions'].some((m) => typeof repository[m] !== 'function')) {
        throw new TypeError('QQ v2 request service needs a QQ repository');
    }
    const apiPresetResolver = requireFunction(options.apiPresetResolver, 'apiPresetResolver');
    const promptPresetResolver = requireFunction(options.promptPresetResolver, 'promptPresetResolver');
    const captureScopeSession = requireFunction(options.captureScopeSession, 'captureScopeSession');
    const buildManualRequest = requireFunction(options.buildManualRequest, 'buildManualRequest');
    const parseResponse = requireFunction(options.parseResponse, 'parseResponse');
    const validateActions = requireFunction(options.validateActions, 'validateActions');
    if (!backend || typeof backend.generate !== 'function') throw new TypeError('QQ v2 request service needs a backend.generate seam');

    const listStickers = typeof options.listStickers === 'function' ? options.listStickers : async () => [];
    const getStoryTime = typeof options.getStoryTime === 'function' ? options.getStoryTime : () => '';
    const commitManualActions = typeof options.commitManualActions === 'function' ? options.commitManualActions : null;
    const afterManualMutation = typeof options.afterManualMutation === 'function' ? options.afterManualMutation : async () => {};
    const afterManualError = typeof options.afterManualError === 'function' ? options.afterManualError : async () => {};
    const runtimeSettingsResolver = typeof options.runtimeSettingsResolver === 'function'
        ? options.runtimeSettingsResolver
        : async (_scopeId, scope) => scope?.settings || {};
    const onProactiveError = typeof options.onProactiveError === 'function' ? options.onProactiveError : async () => {};

    const proactiveActivitySubscribers = new Set();
    let proactiveActive = false;
    const publishProactiveActivity = (next, error = null) => {
        if (proactiveActive === next && !error) return;
        proactiveActive = next;
        for (const listener of proactiveActivitySubscribers) {
            try { listener(next, error); } catch { /* Observers cannot change request arbitration. */ }
        }
    };

    const queued = new Map();
    const states = new Map();
    // 旧代次不留请求内容，回到原档再核对哪些会话仍有待回复的消息。
    const interrupted = new Map();
    const rememberInterruption = (scopeId, conversationId) => {
        if (!interrupted.has(scopeId)) interrupted.set(scopeId, new Set());
        interrupted.get(scopeId).add(conversationId);
    };
    const modelStates = new Map();
    const superseding = new Set();
    let serial = 0;
    let active = null;
    let draining = false;
    let drainPromise = Promise.resolve();
    let wakeTimer = null;
    let wakeAt = 0;
    let resolveWake = null;
    let wakePromise = Promise.resolve();

    const setState = (key, state) => states.set(key, cloneState(state));
    const findNext = () => [...queued.values()].sort((a, b) => a.serial - b.serial)[0] || null;
    const scopeSessionIsReady = (s) => {
        try { return s?.isCurrent?.() === true && s?.isReady?.() === true && s?.signal?.aborted !== true; }
        catch { return false; }
    };
    const staleScopeError = (cause = null) => {
        const error = new QQV2RequestError('QQ scope session is no longer current', 'scope_stale');
        if (cause) error.cause = cause;
        return error;
    };
    const captureReadyScopeSession = (scopeId) => {
        let s;
        try { s = captureScopeSession(scopeId); } catch (error) { throw staleScopeError(error); }
        if (!s || typeof s.isCurrent !== 'function' || typeof s.isReady !== 'function'
            || typeof s.signal?.addEventListener !== 'function' || typeof s.signal?.removeEventListener !== 'function'
            || !scopeSessionIsReady(s)) {
            throw staleScopeError();
        }
        return s;
    };

    const abortEntry = (entry, reason) => {
        if (!entry || entry.controller.signal.aborted) return false;
        try { entry.controller.abort(reason); return true; } catch { return false; }
    };
    const releaseScopeSession = (entry) => {
        entry?.releaseScopeSession?.();
        if (entry) entry.releaseScopeSession = null;
    };
    const dropQueuedMatching = (predicate, reason) => {
        let cancelled = false;
        for (const [key, entry] of queued) {
            if (!predicate(entry)) continue;
            queued.delete(key);
            abortEntry(entry, reason);
            releaseScopeSession(entry);
            cancelled = true;
        }
        return cancelled;
    };

    const clearWakeTimer = () => {
        if (wakeTimer !== null) clearTimeout(wakeTimer);
        wakeTimer = null;
        wakeAt = 0;
        if (resolveWake) { const resolve = resolveWake; resolveWake = null; resolve(); }
    };

    const scheduleDrain = () => {
        if (draining || wakeTimer !== null) return;
        draining = true;
        drainPromise = Promise.resolve().then(drain);
    };

    const scheduleWake = (nextWakeAt) => {
        const normalized = Math.max(Date.now(), Number(nextWakeAt) || Date.now());
        if (wakeTimer !== null && wakeAt === normalized) return;
        clearWakeTimer();
        wakeAt = normalized;
        wakePromise = new Promise((resolve) => {
            resolveWake = resolve;
            wakeTimer = setTimeout(() => {
                const finish = resolveWake;
                resolveWake = null;
                wakeTimer = null;
                wakeAt = 0;
                finish?.();
                scheduleDrain();
            }, Math.max(0, normalized - Date.now()));
        });
    };

    const refreshWakeForNextEntry = () => {
        if (active) return;
        const next = findNext();
        if (!next) { clearWakeTimer(); return; }
        if (next.kind !== 'proactive' && Number(next.readyAt) > Date.now()) { scheduleWake(next.readyAt); return; }
        clearWakeTimer();
        scheduleDrain();
    };

    const bindScopeSession = (entry, scopeSession) => {
        releaseScopeSession(entry);
        entry.scopeSession = scopeSession;
        const onAbort = () => {
            const aborted = abortEntry(entry, scopeSession.signal.reason || 'scope-session-aborted');
            if (entry.kind === 'manual' && aborted) {
                if (['queued', 'running'].includes(states.get(entry.key)?.phase)
                    && entry.diagnostic?.stage !== 'completed') rememberInterruption(entry.scopeId, entry.conversationId);
                states.delete(entry.key);
            }
            if (queued.get(entry.key) === entry) {
                queued.delete(entry.key);
                releaseScopeSession(entry);
                refreshWakeForNextEntry();
            }
        };
        if (scopeSession.signal.aborted) { onAbort(); return; }
        scopeSession.signal.addEventListener('abort', onAbort, { once: true });
        entry.releaseScopeSession = () => scopeSession.signal.removeEventListener('abort', onAbort);
    };

    const isCurrentEntry = (entry) => active === entry && !entry.controller.signal.aborted && !superseding.has(entry.key) && scopeSessionIsReady(entry.scopeSession);
    const safeNotify = async (fn, input) => { try { await fn(input); } catch { /* Observers cannot alter request state. */ } };

    const getPendingReplyState = async (scopeId, conversationId, { forRetry = false } = {}) => {
        if (typeof repository.getPendingReplyState === 'function') return repository.getPendingReplyState(scopeId, conversationId);
        const conversation = await repository.getConversation(scopeId, conversationId);
        if (!conversation || (forRetry && !canReply(conversation))) return conversation;
        const messages = await repository.listMessages(scopeId, conversationId);
        return {
            kind: conversation.kind, status: conversation.status,
            pendingUserMessageCount: messages.filter((m) => isPendingUserMessage(m, conversation)).length,
        };
    };

    const executeManual = async (entry) => {
        const key = entry.key;
        const [scope, conversation] = await Promise.all([
            repository.getScope(entry.scopeId, { contextOnly: true }),
            repository.getConversation(entry.scopeId, entry.conversationId),
        ]);
        if (!scope || !conversation) {
            setState(key, { phase: 'idle', pendingUserMessageCount: 0, error: '' });
            return;
        }
        Object.assign(entry.diagnostic, {
            source: conversation.kind === 'group' ? 'QQ · 群聊回复' : 'QQ · 私聊回复',
            conversation: conversation.title || conversation.name || entry.conversationId,
        });
        try {
            const contact = conversation.kind === 'group'
                ? await repository.getGroup?.(entry.scopeId, conversation.groupId)
                : await repository.getPerson?.(entry.scopeId, conversation.personId);
            entry.diagnostic.conversation = contact?.name || contact?.formalName || entry.diagnostic.conversation;
        } catch { /* Missing label must not block generation. */ }

        const messages = await repository.listMessages(entry.scopeId, entry.conversationId);
        const pending = messages.filter((m) => isPendingUserMessage(m, conversation));
        if (pending.length === 0) {
            setState(key, { phase: 'idle', pendingUserMessageCount: 0, error: '' });
            return;
        }

        setState(key, { phase: 'running', pendingUserMessageCount: pending.length, error: '' });
        const runtimeSettings = await runtimeSettingsResolver(entry.scopeId, scope, { scopeSession: entry.scopeSession }) || scope.settings || {};
        const apiPresetId = asText(runtimeSettings.activeApiPresetId, 256);
        const promptPresetId = asText(
            conversation.assistantCharacterId ? runtimeSettings.assistantReplyPresetId
                : (conversation.kind === 'group' ? runtimeSettings.groupReplyPresetId : runtimeSettings.privateReplyPresetId),
            256,
        );
        if (!apiPresetId || !promptPresetId) throw new QQV2RequestError('QQ API or AI prompt preset is not selected', 'preset_missing');
        const [apiPreset, promptPreset, conversations, stickers] = await Promise.all([
            apiPresetResolver(apiPresetId), promptPresetResolver(promptPresetId),
            repository.listConversations(entry.scopeId), listStickers(),
        ]);
        if (!apiPreset || !promptPreset) throw new QQV2RequestError('Selected QQ API or AI prompt preset no longer exists', 'preset_missing');

        Object.assign(entry.diagnostic, { apiKey: apiPreset.apiKey, model: apiPreset.model });
        const requestBuild = normalizeManualRequestBuild(await buildManualRequest({
            scopeId: entry.scopeId, scopeSession: entry.scopeSession, scope, runtimeSettings,
            conversation, history: messages, currentMessage: pending.at(-1), preset: promptPreset, stickers,
        }));
        const stickerCatalog = requestBuild.stickerReferences === null || requestBuild.stickerDescriptions === null
            ? buildQQV2StickerCatalog(stickers)
            : null;
        const stickerReferences = requestBuild.stickerReferences ?? stickerCatalog?.references;
        if (!isCurrentEntry(entry)) return;
        entry.diagnostic.stage = 'request';
        const response = await backend.generate({ preset: apiPreset, messages: requestBuild.messages, signal: entry.controller.signal });
        Object.assign(entry.diagnostic, { response: response?.content ?? response, model: response?.model || apiPreset.model, finishReason: response?.finishReason, stage: 'protocol' });
        if (!isCurrentEntry(entry)) return;

        const scenario = conversation.kind === 'group' ? 'group-reply' : 'private-reply';
        const references = Object.keys(requestBuild.references).length ? requestBuild.references : { [entry.conversationId]: entry.conversationId };
        const visibleMessageRefs = asReferenceSet(requestBuild.visibleMessageRefs, () => messages.map((m) => m.messageId).filter(Boolean));
        const handledUserSequences = { [entry.conversationId]: pending.at(-1).sequence };
        const storyTime = asText(getStoryTime(), 128);
        let actionResult;
        if (commitManualActions) {
            actionResult = await commitManualActions({
                scopeId: entry.scopeId, response: response?.content ?? response, diagnostic: entry.diagnostic, scenario,
                references, personReferences: requestBuild.personReferences, protocolNames: requestBuild.protocolNames,
                messageReferences: requestBuild.messageReferences, visibleMessageRefs, stickers: new Set(Object.keys(stickerReferences)),
                stickerReferences, stickerDescriptions: requestBuild.stickerDescriptions ?? stickerCatalog?.descriptions,
                storyTime, handledUserSequences, scopeSession: entry.scopeSession, isCurrent: () => isCurrentEntry(entry),
            });
        } else {
            const actions = await parseResponse(response?.content ?? response);
            const conversationsByReference = new Map(Object.entries(references).map(([ref, cid]) => [ref, conversations.find((c) => c.conversationId === cid) || null]));
            entry.diagnostic.stage = 'validate';
            const validatedActions = await validateActions(actions, {
                scenario, conversations: conversationsByReference, stickers: new Set(Object.keys(stickerReferences)), visibleMessageRefs,
            });
            const currentRef = Object.entries(references).find(([, cid]) => cid === entry.conversationId)?.[0] || entry.conversationId;
            assertManualActionsTargetConversation(validatedActions, currentRef);
            if (!isCurrentEntry(entry)) return;
            entry.diagnostic.stage = 'save';
            actionResult = await repository.applyAIActions(
                entry.scopeId,
                mapQQV2StickerActionReferences(validatedActions, stickerReferences),
                { storyTime, handledUserSequences, scopeSession: entry.scopeSession, isCurrent: () => isCurrentEntry(entry) },
            );
        }
        if (!isCurrentEntry(entry)) return;
        entry.diagnostic.stage = 'completed';
        await safeNotify(afterManualMutation, {
            kind: 'ai-actions', scopeId: entry.scopeId, conversationId: entry.conversationId,
            scopeSession: entry.scopeSession, storyTime, actionResult,
        });
        if (!isCurrentEntry(entry)) return;
        setState(key, { phase: 'idle', pendingUserMessageCount: 0, error: '' });
    };

    const runEntry = async (entry) => {
        active = entry;
        const onProactiveAbort = () => publishProactiveActivity(false);
        entry.diagnostic = failureLog?.begin({
            scopeId: entry.scopeId,
            source: entry.kind === 'proactive' ? 'QQ · 主动消息' : 'QQ · 回复',
            conversation: entry.conversationId || '',
        }) || {};
        try {
            if (!isCurrentEntry(entry)) {
                if (entry.kind !== 'proactive') states.delete(entry.key);
                return;
            }
            if (entry.kind === 'proactive') {
                entry.controller.signal.addEventListener('abort', onProactiveAbort, { once: true });
                publishProactiveActivity(true);
                await entry.execute({
                    diagnostic: entry.diagnostic, scopeId: entry.scopeId, scopeSession: entry.scopeSession,
                    signal: entry.controller.signal, isCurrent: () => isCurrentEntry(entry),
                });
            } else {
                await executeManual(entry);
            }
        } catch (error) {
            if (isCurrentEntry(entry)) {
                try { failureLog?.record(entry.diagnostic, error); } catch { /* Best-effort diagnostics. */ }
            }
            if (entry.kind === 'proactive' && !entry.controller.signal.aborted) {
                if (isCurrentEntry(entry)) publishProactiveActivity(false, error);
                try { await onProactiveError(error, Object.freeze({ scopeId: entry.scopeId, requestId: entry.requestId, stage: 'execute' })); } catch { /* isolate */ }
            } else if (entry.kind !== 'proactive' && !entry.controller.signal.aborted) {
                const pending = await getPendingReplyState(entry.scopeId, entry.conversationId).catch(() => null);
                if (!isCurrentEntry(entry)) return;
                setState(entry.key, {
                    phase: 'failed',
                    pendingUserMessageCount: pending?.pendingUserMessageCount ?? 0,
                    error: asText(error?.message || 'QQ request failed', 1000),
                });
                await safeNotify(afterManualError, {
                    kind: 'request-failed', scopeId: entry.scopeId, conversationId: entry.conversationId,
                    scopeSession: entry.scopeSession, error, state: cloneState(states.get(entry.key)),
                });
            }
        } finally {
            if (entry.kind === 'proactive') {
                entry.controller.signal.removeEventListener('abort', onProactiveAbort);
                publishProactiveActivity(false);
            }
            delete entry.diagnostic;
            releaseScopeSession(entry);
            if (active === entry) active = null;
        }
    };

    async function drain() {
        try {
            while (!active) {
                const entry = findNext();
                if (!entry) break;
                if (entry.kind !== 'proactive' && Number(entry.readyAt) > Date.now()) {
                    scheduleWake(entry.readyAt);
                    break;
                }
                queued.delete(entry.key);
                await runEntry(entry);
            }
        } finally {
            draining = false;
            if (!active && queued.size > 0) scheduleDrain();
        }
    }

    const enqueue = (scopeId, conversationId, scopeSession, opts = {}) => {
        if (!scopeSessionIsReady(scopeSession)) throw staleScopeError();
        const key = requestKey(scopeId, conversationId);
        const coalesceDelay = Number.isInteger(opts.coalesceDelayMs) && opts.coalesceDelayMs >= 0 ? opts.coalesceDelayMs : MANUAL_COALESCING_DELAY_MS;
        const readyAt = Date.now() + (opts.coalesce === false ? 0 : coalesceDelay);
        let entry = queued.get(key);
        if (!entry) {
            entry = {
                key, kind: 'manual', scopeId, conversationId,
                serial: Number.isInteger(opts.serial) ? opts.serial : serial += 1,
                controller: new AbortController(), readyAt,
            };
            queued.set(key, entry);
        } else {
            if (entry.controller.signal.aborted) entry.controller = new AbortController();
            entry.readyAt = readyAt;
        }
        bindScopeSession(entry, scopeSession);
        setState(key, { phase: 'queued', pendingUserMessageCount: Math.max(1, states.get(key)?.pendingUserMessageCount || 0), error: '' });
        refreshWakeForNextEntry();
        return entry;
    };

    const hasQueuedKind = (kind) => [...queued.values()].some((e) => e.kind === kind);
    const hasManualWork = () => (active && active.kind !== 'proactive') || [...queued.values()].some((e) => e.kind !== 'proactive');

    const enqueueProactive = (input = {}) => {
        const scopeId = asText(input.scopeId, 512);
        if (!scopeId) throw new QQV2RequestError('QQ scope is required', 'invalid_request');
        if (typeof input.execute !== 'function') throw new TypeError('QQ proactive request needs execute');
        const scopeSession = captureReadyScopeSession(scopeId);
        if (hasManualWork()) return Object.freeze({ queued: false, skipped: 'manual-pending' });
        if (active?.kind === 'proactive' || hasQueuedKind('proactive')) return Object.freeze({ queued: false, skipped: 'proactive-pending' });
        const requestId = `proactive-${serial += 1}`;
        const entry = { key: requestId, kind: 'proactive', requestId, scopeId, serial, controller: new AbortController(), execute: input.execute };
        queued.set(requestId, entry);
        bindScopeSession(entry, scopeSession);
        scheduleDrain();
        return Object.freeze({ queued: true, requestId });
    };

    const preemptProactiveForManual = () => {
        dropQueuedMatching((e) => e.kind === 'proactive', 'manual-preempted-proactive');
        if (active?.kind === 'proactive') abortEntry(active, 'manual-preempted-proactive');
    };

    const cancelProactive = (input = {}) => {
        const scopeId = asText(input.scopeId, 512);
        let cancelled = dropQueuedMatching((e) => e.kind === 'proactive' && (!scopeId || e.scopeId === scopeId), 'proactive-cancelled');
        if (active?.kind === 'proactive' && (!scopeId || active.scopeId === scopeId)) {
            abortEntry(active, 'proactive-cancelled');
            cancelled = true;
        }
        refreshWakeForNextEntry();
        return cancelled;
    };

    const summarizeQueueEntry = (e) => Object.freeze({
        kind: e.kind === 'proactive' ? 'proactive' : 'manual',
        scopeId: e.scopeId,
        conversationId: e.kind === 'proactive' ? '' : e.conversationId,
        requestId: e.kind === 'proactive' ? e.requestId : '',
    });

    const cancelEntry = (key, reason) => {
        const dropped = dropQueuedMatching((e) => e.key === key, reason);
        if (active?.key !== key) {
            refreshWakeForNextEntry();
            return dropped;
        }
        return abortEntry(active, reason) || dropped;
    };

    const refreshAfterCancel = async ({ scopeId, conversationId, key }, reason) => {
        cancelEntry(key, reason);
        // 用不可变状态的引用识别本次刷新。切聊、删除或重新排队会清除或替换它。
        const snapshot = cloneState(states.get(key));
        states.set(key, snapshot);
        const pending = await getPendingReplyState(scopeId, conversationId);
        if (states.get(key) !== snapshot) return cloneState(states.get(key));
        if (!pending) { states.delete(key); return cloneState(null); }
        const { pendingUserMessageCount } = pending;
        const stopped = reason === 'manual-cancelled' && pendingUserMessageCount > 0;
        setState(key, { phase: stopped ? 'failed' : 'idle', pendingUserMessageCount, error: stopped ? 'AI 生成已终止' : '' });
        return cloneState(states.get(key));
    };
    const reconcileConversation = async (input = {}) => refreshAfterCancel(requireScopeConversation(input), 'conversation-reconciled');

    return Object.freeze({
        async sendManual(input = {}) {
            const { scopeId, conversationId, key } = requireScopeConversation(input);
            const scopeSession = captureReadyScopeSession(scopeId);
            const conversation = await repository.getConversation(scopeId, conversationId);
            if (!canReply(conversation)) {
                throw new QQV2RequestError('QQ conversation is unavailable', 'conversation_unavailable');
            }
            const scope = await repository.getScope(scopeId, { settingsOnly: true });
            const settings = await runtimeSettingsResolver(scopeId, scope, { scopeSession });
            const runningEntry = active?.key === key && !active.controller.signal.aborted ? active : null;
            const silent = input.silent === true;
            const shouldRequest = !silent && (settings.sendButtonEnabled !== true || queued.has(key) || Boolean(runningEntry));
            if (!silent) preemptProactiveForManual();
            if (!silent && runningEntry) superseding.add(key);
            let created;
            try {
                if (!scopeSessionIsReady(scopeSession)) throw staleScopeError();
                [created] = await repository.appendMessages(scopeId, conversationId, [{ ...asObject(input.message), senderId: SELF_ID, senderType: 'self' }], { scopeSession });
            } catch (error) {
                if (runningEntry) superseding.delete(key);
                throw error;
            }
            await safeNotify(afterManualMutation, {
                kind: 'user-message', scopeId, conversationId, scopeSession, storyTime: asText(getStoryTime(), 128), message: created,
            });
            if (!scopeSessionIsReady(scopeSession)) {
                if (shouldRequest) rememberInterruption(scopeId, conversationId);
                superseding.delete(key);
                return Object.freeze({ message: created });
            }
            if (!shouldRequest) return Object.freeze({ message: created });
            const coalesceDelayMs = Number.isInteger(input.coalesceDelayMs) ? input.coalesceDelayMs : undefined;
            if (runningEntry && active === runningEntry) {
                enqueue(scopeId, conversationId, scopeSession, { serial: runningEntry.serial, coalesceDelayMs });
                abortEntry(runningEntry, 'new-manual-message');
            } else {
                enqueue(scopeId, conversationId, scopeSession, { coalesceDelayMs });
            }
            superseding.delete(key);
            return Object.freeze({ message: created });
        },
        async retry(input = {}) {
            const { scopeId, conversationId, key } = requireScopeConversation(input);
            const scopeSession = captureReadyScopeSession(scopeId);
            const pending = await getPendingReplyState(scopeId, conversationId, { forRetry: true });
            if (!scopeSessionIsReady(scopeSession)) throw staleScopeError();
            if (!pending) throw new QQV2RequestError('QQ conversation no longer exists', 'conversation_missing');
            if (!canReply(pending)) {
                throw new QQV2RequestError('QQ conversation is unavailable', 'conversation_unavailable');
            }
            const { pendingUserMessageCount } = pending;
            if (pendingUserMessageCount === 0) {
                setState(key, { phase: 'idle', pendingUserMessageCount: 0, error: '' });
                return Object.freeze({ queued: false, pendingUserMessageCount: 0 });
            }
            enqueue(scopeId, conversationId, scopeSession, { coalesce: false });
            return Object.freeze({ queued: true, pendingUserMessageCount });
        },
        getConversationState: (scopeId, conversationId) => cloneState(states.get(requestKey(scopeId, conversationId))),
        enqueueProactive,
        cancelProactive,
        subscribeProactiveActivity(listener) {
            if (typeof listener !== 'function') return () => {};
            proactiveActivitySubscribers.add(listener);
            try { listener(proactiveActive); } catch { /* Best-effort UI observer. */ }
            return () => proactiveActivitySubscribers.delete(listener);
        },
        getQueueState: () => Object.freeze({
            active: active ? summarizeQueueEntry(active) : null,
            queued: Object.freeze([...queued.values()].sort((a, b) => a.serial - b.serial).map(summarizeQueueEntry)),
        }),
        cancelScope(input = {}) {
            const scopeId = asText(typeof input === 'string' ? input : input.scopeId, 512);
            if (!scopeId) return false;
            const reason = asText(typeof input === 'object' ? input.reason : '', 128) || 'scope-cancelled';
            let cancelled = dropQueuedMatching((e) => e.scopeId === scopeId, reason);
            const prefix = `${scopeId}\u0000`;
            for (const [key, state] of states) {
                if (!key.startsWith(prefix)) continue;
                if (reason === 'scope-changed' && state.phase === 'interrupted') {
                    rememberInterruption(scopeId, key.slice(prefix.length));
                }
                states.delete(key);
            }
            if (reason === 'destroyed' || reason === 'scope-cancelled') interrupted.delete(scopeId);
            for (const k of superseding) if (k.startsWith(prefix)) superseding.delete(k);
            if (active?.scopeId === scopeId) cancelled = abortEntry(active, reason) || cancelled;
            refreshWakeForNextEntry();
            return cancelled;
        },
        reconcileConversation,
        async restoreInterrupted(scopeSession) {
            const { scopeId } = scopeSession;
            const ids = interrupted.get(scopeId);
            if (!ids) return;
            for (const conversationId of [...ids]) {
                if (!scopeSessionIsReady(scopeSession)) return;
                const key = requestKey(scopeId, conversationId);
                const pending = await getPendingReplyState(scopeId, conversationId, { forRetry: true }).catch(() => null);
                if (!scopeSessionIsReady(scopeSession)) return;
                ids.delete(conversationId);
                if (!states.has(key) && canReply(pending) && pending.pendingUserMessageCount > 0) {
                    setState(key, { phase: 'interrupted', pendingUserMessageCount: pending.pendingUserMessageCount });
                }
            }
            if (!ids.size) interrupted.delete(scopeId);
        },
        async cancelManual(input = {}) {
            const target = requireScopeConversation(input);
            const { key } = target;
            if (!queued.has(key) && !(active?.kind === 'manual' && active.key === key)) {
                return Object.freeze({ cancelled: false, ...cloneState(states.get(key)) });
            }
            const state = await refreshAfterCancel(target, 'manual-cancelled');
            return Object.freeze({ cancelled: true, ...state });
        },
        cancelConversation: reconcileConversation,
        handleConversationDeleted(input = {}) {
            const scopeId = asText(input.scopeId, 512);
            const conversationId = asText(input.conversationId, 256);
            if (!scopeId || !conversationId) return false;
            const key = requestKey(scopeId, conversationId);
            const cancelled = cancelEntry(key, 'conversation-deleted');
            states.delete(key);
            return cancelled;
        },
        async loadModels(input = {}) {
            const apiPresetId = asText(input.apiPresetId, 256);
            const draft = cloneModelLoadDraft(input.draft, input.draft !== undefined);
            let manualModel = draft.model;
            let connection = null;
            try {
                if (typeof backend.loadModels !== 'function') throw new QQV2RequestError('QQ backend does not support model loading', 'model_list_unavailable');
                const preset = apiPresetId ? await apiPresetResolver(apiPresetId) : null;
                if (apiPresetId && !preset) throw new QQV2RequestError('Selected QQ API preset no longer exists', 'preset_missing');
                if (!manualModel) manualModel = asText(preset?.model, 240);
                connection = resolveModelLoadConnection(apiPresetId, preset, draft);
                const models = [...new Set((await backend.loadModels({ preset: connection, signal: input.signal })).map((m) => asText(m, 240)).filter(Boolean))];
                if (apiPresetId) modelStates.set(apiPresetId, cloneModelState({ phase: 'ready', models, manualModel, error: '' }));
                return Object.freeze({ ok: true, apiPresetId, models: [...models], manualModel, error: '' });
            } catch (error) {
                if (!manualModel && apiPresetId) {
                    try { manualModel = asText((await apiPresetResolver(apiPresetId))?.model, 240); } catch { /* ignore */ }
                }
                const message = asText(redactText(error?.message || 'QQ model list request failed', [connection?.apiKey, draft.apiKey]), 1000);
                if (apiPresetId) modelStates.set(apiPresetId, cloneModelState({ phase: 'failed', models: [], manualModel, error: message }));
                return Object.freeze({ ok: false, apiPresetId, models: [], manualModel, error: message });
            }
        },
        getModelState: (apiPresetId) => cloneModelState(modelStates.get(asText(apiPresetId, 256))),
        async waitForIdle() {
            while (draining || wakeTimer !== null) {
                await (draining ? drainPromise : wakePromise);
            }
        },
    });
}
