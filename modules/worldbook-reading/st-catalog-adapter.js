import {
    getCurrentCharacterWorldbooks,
    getCurrentChatWorldbook,
    getWorldbookNames,
    getWorldbook,
} from '../integration/tavern-helper-bridge.js';
import { onChatChanged, onWorldInfoUpdated } from '../integration/event-bridge.js';
import { getFreshSillyTavernContext } from '../integration/context-bridge.js';
import { resolveChatScope } from '../integration/chat-identity.js';
import { t } from '../i18n/index.js';
import { normalizeReadingSource, resolveReadingBooks, uniqueBookNames } from './sources.js';
import {
    getPhoneSettings,
    normalizeWorldbookReadingSelectionSettings,
    normalizeWorldbookReadingBlockedKeywordsSettings,
    savePhoneSetting,
} from '../settings.js';
import { createWorldbookReadingCatalog } from './catalog.js';

export function createSillyTavernWorldbookReadingCatalog(overrides = {}) {
    const deps = {
        getCurrentCharacterWorldbooks,
        getCurrentChatWorldbook,
        getWorldbookNames,
        getContext: getFreshSillyTavernContext,
        getWorldbook,
        getPhoneSettings,
        savePhoneSetting,
        onChatChanged,
        onWorldInfoUpdated,
        ...overrides,
    };

    const currentChatKey = (expected, session) => {
        const chatKey = resolveChatScope(deps.getContext())?.scopeId || '';
        if ((expected !== undefined && chatKey !== expected) || session?.isCurrent?.() === false
            || (session?.scopeId && session.scopeId !== chatKey.slice(0, 512))) {
            throw new Error(t('聊天已切换，请重新选择世界书'));
        }
        return chatKey;
    };
    return createWorldbookReadingCatalog({
        source: {
            async load(request = {}) {
                const chatKey = currentChatKey(undefined, request.scopeSession);
                const readingSource = normalizeReadingSource(deps.getPhoneSettings()?.worldbookReadingSources?.[chatKey]);
                const options = { strict: true, silent: true, request };
                const result = await resolveReadingBooks(readingSource, deps, options);
                currentChatKey(chatKey, request.scopeSession);
                return { chatKey, readingSource, ...result };
            },
            async listBookNames() {
                return uniqueBookNames(await deps.getWorldbookNames({ strict: true, silent: true }));
            },
            setSource(chatKey, choice) {
                if (!chatKey) throw new Error(t('请先打开一个酒馆聊天'));
                currentChatKey(chatKey);
                const sources = { ...deps.getPhoneSettings()?.worldbookReadingSources };
                const next = normalizeReadingSource(choice);
                if (next.mode !== choice?.mode) throw new Error(t('请至少选择一本世界书'));
                if (next.mode === 'character') delete sources[chatKey];
                else sources[chatKey] = next;
                if (!deps.savePhoneSetting('worldbookReadingSources', sources)) {
                    throw new Error(t('保存世界书读取来源失败'));
                }
            },
            async subscribe(listener) {
                const [offBooks, offChat] = await Promise.all([
                    deps.onWorldInfoUpdated(listener),
                    deps.onChatChanged(() => listener({ chatChanged: true })),
                ]);
                return () => { offBooks?.(); offChat?.(); };
            },
        },
        preferences: {
            async read() {
                return normalizeWorldbookReadingSelectionSettings(
                    deps.getPhoneSettings()?.worldbookReadingSelection,
                );
            },
            async write(next) {
                const normalized = normalizeWorldbookReadingSelectionSettings(next);
                if (!deps.savePhoneSetting('worldbookReadingSelection', normalized)) {
                    throw new Error('保存世界书读取选择失败');
                }
            },
        },
        blockedKeywords: {
            async read() {
                return normalizeWorldbookReadingBlockedKeywordsSettings(
                    deps.getPhoneSettings()?.worldbookReadingBlockedKeywords,
                );
            },
            async write(next) {
                const normalized = normalizeWorldbookReadingBlockedKeywordsSettings(next);
                if (!deps.savePhoneSetting('worldbookReadingBlockedKeywords', normalized)) {
                    throw new Error('保存世界书自动排除关键词失败');
                }
            },
        },
    });
}

export const sillyTavernWorldbookReadingCatalog = createSillyTavernWorldbookReadingCatalog();
