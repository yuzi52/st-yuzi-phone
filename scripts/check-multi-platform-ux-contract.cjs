#!/usr/bin/env node
'use strict';

/**
 * Contract check for Multi-Platform Chat UX Upgrades:
 * 1. Protocol support for [pace|...] and [unread|状态|轮数]
 * 2. Scoped client-store persistence (bookmarks/Keep/starred, pin/mute/fav, reactions, calls, social feed)
 * 3. Social feed single-entry worldbook projection + count/floor pruning
 * 4. Chat worldbook floor-window pruning (maxStoryTurns)
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
    const repoRoot = path.resolve(__dirname, '..');
    const mod = (rel) => import(pathToFileURL(path.join(repoRoot, rel)).href);

    const { parseQQResponse } = await mod('modules/qq-v2/protocol/response.js');
    const { validateQQV2ActionBatch } = await mod('modules/qq-v2/protocol/xml.js');
    const { createMemoryQQV2StateStore } = await mod('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await mod('modules/qq-v2/domain/repository.js');
    const { createQQV2WorldbookProjectionService } = await mod('modules/qq-v2/worldbook/projection-service.js');
    const store = await mod('modules/qq-v2/ui/client-store.js');
    const feed = await mod('modules/qq-v2/ui/social-feed.js');
    const pacing = await mod('modules/qq-v2/ui/pacing-engine.js');
    const callUi = await mod('modules/qq-v2/ui/call-overlay.js');

    // 1. Protocol parsing & validation for [pace] and [unread]
    const convMap = new Map([['P1', { ref: 'P1', kind: 'private', name: '林晚', personId: 'person-1' }]]);
    const peopleMap = new Map([['person-1', { formalName: '林晚' }]]);
    const paceActions = parseQQResponse('<qq>\n[pace|busy|在泡咖啡]\n[text|等我两分钟马上回你]\n</qq>', {
        scenario: 'private-reply',
        conversations: convMap,
        people: peopleMap,
    });
    assert.equal(paceActions[0].type, 'pace');
    assert.equal(paceActions[0].tier, 'busy');
    assert.equal(paceActions[0].statusText, '在泡咖啡');
    assert.equal(paceActions[1].type, 'message');
    validateQQV2ActionBatch(paceActions, { scenario: 'private-reply', conversations: convMap });

    const unreadActions = parseQQResponse('<qq>\n[unread|上课中|2]\n</qq>', {
        scenario: 'private-reply',
        conversations: convMap,
        people: peopleMap,
    });
    assert.equal(unreadActions.length, 1);
    assert.equal(unreadActions[0].type, 'unread');
    assert.equal(unreadActions[0].statusText, '上课中');
    assert.equal(unreadActions[0].deferTurns, 2);
    validateQQV2ActionBatch(unreadActions, { scenario: 'private-reply', conversations: convMap });

    // 2. Scoped client-store persistence & isolation
    const scopeA = 'contract-scope-a';
    const scopeB = 'contract-scope-b';
    store.deleteScopeUxState(scopeA);
    store.deleteScopeUxState(scopeB);
    store.patchConvPrefs(scopeA, 'c1', { pinned: true, muted: true, customPhone: '+81 90-1111-2222' });
    assert.equal(store.getConvPrefs(scopeA, 'c1').pinned, true);
    assert.equal(store.getConvPrefs(scopeB, 'c1').pinned, false, 'Different scopes must remain isolated');

    store.toggleMessageBookmark(scopeA, { platform: 'wechat', conversationId: 'c1', messageId: 'm1', content: '今晚见' });
    assert.equal(store.isMessageBookmarked(scopeA, 'm1', 'wechat'), true);
    store.addKeepMemo(scopeA, '带伞', 'line');
    assert.equal(store.listBookmarks(scopeA, 'line').length, 1);

    // 3. Offline silent-send protection (multi-msg & poke must NOT wake!)
    store.updateGlobalUxSettings({ pacingEnabled: true });
    globalThis.__YUZI_PREVIEW_STORY_FLOOR__ = 10;
    pacing.applyReplyPacingResult(scopeA, 'c1', { outcome: 'unread', statusText: '睡觉中', deferTurns: 2 });
    assert.equal(pacing.prepareOutgoingSend(scopeA, 'c1').silent, true, 'Offline regular msg stays silent');
    assert.equal(pacing.prepareOutgoingSend(scopeA, 'c1', { isPoke: true }).silent, true, 'Offline poke stays silent');
    assert.equal(pacing.getSelfMessageReceiptState('line', { sequence: 5 }, store.getConversationPresence(scopeA, 'c1'), []).showReadLabel, false);
    assert.equal(pacing.getSelfMessageReceiptState('kakaotalk', { sequence: 5 }, store.getConversationPresence(scopeA, 'c1'), []).showUnreadOne, true);
    assert.equal(pacing.getSelfMessageReceiptState('whatsapp', { sequence: 5 }, store.getConversationPresence(scopeA, 'c1'), []).ticks, 'single-gray');

    // 4. Social feed single-entry worldbook projection & floor/count pruning
    store.updateGlobalUxSettings({
        socialFeedEnabled: true,
        socialFeedSyncWorldbook: true,
        socialFeedMaxCount: 30,
        socialFeedMaxTurns: 10,
    });
    store.addSocialPost(scopeA, { platform: 'wechat', authorName: '林晚', text: '旧动态', storyFloor: 10 });
    store.addSocialPost(scopeA, { platform: 'line', authorName: '佐伯玲奈', text: '新动态', storyFloor: 22 });
    const projAt25 = feed.buildSocialFeedWorldbookProjection(scopeA, 25);
    assert.equal(projAt25.enabled, true);
    assert.equal(projAt25.count, 1, 'Floor 10 post must be pruned at floor 25 with maxTurns=10');
    assert.ok(projAt25.content.includes('新动态'));
    assert.ok(!projAt25.content.includes('旧动态'));

    // 5. Chat worldbook floor-window immediate pruning (100 -> 10 floors!)
    const stateStore = createMemoryQQV2StateStore();
    const repo = createQQV2Repository({ stateStore });
    await repo.ensureScope(scopeA);
    await repo.updateWorldbookSettings(scopeA, { enabled: true, bookName: 'TestBook', maxStoryTurns: 100 });
    const created = await repo.createPrivateConversation(scopeA, { name: '林晚', platform: 'wechat' });
    const [mOld] = await repo.appendMessages(scopeA, created.conversation.conversationId, [
        { senderId: '__self__', senderType: 'self', type: 'text', content: '很早以前的聊天', storyTime: '2026-07-10 10:00' },
    ]);
    store.recordMessageFloor(scopeA, mOld.messageId, 10);
    const books = { TestBook: { entries: {} } };
    const projService = createQQV2WorldbookProjectionService({
        repository: repo,
        worldbookGateway: {
            async loadBook(name) { return structuredClone(books[name] || null); },
            async saveBook(name, data) { books[name] = structuredClone(data); },
        },
    });
    globalThis.__YUZI_PREVIEW_STORY_FLOOR__ = 60;
    await projService.syncConversation({ scopeId: scopeA, conversationId: created.conversation.conversationId, storyTime: '2026-07-10 12:00' });
    assert.equal(Object.keys(books.TestBook.entries).length, 1, 'Within 100 floors: entry stays in worldbook');
    // Immediately tighten from 100 -> 30 floors: MUST prune immediately!
    await projService.setGlobalSettings({ scopeId: scopeA, settings: { maxStoryTurns: 30 }, storyTime: '2026-07-10 12:00' });
    assert.equal(Object.keys(books.TestBook.entries).length, 0, 'Tightening 100 -> 30 floors immediately prunes stale chat entry');

    // 6. Call bubble parsing
    const parsedCall = callUi.parseCallBubbleMessage('[语音通话 · 通话时长 03:24|id:call_abc]');
    assert.equal(parsedCall?.mode, 'voice');
    assert.equal(parsedCall?.callId, 'call_abc');
    assert.equal(parsedCall?.isMissed, false);

    // 7. 5-App currency defaults, mixed-currency ledger & unambiguous semantic formatting
    const currencyUtils = await mod('modules/qq-v2/ui/currency-utils.js');
    const semantics = await mod('modules/qq-v2/domain/message-semantics.js');
    assert.equal(currencyUtils.getPlatformCurrencyConfig('qq').defaultCurrency, '人民币');
    assert.equal(currencyUtils.getPlatformCurrencyConfig('wechat').defaultCurrency, '人民币');
    assert.equal(currencyUtils.getPlatformCurrencyConfig('line').defaultCurrency, '日元');
    assert.equal(currencyUtils.getPlatformCurrencyConfig('whatsapp').defaultCurrency, '美元');
    assert.equal(currencyUtils.getPlatformCurrencyConfig('kakaotalk').defaultCurrency, '韩元');
    assert.equal(currencyUtils.formatPlatformMoney('12000', '日元', '日元'), '¥12,000 日元');
    assert.equal(currencyUtils.formatPlatformMoney('520', '人民币', '人民币'), '¥520.00');
    assert.equal(currencyUtils.formatPlatformMoney('35000', '韩元', '韩元'), '₩35,000');
    assert.equal(currencyUtils.formatPlatformMoney('100', '美元', '美元'), '$100');
    assert.equal(currencyUtils.formatPlatformMoney('50', '金币', '人民币'), '50 金币');
    const mixedSummary = currencyUtils.summarizeTransfersByCurrency([
        { type: 'transfer', senderType: 'self', transfer: { amount: '520', currency: '人民币', status: 'pending' } },
        { type: 'transfer', senderType: 'self', transfer: { amount: '12000', currency: '日元', status: 'pending' } },
    ], '人民币');
    assert.ok(mixedSummary.sentText.includes('¥520.00') && mixedSummary.sentText.includes('¥12,000 日元'));
    assert.ok(semantics.formatQQV2MessageSemantic({
        type: 'transfer',
        transfer: { amount: '12000', currency: 'JPY', recipientId: '__self__', status: 'pending' },
    }).includes('12000 日元'), 'ISO currency code JPY must be readable as 日元 in worldbook');

    // 8. Default compact phone dimensions (280x596) + 3 one-click window size presets
    const { defaultSettings } = await mod('modules/settings/schema.js');
    assert.equal(defaultSettings.phoneContainerWidth, 280);
    assert.equal(defaultSettings.phoneContainerHeight, 596);
    const winSize = await mod('modules/settings-app/services/appearance-settings/window-size-settings.js');
    assert.deepEqual(
        winSize.PHONE_WINDOW_SIZE_PRESETS.map((p) => [p.id, p.width, p.height]),
        [
            ['compact', 280, 596],
            ['phone', 375, 790],
            ['tablet', 560, 820],
        ],
    );
    assert.equal(winSize.resolveWindowSizePresetId({ phoneContainerWidth: 280, phoneContainerHeight: 596 }), 'compact');
    assert.equal(winSize.resolveWindowSizePresetId({ phoneContainerWidth: 375, phoneContainerHeight: 790 }), 'phone');
    assert.equal(winSize.resolveWindowSizePresetId({ phoneContainerWidth: 560, phoneContainerHeight: 820 }), 'tablet');
    assert.equal(winSize.resolveWindowSizePresetId({ phoneContainerWidth: 430, phoneContainerHeight: 680 }), '');
    const clampedOnSmallScreen = winSize.clampWindowSizeForViewport(560, 820, { innerWidth: 420, innerHeight: 700 });
    assert.equal(clampedOnSmallScreen.width, 404, 'Tablet preset must clamp to small screen viewport width');
    assert.equal(clampedOnSmallScreen.height, 684, 'Tablet preset must clamp to small screen viewport height');

    // 9. Upgraded Proactive Settings (probability / random interval / enabledPlatforms / muted skip / random kindMode)
    const { createQQV2GlobalRuntimeSettings } = await mod('modules/qq-v2/application/global-runtime-settings.js');
    const { createQQV2ProactiveService } = await mod('modules/qq-v2/proactive/service.js');
    const proStore = createMemoryQQV2StateStore();
    const proRepo = createQQV2Repository({ stateStore: proStore });
    await proRepo.ensureScope(scopeA);
    const globalRt = createQQV2GlobalRuntimeSettings({ stateStore: proStore });
    await globalRt.update(scopeA, {
        proactive: {
            enabled: true,
            triggerMode: 'probability',
            probabilityPercent: 35,
            kindMode: 'random',
            enabledPlatforms: ['wechat', 'line'],
        },
    });
    const proRead = await globalRt.get(scopeA);
    assert.equal(proRead.proactive.triggerMode, 'probability');
    assert.equal(proRead.proactive.probabilityPercent, 35);
    assert.equal(proRead.proactive.kindMode, 'random');
    assert.deepEqual(proRead.proactive.enabledPlatforms, ['wechat', 'line']);

    // Test interval range minTurns/maxTurns
    await globalRt.update(scopeA, { proactive: { triggerMode: 'interval', minTurns: 2, maxTurns: 4 } });
    const proInterval = await globalRt.get(scopeA);
    assert.equal(proInterval.proactive.triggerMode, undefined);
    assert.equal(proInterval.proactive.minTurns, 2);
    assert.equal(proInterval.proactive.maxTurns, 4);

    // Test platform filter & muted exclusion in proactive service
    const wxConv = await proRepo.createPrivateConversation(scopeA, { name: '林晚', platform: 'wechat' });
    const lnConv = await proRepo.createPrivateConversation(scopeA, { name: '佐伯玲奈', platform: 'line' });
    const qqConv = await proRepo.createPrivateConversation(scopeA, { name: '阿明', platform: 'qq' });
    store.patchConvPrefs(scopeA, lnConv.conversation.conversationId, { muted: true });
    const proactiveBackendCalls = [];
    const proactiveQueued = [];
    const proService = createQQV2ProactiveService({
        repository: proRepo,
        requestService: {
            cancelProactive: () => 0,
            async enqueueProactive(entry) { proactiveQueued.push(entry); return { queued: true }; },
        },
        runtimeSettingsResolver: async () => ({
            activeApiPresetId: 'api-1',
            privateProactivePresetId: 'p-priv',
            groupProactivePresetId: 'p-grp',
            conversationHistoryLimit: 20,
            proactive: {
                enabled: true,
                everyTurns: 2,
                kindMode: 'random',
                enabledPlatforms: ['wechat', 'line'],
            },
        }),
        apiPresetResolver: async () => ({ presetId: 'api-1', model: 'm' }),
        promptPresetResolver: async (id) => ({ presetId: id, messages: [] }),
        buildProactiveRequest: async ({ candidates }) => {
            proactiveBackendCalls.push(candidates.map((c) => c.conversationId));
            return [{ role: 'user', content: 'go' }];
        },
        backend: { async generate() { return { content: '[none]' }; } },
        commitActions: async () => ({ applied: [{ type: 'none' }] }),
        isConversationMuted: (s, cid) => store.getConvPrefs(s, cid).muted === true,
        random: () => 0.9, // Would roll 'group' in random mode, must auto-fallback to 'private' since 0 groups!
    });
    const enq = await proService.enqueueProactiveCycle({ scopeId: scopeA });
    assert.equal(enq.queued, true);
    await proactiveQueued[0].execute({ scopeId: scopeA, signal: new AbortController().signal });
    assert.equal(proactiveBackendCalls.length, 1, 'Random kindMode falls back to private when no groups exist');
    assert.deepEqual(
        proactiveBackendCalls[0],
        [wxConv.conversation.conversationId],
        'QQ (disabled platform) and LINE (muted) must both be excluded from proactive candidates',
    );
    assert.ok(qqConv.conversation.conversationId);

    // 10. Per-platform avatar & cover overrides (default shared + platform override + GC safety + restore shared)
    const mediaKit = await mod('modules/qq-v2/ui/media-kit.js');
    const sharedBlob = new Blob(['shared'], { type: 'image/png' });
    const lineBlob = new Blob(['line-only'], { type: 'image/png' });
    const savedShared = await proRepo.saveScopeAsset(scopeA, { kind: 'avatar', blob: sharedBlob, mimeType: 'image/png' });
    const savedLine = await proRepo.saveScopeAsset(scopeA, { kind: 'avatar', blob: lineBlob, mimeType: 'image/png' });
    await proRepo.updateCurrentProfile(scopeA, { avatarAssetId: savedShared.assetId });
    await proRepo.updateCurrentProfile(scopeA, mediaKit.buildScopedProfileAssetPatch({
        fieldName: 'avatarAssetId',
        assetId: savedLine.assetId,
        platform: 'line',
        scope: 'platform',
    }));
    const selfProf = await proRepo.getCurrentProfile(scopeA);
    assert.equal(mediaKit.resolvePlatformAvatarAssetId(selfProf, 'wechat'), savedShared.assetId, 'WeChat uses shared avatar');
    assert.equal(mediaKit.resolvePlatformAvatarAssetId(selfProf, 'line'), savedLine.assetId, 'LINE uses independent override');
    assert.equal(mediaKit.hasPlatformAvatarOverride(selfProf, 'line'), true);
    assert.ok(await proRepo.getMediaAsset(scopeA, savedLine.assetId), 'Platform override asset must be protected from GC');
    await proRepo.updateCurrentProfile(scopeA, mediaKit.buildScopedProfileAssetPatch({
        fieldName: 'avatarAssetId',
        assetId: '',
        platform: 'line',
        scope: 'clear-platform',
    }));
    const restoredProf = await proRepo.getCurrentProfile(scopeA);
    assert.equal(mediaKit.resolvePlatformAvatarAssetId(restoredProf, 'line'), savedShared.assetId, 'Restored LINE falls back to shared avatar');

    // 11. Social post AI generated image persistence & Settings deep-link intent
    const feedPost = store.addSocialPost(scopeA, { platform: 'wechat', authorName: '林晚', text: '银座咖啡', imageDesc: '拿铁拉花' });
    store.updateSocialPostImage(scopeA, feedPost.postId, '/generated/social-latte.png');
    const fetchedPost = store.listSocialPosts(scopeA, 'wechat').find((p) => p.postId === feedPost.postId);
    assert.equal(fetchedPost?.generatedImagePath, '/generated/social-latte.png');
    const navIntent = await mod('modules/settings-app/navigation-intent.js');
    navIntent.setSettingsNavigationIntent({ mode: 'comm', returnOnBack: true });
    assert.deepEqual(navIntent.consumeSettingsNavigationIntent(), { mode: 'comm', returnOnBack: true });
    assert.equal(navIntent.consumeSettingsNavigationIntent(), null, 'Navigation intent is consumed once');

    // 12. Proactive prompt multi-platform guidance, 0-friend new-contact opening, & defaultPlatform safeguard
    const { QQ_OUTPUT_PROTOCOLS } = await mod('modules/qq-v2/prompt/output-protocols.js');
    const { createChatPromptPresets } = await mod('modules/qq-v2/prompt/chat-presets.js');
    const { materializeQQV2PromptBlocks } = await mod('modules/qq-v2/prompt/materializer.js');
    const { createQQV2ActionService } = await mod('modules/qq-v2/protocol/action-service.js');
    const builtInPresets = createChatPromptPresets(QQ_OUTPUT_PROTOCOLS);
    const privProPreset = builtInPresets.find((p) => p.id.includes('private-proactive') || p.name.includes('私聊主动'));
    const grpProPreset = builtInPresets.find((p) => p.id.includes('group-proactive') || p.name.includes('群聊主动'));
    assert.ok(privProPreset && grpProPreset, 'Built-in proactive presets exist');
    const matPriv = materializeQQV2PromptBlocks(privProPreset, { platformName: '微信／LINE' });
    const matPrivText = matPriv.map((b) => b.content).join('\n');
    assert.ok(matPrivText.includes('微信／LINE'), 'Private proactive prompt dynamically reflects enabled platforms');
    assert.ok(matPrivText.includes('[new-private|佐伯玲奈|LINE]'), 'Private proactive protocol includes multi-platform new-private example');
    assert.ok(matPrivText.includes('日本优先 LINE') && matPrivText.includes('韩国优先 KakaoTalk'), 'Private proactive rules teach region-based platform selection');
    assert.equal(matPrivText.includes('符合本轮格式的 QQ 内容'), false, 'No residual hardcoded QQ wording in private proactive finalAck');
    const matGrpText = materializeQQV2PromptBlocks(grpProPreset, { platformName: '微信／LINE' }).map((b) => b.content).join('\n');
    assert.ok(matGrpText.includes('微信／LINE'), 'Group proactive prompt dynamically reflects enabled platforms');
    assert.equal(matGrpText.includes('符合本轮格式的 QQ 内容'), false, 'No residual hardcoded QQ wording in group proactive finalAck');

    // 0-friend opening: enabledPlatforms=['wechat','line'] (QQ disabled), random rolls group -> auto-falls back to private & lets AI add new LINE contact!
    const freshStore = createMemoryQQV2StateStore();
    const freshRepo = createQQV2Repository({ stateStore: freshStore });
    await freshRepo.ensureScope('scope-fresh-open');
    const freshActionSvc = createQQV2ActionService({ repository: freshRepo });
    const freshQueued = [];
    const freshObservedVars = [];
    let freshMockReply = '<qq>\n[new-private|佐伯玲奈|LINE]\n[text|刚通过好友，我是今天咖啡店的玲奈呀～]\n</qq>';
    let freshEnabledPlatforms = ['wechat', 'line'];
    const freshProSvc = createQQV2ProactiveService({
        repository: freshRepo,
        actionService: freshActionSvc,
        requestService: {
            cancelProactive() {},
            enqueueProactive(entry) { freshQueued.push(entry); return { queued: true }; },
        },
        runtimeSettingsResolver: async () => ({
            activeApiPresetId: 'api-1',
            privateProactivePresetId: privProPreset.id,
            groupProactivePresetId: grpProPreset.id,
            conversationHistoryLimit: 20,
            proactive: { enabled: true, everyTurns: 1, kindMode: 'random', enabledPlatforms: freshEnabledPlatforms },
        }),
        apiPresetResolver: async () => ({ presetId: 'api-1', model: 'm' }),
        promptPresetResolver: async (id) => builtInPresets.find((p) => p.id === id),
        buildProactiveRequest: async ({ variables, preset }) => {
            freshObservedVars.push(variables);
            return materializeQQV2PromptBlocks(preset, variables);
        },
        backend: { async generate() { return { content: freshMockReply }; } },
        random: () => 0.9, // Rolls group on 0 friends -> must fall back to private
    });
    await freshProSvc.enqueueProactiveCycle({ scopeId: 'scope-fresh-open' });
    const openRes = await freshQueued.pop().execute({ scopeId: 'scope-fresh-open', signal: new AbortController().signal });
    assert.equal(openRes.status, 'succeeded');
    assert.equal(openRes.skipped, undefined, '0-friend private proactive must NOT be skipped when enabledPlatforms is non-empty');
    assert.equal(freshObservedVars[0].platformName, '微信／LINE');
    const convsAfterFirst = await freshRepo.listConversations('scope-fresh-open');
    assert.equal(convsAfterFirst.length, 1);
    assert.equal(convsAfterFirst[0].platform, 'line', 'AI [new-private|佐伯玲奈|LINE] creates a LINE conversation');

    // Weaker-model safeguard: when only LINE is enabled and AI omits 3rd field ([new-private|小林美咲]), defaultPlatform routes to LINE instead of disabled QQ!
    freshEnabledPlatforms = ['line'];
    freshMockReply = '<qq>\n[new-private|小林美咲]\n[text|刚刚扫到你的二维码啦]\n</qq>';
    await freshProSvc.enqueueProactiveCycle({ scopeId: 'scope-fresh-open' });
    await freshQueued.pop().execute({ scopeId: 'scope-fresh-open', signal: new AbortController().signal });
    const convsAfterSecond = await freshRepo.listConversations('scope-fresh-open');
    assert.equal(convsAfterSecond.length, 2);
    assert.ok(convsAfterSecond.every((c) => c.platform === 'line'), 'Omitted platform falls back to enabled LINE rather than disabled QQ');

    // All 5 platforms disabled -> short-circuits before even queueing (0 API calls)
    freshEnabledPlatforms = [];
    const beforeDisabledCount = freshObservedVars.length;
    const disabledEnq = await freshProSvc.enqueueProactiveCycle({ scopeId: 'scope-fresh-open' });
    assert.equal(disabledEnq.queued, false);
    assert.equal(disabledEnq.skipped, 'no-enabled-platforms');
    assert.equal(freshObservedVars.length, beforeDisabledCount, '0 API calls when all platforms disabled');

    // 13. Comm onboarding spotlight tour steps, presets, inline ? tips, & dismissed persistence
    const guideMod = await mod('modules/settings-app/pages/comm-onboarding-guide.js');
    assert.equal(guideMod.COMM_RECOMMENDED_PRESETS.length, 3, 'Must expose 3 recommended starter presets');
    assert.ok(Array.isArray(guideMod.COMM_TOUR_STEPS) && guideMod.COMM_TOUR_STEPS.length >= 6, 'Must define multi-page spotlight tour steps');
    assert.ok(guideMod.COMM_TOUR_STEPS.every((s) => s.selector && s.mode && s.title && s.body), 'Every spotlight step must specify a real DOM selector & mode');
    assert.ok(guideMod.COMM_TOUR_STEPS.some((s) => s.mode === 'comm_ai_context')
        && guideMod.COMM_TOUR_STEPS.some((s) => s.mode === 'comm_proactive')
        && guideMod.COMM_TOUR_STEPS.some((s) => s.mode === 'comm_worldbook'), 'Spotlight tour must traverse AI, Proactive, and Worldbook pages');
    for (const tipKey of ['pacing', 'socialFeed', 'proactiveTrigger', 'proactivePlatforms', 'channelName', 'chatPrune', 'feedPrune']) {
        assert.ok(guideMod.COMM_FIELD_TIPS[tipKey], `Tip text missing for ${tipKey}`);
        assert.ok(guideMod.buildInlineTipButtonHtml(tipKey).includes(`data-comm-tip-trigger="${tipKey}"`));
        assert.ok(guideMod.buildInlineTipPanelHtml(tipKey).includes(`data-comm-tip-panel="${tipKey}"`));
    }
    const capturedPresetPatches = [];
    const mockGuideFacade = {
        intent: {
            async updateGlobalSettings(payload) {
                capturedPresetPatches.push(payload);
                return { ok: true };
            },
            async syncSocialFeedWorldbook() { return { ok: true }; },
        },
    };
    store.updateGlobalUxSettings({ commGuideDismissed: false, pacingEnabled: false, socialFeedEnabled: true });
    const applyRes = await guideMod.applyCommRecommendedPreset({
        presetId: 'immersive',
        enabledPlatforms: ['wechat', 'line'],
        facade: mockGuideFacade,
        scopeId: scopeA,
    });
    assert.equal(applyRes.ok, true);
    assert.equal(store.getGlobalUxSettings().pacingEnabled, true);
    assert.equal(store.getGlobalUxSettings().chatWorldbookMaxTurns, 25);
    assert.equal(store.getGlobalUxSettings().commGuideDismissed, true);
    assert.deepEqual(capturedPresetPatches[0]?.settings?.proactive?.enabledPlatforms, ['wechat', 'line']);
    assert.equal(capturedPresetPatches[0]?.settings?.proactive?.triggerMode, 'probability');
    assert.equal(capturedPresetPatches[0]?.settings?.worldbook?.maxStoryTurns, 25);

    const liteRes = await guideMod.applyCommRecommendedPreset({
        presetId: 'lite',
        enabledPlatforms: ['wechat'],
        facade: mockGuideFacade,
        scopeId: scopeA,
    });
    assert.equal(liteRes.ok, true);
    assert.equal(store.getGlobalUxSettings().socialFeedEnabled, false);
    assert.equal(capturedPresetPatches[1]?.settings?.proactive?.probabilityPercent, 20);

    // 14. Floating toggle unread badge + 5-platform popup source (label + platform avatar + click-to-open) + direct chat nav
    const { applyPhoneToggleUnreadBadge } = await mod('modules/bootstrap/toggle-unread-badge.js');
    const { createQQFullscreenOverlaySourceAdapter } = await mod('modules/fullscreen-overlay/sources/qq.js');
    const {
        setPendingChatOpenTarget,
        consumePendingChatOpenTarget,
        subscribePendingChatOpenTarget,
    } = await mod('modules/qq-v2/ui/notification-navigation.js');

    // Toggle badge DOM helper (pure FakeElement test)
    const fakeClasses = new Set();
    const fakeAttrs = new Map();
    const fakeBadge = {
        textContent: '',
        hidden: true,
        attrs: new Map(),
        setAttribute(k, v) { this.attrs.set(k, String(v)); },
        removeAttribute(k) { this.attrs.delete(k); },
    };
    const fakeBtn = {
        offsetWidth: 40,
        classList: {
            add: (c) => fakeClasses.add(c),
            remove: (c) => fakeClasses.delete(c),
            contains: (c) => fakeClasses.has(c),
        },
        querySelector: (sel) => (sel === '.yuzi-phone-toggle-badge' ? fakeBadge : null),
        setAttribute: (k, v) => fakeAttrs.set(k, String(v)),
        removeAttribute: (k) => fakeAttrs.delete(k),
        addEventListener() {},
    };
    applyPhoneToggleUnreadBadge(fakeBtn, 7, { bounce: true });
    assert.equal(fakeBadge.hidden, false);
    assert.equal(fakeBadge.textContent, '7');
    assert.equal(fakeClasses.has('has-unread'), true);
    assert.equal(fakeClasses.has('is-alert-bounce'), true);
    applyPhoneToggleUnreadBadge(fakeBtn, 128, { bounce: false });
    assert.equal(fakeBadge.textContent, '99+');
    applyPhoneToggleUnreadBadge(fakeBtn, 0, { bounce: false });
    assert.equal(fakeBadge.hidden, true);
    assert.equal(fakeClasses.has('has-unread'), false);

    // Fullscreen overlay QQ source: platform label + platform-specific avatar override + route metadata
    let subCb = null;
    const overlaySrc = createQQFullscreenOverlaySourceAdapter({
        getFacade: () => ({
            query: {
                async conversations() {
                    return {
                        ok: true,
                        conversations: [{
                            conversationId: 'conv-ln-1',
                            kind: 'private',
                            status: 'active',
                            platform: 'line',
                            title: '佐伯玲奈',
                            avatarAssetId: 'shared-av',
                            platformAvatars: { line: 'line-override-av' },
                        }, {
                            conversationId: 'conv-wx-g1',
                            kind: 'group',
                            status: 'active',
                            platform: 'wechat',
                            title: '周末聚餐群',
                        }],
                    };
                },
            },
        }),
        subscribeProactiveMessages(cb) { subCb = cb; return () => { subCb = null; }; },
    });
    const emittedSrcEvents = [];
    const unsubOverlay = overlaySrc.subscribe((evts) => emittedSrcEvents.push(...evts));
    await subCb({ conversationIds: ['conv-ln-1', 'conv-wx-g1'] });
    unsubOverlay();
    assert.equal(emittedSrcEvents.length, 2);
    assert.equal(emittedSrcEvents[0].avatarAssetId, 'line-override-av', 'Notification must prefer per-platform avatar override');
    assert.equal(emittedSrcEvents[0].platform, 'line');
    const formattedCards = overlaySrc.readEvents({ events: emittedSrcEvents });
    assert.equal(formattedCards[0].text, '[LINE] 佐伯玲奈给你发了1条消息');
    assert.equal(formattedCards[0].route, 'qq:line');
    assert.equal(formattedCards[0].conversationId, 'conv-ln-1');
    assert.equal(formattedCards[1].text, '[微信] 周末聚餐群发送了1条消息');
    assert.equal(formattedCards[1].route, 'qq:wechat');

    // Notification direct-open navigation intent (queued consume & live subscriber)
    setPendingChatOpenTarget({ platform: 'line', conversationId: 'conv-ln-1' });
    assert.equal(consumePendingChatOpenTarget('wechat'), '', 'Wrong platform must not consume target');
    assert.equal(consumePendingChatOpenTarget('line'), 'conv-ln-1');
    assert.equal(consumePendingChatOpenTarget('line'), '', 'Consumed target clears cleanly');
    const liveTargets = [];
    const unsubLiveTarget = subscribePendingChatOpenTarget((target) => {
        liveTargets.push(target);
        return true;
    });
    setPendingChatOpenTarget({ platform: 'kakaotalk', conversationId: 'conv-kt-9' });
    unsubLiveTarget();
    assert.equal(liveTargets.length, 1);
    assert.equal(liveTargets[0].conversationId, 'conv-kt-9');
    assert.equal(consumePendingChatOpenTarget('kakaotalk'), '', 'Handled live subscriber must consume immediately');

    // 15. Deep Story <-> Phone Immersion Bundle:
    //     - Exact Story AI floor counting (ignores user/system/hidden)
    //     - Per-conversation unread/read divider & platform-aware read receipts (off = byte-identical legacy)
    //     - Live status + anti-omniscience Worldbook entry (delta lifecycle, anti-hijack, lock-screen privacy, DND, mute, time jump, Swipe rollback, call summary, cross-save replacement)
    //     - Active live-chat anti-ghosting protection (online reply, post-call, floor change cold-start)
    //     - Show phone screen to story (append without overwriting draft, voice emotion tag stripping, multi-select sort, social post)
    //     - 5-platform WebAudio notification chime gating (off / DND / per-chat muted / enabled)
    const {
        UNREAD_DIVIDER_LINE,
        platformHasReadReceipts,
        buildConversationStatusMeta,
        buildLiveStatusWorldbookContent,
    } = await mod('modules/qq-v2/worldbook/live-status-worldbook.js');
    const {
        formatMessagesForStory,
        formatSocialPostForStory,
        insertTextIntoStoryComposer,
    } = await mod('modules/qq-v2/ui/show-to-story.js');
    const { canPlayNotificationChime } = await mod('modules/qq-v2/ui/sound-effects.js');

    // 15.1 Exact visible Story AI floor counting
    delete globalThis.__YUZI_PREVIEW_STORY_FLOOR__;
    const prevST = globalThis.SillyTavern;
    globalThis.SillyTavern = {
        getContext: () => ({
            chat: [
                { is_user: false, is_system: false, is_hidden: false, mes: 'Greeting' },
                { is_user: true, is_system: false, is_hidden: false, mes: 'User 1' },
                { is_user: false, is_system: true, is_hidden: false, mes: 'System note' },
                { is_user: false, is_system: false, is_hidden: true, mes: 'Hidden AI' },
                { is_user: false, is_system: false, is_hidden: false, mes: 'AI Reply 1' },
                { is_user: true, is_system: false, is_hidden: false, mes: 'User 2' },
                { is_user: false, is_system: false, is_hidden: false, mes: 'AI Reply 2' },
            ],
        }),
    };
    assert.equal(store.getCurrentStoryFloor(), 3, 'Must count ONLY visible Story AI turns (excluding user/system/hidden)');
    if (prevST === undefined) delete globalThis.SillyTavern;
    else globalThis.SillyTavern = prevST;

    // 15.2 Activity nullable integer safety (null must NOT coerce to 0!)
    store.patchConversationActivity(scopeA, 'conv-act-1', {
        arrivedFloor: 10,
        readUnrepliedFloor: 10,
        deferredFloor: 10,
    });
    assert.equal(store.getConversationActivity(scopeA, 'conv-act-1').readUnrepliedFloor, 10);
    store.patchConversationActivity(scopeA, 'conv-act-1', {
        readUnrepliedFloor: null,
        deferredFloor: null,
    });
    const clearedAct = store.getConversationActivity(scopeA, 'conv-act-1');
    assert.equal(clearedAct.readUnrepliedFloor, null, 'Clearing readUnrepliedFloor to null must NOT become 0');
    assert.equal(clearedAct.deferredFloor, null, 'Clearing deferredFloor to null must NOT become 0');
    assert.equal(clearedAct.arrivedFloor, 10);

    // 15.3 Per-conversation status meta & unread divider
    assert.equal(platformHasReadReceipts('line'), true);
    assert.equal(platformHasReadReceipts('whatsapp'), true);
    assert.equal(platformHasReadReceipts('kakaotalk'), true);
    assert.equal(platformHasReadReceipts('wechat'), false);
    assert.equal(platformHasReadReceipts('qq'), false);

    const sampleMsgs = [
        { messageId: 'm1', sequence: 1, senderType: 'self', senderId: '__self__', content: '明天几点见？' },
        { messageId: 'm2', sequence: 2, senderType: 'person', senderId: 'p1', content: '下午三点吧' },
        { messageId: 'm3', sequence: 3, senderType: 'person', senderId: 'p1', content: '对了记得带伞' },
        { messageId: 'm4', sequence: 4, senderType: 'person', senderId: 'p1', content: '外面开始下雨了' },
    ];
    // Off => empty (100% legacy byte-compatible)
    const metaOff = buildConversationStatusMeta({
        conversation: { conversationId: 'c1', kind: 'private', platform: 'line', unreadCount: 2 },
        messages: sampleMsgs,
        liveStatusEnabled: false,
    });
    assert.equal(metaOff.statusLine, '');
    assert.equal(metaOff.unreadDividerIndex, -1);

    // On + 2 unread incoming => divider strictly before index 2 (m3)
    const metaUnread = buildConversationStatusMeta({
        conversation: { conversationId: 'c1', kind: 'private', platform: 'line', unreadCount: 2 },
        messages: sampleMsgs,
        liveStatusEnabled: true,
    });
    assert.equal(metaUnread.unreadDividerIndex, 2);
    assert.equal(metaUnread.unreadSliceCount, 2);
    assert.ok(metaUnread.statusLine.includes('分界线以上均已读') && metaUnread.statusLine.includes('最新 2 条尚未查看'));

    // Unread count larger than trailing NPC slice must NEVER cross a self message!
    const metaNeverCrossSelf = buildConversationStatusMeta({
        conversation: { conversationId: 'c1', kind: 'private', platform: 'line', unreadCount: 99 },
        messages: sampleMsgs,
        liveStatusEnabled: true,
    });
    assert.equal(metaNeverCrossSelf.unreadDividerIndex, 1, 'Divider must stop right after self message m1');
    assert.equal(metaNeverCrossSelf.unreadSliceCount, 3);

    // Read-unreplied: LINE exposes read receipt, WeChat does NOT
    const metaLineRead = buildConversationStatusMeta({
        conversation: { conversationId: 'c1', kind: 'private', platform: 'line', unreadCount: 0 },
        messages: sampleMsgs,
        liveStatusEnabled: true,
    });
    assert.equal(metaLineRead.unreadDividerIndex, -1);
    assert.ok(metaLineRead.statusLine.includes('LINE') && metaLineRead.statusLine.includes('已读'));

    const metaWxRead = buildConversationStatusMeta({
        conversation: { conversationId: 'c2', kind: 'private', platform: 'wechat', unreadCount: 0 },
        messages: sampleMsgs,
        liveStatusEnabled: true,
    });
    assert.ok(metaWxRead.statusLine.includes('对方看不到是否已读'));

    // Group chat read-unreplied: silent unless @self / @all
    const metaGrpQuiet = buildConversationStatusMeta({
        conversation: { conversationId: 'g1', kind: 'group', platform: 'wechat', unreadCount: 0 },
        messages: [{ messageId: 'gm1', sequence: 1, senderType: 'person', senderId: 'p2', content: '哈哈哈' }],
        liveStatusEnabled: true,
    });
    assert.equal(metaGrpQuiet.statusLine, '', 'Normal group chat must never nag about read-unreplied');
    const metaGrpMention = buildConversationStatusMeta({
        conversation: { conversationId: 'g1', kind: 'group', platform: 'wechat', unreadCount: 0 },
        messages: [{ messageId: 'gm2', sequence: 2, senderType: 'person', senderId: 'p2', content: '@我 几点来', mentionIds: ['__self__'] }],
        liveStatusEnabled: true,
    });
    assert.ok(metaGrpMention.statusLine.includes('@ 主角'));

    // Deferred outgoing message
    const metaDeferred = buildConversationStatusMeta({
        conversation: { conversationId: 'c3', kind: 'private', platform: 'wechat', unreadCount: 0 },
        messages: [{ messageId: 'sm1', sequence: 1, senderType: 'self', senderId: '__self__', content: '在吗' }],
        presence: { deferred: { statusText: '开会中', createdAtFloor: 5, unlockAtFloor: 7 } },
        liveStatusEnabled: true,
    });
    assert.ok(metaDeferred.statusLine.includes('对方忙碌中尚未查看'));

    // 15.4 Live status + Anti-omniscience Worldbook entry lifecycle
    const baseConvs = [
        { conversationId: 'c-line', kind: 'private', status: 'active', platform: 'line', title: '佐伯玲奈', unreadCount: 2 },
        { conversationId: 'c-wx', kind: 'private', status: 'active', platform: 'wechat', title: '林晚', unreadCount: 0 },
        { conversationId: 'c-muted', kind: 'private', status: 'active', platform: 'qq', title: '水群好友', unreadCount: 3 },
    ];
    // Delta === 0 -> fresh buzz (no body text leaked!), muted stays silent, read-unreplied shows platform receipt
    const wbDelta0 = buildLiveStatusWorldbookContent({
        conversations: baseConvs,
        activityByConv: {
            'c-line': { arrivedFloor: 10, arrivedStoryTime: '2026-08-01 20:00', readUnrepliedFloor: null },
            'c-wx': { arrivedFloor: null, readUnrepliedFloor: 9 },
            'c-muted': { arrivedFloor: 10, arrivedStoryTime: '2026-08-01 20:00', readUnrepliedFloor: null },
        },
        convPrefsByConv: { 'c-muted': { muted: true } },
        callRecords: [{
            platform: 'line',
            contactName: '佐伯玲奈',
            mode: 'voice',
            status: 'answered',
            durationSec: 125,
            storyFloor: 10,
            transcript: [{ sender: '佐伯玲奈', isSelf: false, text: '明天车站见哦' }],
        }],
        currentFloor: 10,
        currentStoryTime: '2026-08-01 20:05',
        quietTurns: 3,
        dndMuted: false,
    });
    assert.ok(wbDelta0.includes('1. 信息隔离：'), 'Rule header always present');
    assert.ok(wbDelta0.includes('2. 严禁抢戏：'), 'Anti-hijack rule always present');
    assert.ok(wbDelta0.includes('【新震动】LINE「佐伯玲奈」刚发来 2 条未读'), 'Delta 0 must trigger 1-turn buzz');
    assert.ok(wbDelta0.includes('【静默未读】QQ「水群好友」有 3 条未读'), 'Muted chat must NEVER buzz');
    assert.ok(wbDelta0.includes('【静默·已读未回】微信「林晚」') && wbDelta0.includes('看不到是否已读'));
    assert.ok(wbDelta0.includes('【静默·刚结束通话】刚与「佐伯玲奈」结束 LINE 语音通话 02:05'));

    // Delta === 1 -> auto-demotes from buzz to quiet unread (NO repeat vibration!)
    const wbDelta1 = buildLiveStatusWorldbookContent({
        conversations: [baseConvs[0]],
        activityByConv: { 'c-line': { arrivedFloor: 10, arrivedStoryTime: '2026-08-01 20:00' } },
        currentFloor: 11,
        currentStoryTime: '2026-08-01 20:10',
        quietTurns: 3,
    });
    assert.ok(!wbDelta1.includes('- 【新震动】'), 'Delta >= 1 must NEVER repeat vibration');
    assert.ok(wbDelta1.includes('- 【静默未读】LINE「佐伯玲奈」'));

    // Delta > quietTurns -> omitted from [此刻状态], while [规则] remains constant!
    const wbExpired = buildLiveStatusWorldbookContent({
        conversations: [baseConvs[0]],
        activityByConv: { 'c-line': { arrivedFloor: 10, arrivedStoryTime: '2026-08-01 20:00' } },
        callRecords: [{ platform: 'line', contactName: '佐伯玲奈', mode: 'voice', status: 'answered', durationSec: 60, storyFloor: 10 }],
        currentFloor: 14,
        quietTurns: 3,
    });
    assert.ok(wbExpired.includes('[规则]') && !wbExpired.includes('[此刻状态]'), 'Expired items must drop cleanly while keeping anti-omniscience rules');

    // Legacy unread conversation without arrivedFloor (e.g. upgraded old save) must NEVER buzz forever
    const wbLegacyUnread = buildLiveStatusWorldbookContent({
        conversations: [{ conversationId: 'c-legacy', kind: 'private', status: 'active', platform: 'qq', title: '旧存档未读', unreadCount: 5 }],
        activityByConv: {},
        currentFloor: 20,
        quietTurns: 3,
    });
    assert.ok(!wbLegacyUnread.includes('- 【新震动】') && !wbLegacyUnread.includes('旧存档未读'), 'Legacy unread without arrivedFloor must never buzz infinitely');

    // Swipe / delete-floor rollback (currentFloor < arrivedFloor) clamps safely to delta=0
    const wbRewind = buildLiveStatusWorldbookContent({
        conversations: [baseConvs[0]],
        activityByConv: { 'c-line': { arrivedFloor: 10 } },
        currentFloor: 8,
        quietTurns: 3,
    });
    assert.ok(wbRewind.includes('- 【新震动】'), 'Rewound floor clamps safely without negative delta');

    // >= 12h story-time jump auto-demotes buzz to quiet
    const wbTimeJump = buildLiveStatusWorldbookContent({
        conversations: [baseConvs[0]],
        activityByConv: { 'c-line': { arrivedFloor: 10, arrivedStoryTime: '2026-08-01 20:00' } },
        currentFloor: 10,
        currentStoryTime: '2026-08-02 09:00',
        quietTurns: 3,
    });
    assert.ok(!wbTimeJump.includes('- 【新震动】') && wbTimeJump.includes('- 【静默未读】'), '>=12h jump must suppress buzz');

    // DND mode suppresses ALL buzzes & emits quiet DND status
    const wbDnd = buildLiveStatusWorldbookContent({
        conversations: [baseConvs[0]],
        activityByConv: { 'c-line': { arrivedFloor: 10 } },
        currentFloor: 10,
        quietTurns: 3,
        dndMuted: true,
    });
    assert.ok(!wbDnd.includes('- 【新震动】'));
    assert.ok(wbDnd.includes('勿扰静音收纳状态'));

    // Cross-save replacement in shared Worldbook (Save A -> Save B replaces single entry, zero duplicates!)
    const sharedBooks = new Map([['SharedBook', { entries: {} }]]);
    const liveProjSvc = createQQV2WorldbookProjectionService({
        repository: {
            getWorldbookProjectionData: async () => ({}),
            getWorldbookSettings: async () => ({ enabled: true, bookName: 'SharedBook', depth: 4 }),
            clearAllSelectedMessagesForInjection: async () => {},
            clearSelectedMessagesForInjection: async () => {},
            setMessagesSelectedForInjection: async () => {},
        },
        worldbookGateway: {
            loadBook: async (name) => sharedBooks.get(name) || null,
            saveBook: async (name, book) => { sharedBooks.set(name, JSON.parse(JSON.stringify(book))); },
        },
    });
    const saveARes = await liveProjSvc.syncLiveStatusEntry({ scopeId: 'save-A', enabled: true, content: '<yuzi>Save A Status</yuzi>' });
    assert.equal(saveARes.status, 'saved');
    const saveBRes = await liveProjSvc.syncLiveStatusEntry({ scopeId: 'save-B', enabled: true, content: '<yuzi>Save B Status</yuzi>' });
    assert.equal(saveBRes.status, 'saved');
    const sharedEntries = Object.values(sharedBooks.get('SharedBook').entries);
    assert.equal(sharedEntries.length, 1, 'Switching saves on shared Worldbook must replace cleanly with ZERO duplicates');
    assert.equal(sharedEntries[0].content, '<yuzi>Save B Status</yuzi>');
    assert.equal(sharedEntries[0].constant, true);
    const removeLiveRes = await liveProjSvc.syncLiveStatusEntry({ scopeId: 'save-B', enabled: false, content: '' });
    assert.equal(removeLiveRes.status, 'removed');
    assert.equal(Object.keys(sharedBooks.get('SharedBook').entries).length, 0);

    // 15.5 Active live-chat anti-ghosting protection (including configurable liveChatWindowMinutes)
    globalThis.__YUZI_PREVIEW_STORY_FLOOR__ = 20;
    store.updateGlobalUxSettings({ liveChatWindowMinutes: 10 });
    const touchBaseMs = Date.now();
    pacing.recordActiveOnlineTouch(scopeA, 'conv-live-1');
    assert.equal(pacing.isInActiveLiveChat(scopeA, 'conv-live-1', touchBaseMs + 5 * 60 * 1000), true);
    assert.equal(pacing.isInActiveLiveChat(scopeA, 'conv-live-1', touchBaseMs + 11 * 60 * 1000), false, 'Past 10 min must expire protection');
    assert.equal(
        pacing.buildRealisticPacingPromptRule(scopeA, 'conv-live-1'),
        pacing.REALISTIC_PACING_ACTIVE_CHAT_RULE,
        'Same floor + recent online interaction must activate anti-ghosting rule',
    );
    // Increase window to 25 minutes -> 20 min still protected, 26 min expired
    store.updateGlobalUxSettings({ liveChatWindowMinutes: 25 });
    assert.equal(pacing.isInActiveLiveChat(scopeA, 'conv-live-1', touchBaseMs + 20 * 60 * 1000), true);
    assert.equal(pacing.isInActiveLiveChat(scopeA, 'conv-live-1', touchBaseMs + 26 * 60 * 1000), false);
    // Setting window to 0 disables live-chat protection immediately
    store.updateGlobalUxSettings({ liveChatWindowMinutes: 0 });
    assert.equal(pacing.isInActiveLiveChat(scopeA, 'conv-live-1', touchBaseMs + 1000), false, '0 minutes must disable protection');
    store.updateGlobalUxSettings({ liveChatWindowMinutes: 10 });
    // Advance 1 story floor -> cold start (normal pacing rule)
    globalThis.__YUZI_PREVIEW_STORY_FLOOR__ = 21;
    assert.equal(pacing.isInActiveLiveChat(scopeA, 'conv-live-1'), false);
    assert.equal(
        pacing.buildRealisticPacingPromptRule(scopeA, 'conv-live-1'),
        pacing.REALISTIC_PACING_PROMPT_RULE,
    );

    // 15.5b Anti-unrealistic cross-platform group creation guard & real-acquaintance prompt rules
    const groupProText = JSON.stringify(grpProPreset);
    assert.ok(groupProText.includes('严禁把互不相识'), 'Group proactive prompt must explicitly forbid pulling strangers into a group');
    assert.ok(QQ_OUTPUT_PROTOCOLS.groupProactive.includes('严禁跨软件拉人'), 'Group protocol must forbid cross-platform group pulls');

    // Domain guard: pulling a QQ friend + LINE friend into a LINE group MUST throw group_member_platform_mismatch!
    const grpStore = createMemoryQQV2StateStore();
    const grpRepo = createQQV2Repository({ stateStore: grpStore });
    await grpRepo.ensureScope('grp-guard-scope');
    const fQq = await grpRepo.createPrivateConversation('grp-guard-scope', { name: '阿哲', platform: 'qq' });
    const fLn1 = await grpRepo.createPrivateConversation('grp-guard-scope', { name: '佐伯玲奈', platform: 'line' });
    const fLn2 = await grpRepo.createPrivateConversation('grp-guard-scope', { name: '天宫理奈', platform: 'line' });
    const grpPeopleMap = {
        [fQq.person.personId]: '阿哲',
        [fLn1.person.personId]: '佐伯玲奈',
        [fLn2.person.personId]: '天宫理奈',
    };
    const grpPeopleEntries = Object.entries(grpPeopleMap).map(([personId, formalName]) => [personId, { formalName }]);
    const crossParsed = parseQQResponse(
        '<qq>\n[platform|LINE]\n[new-group|跨次元群|佐伯玲奈|阿哲]\n[text|佐伯玲奈|拉了个群]\n</qq>',
        { scenario: 'group-proactive', people: grpPeopleEntries, conversations: [] },
    );
    await assert.rejects(
        () => grpRepo.applyAIActions('grp-guard-scope', crossParsed, {
            personReferences: { [fQq.person.personId]: fQq.person.personId, [fLn1.person.personId]: fLn1.person.personId },
            storyTime: '2026-08-01 20:00',
        }),
        (err) => err?.code === 'group_member_platform_mismatch',
        'Cross-platform group pull (LINE + QQ) must be hard-rejected by domain repository',
    );
    // Same-platform group pull (LINE + LINE -> LINE group) succeeds cleanly!
    const sameParsed = parseQQResponse(
        '<qq>\n[platform|LINE]\n[new-group|涩谷夜游小队|佐伯玲奈|天宫理奈]\n[text|佐伯玲奈|今晚集合时间在这里对一下]\n</qq>',
        { scenario: 'group-proactive', people: grpPeopleEntries, conversations: [] },
    );
    const sameRes = await grpRepo.applyAIActions('grp-guard-scope', sameParsed, {
        personReferences: { [fLn1.person.personId]: fLn1.person.personId, [fLn2.person.personId]: fLn2.person.personId },
        storyTime: '2026-08-01 20:00',
    });
    assert.equal(sameRes.createdConversationIds.length, 1);
    const createdGrpConv = await grpRepo.getConversation('grp-guard-scope', sameRes.createdConversationIds[0]);
    assert.equal(createdGrpConv.platform, 'line');

    // 15.6 Show phone screen to story (formatting + non-destructive append to #send_textarea)
    const formattedStory = formatMessagesForStory({
        platform: 'line',
        conversationTitle: '佐伯玲奈',
        isGroup: false,
        selfName: '陈默',
        messages: [
            { messageId: 's2', sequence: 2, senderType: 'person', senderId: 'p1', senderName: '佐伯玲奈', type: 'voice', content: '[happy] 下班一起吃拉面吧！', storyTime: '2026-08-01 18:30' },
            { messageId: 's1', sequence: 1, senderType: 'self', senderId: '__self__', type: 'transfer', content: '车费', transfer: { amount: 5000, currency: 'JPY', note: '车费' }, storyTime: '2026-08-01 18:28' },
        ],
    });
    assert.ok(formattedStory.includes('LINE里与「佐伯玲奈」的聊天界面'));
    assert.ok(!formattedStory.includes('[happy]'), 'Voice emotion tags must be stripped');
    assert.ok(formattedStory.includes('下班一起吃拉面吧！'));
    assert.ok(formattedStory.indexOf('[18:28] 陈默') < formattedStory.indexOf('[18:30] 佐伯玲奈'), 'Multi-select must sort chronologically by sequence');

    const formattedPost = formatSocialPostForStory({
        platform: 'wechat',
        post: { authorName: '林晚', text: '雨后的咖啡馆超舒服', imageDesc: '拿铁拉花与窗外雨景' },
    });
    assert.ok(formattedPost.includes('微信朋友圈') && formattedPost.includes('林晚') && formattedPost.includes('拿铁拉花与窗外雨景'));

    const dispatchedEvents = [];
    const fakeTextarea = {
        value: '我笑了一声，转身看着她。',
        focused: false,
        focus() { this.focused = true; },
        setSelectionRange() {},
        dispatchEvent(ev) { dispatchedEvents.push(ev.type); },
    };
    const fakeDoc = {
        querySelector: (sel) => (sel === '#send_textarea' ? fakeTextarea : null),
    };
    const insertRes = await insertTextIntoStoryComposer(formattedStory, { documentRef: fakeDoc });
    assert.equal(insertRes.ok, true);
    assert.equal(insertRes.mode, 'composer');
    assert.ok(fakeTextarea.value.startsWith('我笑了一声，转身看着她。\n（我拿出手机'), 'Must APPEND after existing draft, NEVER overwrite!');
    assert.equal(fakeTextarea.focused, true);
    assert.ok(dispatchedEvents.includes('input') && dispatchedEvents.includes('change'));

    // 15.7 Notification chime gating
    store.updateGlobalUxSettings({ notificationSoundEnabled: false, dndMuted: false });
    assert.equal(canPlayNotificationChime({ conversationMuted: false }), false, 'Sound off => silent');
    store.updateGlobalUxSettings({ notificationSoundEnabled: true, dndMuted: true });
    assert.equal(canPlayNotificationChime({ conversationMuted: false }), false, 'DND on => silent');
    store.updateGlobalUxSettings({ notificationSoundEnabled: true, dndMuted: false });
    assert.equal(canPlayNotificationChime({ conversationMuted: true }), false, 'Per-chat muted => silent');
    assert.equal(canPlayNotificationChime({ conversationMuted: false }), true, 'Sound on + not DND + not muted => audible');
    assert.equal(UNREAD_DIVIDER_LINE.includes('尚未查看'), true);

    // 15.8 Structured card/sticker/call semantic cleanup + durable call summary + social feed isolation + face-to-face prompt guard + 10-step spotlight tour
    const { formatQQV2MessageSemantic } = await mod('modules/qq-v2/domain/message-semantics.js');
    store.addCallRecord(scopeA, {
        callId: 'call_dur_1',
        platform: 'line',
        conversationId: 'conv-ln-1',
        contactName: '佐伯玲奈',
        mode: 'voice',
        status: 'answered',
        durationSec: 134,
        storyFloor: 10,
        transcript: [
            { sender: '我', isSelf: true, text: '明天下午几点见面？' },
            { sender: '佐伯玲奈', isSelf: false, text: '三点在涩谷八公像见吧' },
        ],
    });
    const callSemantic = formatQQV2MessageSemantic(
        { type: 'text', content: '[语音通话 · 02:14 | id:call_dur_1]' },
        { resolveCallSummary: (id) => store.summarizeCallRecordById(scopeA, id) },
    );
    assert.ok(!callSemantic.includes('call_dur_1'), 'Internal callId must NEVER leak to AI/worldbook');
    assert.ok(callSemantic.includes('语音通话（02:14，通话要点：') && callSemantic.includes('涩谷八公像见吧'), 'Call bubble must carry durable concise summary');
    assert.equal(
        formatQQV2MessageSemantic({ type: 'text', content: '[位置] 东京都银座咖啡馆' }),
        '[位置：东京都银座咖啡馆]',
    );
    assert.equal(
        formatQQV2MessageSemantic({ type: 'text', content: '[位置|银座咖啡馆|东京都中央区]' }),
        '[位置：银座咖啡馆（东京都中央区）]',
    );
    assert.equal(
        formatQQV2MessageSemantic({ type: 'text', content: '[礼物] ☕|星巴克拿铁|祝开心' }),
        '[礼物券：星巴克拿铁 - 祝开心]',
    );
    assert.equal(
        formatQQV2MessageSemantic({ type: 'text', content: '[礼物|星巴克拿铁|祝开心]' }),
        '[礼物券：星巴克拿铁 - 祝开心]',
    );
    assert.equal(
        formatQQV2MessageSemantic({ type: 'text', content: '[KT表情:peach-joy]' }),
        '[表情：开心]',
    );

    // 15.9 DND & per-chat mute suppress SillyTavern fullscreen popup notifications; social feed reacts filter cross-platform ghosts
    let dndSubCb = null;
    const dndOverlaySrc = createQQFullscreenOverlaySourceAdapter({
        getFacade: () => ({
            query: {
                async conversations() {
                    return {
                        ok: true,
                        conversations: [{
                            conversationId: 'conv-dnd-1',
                            kind: 'private',
                            status: 'active',
                            platform: 'line',
                            title: '佐伯玲奈',
                        }, {
                            conversationId: 'conv-muted-2',
                            kind: 'private',
                            status: 'active',
                            platform: 'wechat',
                            title: '免打扰群友',
                        }],
                    };
                },
            },
        }),
        subscribeProactiveMessages(cb) { dndSubCb = cb; return () => { dndSubCb = null; }; },
    });
    const dndEvents = [];
    const unsubDndOverlay = dndOverlaySrc.subscribe((evts) => dndEvents.push(...evts));
    store.updateGlobalUxSettings({ dndMuted: true });
    await dndSubCb({ scopeId: scopeA, conversationIds: ['conv-dnd-1'] });
    assert.equal(dndEvents.length, 0, 'DND mode must suppress SillyTavern floating popup notifications');
    store.updateGlobalUxSettings({ dndMuted: false });
    store.patchConvPrefs(scopeA, 'conv-muted-2', { muted: true });
    await dndSubCb({ scopeId: scopeA, conversationIds: ['conv-muted-2', 'conv-dnd-1'] });
    unsubDndOverlay();
    assert.equal(dndEvents.length, 1, 'Muted conversation must be filtered out while unmuted still notifies');
    assert.equal(dndEvents[0].conversationId, 'conv-dnd-1');

    // Cross-platform ghost likes/comments on WeChat Moments must be dropped
    const wxPost = store.addSocialPost(scopeA, { platform: 'wechat', authorName: '我', isSelf: true, text: '银座晚风', storyFloor: 20 });
    await feed.reactToUserSocialPost({
        scopeId: scopeA,
        post: wxPost,
        friends: [{ conversationId: 'c-wx-1', kind: 'private', formalName: '林晚', title: '林晚' }],
        facade: {
            intent: {
                async runAuxPrompt() {
                    return {
                        text: 'LIKE|林晚、佐伯玲奈、路人甲\nCOMMENT|佐伯玲奈|跨软件穿帮评论\nCOMMENT|林晚|我也刚路过银座！',
                    };
                },
            },
        },
        storyTime: '2026-08-01 20:30',
    });
    const updatedWxPost = store.listSocialPosts(scopeA, 'wechat').find((p) => p.postId === wxPost.postId);
    assert.deepEqual(updatedWxPost.likes, ['林晚'], 'Non-WeChat ghost likers must be stripped');
    assert.equal(updatedWxPost.comments.length, 1, 'Non-WeChat ghost commenters must be stripped');
    assert.equal(updatedWxPost.comments[0].authorName, '林晚');
    // Social feed worldbook isolation header
    store.updateGlobalUxSettings({ socialFeedEnabled: true, socialFeedSyncWorldbook: true });
    store.addSocialPost(scopeA, { platform: 'line', authorName: '佐伯玲奈', text: '晚风很舒服', storyFloor: 20 });
    const feedWithGuard = feed.buildSocialFeedWorldbookProjection(scopeA, 20);
    assert.ok(feedWithGuard.content.includes('[规则] 仅同软件互为好友的角色可见对应动态'), 'Social feed worldbook must include cross-platform isolation guard');
    // Face-to-face spatial awareness rule in both private & group proactive prompts
    assert.ok(JSON.stringify(privProPreset).includes('面对面待在一起'), 'Private proactive prompt must guard against face-to-face awkwardness');
    assert.ok(JSON.stringify(grpProPreset).includes('面对面共处一室'), 'Group proactive prompt must guard against face-to-face awkwardness');
    // 10-step spotlight tour covers DND/sound + live status + show-to-story
    assert.equal(guideMod.COMM_TOUR_STEPS.length, 10);
    assert.ok(guideMod.COMM_TOUR_STEPS.some((s) => s.id === 'hub-dnd-sound'));
    assert.ok(guideMod.COMM_TOUR_STEPS.some((s) => s.id === 'wb-live-status'));

    // Cleanup global test overrides
    store.updateGlobalUxSettings({
        pacingEnabled: false,
        socialFeedEnabled: true,
        chatWorldbookMaxTurns: 0,
        socialFeedSyncWorldbook: false,
        commGuideDismissed: false,
        liveStatusWorldbookEnabled: false,
        liveStatusQuietTurns: 3,
        dndMuted: false,
        notificationSoundEnabled: false,
    });
    store.deleteScopeUxState(scopeA);
    store.deleteScopeUxState(scopeB);
    delete globalThis.__YUZI_PREVIEW_STORY_FLOOR__;

    console.log('[check-multi-platform-ux-contract] all assertions passed');
}

main().catch((err) => {
    console.error('[check-multi-platform-ux-contract] FAILED:', err);
    process.exit(1);
});
