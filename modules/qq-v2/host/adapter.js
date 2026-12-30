import { getFreshSillyTavernContext } from '../../integration/context-bridge.js';
import { resolveChatScope } from '../../integration/chat-identity.js';
import { getTableData } from '../../phone-core/data-api.js';
import { resolveStatusBarData } from '../../phone-home/status-bar-data.js';
import { canonicalCharacterChatFile } from './lifecycle.js';

const MAX_TEXT_LENGTH = 1024;

function asText(value, maxLength = MAX_TEXT_LENGTH) {
    return String(value ?? '').trim().slice(0, maxLength);
}

function readScopeFacts(context) {
    const scope = resolveChatScope(context);
    if (!scope) throw new QQV2HostError('聊天 ID 不可用，请先进入一个酒馆聊天');
    return scope;
}

function readUserIdentity(context) {
    return Object.freeze({
        name: asText(context?.name1 ?? context?.userName ?? context?.user_name, 256),
        avatar: asText(context?.user_avatar ?? context?.userAvatar, 1024),
    });
}

function mapStoryMessage(message, index) {
    const isUser = message?.is_user === true || message?.isUser === true;
    const rawContent = message?.mes ?? message?.message ?? message?.content ?? '';
    return Object.freeze({
        // SillyTavern emits the chat-array index for CHARACTER_MESSAGE_RENDERED.
        // Preserve it so the active-cycle gate can validate the exact reply.
        messageId: index,
        sequence: index + 1,
        role: isUser ? 'user' : 'assistant',
        speaker: asText(isUser ? message?.name ?? message?.name1 : message?.name, 256),
        content: String(rawContent ?? ''),
        isSystem: message?.is_system === true || message?.isSystem === true,
        isHidden: message?.is_hidden === true || message?.isHidden === true,
        isSuccessful: message?.isSuccessful !== false && message?.is_successful !== false,
    });
}

function createStoryTimeReader(options = {}) {
    const readTableData = typeof options.getTableData === 'function'
        ? options.getTableData
        : getTableData;
    const readStatusBarData = typeof options.resolveStatusBarData === 'function'
        ? options.resolveStatusBarData
        : resolveStatusBarData;

    return () => {
        try {
            return asText(readStatusBarData(readTableData())?.currentTime, 512);
        } catch {
            return '';
        }
    };
}

/**
 * QQ v2 与 SillyTavern 的唯一宿主事实边界。
 * 所有读取均即时完成，绝不缓存上一段聊天的 context。
 */
export function createQQV2HostAdapter(options = {}) {
    const getContext = typeof options.getContext === 'function'
        ? options.getContext
        : getFreshSillyTavernContext;
    const getStoryTime = typeof options.getStoryTime === 'function'
        ? options.getStoryTime
        : createStoryTimeReader(options);
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;

    const readContext = () => {
        const context = getContext();
        if (!context || typeof context !== 'object') {
            throw new QQV2HostError('无法取得当前 SillyTavern 聊天上下文');
        }
        return context;
    };

    return Object.freeze({
        readScope() {
            return readScopeFacts(readContext());
        },
        readUserIdentity() {
            return readUserIdentity(readContext());
        },
        readStoryTime() {
            return asText(getStoryTime(), 512);
        },
        readStoryMessages() {
            const { chat } = readContext();
            const messages = [];
            if (Array.isArray(chat)) {
                chat.forEach((message, index) => {
                    const mapped = mapStoryMessage(message, index);
                    if (!mapped.isSystem) messages.push(mapped);
                });
            }
            return Object.freeze(messages);
        },
        async listCharacterChatFiles(hostId) {
            const normalizedHostId = asText(hostId);
            const unresolved = (reason, details = {}) => Object.freeze({
                status: 'unresolved',
                hostId: normalizedHostId,
                reason,
                ...details,
            });
            if (!normalizedHostId) return unresolved('invalid-host-id');
            if (typeof fetchImpl !== 'function') return unresolved('fetch-unavailable');

            let context;
            try {
                context = readContext();
            } catch {
                return unresolved('host-unavailable');
            }
            if (typeof context.getRequestHeaders !== 'function') {
                return unresolved('request-headers-unavailable');
            }

            let response;
            try {
                response = await fetchImpl('/api/characters/chats', {
                    method: 'POST',
                    headers: await Promise.resolve(context.getRequestHeaders()),
                    body: JSON.stringify({ avatar_url: normalizedHostId, simple: true }),
                });
            } catch {
                return unresolved('request-error');
            }
            if (!response?.ok) {
                return unresolved('request-failed', { httpStatus: Number(response?.status) || 0 });
            }

            let payload;
            try {
                payload = await response.json();
            } catch {
                return unresolved('invalid-response');
            }
            if (!Array.isArray(payload) || payload.some((item) => !canonicalCharacterChatFile(item?.file_name || item?.file_id))) {
                return unresolved('invalid-response');
            }
            const chatFiles = Object.freeze([...new Set(payload.map((item) => (
                canonicalCharacterChatFile(item.file_name || item.file_id)
            )))]);
            return Object.freeze({
                status: 'resolved',
                hostId: normalizedHostId,
                chatFiles,
            });
        },
        readRawContext() {
            return readContext();
        },
    });
}

export class QQV2HostError extends Error {
    constructor(message) {
        super(message);
        this.name = 'QQV2HostError';
        this.code = 'host_unavailable';
    }
}
