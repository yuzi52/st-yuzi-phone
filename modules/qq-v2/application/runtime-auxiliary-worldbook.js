import {
    getConvPrefs, getConversationPresence, getCurrentStoryFloor, getGlobalUxSettings,
    listCallRecords, listConversationActivities,
} from '../storage/ux-state-store.js';
import { buildLiveStatusWorldbookContent } from '../worldbook/live-status-worldbook.js';
import { buildSocialFeedWorldbookProjection } from '../prompt/social-feed-prompt.js';
import { asText } from './runtime-helpers.js';

/**
 * Coordinates auxiliary worldbook entries (live status & social feed projections)
 * on behalf of the QQ v2 production runtime.
 */
export function createAuxiliaryWorldbookSync({
    projectionService, repository, resolveWorldbookSettings, runActiveWorldbookMutation, getStoryTime,
}) {
    const syncAuxiliaryWorldbookEntry = async (methodName, scopeId, {
        scopeSession = null, bookName = '', allowTransition = false, enabled, content,
    }) => runActiveWorldbookMutation(scopeId, (activeSession) => projectionService[methodName]({
        scopeId, scopeSession: activeSession, bookName, enabled, content,
    }), { scopeSession, allowTransition }).catch(() => ({ status: 'skipped' }));

    const syncLiveStatusForScope = async (scopeId, {
        scopeSession = null, currentFloor = getCurrentStoryFloor(), storyTime = '', forceCleanup = false, bookName = '',
    } = {}) => {
        if (typeof projectionService.syncLiveStatusEntry !== 'function') return { status: 'skipped' };
        const uxNow = getGlobalUxSettings();
        if (!uxNow.liveStatusWorldbookEnabled && !forceCleanup) return { status: 'skipped' };
        const wbSettings = await resolveWorldbookSettings(scopeId, { scopeSession }).catch(() => null);
        if (!uxNow.liveStatusWorldbookEnabled || wbSettings?.enabled !== true) {
            return syncAuxiliaryWorldbookEntry('syncLiveStatusEntry', scopeId, { scopeSession, bookName, enabled: false, content: '' });
        }
        const conversations = await repository.listConversations(scopeId, { includeTitles: true }).catch(() => []);
        // 旧仓储不返回标题时，仍按人物真名或群名补齐。
        const enriched = conversations.every((conv) => typeof conv.title === 'string') ? conversations
            : await Promise.all(conversations.map(async (conv) => {
                const name = conv.kind === 'group'
                    ? (await repository.getGroup(scopeId, conv.groupId).catch(() => null))?.name
                    : (await repository.getPerson(scopeId, conv.personId).catch(() => null))?.formalName;
                return { ...conv, title: asText(name, 120) };
            }));
        const presenceByConv = {};
        const convPrefsByConv = {};
        for (const c of enriched) {
            if (uxNow.pacingEnabled === true) presenceByConv[c.conversationId] = getConversationPresence(scopeId, c.conversationId);
            convPrefsByConv[c.conversationId] = getConvPrefs(scopeId, c.conversationId);
        }
        const content = buildLiveStatusWorldbookContent({
            conversations: enriched,
            presenceByConv,
            activityByConv: listConversationActivities(scopeId),
            convPrefsByConv,
            callRecords: listCallRecords(scopeId),
            currentFloor,
            currentStoryTime: storyTime || getStoryTime(),
            quietTurns: uxNow.liveStatusQuietTurns,
            dndMuted: uxNow.dndMuted,
            pacingEnabled: uxNow.pacingEnabled === true,
            userChatEnabled: uxNow.liveStatusUserChatEnabled === true,
            fallbackChannelName: wbSettings?.channelName || 'QQ',
        });
        return syncAuxiliaryWorldbookEntry('syncLiveStatusEntry', scopeId, { scopeSession, bookName, enabled: true, content });
    };

    const syncSocialFeedForScope = async (scopeId, {
        scopeSession = null, forceCleanup = false, bookName = '', allowTransition = false,
    } = {}) => {
        if (typeof projectionService.syncSocialFeedEntry !== 'function') return { status: 'skipped' };
        const uxNow = getGlobalUxSettings();
        const syncActive = uxNow.socialFeedEnabled === true && uxNow.socialFeedSyncWorldbook === true;
        if (!syncActive && !forceCleanup) return { status: 'skipped' };
        const wbSettings = await resolveWorldbookSettings(scopeId, { scopeSession }).catch(() => null);
        if (!syncActive || wbSettings?.enabled !== true) {
            return syncAuxiliaryWorldbookEntry('syncSocialFeedEntry', scopeId, { scopeSession, bookName, allowTransition, enabled: false, content: '' });
        }
        const projection = buildSocialFeedWorldbookProjection(scopeId);
        return syncAuxiliaryWorldbookEntry('syncSocialFeedEntry', scopeId, {
            scopeSession, bookName, allowTransition, enabled: projection.enabled === true && Boolean(projection.content), content: projection.content,
        });
    };

    return Object.freeze({
        syncAuxiliaryWorldbookEntry,
        syncLiveStatusForScope,
        syncSocialFeedForScope,
    });
}
