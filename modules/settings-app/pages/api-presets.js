import { t } from '../../i18n/index.js';
import { escapeHtml } from '../../utils/dom-escape.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { createPresetEditorPage } from './preset-editor.js';
import { showSettingsOptionSheet } from '../ui/settings-layer.js';
import { iosActionRow, iosGroup, iosInputRow, iosOptionsHtml, iosSelectRow, iosSliderRow, iosStepperRow } from '../ui/ios-builders.js';
import { asArray, asText, getErrorMessage, openNumericInputSheet } from '../ui/page-helpers.js';

const isReadOnlyPreset = p => p?.readOnly === true;
const presetLabelOf = p => `${p?.name || t('未命名预设')}${isReadOnlyPreset(p) ? t('（只读）') : ''}`;

const createDraft = (p = {}) => ({
    presetId: asText(p.presetId), name: asText(p.name), endpoint: asText(p.endpoint), apiKey: '', model: asText(p.model),
    temperature: Number.isFinite(Number(p.temperature)) ? Number(p.temperature) : 1,
    maxOutput: Number.isFinite(Number(p.maxOutput)) ? Number(p.maxOutput) : 4096,
    hasApiKey: p.hasApiKey === true, readOnly: isReadOnlyPreset(p),
});
const createNewDraft = () => createDraft({ name: '新建 API 预设', temperature: 1, maxOutput: 4096 });

function buildPresetOptions(presets, selectedPresetId) {
    const selectedId = asText(selectedPresetId);
    return iosOptionsHtml([
        { value: '', label: t`请选择 API 预设`, selected: !selectedId },
        ...asArray(presets).map((p) => ({
            value: asText(p?.presetId), label: presetLabelOf(p), selected: asText(p?.presetId) === selectedId, disabled: isReadOnlyPreset(p),
        })),
    ]);
}

function buildApiPresetsPageHtml(pageState) {
    const draft = pageState.draft || createNewDraft(), models = asArray(pageState.models);
    const disabled = Boolean(pageState.loading || pageState.busy), editorDisabled = Boolean(disabled || draft.readOnly);
    const footerMsg = (text, err = false) => (text ? `<p class="phone-ios-group-footer${err ? ' phone-api-preset-error' : ''}" role="${err ? 'alert' : 'status'}">${escapeHtml(text)}</p>` : '');
    const status = pageState.error ? footerMsg(pageState.error, true) : pageState.loading ? footerMsg(t('正在读取 API 预设...')) : '';
    const modelStatus = pageState.modelError ? footerMsg(pageState.modelError, true)
        : pageState.modelLoading ? footerMsg(t('正在加载模型...'))
        : pageState.modelsLoaded ? footerMsg(models.length ? t`已加载 ${models.length} 个模型` : t('未识别到可用模型')) : '';
    const selected = asArray(pageState.presets).find(p => asText(p.presetId) === asText(pageState.selectedPresetId));

    const bodyHtml = [
        iosGroup({
            header: t('API 预设'),
            body: iosSelectRow({ selectId: 'phone-api-preset-select', label: t('选择预设'), valueText: selected ? presetLabelOf(selected) : t('请选择 API 预设'), disabled, optionsHtml: buildPresetOptions(pageState.presets, pageState.selectedPresetId) })
                + iosActionRow({ id: 'phone-api-preset-new-btn', label: t`新建 API 预设`, disabled }),
        }),
        status,
        iosGroup({
            header: draft.presetId ? t('编辑 API 预设') : t('新建 API 预设'),
            footer: draft.hasApiKey ? t('留空保持已有密钥。已保存的密钥不会回显。') : t('API 密钥以密码形式输入，已保存的密钥不会回显。'),
            body: iosInputRow({ id: 'phone-api-preset-name', label: t`名称`, value: draft.name, maxlength: 120, autocomplete: 'off', disabled: editorDisabled })
                + iosInputRow({ id: 'phone-api-preset-endpoint', label: t`API 地址`, value: draft.endpoint, maxlength: 2048, placeholder: 'https://api.example.com/v1', autocomplete: 'off', disabled: editorDisabled })
                + iosInputRow({ id: 'phone-api-preset-key', label: t`API 密钥`, type: 'password', placeholder: draft.hasApiKey ? t('留空保持已有密钥') : '', autocomplete: 'off', disabled: editorDisabled })
                + iosInputRow({ id: 'phone-api-preset-model', label: t`手写模型`, value: draft.model, maxlength: 256, autocomplete: 'off', disabled: editorDisabled })
                + (models.length ? `<button type="button" id="phone-api-preset-model-list" class="phone-ios-row is-tappable" aria-haspopup="dialog"${editorDisabled ? ' disabled' : ''}><span class="phone-ios-row-label">${t('模型列表')}</span><span class="phone-ios-row-chevron" aria-hidden="true">›</span></button>` : ''),
        }),
        modelStatus,
        iosGroup({
            header: t('生成参数'),
            footer: t('温度 0–2，精度 0.01；最大输出 1–131072，± 按 256 步进，点数字可输入精确值。'),
            body: iosSliderRow({ id: 'phone-api-preset-temperature', label: t`温度`, value: draft.temperature, min: 0, max: 2, step: 0.01, outputId: 'phone-api-preset-temperature-value', outputText: Number(draft.temperature).toFixed(2), disabled: editorDisabled })
                + iosStepperRow({ inputId: 'phone-api-preset-max-output', label: t`最大输出`, value: draft.maxOutput, min: 1, max: 131072, step: 256, inputStep: 1, disabled: editorDisabled, editable: true, editableAttrs: `id="phone-api-preset-max-output-edit" aria-label="${t`最大输出，点按输入精确值`}" aria-haspopup="dialog"`, valueDisplay: draft.maxOutput }),
        }),
        iosGroup({
            extraClass: 'phone-api-preset-actions',
            body: iosActionRow({ id: 'phone-api-preset-load-models-btn', label: t`加载模型`, disabled: editorDisabled })
                + iosActionRow({ id: 'phone-api-preset-save-btn', label: t`保存预设`, disabled: editorDisabled }),
        }),
        iosGroup({ body: iosActionRow({ id: 'phone-api-preset-delete-btn', label: t`删除预设`, danger: true, disabled: !(draft.presetId && !editorDisabled) }) }),
    ].join('');

    return buildSettingsPageFrame({ title: t('API 预设'), bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page', bodyHtml });
}

function createApiPresetSession(ctx, { state, canEdit, isActive, repaint, notify, findPreset, runMutation }) {
    const resetModelState = () => {
        state.models = [];
        state.modelLoading = false;
        state.modelsLoaded = false;
        state.modelError = '';
    };
    const setSelected = (preset) => {
        state.selectedPresetId = asText(preset?.presetId);
        state.draft = preset ? createDraft(preset) : createNewDraft();
        resetModelState();
    };

    setSelected(null);
    return {
        state, selectLoaded: setSelected,
        select(presetId) {
            if (!canEdit()) return;
            const preset = findPreset(presetId);
            if (isReadOnlyPreset(preset)) return false;
            setSelected(preset); repaint(); return true;
        },
        newPreset() { if (canEdit()) { setSelected(null); repaint(); } },
        async save(draft) {
            if (!canEdit() || state.draft.readOnly || draft?.readOnly === true) return false;
            state.draft = { ...state.draft, ...draft };
            const preset = {
                ...(state.draft.presetId ? { id: state.draft.presetId } : {}),
                name: asText(state.draft.name), endpoint: asText(state.draft.endpoint), model: asText(state.draft.model),
                temperature: Number(state.draft.temperature), maxOutput: Number(state.draft.maxOutput),
                ...(asText(state.draft.apiKey) ? { apiKey: asText(state.draft.apiKey) } : {}),
            };
            return runMutation({ op: () => ctx.qqV2PresetService.saveApiPreset({ preset }), failMsg: t('保存 API 预设失败'), okMsg: t('API 预设已保存'), nextId: r => r.apiPreset?.presetId });
        },
        async remove() {
            if (!canEdit() || state.draft.readOnly || !state.draft.presetId) return false;
            return runMutation({ op: () => ctx.qqV2PresetService.deleteApiPreset({ apiPresetId: state.draft.presetId }), failMsg: t('删除 API 预设失败'), okMsg: t('API 预设已删除'), nextId: '' });
        },
        async loadModels(draft) {
            if (!canEdit() || state.draft.readOnly || draft?.readOnly === true) return false;
            state.draft = { ...state.draft, ...draft }; state.busy = true; resetModelState(); state.modelLoading = true; repaint();
            const res = await ctx.qqV2PresetService.loadModels({ apiPresetId: state.draft.presetId, draft: state.draft });
            if (!isActive()) return false;
            state.busy = false; state.modelLoading = false;
            if (res?.ok !== true || res.modelState?.ok !== true) {
                state.modelError = getErrorMessage(res?.modelState, getErrorMessage(res, t('加载模型失败')));
                notify(state.modelError, true); repaint(); return false;
            }
            state.models = [...new Set(asArray(res.modelState.models).map(v => asText(v)).filter(Boolean))];
            if (!state.draft.model && res.modelState.manualModel) state.draft.model = res.modelState.manualModel;
            state.modelsLoaded = true;
            notify(state.models.length ? t`已加载 ${state.models.length} 个模型` : t('未识别到可用模型'));
            repaint();
            return true;
        },
    };
}

function bindApiPresetInteractions(ctx, session) {
    const { container, state, render, pageRuntime } = ctx;
    const add = (sel, type, fn) => pageRuntime?.addEventListener?.(typeof sel === 'string' ? container.querySelector(sel) : sel, type, fn);
    const q = sel => container.querySelector(sel);
    const modelInput = q('#phone-api-preset-model');
    const readDraft = () => ({
        ...session.state.draft,
        name: asText(q('#phone-api-preset-name')?.value), endpoint: asText(q('#phone-api-preset-endpoint')?.value),
        apiKey: String(q('#phone-api-preset-key')?.value || session.state.draft.apiKey || ''), model: asText(modelInput?.value),
        temperature: Number(q('#phone-api-preset-temperature')?.value), maxOutput: Number(q('#phone-api-preset-max-output')?.value),
    });

    add('.phone-nav-back', 'click', () => { state.mode = 'home'; render(); });
    add('#phone-api-preset-select', 'change', e => session.select(e.currentTarget?.value));
    add('#phone-api-preset-new-btn', 'click', () => session.newPreset());
    add('#phone-api-preset-save-btn', 'click', () => void session.save(readDraft()));
    add('#phone-api-preset-load-models-btn', 'click', () => void session.loadModels(readDraft()));
    add('#phone-api-preset-key', 'input', e => { session.state.draft.apiKey = String(e.currentTarget?.value || ''); });
    add('#phone-api-preset-temperature', 'input', (e) => {
        const output = q('#phone-api-preset-temperature-value');
        if (output) output.textContent = Number(e.currentTarget.value).toFixed(2);
    });
    add('#phone-api-preset-max-output-edit', 'click', () => {
        const outputInput = q('#phone-api-preset-max-output');
        if (!outputInput || outputInput.disabled) return;
        openNumericInputSheet({
            title: t('最大输出'), min: 1, max: 131072, step: 1, inputMode: 'numeric',
            value: outputInput.value, errorText: t('请输入 1–131072 之间的整数。'), runtime: pageRuntime,
            validate: (raw, val) => /^\d+$/u.test(raw) && Number.isSafeInteger(val) && val >= 1 && val <= 131072,
            onConfirm: (val) => {
                outputInput.value = String(val);
                q('#phone-api-preset-max-output-edit').textContent = String(val);
                outputInput.dispatchEvent(new Event('change', { bubbles: true }));
            },
        });
    });
    add(modelInput, 'input', () => { session.state.draft.model = modelInput.value; });
    add('#phone-api-preset-model-list', 'click', () => {
        const current = asText(modelInput.value);
        showSettingsOptionSheet({
            title: t('模型列表'), runtime: pageRuntime,
            groups: [{ options: session.state.models.map(model => ({ value: model, label: model, selected: model === current })) }],
            onSelect: (model) => {
                if (modelInput.disabled || !container.contains(modelInput)) return;
                modelInput.value = model;
                modelInput.dispatchEvent(new Event('input', { bubbles: true }));
            },
        });
    });
    add('#phone-api-preset-delete-btn', 'click', () => {
        showConfirmDialog(container, t('删除 API 预设'), t`确定删除「${asText(session.state.draft.name) || t('当前 API 预设')}」吗？`, () => void session.remove(), t('删除'), t('取消'), pageRuntime);
    });
}

export function createApiPresetsPage(ctx) {
    return createPresetEditorPage(ctx, {
        resource: 'apiPresets', readError: t('读取 API 预设失败'),
        rerender: ctx.rerenderApiPresetsKeepScroll, createSession: createApiPresetSession,
        buildHtml: buildApiPresetsPageHtml, bind: bindApiPresetInteractions,
    });
}

export function renderApiPresetsPage(ctx) { createApiPresetsPage(ctx).mount(); }
