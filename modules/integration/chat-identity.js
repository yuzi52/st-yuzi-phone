import { getTavernHelper } from './tavern-helper-bridge.js';
import { getFreshSillyTavernContext } from './context-bridge.js';

function asText(value) {
    return String(value ?? '').trim();
}

function readCharacterAvatar(context, characterId) {
    const characters = context?.characters;
    if (characters && typeof characters === 'object' && !Array.isArray(characters)) {
        return asText(characters[characterId]?.avatar);
    }
    if (!Array.isArray(characters)) return '';
    const byId = characters.find((character) => (
        asText(character?.id) === characterId || asText(character?.avatar) === characterId
    ));
    return asText(byId?.avatar) || asText(characters[Number(characterId)]?.avatar);
}

function readContextChatId(context) {
    try {
        const current = asText(context?.getCurrentChatId?.());
        if (current) return current;
    } catch {}
    for (const key of ['chatId', 'chat_id', 'chat_file']) {
        const value = asText(context?.[key]);
        if (value) return value;
    }
    return '';
}

export function resolveStableChatId(options = {}) {
    // Read the fresh host context, just like QQ; TavernHelper is only a legacy fallback.
    let context;
    try { context = (options.getContext || getFreshSillyTavernContext)(); } catch {}
    const current = readContextChatId(context);
    if (current) return current;
    try {
        const helper = (options.getTavernHelper || getTavernHelper)?.();
        for (const key of ['chatId', 'chat_id', 'currentChatId']) {
            const value = asText(helper?.[key]);
            if (value) return value;
        }
    } catch {}
    return '';
}

export function resolveHostIdentity(context, chatId = '') {
    if (!context || typeof context !== 'object') return null;
    const groupId = asText(context.groupId ?? context.group_id);
    const characterId = asText(context.characterId ?? context.character_id);
    const characterAvatar = readCharacterAvatar(context, characterId);
    const fallbackChatId = asText(chatId || context.chatId || context.chat_id || context.chat_file);
    const hostType = groupId ? 'group' : (characterAvatar || characterId ? 'character' : 'chat');
    const hostId = groupId || characterAvatar || characterId || fallbackChatId;
    return hostId ? Object.freeze({ hostType, hostId }) : null;
}

// 通讯和世界书读取共用同一份宿主快照。沿用通讯原有的作用域格式和字段长度。
export function resolveChatScope(context) {
    const chatId = readContextChatId(context).slice(0, 1024);
    if (!chatId) return null;
    const host = resolveHostIdentity(context, chatId);
    if (!host) return null;
    const hostId = host.hostId.slice(0, 1024);
    const chatFile = (asText(context.chatFile) || asText(context.chat_file) || chatId).slice(0, 1024);
    const integrity = (asText(context.chatMetadata?.integrity) || asText(context.chat_metadata?.integrity)).slice(0, 1024);
    return Object.freeze({
        scopeId: `st:${host.hostType}:${hostId}:${integrity || chatFile}`,
        chatId, chatFile, hostType: host.hostType, hostId,
    });
}

export function resolveCurrentHostIdentity(options = {}) {
    const getContext = typeof options.getContext === 'function'
        ? options.getContext
        : getFreshSillyTavernContext;
    try {
        return resolveHostIdentity(getContext());
    } catch {
        return null;
    }
}
