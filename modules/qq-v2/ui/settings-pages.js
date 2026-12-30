import { t } from '../../i18n/index.js';
import { bindSettingsGroupedControls } from '../../settings-app/ui/settings-controls.js';
import { asArray } from '../../utils/value-coercion.js';
import { asText, asInteger, createElement, createButton } from './qq-elements.js';
import {
    QQ_SETTINGS_GROUPS, qqSettingsGroup, createSettingsSaveQueue, loadQQSettingsModel,
    loadQQSettingsOptions, replyPresetOptions, persistSettings,
} from './settings-model.js';
import {
    qqSettingsGroupHeader, qqSettingsCard, qqSettingsSelect, qqSettingsSwitch, qqSettingsNumber,
    qqSettingsInlineText, qqSettingsText, qqSettingsRange, qqSettingsSegment, settingTimeWindow,
    bindQQSettingsNumberEditors,
} from './settings-controls.js';

export function createSettingsPages({
    facade, report, isActive, makeHeader, makeSecondaryPage, createIcon, renderImageLibrary,
}) {
    const enqueueSettingsSave = createSettingsSaveQueue();
    const renderSettingsRoot = (model = null) => {
        const main = createElement('main', 'yuzi-qq-view yuzi-qq-settings-view yuzi-qq-settings-root-view');
        main.append(makeHeader(t("设置"), {
            back: false,
            className: 'yuzi-qq-settings-root-header',
            titleClassName: 'yuzi-qq-settings-root-title',
        }));
        const groups = createElement('div', 'yuzi-qq-settings-root-groups');
        [QQ_SETTINGS_GROUPS.slice(0, 2), QQ_SETTINGS_GROUPS.slice(2)].forEach((items) => {
            const sheet = createElement('section', 'yuzi-qq-settings-sheet yuzi-qq-settings-root-sheet');
            const list = createElement('div', 'yuzi-qq-settings-list yuzi-qq-settings-root-list');
            items.forEach(({ title, kind }) => {
                const row = createButton('', 'yuzi-qq-setting-row yuzi-qq-settings-root-row', { 'data-qq-settings': kind });
                const label = createElement('span', 'yuzi-qq-settings-root-label', title);
                const arrow = createElement('span', 'yuzi-qq-setting-arrow yuzi-qq-settings-root-arrow');
                arrow.append(createIcon('chevron-right'));
                row.append(label, arrow);
                list.append(row);
            });
            sheet.append(list);
            groups.append(sheet);
        });
        const sendSetting = createElement('section', 'yuzi-qq-settings-sheet yuzi-qq-settings-root-sheet');
        const row = createElement('div', 'yuzi-qq-setting-row yuzi-qq-settings-root-row');
        const label = createElement('span', 'yuzi-qq-settings-root-label', t("发送键"));
        const toggle = createButton('', 'yuzi-qq-send-button-switch', {
            role: 'switch', 'aria-label': t("发送键"),
            'aria-checked': String(model?.settings?.sendButtonEnabled === true),
        });
        toggle.disabled = !model?.ok;
        toggle.addEventListener('click', async () => {
            const enabled = toggle.getAttribute('aria-checked') !== 'true';
            toggle.disabled = true;
            toggle.setAttribute('aria-checked', String(enabled));
            try {
                const result = await enqueueSettingsSave(() => facade.intent.updateGlobalSettings({
                    scopeId: model.scopeId, settings: { sendButtonEnabled: enabled },
                }));
                if (!result?.ok) throw new Error(result?.error?.message || t("保存发送键设置失败"));
            } catch (error) {
                toggle.setAttribute('aria-checked', String(!enabled));
                report(error);
            } finally { toggle.disabled = false; }
        });
        row.append(label, toggle);
        sendSetting.append(row);
        groups.append(sendSetting);
        main.append(groups);
        return main;
    };

    const renderSettingsDetail = async (token, kind) => {
        if (kind === 'image-library') return renderImageLibrary(token);
        const group = qqSettingsGroup(kind);
        const { main, content } = makeSecondaryPage(group?.title || t("设置"), {
            className: 'yuzi-qq-settings-view yuzi-qq-settings-detail-view',
            headerClassName: 'yuzi-qq-settings-detail-header',
            titleClassName: 'yuzi-qq-settings-detail-title',
        });
        const [model, resources] = await Promise.all([
            loadQQSettingsModel(facade), loadQQSettingsOptions(facade, kind).catch(error => ({ ok: false, error })),
        ]);
        if (!isActive(token)) return main;
        if (!group || !model?.ok) {
            content.append(createElement('p', 'yuzi-qq-settings-status', model?.error?.message || t("读取设置失败")));
            return main;
        }
        if (!resources?.ok) {
            const fallback = kind === 'reply' ? t("读取预设资源失败") : t("读取世界书资源失败");
            content.append(createElement('p', 'yuzi-qq-settings-status', resources?.error?.message || fallback));
            return main;
        }
        const settings = model.settings;
        const form = createElement('form', 'yuzi-qq-form yuzi-qq-settings-form yuzi-qq-settings-detail-form');
        form.dataset.qqSettingsForm = kind;
        form.dataset.qqSettingsScopeId = model.scopeId;
        if (kind === 'reply') {
            const { api: apiOptions, prompt: promptPickerOptions } = replyPresetOptions(resources);
            const proactiveToggle = qqSettingsSwitch(t("启用主动消息"), 'enabled', settings.proactive.enabled);
            const proactiveFields = createElement('div', 'yuzi-qq-settings-proactive-fields');
            proactiveFields.setAttribute('data-qq-settings-proactive-fields', '1');
            proactiveFields.append(
                qqSettingsNumber(t("每隔多少轮"), 'everyTurns', settings.proactive.everyTurns, { min: 1 }),
                qqSettingsSelect(t("私聊主动预设"), 'privateProactivePresetId', settings.privateProactivePresetId, promptPickerOptions),
                qqSettingsSelect(t("群聊主动预设"), 'groupProactivePresetId', settings.groupProactivePresetId, promptPickerOptions),
                qqSettingsRange(
                    t`主动类型占比：私聊 ${settings.proactive.privateWeight}% / 群聊 ${100 - settings.proactive.privateWeight}%`,
                    'privateWeight',
                    settings.proactive.privateWeight,
                    {
                        onInput: (input, label) => {
                            const value = Math.max(0, Math.min(100, asInteger(input.value, 50)));
                            label.textContent = t`主动类型占比：私聊 ${value}% / 群聊 ${100 - value}%`;
                        },
                    },
                ),
            );
            const syncProactiveFields = () => {
                proactiveFields.hidden = proactiveToggle.querySelector('input')?.checked !== true;
            };
            proactiveToggle.querySelector('input')?.addEventListener('change', syncProactiveFields);
            syncProactiveFields();
            form.append(
                qqSettingsGroupHeader(t("预设")),
                qqSettingsCard(
                    qqSettingsSelect(t("API 预设"), 'activeApiPresetId', settings.activeApiPresetId, apiOptions),
                    qqSettingsSelect(t("陪聊提示词预设"), 'assistantReplyPresetId', settings.assistantReplyPresetId, promptPickerOptions),
                    qqSettingsSelect(t("私聊回复预设"), 'privateReplyPresetId', settings.privateReplyPresetId, promptPickerOptions),
                    qqSettingsSelect(t("群聊回复预设"), 'groupReplyPresetId', settings.groupReplyPresetId, promptPickerOptions),
                ),
                qqSettingsGroupHeader(t("主动消息")),
                qqSettingsCard(proactiveToggle, proactiveFields),
            );
        } else if (kind === 'context') {
            const hostContext = qqSettingsNumber(t("宿主上下文条数"), 'hostContextTurns', settings.hostContextTurns, { min: 0 });
            const extractTag = qqSettingsText(t("标签提取"), 'hostContextExtractTag', settings.hostContextExtractTag, {
                placeholder: 'content',
                description: t("输入标签名、不需要尖括号"),
            });
            const excludeTags = qqSettingsText(
                t("标签排除"),
                'hostContextExcludeTags',
                settings.hostContextExcludeTags.join('\u3001'),
                {
                    placeholder: t("例如：status、table"),
                    description: t("多个标签可用顿号、逗号或空格分隔、不需要尖括号"),
                },
            );
            const privateHistory = qqSettingsNumber(t("聊天历史条数"), 'conversationHistoryLimit', settings.conversationHistoryLimit, { min: 0 });
            form.append(
                qqSettingsGroupHeader(t("酒馆上下文")),
                qqSettingsCard(hostContext, extractTag, excludeTags),
                qqSettingsGroupHeader(t("QQ 聊天")),
                qqSettingsCard(privateHistory),
            );
        } else if (kind === 'worldbook') {
            const timeWindow = settings.worldbook.timeWindow;
            const channelField = qqSettingsInlineText(t("通讯方式"), 'channelName', settings.worldbook.channelName);
            channelField.querySelector('input').maxLength = 64;
            const worldbookOptions = [['', t("未选择")]].concat(asArray(resources.worldbooks).map((worldbook) => [
                asText(worldbook.bookName), asText(worldbook.bookName),
            ]));
            const lightField = qqSettingsSegment(t("灯色"), 'light', settings.worldbook.light, [
                ['blue', t("蓝灯")],
                ['green', t("绿灯")],
            ], { inline: true });
            const keywordField = qqSettingsText(t("关键词"), 'keywords', settings.worldbook.keywords.join('\u3001'));
            keywordField.setAttribute('data-qq-worldbook-keywords', '1');
            const injectionCount = qqSettingsNumber(t("注入条数"), 'injectionCount', settings.worldbook.injectionCount, { min: 0 });
            const syncWorldbookKeywords = () => {
                const light = asText(lightField.querySelector('select')?.value);
                keywordField.hidden = light !== 'green';
            };
            lightField.querySelector('select')?.addEventListener('change', syncWorldbookKeywords);
            syncWorldbookKeywords();
            form.append(
                qqSettingsGroupHeader(t("注入")),
                qqSettingsCard(
                    qqSettingsSwitch(t("启用世界书注入"), 'enabled', settings.worldbook.enabled),
                    qqSettingsSelect(t("注入世界书"), 'bookName', settings.worldbook.bookName, worldbookOptions),
                    channelField,
                ),
                qqSettingsGroupHeader(t("范围")),
                qqSettingsCard(settingTimeWindow(timeWindow), injectionCount),
                qqSettingsGroupHeader(t("触发")),
                qqSettingsCard(
                    lightField,
                    qqSettingsNumber(t("深度"), 'depth', settings.worldbook.depth, { min: 0 }),
                    keywordField,
                ),
            );
        }
        const status = createElement('p', 'yuzi-qq-settings-status');
        status.dataset.qqSettingsStatus = kind;
        form.append(status);
        content.append(form);
        bindSettingsGroupedControls(form);
        bindQQSettingsNumberEditors(form);
        return main;
    };

    return {
        renderRoot: renderSettingsRoot,
        renderDetail: renderSettingsDetail,
        save: (form, field) => enqueueSettingsSave(() => persistSettings(facade, form, field)).catch(report),
    };
}
