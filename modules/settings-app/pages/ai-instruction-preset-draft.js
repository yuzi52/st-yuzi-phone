import { asText } from '../ui/page-helpers.js';

export const AI_INSTRUCTION_PROMPT_ROLES = Object.freeze(['system', 'user', 'assistant']);

export const normalizeAiInstructionMessages = messages => (Array.isArray(messages) ? messages : []).map(message => ({
    id: asText(message?.id),
    name: asText(message?.name) || '未命名消息块',
    role: AI_INSTRUCTION_PROMPT_ROLES.includes(message?.role) ? message.role : 'system',
    content: String(message?.content || ''),
}));

export const createAiInstructionDraft = (preset = {}) => ({
    presetId: asText(preset.presetId),
    name: asText(preset.name),
    isBuiltIn: preset.isBuiltIn === true,
    messages: normalizeAiInstructionMessages(preset.messages),
});

export const createNewAiInstructionDraft = () => createAiInstructionDraft({
    name: '新建 AI 指令预设',
    messages: [{ id: '', name: '新消息块', role: 'system', content: '' }],
});

const isMisreadControlMessage = m => m.name === '未命名消息块' && m.role === 'system' && m.content === '';

export function findMisreadControlMessages(messages) {
    const normalized = normalizeAiInstructionMessages(messages);
    const indexes = [];
    for (let i = 0; i < normalized.length;) {
        if (!isMisreadControlMessage(normalized[i])) { i += 1; continue; }
        let end = i;
        while (end < normalized.length && isMisreadControlMessage(normalized[end])) end += 1;
        if (end - i >= 3) {
            for (let k = i; k < end; k += 1) indexes.push(k);
        }
        i = end;
    }
    return { messages: normalized, indexes };
}

export function removeMisreadControlMessages(messages) {
    const result = findMisreadControlMessages(messages);
    const indexes = new Set(result.indexes);
    return {
        messages: result.messages.filter((_, index) => !indexes.has(index)),
        removedCount: indexes.size,
    };
}
