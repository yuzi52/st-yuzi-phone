import {
    getCurrentStoryFloor, getGlobalUxSettings, listDeferredConversations,
    patchConversationActivity, patchConversationPresence,
} from '../storage/ux-state-store.js';
import { isEligibleStoryReply } from '../domain/message-semantics.js';
import { resolveProactiveTurnsFields } from './global-runtime-settings.js';
import { asArray, asText } from './runtime-helpers.js';

/**
 * Serializes story-turn counting, deferred pacing unlocks, and proactive reply
 * queueing/retries per chat scope.
 */
export function createProactiveStoryScheduler({
    repository, proactiveService, requestService, syncLiveStatusForScope,
    getStoryTime, captureScopeSession, scopeSessionIsReady, random, logger,
}) {
    const proactiveStoryTasks = new Map();
    const proactiveRetryTasks = new Map();
    const proactiveRandom = typeof random === 'function' ? random : Math.random;

    const runProactiveStoryTask = (scopeId, operation) => {
        const task = (proactiveStoryTasks.get(scopeId) || Promise.resolve()).catch(() => {}).then(operation);
        proactiveStoryTasks.set(scopeId, task);
        const clearTask = () => { if (proactiveStoryTasks.get(scopeId) === task) proactiveStoryTasks.delete(scopeId); };
        task.then(clearTask, clearTask);
        return task;
    };

    const schedulePendingProactiveRetry = (scopeId) => {
        if (proactiveRetryTasks.has(scopeId) || typeof requestService.waitForIdle !== 'function') return;
        const retryToken = {};
        const retryTask = Promise.resolve().then(async () => {
            await requestService.waitForIdle();
            if (proactiveRetryTasks.get(scopeId)?.token !== retryToken) return;
            proactiveRetryTasks.delete(scopeId);
            const scopeSession = captureScopeSession(scopeId);
            if (!scopeSessionIsReady(scopeSession)) return;
            await runProactiveStoryTask(scopeId, () => enqueuePersistedDueProactive(scopeId, scopeSession, { retryWhenBusy: false }));
        }).catch((error) => {
            if (proactiveRetryTasks.get(scopeId)?.token === retryToken) proactiveRetryTasks.delete(scopeId);
            logger?.warn?.({ action: 'proactive.retry.failed', message: 'QQ 主动回复等待请求队列空闲后补跑失败', error, context: { scopeId } });
        });
        proactiveRetryTasks.set(scopeId, { token: retryToken, task: retryTask });
    };

    const pickProactiveTargetTurns = (minTurns, maxTurns) => (
        minTurns >= maxTurns ? minTurns : minTurns + Math.floor(Math.min(0.999999, Math.max(0, Number(proactiveRandom()) || 0)) * (maxTurns - minTurns + 1))
    );

    const resolveActiveProactiveTarget = (settings, progress) => {
        const turns = resolveProactiveTurnsFields(settings);
        const minTurns = turns.minTurns ?? turns.everyTurns;
        const maxTurns = turns.maxTurns ?? turns.everyTurns;
        if (minTurns >= maxTurns) return { minTurns, maxTurns, activeTarget: minTurns, hasRange: false };
        const savedTarget = Number(progress?.targetTurns);
        const activeTarget = Number.isInteger(savedTarget) && savedTarget >= minTurns && savedTarget <= maxTurns
            ? savedTarget
            : pickProactiveTargetTurns(minTurns, maxTurns);
        return { minTurns, maxTurns, activeTarget, hasRange: true };
    };

    async function enqueuePersistedDueProactive(scopeId, scopeSession, { retryWhenBusy = true } = {}) {
        if (!scopeSessionIsReady(scopeSession)) return;
        const [progress, settings] = await Promise.all([
            repository.getProactiveProgress(scopeId),
            proactiveService.getState(scopeId, { scopeSession }),
        ]);
        if (!scopeSessionIsReady(scopeSession)) return;
        const { minTurns, maxTurns, activeTarget, hasRange } = resolveActiveProactiveTarget(settings, progress);
        const counter = Number.isInteger(Number(progress?.counter)) ? Math.max(0, Number(progress.counter)) : 0;
        if (settings?.enabled !== true || !Number.isInteger(activeTarget) || activeTarget <= 0 || counter < activeTarget) return;

        const enqueueResult = await proactiveService.enqueueProactiveCycle({ scopeId, scopeSession });
        if (!scopeSessionIsReady(scopeSession)) return;
        logger?.debug?.({
            action: 'proactive.enqueue.result',
            message: enqueueResult?.queued === true ? 'QQ 主动回复已进入请求队列' : 'QQ 主动回复暂未进入请求队列',
            context: { scopeId, counter, everyTurns: activeTarget, minTurns, maxTurns, queued: enqueueResult?.queued === true, skipped: asText(enqueueResult?.skipped, 80) },
        });
        if (enqueueResult?.queued !== true) {
            if (retryWhenBusy && ['manual-pending', 'proactive-pending'].includes(asText(enqueueResult?.skipped, 80))) {
                schedulePendingProactiveRetry(scopeId);
            }
            return;
        }
        const remainingCounter = Math.max(0, counter - activeTarget);
        const nextTarget = hasRange ? pickProactiveTargetTurns(minTurns, maxTurns) : null;
        await repository.updateProactiveProgress(scopeId, { counter: remainingCounter, targetTurns: nextTarget }, { scopeSession });
        if (remainingCounter >= (nextTarget || minTurns)) schedulePendingProactiveRetry(scopeId);
    }

    const scheduleProactiveStoryReply = (facts) => {
        const scopeId = asText(facts?.scope?.scopeId, 512);
        const scopeSession = facts?.scopeSession;
        if (!scopeId || scopeSession?.isReady?.() !== true) return Promise.resolve();
        const storyMessages = asArray(facts?.storyMessages);
        const messageId = asText(facts?.messageId, 180);
        if (!isEligibleStoryReply(storyMessages.find((m) => asText(m?.messageId, 180) === messageId))) return Promise.resolve();
        const eligibleFloors = storyMessages.reduce((count, message) => count + Number(isEligibleStoryReply(message)), 0);
        const storyMessageKey = [messageId, storyMessages.length, eligibleFloors].join(':');
        return runProactiveStoryTask(scopeId, async () => {
            if (!scopeSessionIsReady(scopeSession)) return;
            const progress = await repository.getProactiveProgress(scopeId);
            if (!scopeSessionIsReady(scopeSession) || asText(progress?.lastStoryMessageKey, 512) === storyMessageKey) return;
            const uxNow = getGlobalUxSettings();
            const storyFloorNow = (uxNow.pacingEnabled === true || uxNow.liveStatusWorldbookEnabled === true)
                ? (getCurrentStoryFloor() || eligibleFloors)
                : 0;
            if (uxNow.pacingEnabled === true) {
                for (const item of listDeferredConversations(scopeId).filter((i) => storyFloorNow >= Number(i.presence?.deferred?.unlockAtFloor || 0))) {
                    patchConversationPresence(scopeId, item.conversationId, { status: 'online', statusText: '刚刚上线', deferred: null });
                    if (uxNow.liveStatusWorldbookEnabled === true) patchConversationActivity(scopeId, item.conversationId, { deferredFloor: null });
                    try { await requestService.retry({ scopeId, conversationId: item.conversationId }); } catch { /* ignore if nothing pending */ }
                }
            }
            if (uxNow.liveStatusWorldbookEnabled === true) {
                await syncLiveStatusForScope(scopeId, { scopeSession, currentFloor: storyFloorNow, storyTime: getStoryTime() });
            }
            if (!scopeSessionIsReady(scopeSession)) return;
            const settings = await proactiveService.getState(scopeId, { scopeSession });
            if (!scopeSessionIsReady(scopeSession)) return;
            if (settings?.enabled !== true) {
                await repository.updateProactiveProgress(scopeId, { lastStoryMessageKey: storyMessageKey }, { scopeSession });
                return;
            }
            const { minTurns, maxTurns, activeTarget, hasRange } = resolveActiveProactiveTarget(settings, progress);
            if (!Number.isInteger(activeTarget) || activeTarget <= 0) return;
            const nextCounter = (Number.isInteger(Number(progress?.counter)) ? Math.max(0, Number(progress.counter)) : 0) + 1;
            await repository.updateProactiveProgress(scopeId, {
                counter: nextCounter, lastStoryMessageKey: storyMessageKey, targetTurns: hasRange ? activeTarget : null,
            }, { scopeSession });
            logger?.debug?.({
                action: 'proactive.counter.advanced', message: 'QQ 主动回复轮次已推进',
                context: { scopeId, messageId, counter: nextCounter, everyTurns: activeTarget, minTurns, maxTurns, due: nextCounter >= activeTarget },
            });
            if (scopeSessionIsReady(scopeSession) && nextCounter >= activeTarget) await enqueuePersistedDueProactive(scopeId, scopeSession);
        });
    };

    return Object.freeze({
        runProactiveStoryTask,
        enqueuePersistedDueProactive,
        scheduleProactiveStoryReply,
        clearScope(scopeId) {
            proactiveStoryTasks.delete(scopeId);
            proactiveRetryTasks.delete(scopeId);
        },
        clearAll() {
            proactiveStoryTasks.clear();
            proactiveRetryTasks.clear();
        },
    });
}
