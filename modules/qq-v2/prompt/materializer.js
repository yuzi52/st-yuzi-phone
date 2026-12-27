import { formatQQHistorySection } from './history.js';
import { filterQQV2StoryContent } from '../domain/story-context-tags.js';
import { resolveBuiltInChatPromptPreset } from './chat-presets.js';
import {
    QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS,
    QQ_V2_PROMPT_PLACEHOLDERS,
} from './placeholders.js';

const BUILT_IN_PLACEHOLDER_ENTRIES = Object.freeze(Object.entries(Object.fromEntries(
    QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS.map(({ token, variable }) => [token, variable]),
)));

function asText(value) {
    return String(value ?? '');
}

function materializedValue(value, fallback = '无') {
    const text = asText(value).trim();
    return text || fallback;
}

function asMessageBlocks(presetOrBlocks) {
    if (Array.isArray(presetOrBlocks)) return presetOrBlocks;
    if (Array.isArray(presetOrBlocks?.blocks)) return presetOrBlocks.blocks;
    if (Array.isArray(presetOrBlocks?.messages)) return presetOrBlocks.messages;
    return [];
}

function messageRole(message) {
    if (message?.role === 'user' || message?.role === 'assistant' || message?.role === 'system') {
        return message.role;
    }
    if (message?.senderType === 'self' || message?.sender === 'self') return 'user';
    if (message?.senderType === 'system' || message?.sender === 'system') return 'system';
    return 'assistant';
}

function isVisibleMessage(message) {
    return Boolean(message) && message.deleted !== true && message.isDeleted !== true;
}

function historyMessage(message) {
    return Object.freeze({
        role: messageRole(message),
        content: asText(message?.content ?? message?.text ?? message?.body),
    });
}

function sameMessage(left, right) {
    const leftId = asText(left?.id ?? left?.messageId);
    const rightId = asText(right?.id ?? right?.messageId);
    if (leftId && rightId) return leftId === rightId;
    return messageRole(left) === messageRole(right)
        && historyMessage(left).content === historyMessage(right).content;
}

function positiveInteger(value) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : 0;
}

function isSuccessfulStoryReply(message) {
    return message?.role === 'assistant'
        && message?.isSystem !== true
        && message?.is_system !== true
        && message?.isHidden !== true
        && message?.is_hidden !== true
        && message?.isSuccessful !== false
        && message?.is_successful !== false;
}

const NON_QQ_PLATFORM_REPLACEMENTS = Object.freeze([
    ['【QQ 私聊回复输出协议】', (platform) => `【${platform} 私聊回复输出协议】`],
    ['【QQ 群聊回复输出协议】', (platform) => `【${platform} 群聊回复输出协议】`],
    ['在 QQ 上', (platform) => `在 ${platform} 上`],
    ['手机上的 QQ', (platform) => `手机上的 ${platform}`],
    ['的 QQ 内容', (platform) => `的 ${platform} 内容`],
    ['的 QQ 群', (platform) => `的 ${platform} 群`],
    ['QQ 好友', (platform) => `${platform} 好友`],
    ['QQ 群聊', (platform) => `${platform} 群聊`],
    ['QQ 群', (platform) => `${platform} 群`],
    ['QQ 私聊', (platform) => `${platform} 私聊`],
    ['QQ 消息', (platform) => `${platform} 消息`],
    ['QQ 聊天', (platform) => `${platform} 聊天`],
]);

const WIRE_PROTOCOL_TOKEN_PATTERN = /(<\/?qq>|\[[^\]\r\n]*\])/g;

function isConcreteNonQQPlatformLabel(platformName) {
    const label = asText(platformName).trim();
    return Boolean(label)
        && label !== 'QQ'
        && label !== '多平台'
        && !label.includes('、')
        && !label.includes('／')
        && !label.includes('/');
}

function replaceNonQQLabelsInProse(segment, platform) {
    let result = segment;
    for (const [pattern, replacement] of NON_QQ_PLATFORM_REPLACEMENTS) {
        if (result.includes(pattern)) {
            result = result.replaceAll(pattern, replacement(platform));
        }
    }
    return result;
}

/**
 * 在多平台模式下将旧版/克隆预设里硬编码的中文 QQ 措辞平滑替换为当前非 QQ 平台名，
 * 绝不触碰 `<qq>`、`</qq>` 或 `[...]` 线协议标签。
 */
export function adaptNonQQPlatformLabels(content, platformName) {
    const text = asText(content);
    const label = asText(platformName).trim();
    if (!text || !isConcreteNonQQPlatformLabel(label) || !text.includes('QQ')) return text;
    return text.split(WIRE_PROTOCOL_TOKEN_PATTERN)
        .map((segment, index) => (index % 2 === 1 ? segment : replaceNonQQLabelsInProse(segment, label)))
        .join('');
}

/**
 * 将用户可编辑的消息块原样保留角色和顺序，仅替换 QQ 已声明的占位符。
 * 当 `multiPlatform !== true` 时，未改写的 4 套内置预设保持与主线原版 QQ 逐字一致；
 * 用户自定义预设仍正常支持 `{{聊天软件}}`（默认回退为 `QQ`）。
 */
export function materializeQQV2PromptBlocks(blocks, variables = {}, options = {}) {
    const multiPlatform = options?.multiPlatform === true || variables?.multiPlatform === true;
    const { preset: resolvedBlocks, isFactoryBuiltIn } = resolveBuiltInChatPromptPreset(blocks, { multiPlatform });
    const resolvedPlatformName = (!multiPlatform && isFactoryBuiltIn)
        ? 'QQ'
        : materializedValue(variables.platformName, 'QQ');
    return Object.freeze(asMessageBlocks(resolvedBlocks).map((block) => {
        // 先适配模板块自身的旧版 QQ 措辞，再注入正文/世界书/历史变量，避免改写剧情与聊天原文。
        let content = asText(block?.content);
        if (multiPlatform) {
            content = adaptNonQQPlatformLabels(content, resolvedPlatformName);
        }
        for (const [placeholder, key] of BUILT_IN_PLACEHOLDER_ENTRIES) {
            if (key === 'platformName') {
                content = content.replaceAll(placeholder, resolvedPlatformName);
                continue;
            }
            content = content.replaceAll(placeholder, materializedValue(variables[key], '无'));
        }
        return Object.freeze({
            role: messageRole(block),
            content,
        });
    }));
}

/**
 * 手动回复的角色历史只来自当前 QQ 会话，并作为真实角色消息追加一次。
 */
export function buildManualQQV2Request({ preset, variables = {}, history = [], currentMessage, multiPlatform = false } = {}) {
    const request = Array.from(
        materializeQQV2PromptBlocks(preset, variables, { multiPlatform: multiPlatform === true }),
        (message) => message ?? Object.freeze({}),
    );
    const visibleHistory = Array.isArray(history) ? history.filter(isVisibleMessage) : [];
    request.push(...visibleHistory.map(historyMessage));

    if (currentMessage && !visibleHistory.some((message) => sameMessage(message, currentMessage))) {
        request.push(historyMessage(currentMessage));
    }
    return Object.freeze(request);
}

/**
 * 主动请求不附加 OpenAI 角色历史；会话资料只能经用户放入的分区占位符进入预设块。
 */
export function buildProactiveQQV2Request({ preset, variables = {}, multiPlatform = false } = {}) {
    return materializeQQV2PromptBlocks(preset, variables, { multiPlatform: multiPlatform === true });
}

/**
 * 只拼接最近 N 条成功完成的正文 AI 回复；设为 0 时返回“正文空”。
 */
export function buildQQV2StoryContext(messages, turns = 0, tagSettings = {}) {
    const limit = positiveInteger(turns);
    if (limit === 0) return '正文空';

    const history = Array.isArray(messages) ? messages : [];
    const selectedReplies = [];
    for (let index = history.length - 1; index >= 0 && selectedReplies.length < limit; index -= 1) {
        const message = history[index];
        if (isSuccessfulStoryReply(message)) selectedReplies.push(message);
    }
    const text = selectedReplies
        .reverse()
        .map((message) => filterQQV2StoryContent(message?.content, tagSettings))
        .filter(Boolean)
        .join('\n\n');
    return text || '无';
}

/** Proactive conversations and memories share the same typed history, with scoped references only for actionable histories. */
export function buildQQV2ProactiveSections({ kind, conversations = [] } = {}) {
    const sectionKind = kind === 'group' ? 'group' : 'private';
    return (Array.isArray(conversations) ? conversations : []).map((conversation, index) => formatQQHistorySection(conversation, {
        kind: sectionKind, numbered: true,
        referenceId: conversation.referenceId || `${sectionKind === 'group' ? 'G' : 'P'}${index + 1}`,
    })).join('\n\n') || '无';
}

export function buildQQV2GroupMemorySections(groups = []) {
    return (Array.isArray(groups) ? groups : []).map(group => formatQQHistorySection(group, { kind: 'group' })).join('\n\n') || '无';
}

export function buildQQV2PrivateMemorySections(conversations = []) {
    return (Array.isArray(conversations) ? conversations : []).map(conversation => formatQQHistorySection(conversation, { kind: 'private' })).join('\n\n') || '无';
}

export { QQ_V2_PROMPT_PLACEHOLDERS };
