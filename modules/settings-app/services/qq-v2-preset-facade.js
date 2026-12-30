import { t } from '../../i18n/index.js';
import { getQQV2Facade } from '../../qq-v2/runtime/default-runtime.js';
import { asObject, asText } from '../ui/page-helpers.js';

const INTENT_METHODS = [
    'saveApiPreset',
    'deleteApiPreset',
    'savePromptPreset',
    'deletePromptPreset',
    'importImageGenerationPresets',
    'exportImageGenerationPreset',
    'deleteImageGenerationPreset',
    'translateImagePrompt',
    'restoreBuiltInPromptPreset',
    'restoreAllBuiltInPromptPresets',
    'importPromptPresets',
    'exportPromptPreset',
    'exportAllPromptPresets',
];

function modelLoadInput(input) {
    const source = asObject(input);
    const apiPresetId = asText(source.apiPresetId, 256);
    if (source.draft === undefined) return apiPresetId ? { apiPresetId } : {};
    const draft = asObject(source.draft);
    return {
        ...(apiPresetId ? { apiPresetId } : {}),
        draft: {
            endpoint: asText(draft.endpoint, 2048),
            apiKey: asText(draft.apiKey, 8192),
            model: asText(draft.model, 240),
            temperature: draft.temperature,
            maxOutput: draft.maxOutput,
        },
    };
}

export function createQQV2PresetSettingsService(options = {}) {
    const resolveFacade = typeof options.getFacade === 'function' ? options.getFacade : getQQV2Facade;
    const invoke = async (group, method, input) => {
        const facade = resolveFacade();
        if (typeof facade?.[group]?.[method] !== 'function') {
            return Object.freeze({ ok: false, status: 'unavailable', reason: 'qq-v2-facade-unavailable', capability: method });
        }
        try {
            return await facade[group][method](input);
        } catch (error) {
            return Object.freeze({
                ok: false,
                status: 'failed',
                error: Object.freeze({
                    code: String(error?.code || 'settings-facade-failed'),
                    message: String(error?.message || t("QQ v2 设置请求失败")),
                }),
            });
        }
    };

    const api = {
        readSharedResources: input => invoke('query', 'sharedResources', input),
        loadModels: input => invoke('intent', 'loadModels', modelLoadInput(input)),
    };
    INTENT_METHODS.forEach((method) => {
        api[method] = input => invoke('intent', method, input);
    });
    return Object.freeze(api);
}

export const qqV2PresetSettingsService = createQQV2PresetSettingsService();
