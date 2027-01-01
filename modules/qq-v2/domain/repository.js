import { asText, isRecord as isObj } from '../../utils/value-coercion.js';
import { assignPersonAppearance, fillScopeAppearance, needsScopeAppearance } from './appearance.js';
import { t } from '../../i18n/index.js';
import { assistantCharacterLibrary, assistantCharacterView } from './assistant-characters.js';
import { normalizeAvatarFrameTransform } from '../resources/avatar-frame-transform.js';
import { normalizeMessagingPlatform, QQ_PLATFORM_ID } from '../platforms.js';
import { isPendingUserMessage } from './message-semantics.js';
import {
    QQV2DomainError, SELF_ID, SCOPE_SETTINGS_VERSION, GROUP_ROLES, WORLDBOOK_LIGHTS,
    WORLDBOOK_TIME_UNITS, SHARED_WORLDBOOK_ENABLED_KEY, SHARED_IMAGE_LIBRARY_KEY, posTrunc,
    uniqueIds, requireText, copy, createId, exactContactFormalName, collectProfileAssetIds,
    normalizeQQProfile, voiceProfiles, normalizeMessageVoice, normalizeVoiceAsset,
    normalizeHostMetadata, isWorldbookEnabled, getEffectiveWorldbookSettings, copyScope,
    createDefaultInjection, normalizeKeywords, normalizeTimeWindow, normalizeWorldbookSettings,
    normalizeProactiveProgress, normalizeConversationForRead, normalizePersonForRead,
    normalizeMessageForRead, scopeView, normalizeScopeContext, ensureScopeQQV2State,
    readRawScope, getScope, getPerson, getConversation, getConversationMessage, getGroup,
} from './repository-normalization.js';
import {
    messageWithQuote, messageWithQuoteForRead, messagesById, getConversationMessagesRaw,
    getConversationMessagesSorted, getConversationMessagesForPage, lowerBoundBySequence,
    conversationHistories, latestConversationMessage, orderedConversations, conversationSummary,
} from './repository-queries.js';
import {
    findImageLibraryAsset, imageLibraryKind, imageLibraryAssets, chooseImageLibraryAssetId,
    requireProfileAsset, requireMessageTextColor, applyProfilePatch, createPrivatePerson,
    createPrivateConversation, findOrCreatePrivateConversation, addPrivateFriends, buildGroupAndConversation,
    normalizeImportedPrivateContact, activatePrivateContact, deleteUnactivatedPrivateContact,
    syncSenderAvatar, appendSystemMessage, appendOneMessage, updateConversationAfterMessageRemoval,
    isPrivateFriend, removeUnreferencedAssets, unreferencedGeneratedImagePaths,
    voiceAssetStillReferenced, removeVoiceAssetIfUnreferenced, removeVoiceAssetsIfUnreferenced,
    collectRemovedMessageRefs, applyGroupManagement, deleteConversationState, incrementUnread,
    updateIncomingUnread, applyActionBatch,
} from './repository-mutations.js';

export { QQV2DomainError };

/** The stable v2 domain repository. Every mutation is a single state-store transaction. */
export function createQQV2Repository(options = {}) {
    const stateStore = options.stateStore;
    const random = typeof options.random === 'function' ? options.random : Math.random;
    if (!stateStore || typeof stateStore.read !== 'function' || typeof stateStore.transact !== 'function' || typeof stateStore.readMedia !== 'function') {
        throw new TypeError(t('QQ v2 repository 需要 stateStore'));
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
            throw new QQV2DomainError(t('QQ 作用域已失效'), 'scope_inactive');
        }
    };

    const hasReadSlice = typeof stateStore.readSlice === 'function';
    // Only cache per-conversation message buckets against immutable readSlice snapshots.
    // stateStore commits replace dirty scopes with fresh object identities, so WeakMap
    // entries invalidate automatically without touching the persisted storage schema.
    const scopeMessageIndexCache = hasReadSlice ? new WeakMap() : null;

    const readSlice = (selector) => (
        hasReadSlice
            ? stateStore.readSlice(selector)
            : stateStore.read().then((state) => copy(selector(state)))
    );

    const readScope = (scopeId, selector) => readSlice((state) => selector(readRawScope(state, scopeId), state));

    const transactScoped = (scopeId, operationOptions, mutator) => stateStore.transact((state) => {
        assertScopeMutationCurrent(scopeId, operationOptions);
        return mutator(state);
    });

    const mutateScope = (scopeId, operationOptions, mutator, create = false) => transactScoped(
        scopeId, operationOptions, (state) => mutator(getScope(state, scopeId, create), state),
    );

    // 归一化只作用于仓储返回的独立副本，避免修改缓存中的原始数据。
    const finishScopeRead = ({ scope, worldbookEnabled }, { contextOnly, settingsOnly }) => {
        if (contextOnly || settingsOnly) normalizeScopeContext(scope, settingsOnly);
        else ensureScopeQQV2State(scope);
        scope.settings.worldbook.enabled = worldbookEnabled;
        return scope;
    };

    const mutateGroup = (scopeId, input) => stateStore.transact((state) => copy(applyGroupManagement(getScope(state, scopeId, false), input)));

    const saveImageLibraryAssets = async (scopeId, inputs = [], operationOptions = {}) => {
        if (!Array.isArray(inputs) || inputs.length === 0) {
            throw new QQV2DomainError('Image library assets must be a non-empty array', 'image_assets_required');
        }
        return mutateScope(scopeId, operationOptions, (_scope, state) => {
            const records = inputs.map((input) => {
                const { library, kind } = imageLibraryKind(input?.library);
                const blob = input?.blob instanceof Blob ? input.blob : null;
                if (!blob) throw new QQV2DomainError('Image library asset must provide a Blob', 'asset_blob_required');
                return { input, library, kind, blob };
            });
            if (!isObj(state.sharedResources)) state.sharedResources = {};
            if (!isObj(state.sharedResources[SHARED_IMAGE_LIBRARY_KEY])) state.sharedResources[SHARED_IMAGE_LIBRARY_KEY] = {};
            const table = state.sharedResources[SHARED_IMAGE_LIBRARY_KEY];
            const latestCreatedAt = Object.values(table).reduce((max, a) => Math.max(max, Number(a?.createdAt || 0)), 0);
            const newestCreatedAt = Math.max(Date.now(), latestCreatedAt + records.length);
            const assets = records.map(({ input, library, kind, blob }, index) => ({
                assetId: createId('asset'),
                scopeId: '',
                conversationId: '',
                kind,
                library,
                blob,
                mimeType: asText(input.mimeType || blob.type, 128),
                ...(library === 'avatar-frame' && input.avatarFrameTransform ? { avatarFrameTransform: normalizeAvatarFrameTransform(input.avatarFrameTransform) } : {}),
                createdAt: newestCreatedAt - index,
            }));
            assets.forEach((asset) => { table[asset.assetId] = asset; });
            return assets.map(copy);
        });
    };

    const findMessagePage = async (scopeId, conversationId, { beforeSequence, fromSequence, limit = 50 } = {}) => {
        if (fromSequence !== undefined && (!Number.isSafeInteger(fromSequence) || fromSequence < 0 || beforeSequence !== undefined)) {
            throw new QQV2DomainError(t('消息窗口起点无效'), 'message_window_invalid');
        }
        return readScope(scopeId, (scope) => {
            if (!scope.conversations?.[conversationId]) return null;
            const before = Number.isInteger(Number(beforeSequence)) ? Number(beforeSequence) : Number.POSITIVE_INFINITY;
            const size = Math.max(1, Math.min(200, Number(limit) || 50));
            const eligible = getConversationMessagesForPage(scope, conversationId, scopeMessageIndexCache);
            const eligibleCount = before === Number.POSITIVE_INFINITY
                ? eligible.length
                : lowerBoundBySequence(eligible, before, eligible.length);
            let selected;
            if (fromSequence === undefined) {
                selected = eligible.slice(Math.max(0, eligibleCount - Math.trunc(size)), eligibleCount);
            } else {
                const startIdx = lowerBoundBySequence(eligible, fromSequence, eligibleCount);
                selected = startIdx < eligibleCount
                    ? eligible.slice(startIdx, eligibleCount)
                    : eligible.slice(Math.max(0, eligibleCount - 50), eligibleCount);
            }
            const items = selected.map((m) => messageWithQuoteForRead(scope, m));
            return { items, hasMore: eligibleCount > items.length, nextBeforeSequence: items[0]?.sequence ?? null };
        });
    };

    return Object.freeze({
        listAssistantConversationTargets: (characterId) => readSlice((state) => Object.values(state.scopes || {}).flatMap((scope) => (
            Object.values(scope?.conversations || {})
                .filter((item) => item.assistantCharacterId === characterId)
                .map((item) => ({ scopeId: scope.scopeId, conversationId: item.conversationId }))
        ))),
        deleteAssistantCharacter: (scopeId, characterId, operationOptions = {}) => transactScoped(scopeId, operationOptions, (state) => {
            const library = assistantCharacterLibrary(state);
            const character = Object.hasOwn(library, characterId) ? library[characterId] : null;
            if (!character || character.isBuiltIn) throw new QQV2DomainError(t('不能删除该助手人物'), 'assistant_not_deletable');
            const results = [];
            for (const scope of Object.values(state.scopes)) {
                for (const conv of Object.values(scope.conversations || {})) {
                    if (conv.assistantCharacterId === characterId) results.push(deleteConversationState(state, scope.scopeId, conv.conversationId));
                }
            }
            delete library[characterId];
            return { deleted: true, releasedGeneratedImagePaths: results.flatMap((r) => r.releasedGeneratedImagePaths) };
        }),
        listAssistantCharacters: () => readSlice((state) => {
            const raw = state.sharedResources?.assistantCharacters;
            const snapshot = { sharedResources: { assistantCharacters: raw && typeof raw === 'object' ? copy(raw) : {} } };
            return Object.values(assistantCharacterLibrary(snapshot)).map(assistantCharacterView);
        }),
        saveAssistantCharacter: (scopeId, characterId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const library = assistantCharacterLibrary(state);
            const character = Object.hasOwn(library, characterId) ? library[characterId] : null;
            if (!character) throw new QQV2DomainError(t('助手人物不存在'), 'assistant_not_found');
            if (Object.hasOwn(patch, 'formalName')) character.formalName = requireText(patch.formalName, '姓名', 120);
            if (Object.hasOwn(patch, 'persona')) character.persona = String(patch.persona ?? '');
            if (Object.hasOwn(patch, 'avatarAssetId')) {
                const id = asText(patch.avatarAssetId, 256);
                if (id && !findImageLibraryAsset(state, id)) throw new QQV2DomainError(t('请选择图片资料中的头像'), 'asset_not_found');
                character.avatarAssetId = requireProfileAsset(state, scope, id, 'avatar');
                character.avatarUrl = '';
            }
            if (Object.hasOwn(patch, 'avatarFrameAssetId')) character.avatarFrameAssetId = requireProfileAsset(state, scope, patch.avatarFrameAssetId, 'avatar-frame');
            if (Object.hasOwn(patch, 'bubbleAssetId')) character.bubbleAssetId = requireProfileAsset(state, scope, patch.bubbleAssetId, 'bubble');
            if (Object.hasOwn(patch, 'messageTextColor')) character.messageTextColor = requireMessageTextColor(patch.messageTextColor);
            if (Object.hasOwn(patch, 'voiceId')) character.voiceId = asText(patch.voiceId, 256);
            for (const target of Object.values(state.scopes)) {
                const person = target.people?.[characterId];
                if (person?.assistantCharacterId !== characterId) continue;
                Object.assign(person, character, { normalizedName: character.formalName });
                syncSenderAvatar(target, person.personId, character.avatarAssetId);
            }
            return assistantCharacterView(character);
        }),
        openAssistant: (scopeId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const library = assistantCharacterLibrary(state);
            const requestedId = asText(input.characterId, 256);
            let character = Object.hasOwn(library, requestedId) ? library[requestedId] : null;
            if (!character && input.characterId) throw new QQV2DomainError(t('助手人物不存在'), 'assistant_not_found');
            if (!character) {
                const characterId = createId('assistant');
                character = {
                    characterId, formalName: requireText(input.name, '姓名', 120), persona: '',
                    avatarAssetId: chooseImageLibraryAssetId(state, 'avatar', random), avatarUrl: '',
                    messageTextColor: 'black', voiceId: '', isBuiltIn: false,
                };
                library[characterId] = character;
            }
            const existing = Object.values(scope.conversations).find((item) => item.assistantCharacterId === character.characterId);
            if (existing) return { created: false, conversation: copy(existing), person: copy(scope.people[existing.personId]) };
            const person = {
                ...createPrivatePerson(state, scope, character.formalName, random), ...character,
                personId: character.characterId, assistantCharacterId: character.characterId,
            };
            scope.people[person.personId] = person;
            const conversation = { ...createPrivateConversation(state, scope, person, random), assistantCharacterId: character.characterId };
            conversation.injection.enabled = false;
            scope.conversations[conversation.conversationId] = conversation;
            return { created: true, conversation: copy(conversation), person: copy(person) };
        }),
        async ensureScope(scopeId, hostMetadata = null, operationOptions = {}) {
            const { scopeSession, returnScope, contextOnly, settingsOnly } = operationOptions;
            if (!hostMetadata && (returnScope === false || contextOnly || settingsOnly) && scopeSession?.isReady?.()) {
                // 等待已排队的写入，避免为已初始化的聊天创建整份事务副本。
                const reusable = await readSlice((state) => {
                    const scope = state.scopes?.[scopeId];
                    if (scope?.settingsVersion !== SCOPE_SETTINGS_VERSION || scope.scopeId !== scopeId
                        || !scope.selfProfile || !scope.people || !scope.conversations || needsScopeAppearance(state, scope)) return null;
                    return returnScope === false ? scopeId : { scope: scopeView(scope, operationOptions), worldbookEnabled: isWorldbookEnabled(state) };
                });
                assertScopeMutationCurrent(scopeId, operationOptions);
                if (reusable) return returnScope === false ? scopeId : finishScopeRead(reusable, operationOptions);
            }
            return mutateScope(scopeId, operationOptions, (scope, state) => {
                const normalized = normalizeHostMetadata(hostMetadata, scope.scopeId);
                if (normalized) scope.hostMetadata = normalized;
                fillScopeAppearance(state, scope, random);
                if (returnScope === false) return scope.scopeId;
                return copyScope(state, scopeView(scope, operationOptions));
            }, true);
        },
        async getScope(scopeId, options = {}) {
            const slice = await readSlice((state) => {
                const raw = state.scopes?.[scopeId];
                if (!raw) return null;
                return { scope: scopeView(raw, options), worldbookEnabled: isWorldbookEnabled(state) };
            });
            return slice ? finishScopeRead(slice, options) : null;
        },
        getProactiveProgress: (scopeId) => readScope(scopeId, (scope) => normalizeProactiveProgress(scope.proactiveProgress)),
        updateProactiveProgress: (scopeId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const next = { ...scope.proactiveProgress };
            if (Object.hasOwn(patch, 'counter')) {
                const counter = Number(patch.counter);
                if (!Number.isInteger(counter) || counter < 0) throw new QQV2DomainError(t('QQ 主动消息计数必须是非负整数'), 'proactive_counter_invalid');
                next.counter = counter;
            }
            if (Object.hasOwn(patch, 'lastStoryMessageKey')) next.lastStoryMessageKey = asText(patch.lastStoryMessageKey, 512);
            if (Object.hasOwn(patch, 'targetTurns')) {
                if (patch.targetTurns === null || patch.targetTurns === 0 || patch.targetTurns === '') delete next.targetTurns;
                else if (Number.isInteger(Number(patch.targetTurns)) && Number(patch.targetTurns) > 0) next.targetTurns = Number(patch.targetTurns);
            }
            scope.proactiveProgress = next;
            return copy(next);
        }),
        listHostMetadata: () => readSlice((state) => Object.values(state.scopes || {})
            .map((s) => normalizeHostMetadata(s?.hostMetadata, s?.scopeId)).filter(Boolean)),
        deleteScope(scopeId) {
            const normalizedScopeId = requireText(scopeId, 'QQ scope ID', 512);
            return stateStore.transact((state) => {
                const scope = state.scopes?.[normalizedScopeId];
                if (!scope) return { deleted: false, releasedGeneratedImagePaths: [] };
                const paths = uniqueIds(Object.values(scope.messages || {}).map((m) => m.generatedImagePath), 2048);
                delete state.scopes[normalizedScopeId];
                return { deleted: true, releasedGeneratedImagePaths: unreferencedGeneratedImagePaths(state, paths) };
            });
        },
        markScopeHostDeletionPending: (scopeId, pending = true) => stateStore.transact((state) => {
            const scope = getScope(state, scopeId, false);
            scope.pendingHostDeletion = pending === true;
            return scope.pendingHostDeletion;
        }),
        listPendingHostDeletionScopeIds: () => readSlice((state) => Object.values(state.scopes || {})
            .filter((s) => s?.pendingHostDeletion === true).map((s) => s.scopeId)),
        getWorldbookSettings: (scopeId) => readScope(scopeId, (scope, state) => ({
            ...normalizeWorldbookSettings(scope.settings?.worldbook),
            enabled: isWorldbookEnabled(state),
        })),
        initializeWorldbookDefault: (scopeId, bookName, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            if (!scope.worldbookDefaultResolved) {
                if (!scope.settings.worldbook.bookName) scope.settings.worldbook.bookName = asText(bookName, 256);
                scope.worldbookDefaultResolved = true;
            }
            return copy(getEffectiveWorldbookSettings(state, scope));
        }, true),
        updateWorldbookSettings: (scopeId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const current = scope.settings.worldbook;
            const next = { ...current };
            if (!isObj(state.sharedResources)) state.sharedResources = {};
            if (Object.hasOwn(patch, 'enabled')) state.sharedResources[SHARED_WORLDBOOK_ENABLED_KEY] = patch.enabled === true;
            if (Object.hasOwn(patch, 'bookName')) {
                next.bookName = asText(patch.bookName, 256);
                scope.worldbookDefaultResolved = true;
            }
            if (Object.hasOwn(patch, 'channelName')) next.channelName = asText(patch.channelName, 64) || 'QQ';
            if (Object.hasOwn(patch, 'timeWindow')) {
                const w = patch.timeWindow;
                if (w?.mode !== 'all' && (!WORLDBOOK_TIME_UNITS.has(w?.unit) || !Number.isInteger(Number(w?.value)) || Number(w.value) <= 0)) {
                    throw new QQV2DomainError(t('世界书时间窗口无效'), 'worldbook_window_invalid');
                }
                next.timeWindow = normalizeTimeWindow(w, current.timeWindow);
            }
            if (Object.hasOwn(patch, 'injectionCount')) {
                const n = Number(patch.injectionCount);
                if (!Number.isInteger(n) || n < 0) throw new QQV2DomainError(t('世界书注入条数无效'), 'worldbook_injection_count_invalid');
                next.injectionCount = n;
            }
            if (Object.hasOwn(patch, 'light')) {
                if (!WORLDBOOK_LIGHTS.has(patch.light)) throw new QQV2DomainError(t('世界书灯色无效'), 'worldbook_light_invalid');
                next.light = patch.light;
            }
            if (Object.hasOwn(patch, 'depth')) {
                const n = Number(patch.depth);
                if (!Number.isInteger(n) || n < 0) throw new QQV2DomainError(t('世界书深度无效'), 'worldbook_depth_invalid');
                next.depth = n;
            }
            if (Object.hasOwn(patch, 'keywords')) next.keywords = normalizeKeywords(patch.keywords);
            scope.settings.worldbook = next;
            return copy(getEffectiveWorldbookSettings(state, scope));
        }, true),
        listConversations: (scopeId, { includeTitles = false } = {}) => readScope(scopeId, (scope) => (
            orderedConversations(scope).map((item) => {
                const conv = normalizeConversationForRead(scope, item);
                if (includeTitles) {
                    const name = item.kind === 'group' ? scope.groups?.[item.groupId]?.name : scope.people?.[item.personId]?.formalName;
                    conv.title = asText(name, 120);
                }
                return conv;
            })
        )),
        listConversationSummaries: (scopeId, filters) => readScope(scopeId, (scope) => (
            orderedConversations(scope, filters).map((c) => conversationSummary(scope, c))
        )),
        listConversationUnread: (scopeId) => readScope(scopeId, (scope) => (
            Object.values(scope.conversations || {}).map(({ conversationId, platform, unreadCount }) => ({
                conversationId, platform: normalizeMessagingPlatform(platform), unreadCount: Number(unreadCount) || 0,
            }))
        )),
        getConversationSummary: (scopeId, conversationId) => readScope(scopeId, (scope) => {
            const c = scope.conversations?.[asText(conversationId, 256)];
            return c ? conversationSummary(scope, c) : null;
        }),
        getVoiceProfiles: (scopeId) => readScope(scopeId, voiceProfiles),
        getChatContextData: (scopeId, conversationId) => readScope(scopeId, (scope) => {
            const c = scope.conversations?.[asText(conversationId, 256)];
            return c ? { summary: conversationSummary(scope, c), ...voiceProfiles(scope) } : null;
        }),
        getConversation: (scopeId, conversationId) => readScope(scopeId, (scope) => {
            const c = scope.conversations?.[conversationId];
            return c ? normalizeConversationForRead(scope, c) : null;
        }),
        getPendingReplyState: (scopeId, conversationId) => readScope(scopeId, (scope) => {
            const conversation = scope.conversations?.[conversationId];
            if (!conversation) return null;
            let pendingUserMessageCount = 0;
            for (const message of getConversationMessagesRaw(scope, conversationId, scopeMessageIndexCache)) {
                if (isPendingUserMessage(message, conversation)) pendingUserMessageCount++;
            }
            return { kind: conversation.kind, status: conversation.status, pendingUserMessageCount };
        }),
        getConversations: (scopeId, conversationIds = []) => readScope(scopeId, (scope) => (
            Object.fromEntries(uniqueIds(conversationIds).map((conversationId) => {
                const conversation = scope.conversations?.[conversationId];
                return [conversationId, conversation ? normalizeConversationForRead(scope, conversation) : null];
            }))
        )),
        openConversation: (scopeId, conversationId, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (operationOptions.isVisible?.() === false) {
                return { conversationId: conv.conversationId, unreadCount: conv.unreadCount, skipped: true };
            }
            const result = { conversationId: conv.conversationId, unreadCount: 0 };
            if (operationOptions.includeReadActivity && Number(conv.unreadCount) > 0) {
                const last = latestConversationMessage(scope, conv, (m) => m.senderType !== 'system' && m.senderId !== '__system__');
                result.readActivity = {
                    fromNpc: !!last && last.senderType !== 'self' && last.senderId !== SELF_ID,
                    mentionedSelf: conv.kind === 'group' && (last?.mentionAll === true
                        || (Array.isArray(last?.mentionIds) && last.mentionIds.includes(SELF_ID))),
                };
            }
            conv.unreadCount = 0;
            return result;
        }),
        incrementConversationUnread: (scopeId, conversationId, amount = 1, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            const inc = Number(amount);
            if (!Number.isInteger(inc) || inc <= 0) throw new QQV2DomainError(t('未读数增量必须是正整数'), 'unread_increment_invalid');
            return incrementUnread(conv, inc);
        }),
        markIncomingMessagesUnread: (scopeId, conversationIds, messageIds, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const targets = new Set(conversationIds);
            return updateIncomingUnread(scope, uniqueIds(messageIds), (id) => targets.has(id));
        }),
        updateConversationInjection: (scopeId, conversationId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('助手不能注入世界书'), 'assistant_worldbook_forbidden');
            const current = conv.injection;
            const next = { ...current };
            if (Object.hasOwn(patch, 'enabled')) next.enabled = patch.enabled === true;
            if (Object.hasOwn(patch, 'followGlobal')) {
                next.useConversationLight = patch.followGlobal === false;
                next.useConversationDepth = patch.followGlobal === false;
            }
            if (Object.hasOwn(patch, 'useConversationLight')) next.useConversationLight = patch.useConversationLight === true;
            if (Object.hasOwn(patch, 'useConversationDepth')) next.useConversationDepth = patch.useConversationDepth === true;
            next.followGlobal = !(next.useConversationLight || next.useConversationDepth);
            if (Object.hasOwn(patch, 'light')) {
                if (!WORLDBOOK_LIGHTS.has(patch.light)) throw new QQV2DomainError(t('会话世界书灯色无效'), 'worldbook_light_invalid');
                next.light = patch.light;
            }
            if (Object.hasOwn(patch, 'depth')) {
                const n = Number(patch.depth);
                if (!Number.isInteger(n) || n < 0) throw new QQV2DomainError(t('会话世界书深度无效'), 'worldbook_depth_invalid');
                next.depth = n;
            }
            if (Object.hasOwn(patch, 'keywords')) next.keywords = normalizeKeywords(patch.keywords);
            conv.injection = { ...next, projection: current.projection };
            return copy(conv.injection);
        }),
        setMessageSelectedForInjection: (scopeId, conversationId, messageId, selected, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('助手不能注入世界书'), 'assistant_worldbook_forbidden');
            const message = getConversationMessage(scope, conv, messageId, t('手选世界书消息不存在'));
            message.selectedForInjection = selected === true;
            const selectedIds = new Set(conv.injection.selectedMessageIds);
            if (message.selectedForInjection) selectedIds.add(message.messageId);
            else selectedIds.delete(message.messageId);
            conv.injection.selectedMessageIds = [...selectedIds];
            return copy({ message, injection: conv.injection });
        }),
        setMessagesSelectedForInjection: (scopeId, conversationId, messageIds, selected, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('助手不能注入世界书'), 'assistant_worldbook_forbidden');
            const messages = uniqueIds(messageIds).map((id) => getConversationMessage(scope, conv, id, 'Selected worldbook message does not exist'));
            const selectedIds = new Set(conv.injection.selectedMessageIds);
            for (const msg of messages) {
                msg.selectedForInjection = selected === true;
                if (msg.selectedForInjection) selectedIds.add(msg.messageId);
                else selectedIds.delete(msg.messageId);
            }
            conv.injection.selectedMessageIds = [...selectedIds];
            return copy({ messages, injection: conv.injection });
        }),
        clearSelectedMessagesForInjection: (scopeId, conversationId, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            for (const msg of Object.values(scope.messages)) {
                if (msg.conversationId === conv.conversationId) msg.selectedForInjection = false;
            }
            conv.injection.selectedMessageIds = [];
            return copy(conv.injection);
        }),
        clearAllSelectedMessagesForInjection: (operationOptions = {}) => transactScoped(operationOptions?.scopeSession?.scopeId, operationOptions, (state) => {
            let cleared = 0;
            for (const scope of Object.values(state.scopes || {})) {
                ensureScopeQQV2State(scope);
                for (const msg of Object.values(scope.messages || {})) {
                    if (msg.selectedForInjection === true) cleared += 1;
                    msg.selectedForInjection = false;
                }
                for (const conv of Object.values(scope.conversations || {})) conv.injection.selectedMessageIds = [];
            }
            return cleared;
        }),
        setConversationProjection: (scopeId, conversationId, patch = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            const next = { ...conv.injection.projection };
            if (Object.hasOwn(patch, 'bookName')) next.bookName = asText(patch.bookName, 256);
            if (Object.hasOwn(patch, 'entryUid')) next.entryUid = patch.entryUid ?? null;
            if (Object.hasOwn(patch, 'managedBookNames')) next.managedBookNames = uniqueIds(patch.managedBookNames);
            if (Object.hasOwn(patch, 'pending')) next.pending = patch.pending === true;
            conv.injection.projection = next;
            return copy(next);
        }),
        getWorldbookProjectionData: (scopeId, conversationId) => readScope(scopeId, (scope, state) => {
            const conv = getConversation(scope, conversationId);
            const group = conv.kind === 'group' ? getGroup(scope, conv.groupId) : null;
            const messages = getConversationMessagesSorted(scope, conv.conversationId, scopeMessageIndexCache)
                .map(normalizeMessageForRead);
            return {
                settings: { ...normalizeWorldbookSettings(scope.settings?.worldbook), enabled: isWorldbookEnabled(state) },
                conversation: normalizeConversationForRead(scope, conv),
                group,
                people: Object.values(scope.people || {}).map(normalizePersonForRead),
                messages,
            };
        }),
        getPerson: (scopeId, personId) => readScope(scopeId, (scope) => normalizePersonForRead(scope.people?.[personId] || null)),
        getCurrentProfile: (scopeId) => readScope(scopeId, (scope) => normalizeQQProfile(scope.selfProfile, 'white')),
        updateCurrentProfile: (scopeId, profile = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const current = scope.selfProfile;
            const prevAvatar = current.avatarAssetId;
            const prevAssets = collectProfileAssetIds(current);
            applyProfilePatch(state, scope, current, profile);
            if (prevAvatar !== current.avatarAssetId) syncSenderAvatar(scope, SELF_ID, current.avatarAssetId);
            removeUnreferencedAssets(scope, prevAssets);
            return copy(current);
        }),
        updatePrivateProfile: (scopeId, conversationId, profile = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId && Object.keys(profile).some((k) => k !== 'backgroundAssetId')) {
                throw new QQV2DomainError(t('请通过助手人物设置修改资料'), 'assistant_profile_managed');
            }
            if (conv.kind !== 'private') throw new QQV2DomainError(t('只有私聊会话可以修改人物资料'), 'private_conversation_required');
            const person = getPerson(scope, conv.personId);
            const prevAvatar = person.avatarAssetId;
            const prevAssets = [...collectProfileAssetIds(person), conv.backgroundAssetId];
            if (Object.hasOwn(profile, 'formalName')) {
                const formalName = exactContactFormalName(profile.formalName);
                const collision = Object.values(scope.people).find((c) => c.personId !== person.personId && !c.assistantCharacterId && c.formalName === formalName);
                if (collision) throw new QQV2DomainError(t('已存在同名联系人'), 'person_name_conflict');
                person.formalName = formalName;
                person.normalizedName = formalName;
            }
            if (Object.hasOwn(profile, 'remark')) conv.remark = asText(profile.remark, 120);
            applyProfilePatch(state, scope, person, profile);
            if (Object.hasOwn(profile, 'backgroundAssetId')) {
                conv.backgroundAssetId = requireProfileAsset(state, scope, profile.backgroundAssetId, 'background', conv.conversationId);
            }
            if (prevAvatar !== person.avatarAssetId) syncSenderAvatar(scope, person.personId, person.avatarAssetId);
            removeUnreferencedAssets(scope, prevAssets);
            return copy({ person, conversation: conv });
        }),
        updatePersonVoice: (scopeId, personId, voiceId, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const person = getPerson(scope, personId);
            person.voiceId = asText(voiceId, 256);
            delete person.voice;
            return copy({ person });
        }),
        async replaceVoiceBindings(previousVoiceId, nextVoiceId = '') {
            const [previous, next] = [asText(previousVoiceId, 256), asText(nextVoiceId, 256)];
            if (!previous || previous === next) return;
            return stateStore.transact((state) => {
                const replace = (p) => { if (!p?.voice && p?.voiceId === previous) p.voiceId = next; };
                for (const scope of Object.values(state.scopes)) {
                    replace(scope.selfProfile);
                    Object.values(scope.people || {}).forEach(replace);
                }
                Object.values(state.sharedResources?.assistantCharacters || {}).forEach(replace);
            });
        },
        updateGroupProfile: (scopeId, conversationId, profile = {}) => stateStore.transact((state) => {
            const scope = getScope(state, scopeId, false);
            const conv = getConversation(scope, conversationId);
            if (conv.kind !== 'group') throw new QQV2DomainError(t('只有群聊会话可以修改群资料'), 'group_conversation_required');
            const group = getGroup(scope, conv.groupId);
            const prevBg = conv.backgroundAssetId;
            if (Object.hasOwn(profile, 'backgroundAssetId')) {
                conv.backgroundAssetId = requireProfileAsset(state, scope, profile.backgroundAssetId, 'background', conv.conversationId);
            }
            if (prevBg !== conv.backgroundAssetId) removeUnreferencedAssets(scope, [prevBg]);
            return copy({ group, conversation: conv });
        }),
        async importPrivateContacts(scopeId, contacts = [], operationOptions = {}) {
            if (!Array.isArray(contacts)) throw new QQV2DomainError(t('导入联系人必须是数组'), 'contact_import_invalid');
            const imported = contacts.map(normalizeImportedPrivateContact);
            if (imported.length === 0) return [];
            return mutateScope(scopeId, operationOptions, (scope, state) => {
                if (!isObj(scope.assets)) scope.assets = {};
                const saveAsset = (conversationId, asset) => {
                    if (!asset) return '';
                    const record = { ...asset, assetId: createId('asset'), scopeId: scope.scopeId, conversationId };
                    scope.assets[record.assetId] = record;
                    return record.assetId;
                };
                return imported.map((contact) => {
                    const person = {
                        personId: createId('person'), scopeId: scope.scopeId, formalName: contact.formalName, normalizedName: contact.formalName,
                        avatarAssetId: '', signature: contact.signature, gender: contact.gender, birthday: contact.birthday,
                        voiceId: contact.voiceId || '', ...(contact.voice ? { voice: contact.voice } : {}),
                        messageTextColor: contact.messageTextColor, profileBackgroundAssetId: '',
                    };
                    const conversation = {
                        conversationId: createId('private'), scopeId: scope.scopeId, kind: 'private', personId: person.personId, groupId: '',
                        status: 'contact', remark: '', backgroundAssetId: '', unreadCount: 0, nextSequence: 1, lastSequence: 0, lastMessageId: '',
                        injection: createDefaultInjection(),
                    };
                    person.avatarAssetId = saveAsset(conversation.conversationId, contact.avatar);
                    person.profileBackgroundAssetId = saveAsset(conversation.conversationId, contact.profileBackground);
                    conversation.backgroundAssetId = saveAsset(conversation.conversationId, contact.chatBackground);
                    if (Object.hasOwn(contact, 'avatarFrame') || Object.hasOwn(contact, 'bubble')) {
                        person.avatarFrameAssetId = saveAsset(conversation.conversationId, contact.avatarFrame);
                        person.bubbleAssetId = saveAsset(conversation.conversationId, contact.bubble);
                    } else {
                        assignPersonAppearance(state, person, random);
                    }
                    scope.people[person.personId] = person;
                    scope.conversations[conversation.conversationId] = conversation;
                    return copy({ person, conversation });
                });
            });
        },
        addPrivateFriends: (scopeId, input, operationOptions = {}) => mutateScope(scopeId, operationOptions,
            (scope, state) => addPrivateFriends(state, scope, input, random), true),
        createPrivateConversation: (scopeId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const { person, conversation, created } = findOrCreatePrivateConversation(state, scope, input, random);
            const restored = !created && activatePrivateContact(scope, conversation, person, input);
            return { created, ...(!created ? { restored } : {}), person: copy(person), conversation: copy(conversation) };
        }, true),
        updateConversationPlatform: (scopeId, conversationId, platform, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('陪聊会话不支持切换通讯软件'), 'assistant_platform_locked');
            const nextPlatform = normalizeMessagingPlatform(platform);
            const changed = normalizeMessagingPlatform(conv.platform) !== nextPlatform;
            conv.platform = nextPlatform;
            return { changed, conversation: copy(conv) };
        }),
        activatePrivateContact: (scopeId, conversationId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.kind !== 'private') throw new QQV2DomainError(t('只能激活私聊联系人'), 'private_conversation_required');
            if (!['contact', 'active'].includes(conv.status)) throw new QQV2DomainError(t('当前联系人不能激活会话'), 'contact_activation_invalid');
            const person = getPerson(scope, conv.personId);
            return copy({ activated: activatePrivateContact(scope, conv, person, input), person, conversation: conv });
        }),
        removePrivateFriend: (scopeId, conversationId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (conv.assistantCharacterId) throw new QQV2DomainError(t('请通过助手人物设置修改资料'), 'assistant_profile_managed');
            if (conv.kind !== 'private') throw new QQV2DomainError(t('只能删除私聊好友'), 'private_conversation_required');
            const person = getPerson(scope, conv.personId);
            if (conv.status === 'contact') return deleteUnactivatedPrivateContact(scope, conv, person);
            if (conv.status !== 'active') return { removed: false, conversation: copy(conv), person: copy(person) };
            conv.status = 'readonly';
            appendSystemMessage(scope, conv, t`${asText(input.userName, 120) || t('用户')}删除了${person.formalName}`, asText(input.storyTime, 128));
            return { removed: true, conversation: copy(conv), person: copy(person) };
        }),
        handleIncomingTransfer: (scopeId, conversationId, messageId, action, storyTime = '', operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (!['accept', 'return'].includes(action)) throw new QQV2DomainError('Transfer action is invalid', 'transfer_action_invalid');
            const msg = getConversationMessage(scope, conv, messageId, 'Transfer message is unavailable', 'transfer_not_found');
            if (msg.type !== 'transfer' || !msg.transfer) throw new QQV2DomainError('Message is not a transfer', 'transfer_invalid');
            const recipientId = asText(msg.transfer.recipientId, 256) || (conv.kind === 'private' ? SELF_ID : '');
            if (msg.senderId === SELF_ID || msg.transfer.status !== 'pending') throw new QQV2DomainError('Transfer is no longer pending', 'transfer_not_pending');
            if (recipientId !== SELF_ID) throw new QQV2DomainError('Only the recipient can handle this transfer', 'transfer_recipient_invalid');
            msg.transfer.status = action === 'accept' ? 'accepted' : 'returned';
            msg.transfer.handledStoryTime = asText(storyTime, 128);
            return copy(msg);
        }),
        createGroupConversation: (scopeId, input = {}) => stateStore.transact((state) => {
            const scope = getScope(state, scopeId, true);
            const name = requireText(input.name, '群名称', 120);
            const memberIds = uniqueIds(input.memberIds);
            if (memberIds.length < 2) throw new QQV2DomainError(t('创建群聊至少需要两名已有私聊好友'), 'group_member_count');
            memberIds.forEach((personId) => {
                getPerson(scope, personId);
                if (!isPrivateFriend(scope, personId)) throw new QQV2DomainError(t('群成员必须是已有私聊好友'), 'group_member_not_friend');
            });
            const ownerId = asText(input.ownerId, 256) || SELF_ID;
            if (ownerId !== SELF_ID && !memberIds.includes(ownerId)) throw new QQV2DomainError(t('NPC 群主必须是当前群成员'), 'group_owner_invalid');
            const platform = input.platform
                ? normalizeMessagingPlatform(input.platform)
                : (() => {
                    const unique = [...new Set(memberIds.map((pid) => {
                        const c = Object.values(scope.conversations).find((x) => x.kind === 'private' && !x.assistantCharacterId && x.personId === pid);
                        return normalizeMessagingPlatform(c?.platform);
                    }))];
                    return unique.length === 1 ? unique[0] : QQ_PLATFORM_ID;
                })();
            const { group, conversation } = buildGroupAndConversation(state, scope, {
                name, ownerId, memberIds, selfRole: ownerId === SELF_ID ? 'owner' : 'member', platform,
            }, random);
            return { group: copy(group), conversation: copy(conversation) };
        }),
        getGroup: (scopeId, groupId) => readScope(scopeId, (scope) => scope.groups?.[groupId] || null),
        listMessages: (scopeId, conversationId, { limit } = {}) => readScope(scopeId, scope => (
            conversationHistories(scope, [conversationId], limit, scopeMessageIndexCache)[conversationId]
        )),
        listMessagesByConversation: (scopeId, conversationIds, { limit } = {}) => readScope(scopeId, scope => (
            conversationHistories(scope, conversationIds, limit, scopeMessageIndexCache)
        )),
        findMessage: (scopeId, conversationId, messageId) => readScope(scopeId, (scope) => {
            getConversation(scope, conversationId);
            const m = scope.messages?.[asText(messageId, 256)];
            return m?.conversationId === conversationId ? messageWithQuoteForRead(scope, m) : null;
        }),
        findMessageFacts: (scopeId, messageIds, conversationId) => readScope(scopeId, (scope) => (
            messagesById(scope, conversationId, messageIds)
                .map(({ messageId, conversationId: cid, senderType }) => ({ messageId, conversationId: cid, senderType }))
        )),
        findMessages: (scopeId, conversationId, messageIds) => readScope(scopeId, (scope) => (
            messagesById(scope, conversationId, messageIds).map((m) => messageWithQuoteForRead(scope, m))
        )),
        findMessagePage,
        listMessagePage: async (scopeId, conversationId, opts = {}) => (
            await findMessagePage(scopeId, conversationId, opts) ?? { items: [], hasMore: false, nextBeforeSequence: null }
        ),
        appendMessages: (scopeId, conversationId, inputs, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            if (!Array.isArray(inputs) || inputs.length === 0) throw new QQV2DomainError(t('至少需要一条消息'), 'message_required');
            return inputs.map((input) => appendOneMessage(scope, conv, input));
        }),
        replaceGeneratedMessageImage: (scopeId, conversationId, messageId, image = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const conv = getConversation(scope, conversationId);
            const msg = getConversationMessage(scope, conv, requireText(messageId, 'QQ 消息 ID', 256));
            if (msg.type !== 'image') throw new QQV2DomainError(t('只有图片消息可以保存生成图片'), 'message_type_invalid');
            const generatedAt = Number(image.generatedAt);
            if (!Number.isFinite(generatedAt) || generatedAt <= 0) throw new QQV2DomainError(t('生成图片时间无效'), 'generated_image_time_invalid');
            const previousImagePath = asText(msg.generatedImagePath, 2048);
            msg.generatedImagePath = requireText(image.path, '生成图片路径', 2048);
            msg.generatedAt = Math.trunc(generatedAt);
            return {
                message: messageWithQuote(scope, msg),
                previousImagePath,
                releasedGeneratedImagePaths: unreferencedGeneratedImagePaths(state, previousImagePath ? [previousImagePath] : []),
            };
        }),
        saveMessageVoice: (scopeId, conversationId, messageId, voice = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            const msg = getConversationMessage(scope, conv, requireText(messageId, 'QQ 消息 ID', 256));
            if (msg.type !== 'voice') throw new QQV2DomainError(t('只有语音消息可以保存语音'), 'message_type_invalid');
            const blob = voice.blob instanceof Blob ? voice.blob : null;
            if (!blob) throw new QQV2DomainError(t('语音音频必须使用 Blob 保存'), 'voice_blob_required');
            const generatedAt = Number(voice.generatedAt);
            if (!Number.isFinite(generatedAt) || generatedAt <= 0) throw new QQV2DomainError(t('语音生成时间无效'), 'voice_generated_at_invalid');
            const mimeType = requireText(voice.mimeType, '语音音频类型', 64);
            const durationMs = posTrunc(voice.durationMs);
            const size = Math.max(0, Math.trunc(Number(voice.size) || blob.size || 0));
            const previousAssetId = asText(msg.voice?.assetId, 256);
            const assetId = createId('voice');
            scope.voiceAssets[assetId] = {
                assetId, scopeId: scope.scopeId, conversationId: conv.conversationId, messageId: msg.messageId,
                kind: 'voice', blob, mimeType, size, durationMs,
                voiceId: asText(voice.voiceId, 256), model: asText(voice.model, 120), createdAt: Math.trunc(generatedAt),
            };
            msg.voice = normalizeMessageVoice({ assetId, mimeType, size, durationMs, voiceId: voice.voiceId, generatedAt });
            removeVoiceAssetIfUnreferenced(scope, previousAssetId);
            return { message: messageWithQuote(scope, msg), voiceAssetId: assetId };
        }),
        async getVoiceAsset(scopeId, assetId) {
            const id = asText(assetId, 256);
            const asset = await readScope(scopeId, (scope) => {
                const raw = scope.voiceAssets?.[id];
                if (!raw) return null;
                const norm = normalizeVoiceAsset({ ...raw, assetId: asText(raw?.assetId, 256) || id }, scope.scopeId);
                return norm && voiceAssetStillReferenced(scope, norm.assetId) ? norm : null;
            });
            if (!asset) return null;
            const blob = asset.blob instanceof Blob ? asset.blob : await stateStore.readMedia(asset.mediaKey);
            return {
                asset: {
                    assetId: asset.assetId, kind: 'voice', mimeType: asset.mimeType, size: asset.size,
                    durationMs: asset.durationMs, voiceId: asset.voiceId, conversationId: asset.conversationId, messageId: asset.messageId,
                },
                blob: blob instanceof Blob ? blob : null,
            };
        },
        editMessage: (scopeId, conversationId, messageId, content, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conv = getConversation(scope, conversationId);
            const msg = getConversationMessage(scope, conv, messageId);
            if (msg.senderType === 'system' || !['text', 'voice', 'image', 'video', 'sticker', 'transfer'].includes(msg.type)) {
                throw new QQV2DomainError(t('此消息不能编辑'), 'message_not_editable');
            }
            if (typeof content !== 'string' || (msg.type !== 'transfer' && !content.trim())) {
                throw new QQV2DomainError(t('消息内容不能为空'), 'message_content_required');
            }
            const previousVoiceAssetId = asText(msg.voice?.assetId, 256);
            const previousContent = msg.content;
            if (msg.type === 'transfer') msg.transfer.note = content;
            else msg.content = content;
            if (previousVoiceAssetId && msg.content !== previousContent) {
                delete msg.voice;
                removeVoiceAssetIfUnreferenced(scope, previousVoiceAssetId);
            }
            return { message: messageWithQuote(scope, msg) };
        }),
        deleteMessages: (scopeId, conversationId, messageIds, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope, state) => {
            const conv = getConversation(scope, conversationId);
            let ids = uniqueIds(messageIds);
            let recalledMessage = null;
            if (operationOptions.recallMessageId) {
                const all = Object.values(scope.messages).filter((m) => m.conversationId === conversationId).sort((a, b) => a.sequence - b.sequence);
                const target = all.find((m) => m.messageId === operationOptions.recallMessageId);
                if (!target || target.senderType !== 'self' || target.type === 'system') {
                    throw new QQV2DomainError(t('只能撤回当前会话中存在的用户消息'), 'message_not_recallable');
                }
                recalledMessage = copy(target);
                ids = all.filter((m) => m.sequence >= target.sequence).map((m) => m.messageId);
            }
            const deletedMessages = ids.map((id) => scope.messages[id]).filter((m) => m?.conversationId === conversationId);
            const deletedMessageIds = deletedMessages.map((m) => m.messageId);
            const refs = collectRemovedMessageRefs(deletedMessages);
            deletedMessageIds.forEach((id) => delete scope.messages[id]);
            if (conv.injection?.selectedMessageIds) {
                const deletedSet = new Set(deletedMessageIds);
                conv.injection.selectedMessageIds = conv.injection.selectedMessageIds.filter((id) => !deletedSet.has(id));
            }
            updateConversationAfterMessageRemoval(scope, conv);
            removeUnreferencedAssets(scope, refs.assetIds);
            removeVoiceAssetsIfUnreferenced(scope, refs.voiceAssetIds);
            return {
                deletedMessageIds,
                ...(recalledMessage ? { recalledMessage } : {}),
                releasedGeneratedImagePaths: unreferencedGeneratedImagePaths(state, refs.generatedImagePaths),
            };
        }),
        saveScopeAsset: (scopeId, input = {}, operationOptions = {}) => mutateScope(scopeId, operationOptions, (scope) => {
            const conversationId = asText(input.conversationId, 256);
            if (conversationId) getConversation(scope, conversationId);
            const blob = input.blob instanceof Blob ? input.blob : null;
            if (!blob) throw new QQV2DomainError(t('图片资源必须使用 Blob 保存'), 'asset_blob_required');
            const asset = {
                assetId: createId('asset'), scopeId: scope.scopeId, conversationId,
                kind: requireText(input.kind, '资源类型', 32), blob, mimeType: asText(input.mimeType, 128),
            };
            scope.assets[asset.assetId] = asset;
            return copy(asset);
        }),
        listScopeAssets: (scopeId, conversationId = '') => readScope(scopeId, (scope) => (
            Object.values(scope.assets || {}).filter((a) => !conversationId || a.conversationId === conversationId)
        )),
        listExistingMediaAssets: (scopeId, references) => readScope(scopeId, (scope, state) => {
            let referencedVoice = null;
            const hasVoice = (assetId) => {
                if (!assetId || !scope.voiceAssets?.[assetId]) return false;
                if (!referencedVoice) {
                    referencedVoice = new Set(Object.values(scope.messages || {}).map((m) => normalizeMessageVoice(m.voice)?.assetId).filter(Boolean));
                }
                return referencedVoice.has(assetId);
            };
            return (Array.isArray(references) ? references : []).flatMap((ref) => {
                const assetId = asText(ref?.assetId, 256);
                const kind = ref?.kind === 'voice' ? 'voice' : 'media';
                const exists = kind === 'voice' ? hasVoice(assetId) : Boolean(scope.assets?.[assetId] || findImageLibraryAsset(state, assetId));
                return exists ? [{ kind, assetId }] : [];
            });
        }),
        async getMediaAsset(scopeId, assetId) {
            const id = asText(assetId, 256);
            const asset = await readScope(scopeId, (scope, state) => scope.assets?.[id] || findImageLibraryAsset(state, id) || null);
            if (!asset) return null;
            const blob = asset.blob instanceof Blob ? asset.blob : await stateStore.readMedia(asset.mediaKey);
            return blob ? { ...asset, blob } : asset;
        },
        saveImageLibraryAssets,
        saveImageLibraryAsset: async (scopeId, input = {}, operationOptions = {}) => (await saveImageLibraryAssets(scopeId, [input], operationOptions))[0],
        updateAvatarFrameTransform: (scopeId, assetId, transform, operationOptions = {}) => transactScoped(scopeId, operationOptions, state => {
            if (!Object.hasOwn(state.scopes, scopeId)) throw new QQV2DomainError(t('QQ 作用域不存在'), 'scope_not_found');
            const asset = findImageLibraryAsset(state, assetId);
            if (!asset) throw new QQV2DomainError(t('QQ 媒体资源不存在或不属于当前作用域'), 'asset_not_found');
            if (asset.library !== 'avatar-frame') throw new QQV2DomainError(t('QQ 媒体资源类型不匹配'), 'asset_kind_mismatch');
            asset.avatarFrameTransform = normalizeAvatarFrameTransform(transform);
            return copy(asset);
        }),
        listImageLibraryAssets: (scopeId, library) => readScope(scopeId, (_scope, state) => (
            imageLibraryAssets(state, library).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
        )),
        deleteImageLibraryAssets: (scopeId, assetIds, operationOptions = {}) => mutateScope(scopeId, operationOptions, (_scope, state) => {
            const libraryAssets = state.sharedResources?.[SHARED_IMAGE_LIBRARY_KEY] || {};
            const deletedAssetIds = uniqueIds(assetIds).filter((id) => Boolean(libraryAssets[id]?.library));
            const deleted = new Set(deletedAssetIds);
            for (const scope of Object.values(state.scopes || {})) {
                ensureScopeQQV2State(scope);
                for (const profile of [scope.selfProfile, ...Object.values(scope.people)]) {
                    if (deleted.has(profile.avatarFrameAssetId)) delete profile.avatarFrameAssetId;
                    if (deleted.has(profile.bubbleAssetId)) delete profile.bubbleAssetId;
                    if (deleted.has(profile.avatarAssetId)) profile.avatarAssetId = '';
                    if (deleted.has(profile.profileBackgroundAssetId)) profile.profileBackgroundAssetId = '';
                    for (const mapKey of ['platformAvatars', 'platformProfileBackgrounds']) {
                        if (!isObj(profile[mapKey])) continue;
                        for (const [pf, id] of Object.entries(profile[mapKey])) {
                            if (deleted.has(id)) delete profile[mapKey][pf];
                        }
                        if (Object.keys(profile[mapKey]).length === 0) delete profile[mapKey];
                    }
                }
                for (const conv of Object.values(scope.conversations)) {
                    if (deleted.has(conv.backgroundAssetId)) conv.backgroundAssetId = '';
                }
                for (const msg of Object.values(scope.messages)) {
                    if (deleted.has(msg.senderAvatarAssetId)) msg.senderAvatarAssetId = '';
                    if (deleted.has(msg.assetId)) msg.assetId = '';
                }
            }
            for (const ch of Object.values(state.sharedResources.assistantCharacters || {})) {
                for (const f of ['avatarAssetId', 'avatarFrameAssetId', 'bubbleAssetId']) if (deleted.has(ch[f])) ch[f] = '';
            }
            const outfits = state.sharedResources.imageLibraryOutfits || {};
            for (const [id, outfit] of Object.entries(outfits)) {
                if (deleted.has(outfit.avatarFrame) || deleted.has(outfit.bubble)) { delete outfits[id]; continue; }
                if (deleted.has(outfit.profileBackground)) delete outfit.profileBackground;
                if (deleted.has(outfit.chatBackground)) delete outfit.chatBackground;
            }
            deletedAssetIds.forEach((id) => delete libraryAssets[id]);
            return { deletedAssetIds };
        }),
        manageGroup: (scopeId, input = {}) => mutateGroup(scopeId, { ...input, actorId: SELF_ID }),
        appointAdministrator: (scopeId, groupId, actorId, targetId, storyTime = '') => mutateGroup(scopeId, { groupId, actorId, targetPersonId: targetId, action: 'appoint-admin', storyTime }),
        muteGroupMember: (scopeId, groupId, actorId, targetId, duration, storyTime) => mutateGroup(scopeId, { groupId, actorId, targetPersonId: targetId, action: 'mute', duration, storyTime }),
        unmuteGroupMember: (scopeId, groupId, actorId, targetId, storyTime = '') => mutateGroup(scopeId, { groupId, actorId, targetPersonId: targetId, action: 'unmute', storyTime }),
        kickGroupMember: (scopeId, groupId, actorId, targetId, storyTime = '') => mutateGroup(scopeId, { groupId, actorId, targetPersonId: targetId, action: 'kick', storyTime }),
        reinviteSelf: (scopeId, groupId, actorId, storyTime = '') => mutateGroup(scopeId, { groupId, actorId, targetPersonId: SELF_ID, action: 'reinvite', storyTime }),
        deleteConversation: (scopeId, conversationId, operationOptions = {}) => transactScoped(
            scopeId, operationOptions, (state) => deleteConversationState(state, scopeId, conversationId),
        ),
        applyAIActions: (scopeId, actions, opts = {}) => transactScoped(scopeId, opts, (state) => (
            applyActionBatch(state, scopeId, actions, opts, random)
        )),
    });
}

export const QQV2_SELF_ID = SELF_ID;
export const QQV2_GROUP_ROLES = GROUP_ROLES;

