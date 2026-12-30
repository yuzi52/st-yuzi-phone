import { t } from '../../i18n/index.js';
import { normalizeQQV2TagName, parseQQV2TagInput } from '../domain/story-context-tags.js';
import { asArray, asObject } from '../../utils/value-coercion.js';
import { asText, asInteger } from './qq-elements.js';

const DEFAULT_WORLDBOOK_INJECTION_COUNT = 30;
export const QQ_SETTINGS_GROUPS = Object.freeze([
    Object.freeze({ kind: 'reply', get title() { return t("AI 回复与主动消息"); } }),
    Object.freeze({ kind: 'context', get title() { return t("上下文"); } }),
    Object.freeze({ kind: 'worldbook', get title() { return t("世界书注入"); } }),
    Object.freeze({ kind: 'image-library', get title() { return t("图片资料"); } }),
]);
const QQ_WORLDBOOK_TIME_UNITS = new Set(['hour', 'day', 'month', 'year']);
export function settingKeywords(value) {
    const seen = new Set();
    return asText(value).split('\u3001').map(asText).filter((keyword) => {
        const key = keyword.toLocaleLowerCase('zh-CN');
        if (!keyword || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function cloneQQSettingsForUi(settings) {
    const source = asObject(settings);
    const proactive = asObject(source.proactive);
    const worldbook = asObject(source.worldbook);
    const timeWindow = asObject(worldbook.timeWindow);
    const hasExtractTag = Object.hasOwn(source, 'hostContextExtractTag');
    return Object.freeze({
        sendButtonEnabled: source.sendButtonEnabled === true,
        ...presetValues(source),
        hostContextTurns: asInteger(source.hostContextTurns),
        conversationHistoryLimit: asInteger(source.conversationHistoryLimit),
        hostContextExtractTag: hasExtractTag
            ? (asText(source.hostContextExtractTag)
                ? normalizeQQV2TagName(source.hostContextExtractTag) || 'content'
                : '')
            : 'content',
        hostContextExcludeTags: Object.freeze(parseQQV2TagInput(source.hostContextExcludeTags).tags),
        proactive: Object.freeze({
            enabled: proactive.enabled === true,
            everyTurns: asInteger(proactive.everyTurns, 5),
            privateWeight: Math.max(0, Math.min(100, asInteger(proactive.privateWeight, 50))),
        }),
        worldbook: Object.freeze({
            enabled: worldbook.enabled === true,
            bookName: asText(worldbook.bookName),
            channelName: asText(worldbook.channelName) || 'QQ',
            injectionCount: asInteger(worldbook.injectionCount, DEFAULT_WORLDBOOK_INJECTION_COUNT),
            timeWindow: Object.freeze(timeWindow.mode === 'all'
                ? { mode: 'all' }
                : {
                    mode: 'relative',
                    value: asInteger(timeWindow.value, 1),
                    unit: QQ_WORLDBOOK_TIME_UNITS.has(timeWindow.unit) ? timeWindow.unit : 'month',
                }),
            light: worldbook.light === 'green' ? 'green' : 'blue',
            depth: asInteger(worldbook.depth, 999),
            keywords: Object.freeze(asArray(worldbook.keywords).map(asText).filter(Boolean)),
        }),
    });
}

export function qqSettingsGroup(kind) {
    return QQ_SETTINGS_GROUPS.find((group) => group.kind === kind) || null;
}

const timeWindowFields = ['timeWindowMode', 'timeWindowValue', 'timeWindowUnit'];
const presetFields = [
    'activeApiPresetId', 'assistantReplyPresetId', 'privateReplyPresetId',
    'privateProactivePresetId', 'groupReplyPresetId', 'groupProactivePresetId',
];

function qqSettingsPatch(kind, values = {}, field = '') {
    const source = asObject(values);
    // 单项编辑只提交当前字段，避免覆盖队列中更早保存的其他设置。
    const pick = (fields, name = field) => {
        if (!name) return fields;
        return Object.hasOwn(fields, name) ? { [name]: fields[name] } : null;
    };
    if (kind === 'reply' || kind === 'proactive') {
        const proactive = {
            enabled: source.enabled === true,
            everyTurns: asInteger(source.everyTurns),
        };
        if (kind === 'proactive') return { privateProactivePresetId: asText(source.privateProactivePresetId), proactive };
        proactive.privateWeight = asInteger(source.privateWeight, 50);
        if (Object.hasOwn(proactive, field)) return { proactive: pick(proactive) };
        if (field) return presetFields.includes(field) ? { [field]: asText(source[field]) } : null;
        return { ...presetValues(source), proactive };
    }
    if (kind === 'context') {
        return pick({
            hostContextTurns: asInteger(source.hostContextTurns),
            hostContextExtractTag: asText(source.hostContextExtractTag),
            hostContextExcludeTags: asArray(source.hostContextExcludeTags),
            conversationHistoryLimit: asInteger(source.conversationHistoryLimit),
        });
    }
    if (kind !== 'worldbook') return null;
    const timeWindow = source.timeWindowMode === 'all' ? { mode: 'all' } : {
        mode: 'relative',
        value: asInteger(source.timeWindowValue),
        unit: QQ_WORLDBOOK_TIME_UNITS.has(source.timeWindowUnit) ? source.timeWindowUnit : 'month',
    };
    if (timeWindowFields.includes(field)) return { worldbook: { timeWindow } };
    if (field === 'timeWindow') return null;
    const worldbook = pick({
        enabled: source.enabled === true,
        bookName: asText(source.bookName),
        channelName: asText(source.channelName) || 'QQ',
        timeWindow,
        injectionCount: asInteger(source.injectionCount, -1),
        light: source.light === 'green' ? 'green' : 'blue',
        depth: asInteger(source.depth, -1),
        keywords: settingKeywords(source.keywords),
    });
    return worldbook ? { worldbook } : null;
}

function presetValues(source) {
    return Object.fromEntries(presetFields.map(name => [name, asText(source[name])]));
}

export function createSettingsSaveQueue() {
    let saveQueue = Promise.resolve();
    return (operation) => {
        const nextOperation = saveQueue.then(operation, operation);
        saveQueue = nextOperation.catch(() => {});
        return nextOperation;
    };
}

export async function loadQQSettingsOptions(facade, kind) {
    if (kind === 'worldbook') return facade.query.worldbooks();
    if (kind !== 'reply') return { ok: true };
    return facade.query.sharedResources({ include: ['apiPresets', 'promptPresets'], presetNamesOnly: true });
}

export function replyPresetOptions(resources) {
    const pairs = presets => asArray(presets).map(({ presetId, name }) => [asText(presetId), asText(name) || asText(presetId)]);
    const prompt = pairs(resources?.promptPresets);
    return {
        api: [['', t('未选择')], ...pairs(resources?.apiPresets)],
        prompt: prompt.length ? prompt : [['', t('无可用预设')]],
    };
}

export async function loadQQSettingsModel(facade) {
    const result = await facade?.query?.bootstrap?.();
    if (!result?.ok) return result || Object.freeze({ ok: false, status: 'unavailable' });
    const scopeId = asText(result.context?.scopeId);
    if (!scopeId) return Object.freeze({ ok: false, status: 'unavailable', reason: 'scope-required' });
    return Object.freeze({
        ok: true,
        status: asText(result.status) || 'ready',
        scopeId,
        groups: QQ_SETTINGS_GROUPS,
        settings: cloneQQSettingsForUi(result.globalSettings),
    });
}

export async function saveQQSettings(facade, { scopeId, kind, field, values } = {}) {
    const expectedScopeId = asText(scopeId);
    const settings = qqSettingsPatch(kind, values, asText(field));
    if (!expectedScopeId || !settings) return Object.freeze({ ok: false, status: 'invalid', reason: 'settings-invalid' });
    const current = await facade?.query?.currentContext?.();
    if (!current?.ok || asText(current.context?.scopeId) !== expectedScopeId) {
        return Object.freeze({ ok: false, status: 'stale', reason: 'scope-changed' });
    }
    return facade.intent.updateGlobalSettings({ scopeId: expectedScopeId, settings });
}

export async function persistSettings(facade, form, field = '') {
    const kind = form.dataset.qqSettingsForm;
    const value = (name) => form.elements[name]?.value ?? '';
    const status = form.querySelector('[data-qq-settings-status]');
    const reject = message => {
        if (status) status.textContent = message;
        return null;
    };
    const fields = [
        ...presetFields, 'privateWeight', 'bookName', 'channelName', 'timeWindowMode',
        'timeWindowValue', 'timeWindowUnit', 'injectionCount', 'light', 'depth', 'keywords',
        'hostContextExtractTag', 'hostContextExcludeTags',
    ];
    const values = Object.fromEntries(fields.map(name => [name, value(name)]));
    values.enabled = form.elements.enabled?.checked === true;

    const checkNumber = (name, min = 0, max = Infinity) => {
        const raw = value(name);
        const number = Number(raw);
        if (raw === '' || !Number.isInteger(number) || number < min || number > max) return false;
        values[name] = number;
        return true;
    };
    const editing = name => !field || field === name;
    if (kind === 'reply') {
        if (editing('everyTurns') && !checkNumber('everyTurns', 1)) {
            if (field || values.enabled) return reject(t("主动消息间隔必须是正整数"));
            values.everyTurns = 5;
        }
        if (editing('privateWeight') && !checkNumber('privateWeight', 0, 100)) {
            return reject(t("主动类型占比必须是 0 到 100 的整数"));
        }
    }
    if (kind === 'context') {
        const invalidCount = () => reject(t("上下文条数必须是 0 或更大的整数"));
        if (editing('hostContextTurns') && !checkNumber('hostContextTurns')) return invalidCount();
        const extractTag = normalizeQQV2TagName(values.hostContextExtractTag);
        if (values.hostContextExtractTag && !extractTag) return reject(t("标签提取必须是有效的标签名"));
        const excludedTags = parseQQV2TagInput(values.hostContextExcludeTags);
        if (excludedTags.invalid.length) {
            return reject(t`标签排除包含无效标签：${excludedTags.invalid.join('、')}`);
        }
        values.hostContextExtractTag = extractTag;
        values.hostContextExcludeTags = [...excludedTags.tags];
        if (editing('conversationHistoryLimit') && !checkNumber('conversationHistoryLimit')) return invalidCount();
    }
    if (kind === 'worldbook') {
        if (editing('depth') && !checkNumber('depth')) return reject(t("深度必须是 0 或更大的整数"));
        if ((!field || timeWindowFields.includes(field)) && values.timeWindowMode !== 'all'
            && !checkNumber('timeWindowValue', 1)) return reject(t("时间范围必须是正整数"));
        if (editing('injectionCount') && !checkNumber('injectionCount')) return reject(t("注入条数必须是 0 或更大的整数"));
    }
    const result = await saveQQSettings(facade, {
        scopeId: form.dataset.qqSettingsScopeId,
        kind,
        field,
        values,
    });
    if (result?.ok && kind === 'context') {
        const saved = result.settings || {};
        const extractInput = form.elements.hostContextExtractTag;
        const excludeInput = form.elements.hostContextExcludeTags;
        if (extractInput) extractInput.value = saved.hostContextExtractTag ?? values.hostContextExtractTag;
        if (excludeInput) excludeInput.value = asArray(saved.hostContextExcludeTags).join('\u3001');
    }
    if (result?.ok && kind === 'worldbook' && (!field || field === 'channelName')) {
        const input = form.elements.channelName;
        if (input && input.value === values.channelName) input.value = result.settings?.worldbook?.channelName || 'QQ';
    }
    if (status) status.textContent = result?.ok ? '' : (result?.error?.message
        || (result?.reason === 'scope-changed' ? t("当前聊天已切换，未保存") : t("保存失败")));
}
