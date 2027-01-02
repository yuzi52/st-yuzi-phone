import { t } from '../i18n/index.js';
import { Logger } from '../error-handler.js';
import { createRuntimeScope } from '../runtime-manager.js';
import { ensureTableUpdateListenerCurrent, subscribeTableUpdate } from '../phone-core/callbacks.js';
import {
    onGenerationStarted,
    onMessageReceived,
    onCharacterMessageRendered,
    onMessageSent,
    onMessageDeleted,
    onMessageSwiped,
    onChatChanged,
} from '../integration/event-bridge.js';
import { getFreshSillyTavernContext } from '../integration/context-bridge.js';
import { getTavernHelper } from '../integration/tavern-helper-bridge.js';
import { TABLE_UPDATE_REVIEW_DEBOUNCE_MS } from './constants.js';
import { createTableUpdateReviewFloorWindow, getCurrentReviewFloorWindow, resolveReviewFloorId } from './floor-window.js';
import {
    cloneRawTableSnapshot,
    hasRequiredChangedRawTableSnapshot,
    isCompleteRawTableSnapshot,
    mergeTableUpdatePayload,
    normalizeTableSnapshot,
    readCurrentRawTableSnapshot,
    readCurrentTableSnapshot,
    selectChangedRawTableSnapshot,
} from './snapshot.js';
import { resetReviewState, setReviewState, setUnupdatedFloorCount } from './store.js';
import { createTableUpdateReviewSession } from './session.js';
import { publishTableUpdateReviewResult } from './result-channel.js';

const logger = Logger.withScope({ scope: 'table-update-review/service', feature: 'table-update-review' });
const SUBSCRIPTION_RETRY_DELAYS_MS = Object.freeze([1000, 2000, 5000]);
const SUBSCRIPTION_HEALTH_CHECK_INTERVAL_MS = 30000;
// 只保存观察到的更新锚点，不复制数据库逐表历史，也不按事件次数累加。
const UPDATE_GAP_ANCHOR_KEY = 'yuziTableUpdateReviewAnchor';
const isAiFloorMessage = message => !!message && message.is_user !== true && message.is_system !== true;
const readFloorStamp = message => String(message?.send_date ?? '');
const readFloorSwipe = message => Number(message?.swipe_id) || 0;

function readUnupdatedFloorCount(context) {
    const chat = context?.chat;
    const anchor = context?.chatMetadata?.[UPDATE_GAP_ANCHOR_KEY];
    if (!Array.isArray(chat) || !Number.isInteger(anchor?.floorId) || anchor.floorId < 0) return null;
    const message = chat[anchor.floorId];
    // 删除/换分支使锚点失效时显示未知，不把另一条回复误认为已更新。
    if (!isAiFloorMessage(message) || readFloorStamp(message) !== anchor.sendDate || readFloorSwipe(message) !== anchor.swipeId) return null;
    let count = 0;
    for (let index = anchor.floorId + 1; index < chat.length; index++) {
        if (isAiFloorMessage(chat[index])) count++;
    }
    return count;
}

function recordTableUpdateFloor(context, floorId) {
    const message = context?.chat?.[floorId];
    const metadata = context?.chatMetadata;
    if (!Number.isInteger(floorId) || floorId < 0 || !isAiFloorMessage(message) || !metadata || typeof metadata !== 'object') return;
    const anchor = { floorId, sendDate: readFloorStamp(message), swipeId: readFloorSwipe(message) };
    const previous = metadata[UPDATE_GAP_ANCHOR_KEY];
    if (previous?.floorId === anchor.floorId && previous.sendDate === anchor.sendDate && previous.swipeId === anchor.swipeId) return;
    metadata[UPDATE_GAP_ANCHOR_KEY] = anchor;
    // 复用宿主的聊天元数据保存；存储失败不能打断审核数据链。
    const failed = error => Logger.warn('[玉子手机] 保存审核更新楼层记录失败:', error);
    try { Promise.resolve(context.saveMetadataDebounced?.()).catch(failed); } catch (error) { failed(error); }
    return true;
}

function normalizeChatKey(value) {
    return String(value ?? '').trim();
}

function readCurrentChatKey() {
    const helper = getTavernHelper({ silent: true });
    const candidates = [
        helper?.chatId,
        helper?.chat_id,
        helper?.currentChatId,
        helper?.chatName,
        helper?.chat,
        globalThis?.chat_metadata?.main_chat,
    ];
    return normalizeChatKey(candidates.find(candidate => normalizeChatKey(candidate)));
}

const defaultDeps = Object.freeze({
    getContext: getFreshSillyTavernContext,
    createRuntimeScope: () => createRuntimeScope('table-update-review-service'),
    createFloorWindow: createTableUpdateReviewFloorWindow,
    createSession: createTableUpdateReviewSession,
    readSnapshot: readCurrentTableSnapshot,
    readRawSnapshot: readCurrentRawTableSnapshot,
    normalizeSnapshot: normalizeTableSnapshot,
    mergeUpdatePayload: (payload, currentRawSnapshot, lastCompleteRawSnapshot) => (
        mergeTableUpdatePayload(payload, currentRawSnapshot, lastCompleteRawSnapshot, { reuseOwnedBase: true })
    ),
    cloneRawSnapshot: cloneRawTableSnapshot,
    selectChangedRawSnapshot: selectChangedRawTableSnapshot,
    hasRequiredChangedRawSnapshot: hasRequiredChangedRawTableSnapshot,
    isCompleteRawSnapshot: isCompleteRawTableSnapshot,
    publishResult: publishTableUpdateReviewResult,
    subscribeTableUpdate,
    ensureTableUpdateListenerCurrent,
    readCurrentChatKey,
    onGenerationStarted,
    onMessageReceived,
    onCharacterMessageRendered,
    onMessageSent,
    onMessageDeleted,
    onMessageSwiped,
    onChatChanged,
});

let runtime = null;
let floorWindow = null;
let reviewSession = null;
let debounceTimer = null;
let subscriptionRetryTimer = null;
let subscriptionRetryAttempt = 0;
let subscriptionHealthTimer = null;
let subscriptionHealthCheckCount = 0;
let lastSubscriptionHealthCheckAt = 0;
let lastSubscriptionHealthCheckOk = null;
let lastSubscriptionHealthCheckReason = '';
let unsubscribeTableUpdate = null;
let isRefreshing = false;
let pendingRawSnapshot = null;
let lastCompleteRawSnapshot = null;
let currentChatKey = '';
let deps = { ...defaultDeps };

function buildErrorPayload(error) {
    return {
        status: 'error',
        message: t("读取本楼表格更新失败"),
        unupdatedFloorCount: readUnupdatedFloorCount(deps.getContext()),
        error: {
            name: String(error?.name || 'Error'),
            message: String(error?.message || error || t("未知错误")),
        },
        tables: [],
        tableCount: 0,
        changeCount: 0,
    };
}

function clearPendingRefresh() {
    if (!runtime || debounceTimer === null) return;
    runtime.clearTimeout(debounceTimer);
    debounceTimer = null;
}

function clearSubscriptionRetry(resetBackoff = true) {
    if (resetBackoff) subscriptionRetryAttempt = 0;
    if (!runtime || subscriptionRetryTimer === null) return;
    runtime.clearTimeout(subscriptionRetryTimer);
    subscriptionRetryTimer = null;
}

function clearSubscriptionHealthCheck() {
    if (!runtime || subscriptionHealthTimer === null) return;
    runtime.clearTimeout(subscriptionHealthTimer);
    subscriptionHealthTimer = null;
}

function clearPendingPayloads() {
    pendingRawSnapshot = null;
}

function readRawSnapshot() {
    const rawSnapshot = deps.readRawSnapshot();
    if (!deps.isCompleteRawSnapshot(rawSnapshot)) return rawSnapshot;
    lastCompleteRawSnapshot = deps.cloneRawSnapshot(rawSnapshot);
    return lastCompleteRawSnapshot;
}

function readNormalizedSnapshot() {
    return deps.normalizeSnapshot(readRawSnapshot());
}

function publishReviewState(reviewState, rawSnapshot = null) {
    if (!reviewState) return false;
    const committedState = setReviewState({
        ...reviewState,
        chatKey: currentChatKey,
        unupdatedFloorCount: readUnupdatedFloorCount(deps.getContext()),
        status: reviewState.changeCount > 0 ? 'ready' : 'empty',
        message: reviewState.changeCount > 0 ? reviewState.message : t("这一楼没有表格更新"),
    });
    if (!committedState.sessionKey) return false;

    if (committedState.status === 'empty') {
        return deps.publishResult(committedState) === true;
    }

    const changedSnapshot = deps.selectChangedRawSnapshot(
        rawSnapshot,
        committedState.tables,
    );
    if (!deps.hasRequiredChangedRawSnapshot(
        changedSnapshot,
        committedState.tables,
    )) {
        logger.warn({
            action: 'result.invalid-changed-snapshot',
            message: '审核结果缺少 insert/update 表的权威快照，保留待处理数据且不发布 ready',
            context: {
                sessionKey: committedState.sessionKey,
                sheetKeys: committedState.tables.map(table => table.sheetKey),
            },
        });
        return false;
    }

    return deps.publishResult({ ...committedState, changedSnapshot }) === true;
}


function computeAndPublish(reason = 'manual') {
    if (!reviewSession || isRefreshing) return false;
    isRefreshing = true;
    try {
        const rawSnapshot = pendingRawSnapshot === null
            ? readRawSnapshot()
            : pendingRawSnapshot;
        // 差异计算与发布共用这份原始快照；会话需要时才逐行整理。
        const reviewState = reviewSession.applyTableUpdate(reason, () => deps.normalizeSnapshot(rawSnapshot));
        if (publishReviewState(reviewState, rawSnapshot)) {
            clearPendingPayloads();
            return true;
        }
        return false;
    } catch (error) {
        logger.warn({ action: 'refresh.failed', message: '审核服务刷新失败', error, context: { reason } });
        setReviewState(buildErrorPayload(error));
        return false;
    } finally {
        isRefreshing = false;
    }
}

function scheduleRefresh(reason = 'table-update') {
    if (!runtime || runtime.isDisposed?.()) return false;
    clearPendingRefresh();
    debounceTimer = runtime.setTimeout(() => {
        debounceTimer = null;
        computeAndPublish(reason);
    }, TABLE_UPDATE_REVIEW_DEBOUNCE_MS);
    return true;
}

function handleTableUpdate(event) {
    let currentRawSnapshot = null;
    if (!deps.isCompleteRawSnapshot(event)) {
        if (pendingRawSnapshot !== null) {
            currentRawSnapshot = pendingRawSnapshot;
        } else {
            try {
                currentRawSnapshot = readRawSnapshot();
            } catch (error) {
                logger.debug({
                    action: 'table-update.payload-fallback',
                    message: '当前完整快照暂不可读，改用最近完整快照合并 table-update payload',
                    error,
                });
            }
        }
    }
    pendingRawSnapshot = deps.mergeUpdatePayload(
        event,
        currentRawSnapshot,
        lastCompleteRawSnapshot,
    );
    const complete = deps.isCompleteRawSnapshot(pendingRawSnapshot);
    if (complete) lastCompleteRawSnapshot = pendingRawSnapshot;
    const session = reviewSession?.getReviewSessionStatus?.();
    const context = deps.getContext();
    // 回调抵达时就记录所属楼，不能等审核防抖后再误记到下一条 AI 回复。
    if (session?.receivingOpen && complete
        && recordTableUpdateFloor(context, session.activeFloor?.floorId)) {
        setUnupdatedFloorCount(readUnupdatedFloorCount(context));
    }

    scheduleRefresh(String(event?.type || 'table-update'));
}

function scheduleSubscriptionRetry() {
    if (!runtime
        || runtime.isDisposed?.()
        || unsubscribeTableUpdate
        || subscriptionRetryTimer !== null) {
        return false;
    }
    const delayIndex = Math.min(
        subscriptionRetryAttempt,
        SUBSCRIPTION_RETRY_DELAYS_MS.length - 1,
    );
    const delayMs = SUBSCRIPTION_RETRY_DELAYS_MS[delayIndex];
    subscriptionRetryAttempt += 1;
    subscriptionRetryTimer = runtime.setTimeout(() => {
        subscriptionRetryTimer = null;
        ensureTableUpdateSubscription();
    }, delayMs);
    return true;
}

function scheduleSubscriptionHealthCheck() {
    if (!runtime
        || runtime.isDisposed?.()
        || typeof unsubscribeTableUpdate !== 'function'
        || subscriptionHealthTimer !== null) {
        return false;
    }
    subscriptionHealthTimer = runtime.setTimeout(() => {
        subscriptionHealthTimer = null;
        runSubscriptionHealthCheck('interval');
    }, SUBSCRIPTION_HEALTH_CHECK_INTERVAL_MS);
    return true;
}

function runSubscriptionHealthCheck(reason = 'manual') {
    if (!runtime
        || runtime.isDisposed?.()
        || typeof unsubscribeTableUpdate !== 'function') {
        return false;
    }

    subscriptionHealthCheckCount += 1;
    lastSubscriptionHealthCheckAt = Date.now();
    lastSubscriptionHealthCheckReason = String(reason || 'manual');
    try {
        lastSubscriptionHealthCheckOk = deps.ensureTableUpdateListenerCurrent() === true;
    } catch (error) {
        lastSubscriptionHealthCheckOk = false;
        logger.warn({
            action: 'table-update.subscription-health',
            message: '审核服务检查表格更新 broker 绑定失败',
            error,
            context: { reason: lastSubscriptionHealthCheckReason },
        });
    }
    scheduleSubscriptionHealthCheck();
    return lastSubscriptionHealthCheckOk;
}

function ensureTableUpdateSubscription() {
    if (!runtime || runtime.isDisposed?.()) return false;
    if (typeof unsubscribeTableUpdate === 'function') {
        scheduleSubscriptionHealthCheck();
        return true;
    }

    let unsubscribe = null;
    try {
        unsubscribe = deps.subscribeTableUpdate(handleTableUpdate);
    } catch (error) {
        logger.warn({
            action: 'table-update.subscribe',
            message: '审核服务表格更新订阅失败，将等待恢复',
            error,
        });
    }
    if (typeof unsubscribe !== 'function') {
        scheduleSubscriptionRetry();
        return false;
    }

    unsubscribeTableUpdate = unsubscribe;
    clearSubscriptionRetry();
    scheduleSubscriptionHealthCheck();
    return true;
}

function registerAsyncCleanup(promise) {
    let active = true;
    let cleanup = null;
    runtime?.registerCleanup?.(() => {
        active = false;
        try { cleanup?.(); } catch {}
    });
    Promise.resolve(promise)
        .then((unsubscribe) => {
            cleanup = typeof unsubscribe === 'function' ? unsubscribe : null;
            if (!active) cleanup?.();
        })
        .catch((error) => logger.warn({ action: 'event.subscribe', message: '审核服务事件订阅失败', error }));
}

function resetPendingReview() {
    resetReviewState(t("正在等待本楼的表格更新"), {
        chatKey: currentChatKey,
        unupdatedFloorCount: readUnupdatedFloorCount(deps.getContext()),
    });
}

function handleGenerationStarted() {
    try {
        reviewSession?.beginPreSnapshot('generation-started', readNormalizedSnapshot());
        resetPendingReview();
    } catch (error) {
        logger.warn({ action: 'generation-started.failed', message: '捕获 AI 回复前快照失败', error });
        setReviewState(buildErrorPayload(error));
    }
}

function handleAiFloor(payload, reason) {
    try {
        if (reviewSession) {
            const floorId = resolveReviewFloorId(payload);
            const floor = { floorId, messageRef: String(floorId >= 0 ? floorId : payload?.messageId ?? payload?.id ?? 'unknown') };
            const previousKey = reviewSession.getReviewSessionStatus?.()?.sessionKey;
            let readFallback = false;
            const session = reviewSession.openAiFloor(floor, reason, () => {
                readFallback = true;
                return readNormalizedSnapshot();
            });
            if (session?.sessionKey && session.sessionKey === previousKey) return;
            // 即使已有生成前基准，新楼仍需保留最近一次完整数据供单表通知合并。
            if (!readFallback) readRawSnapshot();
        }
        resetPendingReview();
    } catch (error) {
        logger.warn({ action: 'ai-floor.failed', message: '建立 AI 楼审核会话失败', error, context: { reason } });
        setReviewState(buildErrorPayload(error));
    }
}

function handleMessageHistoryChanged() {
    setUnupdatedFloorCount(readUnupdatedFloorCount(deps.getContext()));
}

function handleMessageSent() {
    reviewSession?.closeReceivingWindow('message-sent');
}

function handleChatChanged(chatId) {
    clearPendingRefresh();
    clearSubscriptionRetry();
    clearSubscriptionHealthCheck();
    clearPendingPayloads();
    lastCompleteRawSnapshot = null;
    currentChatKey = normalizeChatKey(chatId)
        || normalizeChatKey(deps.readCurrentChatKey?.());
    reviewSession?.resetReviewSession('chat-changed');
    resetPendingReview();
    if (typeof unsubscribeTableUpdate === 'function') {
        runSubscriptionHealthCheck('chat-changed');
    } else {
        ensureTableUpdateSubscription();
    }
}

export function startTableUpdateReviewService(options = {}) {
    if (runtime && !runtime.isDisposed?.()) {
        if (subscriptionRetryTimer !== null) return false;
        return ensureTableUpdateSubscription();
    }

    deps = { ...defaultDeps, ...options };
    currentChatKey = normalizeChatKey(deps.readCurrentChatKey?.());
    runtime = deps.createRuntimeScope();
    runtime.registerCleanup(() => {
        clearPendingPayloads();
        const unsubscribe = unsubscribeTableUpdate;
        unsubscribeTableUpdate = null;
        try { unsubscribe?.(); } catch {}
    });
    floorWindow = deps.createFloorWindow(runtime);
    reviewSession = deps.createSession({
        readSnapshot: () => (
            typeof deps.readRawSnapshot === 'function'
                ? readNormalizedSnapshot()
                : deps.readSnapshot()
        ),
    });

    registerAsyncCleanup(deps.onGenerationStarted(handleGenerationStarted));
    registerAsyncCleanup(deps.onMessageReceived((payload) => handleAiFloor(payload, 'message-received')));
    registerAsyncCleanup(deps.onCharacterMessageRendered((payload) => handleAiFloor(payload, 'character-message-rendered')));
    registerAsyncCleanup(deps.onMessageSent(handleMessageSent));
    registerAsyncCleanup(deps.onMessageDeleted(handleMessageHistoryChanged));
    registerAsyncCleanup(deps.onMessageSwiped(handleMessageHistoryChanged));
    registerAsyncCleanup(deps.onChatChanged(handleChatChanged));

    const subscribed = ensureTableUpdateSubscription();

    resetPendingReview();
    logger.debug({
        action: 'service.start',
        message: subscribed ? '表格更新审核服务已启动' : '表格更新审核服务等待数据库回调可用',
    });
    return subscribed;
}

export function stopTableUpdateReviewService() {
    if (!runtime) return false;
    clearPendingRefresh();
    clearSubscriptionRetry();
    clearSubscriptionHealthCheck();
    try { floorWindow?.dispose?.(); } catch {}
    floorWindow = null;
    reviewSession?.resetReviewSession('service-stopped');
    reviewSession = null;
    runtime.dispose();
    runtime = null;
    subscriptionHealthCheckCount = 0;
    lastSubscriptionHealthCheckAt = 0;
    lastSubscriptionHealthCheckOk = null;
    lastSubscriptionHealthCheckReason = '';
    lastCompleteRawSnapshot = null;
    currentChatKey = '';
    deps = { ...defaultDeps };
    isRefreshing = false;
    resetReviewState(t("审核服务已停止"));
    logger.debug({ action: 'service.stop', message: '表格更新审核服务已停止' });
    return true;
}

export function getTableUpdateReviewServiceStatus() {
    return {
        running: !!runtime && !runtime.isDisposed?.(),
        session: reviewSession?.getReviewSessionStatus?.() || null,
        floorWindow: getCurrentReviewFloorWindow(),
        refreshing: isRefreshing,
        tableUpdateSubscribed: typeof unsubscribeTableUpdate === 'function',
        subscriptionStatus: typeof unsubscribeTableUpdate === 'function' ? 'ready' : 'waiting',
        subscriptionRetryAttempt,
        hasSubscriptionRetryTimer: subscriptionRetryTimer !== null,
        hasSubscriptionHealthTimer: subscriptionHealthTimer !== null,
        subscriptionHealthCheckIntervalMs: SUBSCRIPTION_HEALTH_CHECK_INTERVAL_MS,
        subscriptionHealthCheckCount,
        lastSubscriptionHealthCheckAt,
        lastSubscriptionHealthCheckOk,
        lastSubscriptionHealthCheckReason,
        currentChatKey,
    };
}
