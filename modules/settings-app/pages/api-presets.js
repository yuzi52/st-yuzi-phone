import { t } from '../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { showSettingsOptionSheet, showSettingsSheet } from '../ui/settings-layer.js';

function asText(value) {
    return String(value || '').trim();
}

function isReadOnlyPreset(preset) {
    return preset?.readOnly === true;
}

function createDraft(preset = {}) {
    return {
        presetId: asText(preset.presetId),
        name: asText(preset.name),
        endpoint: asText(preset.endpoint),
        apiKey: '',
        model: asText(preset.model),
        temperature: Number.isFinite(Number(preset.temperature)) ? Number(preset.temperature) : 1,
        maxOutput: Number.isFinite(Number(preset.maxOutput)) ? Number(preset.maxOutput) : 4096,
        hasApiKey: preset.hasApiKey === true,
        readOnly: isReadOnlyPreset(preset),
    };
}

function createNewDraft() {
    return createDraft({
        name: '新建 API 预设',
        temperature: 1,
        maxOutput: 4096,
    });
}

function getErrorMessage(result, fallback) {
    return asText(result?.error?.message)
        || asText(typeof result?.error === 'string' ? result.error : '')
        || asText(result?.message)
        || fallback;
}

function buildPresetOptions(presets, selectedPresetId) {
    const selectedId = asText(selectedPresetId);
    return [
        `<option value="" ${selectedId ? '' : 'selected'}>${t`请选择 API 预设`}</option>`,
        ...(Array.isArray(presets) ? presets : []).map((preset) => {
            const presetId = asText(preset?.presetId);
            const readOnly = isReadOnlyPreset(preset);
            const label = `${preset?.name || t("未命名预设")}${readOnly ? t("（只读）") : ''}`;
            return `<option value="${escapeHtmlAttr(presetId)}" ${presetId === selectedId ? 'selected' : ''} ${readOnly ? 'disabled' : ''}>${escapeHtml(label)}</option>`;
        }),
    ].join('');
}

function buildApiPresetsPageHtml(pageState) {
    const draft = pageState.draft || createNewDraft();
    const models = Array.isArray(pageState.models) ? pageState.models : [];
    const disabled = pageState.loading || pageState.busy ? 'disabled' : '';
    const editorDisabled = pageState.loading || pageState.busy || draft.readOnly ? 'disabled' : '';
    const canEditDraft = !pageState.loading && !pageState.busy && !draft.readOnly;
    const status = pageState.error
        ? `<p class="phone-ios-group-footer phone-api-preset-error" role="alert">${escapeHtml(pageState.error)}</p>`
        : pageState.loading
            ? `<p class="phone-ios-group-footer" role="status">${t("正在读取 API 预设...")}</p>`
            : '';
    const modelStatus = pageState.modelError
        ? `<p class="phone-ios-group-footer phone-api-preset-error" role="alert">${escapeHtml(pageState.modelError)}</p>`
        : pageState.modelLoading
            ? `<p class="phone-ios-group-footer" role="status">${t("正在加载模型...")}</p>`
            : pageState.modelsLoaded
                ? `<p class="phone-ios-group-footer" role="status">${models.length ? t`已加载 ${models.length} 个模型` : t("未识别到可用模型")}</p>`
                : '';
    const selectRow = (id, label, value, locked = '') => `
        <button type="button" class="phone-ios-row is-tappable" data-settings-select="${id}" aria-haspopup="dialog" ${locked}>
            <span class="phone-ios-row-label">${label}</span>
            <span class="phone-ios-row-value"><span class="phone-ios-row-value-text">${escapeHtml(value)}</span><span class="phone-ios-row-chevron" aria-hidden="true">›</span></span>
        </button>`;
    const selected = (pageState.presets || []).find(preset => asText(preset.presetId) === asText(pageState.selectedPresetId));
    const presetLabel = selected
        ? `${selected.name || t("未命名预设")}${selected.readOnly ? t("（只读）") : ''}`
        : t("请选择 API 预设");
    const presetSection = `
            <h2 class="phone-ios-group-header">${t("API 预设")}</h2>
            <section class="phone-ios-group">
                ${selectRow('phone-api-preset-select', t("选择预设"), presetLabel, disabled)}
                <button type="button" class="phone-ios-row is-action" id="phone-api-preset-new-btn" ${disabled}>${t`新建 API 预设`}</button>
                <select id="phone-api-preset-select" class="phone-settings-select" ${disabled} hidden>${buildPresetOptions(pageState.presets, pageState.selectedPresetId)}</select>
            </section>
            ${status}
        `;
    const editorSection = `
        <h2 class="phone-ios-group-header">${draft.presetId ? t("编辑 API 预设") : t("新建 API 预设")}</h2>
        <section class="phone-ios-group">
            <label class="phone-ios-row"><span class="phone-ios-row-field-label">${t`名称`}</span><input id="phone-api-preset-name" class="phone-ios-inline-input" maxlength="120" value="${escapeHtmlAttr(draft.name)}" autocomplete="off" ${editorDisabled}></label>
            <label class="phone-ios-row"><span class="phone-ios-row-field-label">${t`API 地址`}</span><input id="phone-api-preset-endpoint" class="phone-ios-inline-input" maxlength="2048" value="${escapeHtmlAttr(draft.endpoint)}" placeholder="https://api.example.com/v1" autocomplete="off" ${editorDisabled}></label>
            <label class="phone-ios-row"><span class="phone-ios-row-field-label">${t`API 密钥`}</span><input id="phone-api-preset-key" type="password" class="phone-ios-inline-input" placeholder="${draft.hasApiKey ? t("留空保持已有密钥") : ''}" autocomplete="off" ${editorDisabled}></label>
            <label class="phone-ios-row"><span class="phone-ios-row-field-label">${t`手写模型`}</span><input id="phone-api-preset-model" class="phone-ios-inline-input" maxlength="256" value="${escapeHtmlAttr(draft.model)}" autocomplete="off" ${editorDisabled}></label>
            ${models.length ? `<button type="button" id="phone-api-preset-model-list" class="phone-ios-row is-tappable" aria-haspopup="dialog" ${editorDisabled}>
                <span class="phone-ios-row-label">${t("模型列表")}</span><span class="phone-ios-row-chevron" aria-hidden="true">›</span>
            </button>` : ''}
        </section>
        <p class="phone-ios-group-footer">${draft.hasApiKey ? t("留空保持已有密钥。已保存的密钥不会回显。") : t("API 密钥以密码形式输入，已保存的密钥不会回显。")}</p>
        ${modelStatus}
        <h2 class="phone-ios-group-header">${t("生成参数")}</h2>
        <section class="phone-ios-group">
            <div class="phone-ios-row">
                <label class="phone-ios-row-field-label" for="phone-api-preset-temperature">${t`温度`}</label>
                <div class="phone-ios-slider-row">
                    <input id="phone-api-preset-temperature" type="range" min="0" max="2" step="0.01" value="${escapeHtmlAttr(draft.temperature)}" ${editorDisabled}>
                    <output class="phone-ios-slider-value" id="phone-api-preset-temperature-value" for="phone-api-preset-temperature">${Number(draft.temperature).toFixed(2)}</output>
                </div>
            </div>
            <div class="phone-ios-row">
                <span class="phone-ios-row-label">${t`最大输出`}</span>
                <div class="phone-ios-stepper" data-settings-stepper="phone-api-preset-max-output" data-step="256">
                    <button type="button" class="phone-ios-stepper-btn" data-direction="-1" aria-label="${t`减少${t("最大输出")}`}" ${editorDisabled}>−</button>
                    <button type="button" class="phone-ios-stepper-value is-editable" id="phone-api-preset-max-output-edit" aria-label="${t`最大输出，点按输入精确值`}" aria-haspopup="dialog" ${editorDisabled}>${escapeHtml(draft.maxOutput)}</button>
                    <button type="button" class="phone-ios-stepper-btn" data-direction="1" aria-label="${t`增加${t("最大输出")}`}" ${editorDisabled}>+</button>
                </div>
            </div>
            <input id="phone-api-preset-max-output" type="number" min="1" max="131072" step="1" value="${escapeHtmlAttr(draft.maxOutput)}" ${editorDisabled} hidden>
        </section>
        <p class="phone-ios-group-footer">${t("温度 0–2，精度 0.01；最大输出 1–131072，± 按 256 步进，点数字可输入精确值。")}</p>
        <section class="phone-ios-group phone-api-preset-actions">
            <button type="button" class="phone-ios-row is-action" id="phone-api-preset-load-models-btn" ${editorDisabled}>${t`加载模型`}</button>
            <button type="button" class="phone-ios-row is-action" id="phone-api-preset-save-btn" ${editorDisabled}>${t`保存预设`}</button>
        </section>
        <section class="phone-ios-group">
            <button type="button" class="phone-ios-row is-action is-danger" id="phone-api-preset-delete-btn" ${draft.presetId && canEditDraft ? '' : 'disabled'}>${t`删除预设`}</button>
        </section>`;
    return buildSettingsPageFrame({
        title: t("API 预设"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page',
        bodyHtml: `${presetSection}${editorSection}`,
    });
}

function createApiPresetSession(ctx) {
    const state = {
        loading: true,
        busy: false,
        error: '',
        presets: [],
        selectedPresetId: '',
        draft: createNewDraft(),
        models: [],
        modelLoading: false,
        modelsLoaded: false,
        modelError: '',
    };
    let active = false;
    let generation = 0;
    const isCurrent = token => active && token === generation;
    const repaint = () => {
        if (!active) return;
        if (typeof ctx.rerenderApiPresetsKeepScroll === 'function') {
            ctx.rerenderApiPresetsKeepScroll();
            return;
        }
        ctx.render?.();
    };
    const notify = (message, isError = false) => ctx.showToast?.(ctx.container, message, isError, ctx.pageRuntime);
    const findPreset = id => state.presets.find(preset => asText(preset?.presetId) === asText(id)) || null;

    const load = async (selectedPresetId = state.selectedPresetId, repaintLoading = true) => {
        const token = ++generation;
        state.loading = true;
        state.error = '';
        state.models = [];
        state.modelLoading = false;
        state.modelsLoaded = false;
        state.modelError = '';
        if (repaintLoading) repaint();
        const result = await ctx.qqV2PresetService.readSharedResources();
        if (!isCurrent(token)) return false;
        state.loading = false;
        if (result?.ok !== true) {
            state.error = getErrorMessage(result, t("读取 API 预设失败"));
            repaint();
            return false;
        }
        state.presets = Array.isArray(result.apiPresets) ? result.apiPresets : [];
        const selected = findPreset(selectedPresetId) || findPreset(state.selectedPresetId);
        state.selectedPresetId = asText(selected?.presetId);
        state.draft = selected ? createDraft(selected) : createNewDraft();
        repaint();
        return true;
    };

    const select = (presetId) => {
        if (state.busy) return;
        const preset = findPreset(presetId);
        if (isReadOnlyPreset(preset)) return false;
        state.selectedPresetId = asText(preset?.presetId);
        state.draft = preset ? createDraft(preset) : createNewDraft();
        state.models = [];
        state.modelLoading = false;
        state.modelsLoaded = false;
        state.modelError = '';
        repaint();
        return true;
    };

    const save = async (draft) => {
        if (!active || state.busy || state.draft.readOnly || draft?.readOnly === true) return false;
        state.busy = true;
        state.draft = { ...state.draft, ...draft };
        repaint();
        const preset = {
            ...(state.draft.presetId ? { id: state.draft.presetId } : {}),
            name: asText(state.draft.name),
            endpoint: asText(state.draft.endpoint),
            model: asText(state.draft.model),
            temperature: Number(state.draft.temperature),
            maxOutput: Number(state.draft.maxOutput),
            ...(asText(state.draft.apiKey) ? { apiKey: asText(state.draft.apiKey) } : {}),
        };
        const result = await ctx.qqV2PresetService.saveApiPreset({ preset });
        if (!active) return false;
        state.busy = false;
        if (result?.ok !== true) {
            notify(getErrorMessage(result, t("保存 API 预设失败")), true);
            repaint();
            return false;
        }
        notify(t("API 预设已保存"));
        return load(result.apiPreset?.presetId, false);
    };

    const remove = async () => {
        if (!active || state.busy || state.draft.readOnly || !state.draft.presetId) return false;
        state.busy = true;
        repaint();
        const result = await ctx.qqV2PresetService.deleteApiPreset({ apiPresetId: state.draft.presetId });
        if (!active) return false;
        state.busy = false;
        if (result?.ok !== true) {
            notify(getErrorMessage(result, t("删除 API 预设失败")), true);
            repaint();
            return false;
        }
        notify(t("API 预设已删除"));
        return load('', false);
    };

    const loadModels = async (draft) => {
        if (!active || state.busy || state.draft.readOnly || draft?.readOnly === true) return false;
        state.draft = { ...state.draft, ...draft };
        state.busy = true;
        state.models = [];
        state.modelLoading = true;
        state.modelsLoaded = false;
        state.modelError = '';
        repaint();
        const result = await ctx.qqV2PresetService.loadModels({
            apiPresetId: state.draft.presetId,
            draft: state.draft,
        });
        if (!active) return false;
        state.busy = false;
        state.modelLoading = false;
        if (result?.ok !== true || result.modelState?.ok !== true) {
            state.modelError = getErrorMessage(result?.modelState, getErrorMessage(result, t("加载模型失败")));
            notify(state.modelError, true);
            repaint();
            return false;
        }
        state.models = [...new Set((Array.isArray(result.modelState.models) ? result.modelState.models : [])
            .map(asText)
            .filter(Boolean))];
        if (!state.draft.model && result.modelState.manualModel) state.draft.model = result.modelState.manualModel;
        state.modelsLoaded = true;
        notify(state.models.length ? t`已加载 ${state.models.length} 个模型` : t("未识别到可用模型"));
        repaint();
        return true;
    };

    return {
        state,
        activate() { active = true; },
        deactivate() { active = false; generation += 1; },
        load,
        select,
        newPreset() {
            if (state.busy) return;
            state.selectedPresetId = '';
            state.draft = createNewDraft();
            state.models = [];
            state.modelLoading = false;
            state.modelsLoaded = false;
            state.modelError = '';
            repaint();
        },
        save,
        remove,
        loadModels,
    };
}

function bindApiPresetInteractions(ctx, session) {
    const { container, state, render, pageRuntime } = ctx;
    const addListener = (target, type, listener) => pageRuntime?.addEventListener?.(target, type, listener);
    const modelInput = container.querySelector('#phone-api-preset-model');
    const readDraft = () => ({
        ...session.state.draft,
        name: asText(container.querySelector('#phone-api-preset-name')?.value),
        endpoint: asText(container.querySelector('#phone-api-preset-endpoint')?.value),
        apiKey: String(container.querySelector('#phone-api-preset-key')?.value || session.state.draft.apiKey || ''),
        model: asText(modelInput?.value),
        temperature: Number(container.querySelector('#phone-api-preset-temperature')?.value),
        maxOutput: Number(container.querySelector('#phone-api-preset-max-output')?.value),
    });

    addListener(container.querySelector('.phone-nav-back'), 'click', () => { state.mode = 'home'; render(); });
    addListener(container.querySelector('#phone-api-preset-select'), 'change', (event) => session.select(event.currentTarget?.value));
    addListener(container.querySelector('#phone-api-preset-new-btn'), 'click', () => session.newPreset());
    addListener(container.querySelector('#phone-api-preset-save-btn'), 'click', () => { void session.save(readDraft()); });
    addListener(container.querySelector('#phone-api-preset-load-models-btn'), 'click', () => { void session.loadModels(readDraft()); });
    addListener(container.querySelector('#phone-api-preset-key'), 'input', (event) => {
        session.state.draft.apiKey = String(event.currentTarget?.value || '');
    });
    addListener(container.querySelector('#phone-api-preset-temperature'), 'input', (event) => {
        const output = container.querySelector('#phone-api-preset-temperature-value');
        if (output) output.textContent = Number(event.currentTarget.value).toFixed(2);
    });
    addListener(container.querySelector('#phone-api-preset-max-output-edit'), 'click', () => {
        const outputInput = container.querySelector('#phone-api-preset-max-output');
        if (!outputInput || outputInput.disabled) return;
        const sheet = showSettingsSheet({
            title: t("最大输出"),
            bodyHtml: `<div class="phone-settings-page">
                <section class="phone-ios-group">
                    <label class="phone-ios-row is-block"><span class="phone-ios-field-label">${t("最大输出")}</span>
                        <input class="phone-ios-field" type="number" min="1" max="131072" step="1" inputmode="numeric" value="${escapeHtmlAttr(outputInput.value)}" data-max-output aria-describedby="phone-api-output-error">
                    </label>
                </section>
                <p class="phone-ios-group-footer phone-api-preset-error" id="phone-api-output-error" role="alert" hidden>${t("请输入 1–131072 之间的整数。")}</p>
            </div>`,
            runtime: pageRuntime,
        });
        if (!sheet) return;
        const input = sheet.overlay.querySelector('[data-max-output]');
        sheet.bind(sheet.overlay.querySelector('.phone-ios-sheet-done'), 'click', (event) => {
            const raw = input.value.trim();
            const value = Number(raw);
            if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > 131072) {
                event.stopImmediatePropagation();
                input.setAttribute('aria-invalid', 'true');
                sheet.overlay.querySelector('#phone-api-output-error').hidden = false;
                input.focus();
                return;
            }
            outputInput.value = String(value);
            container.querySelector('#phone-api-preset-max-output-edit').textContent = String(value);
            outputInput.dispatchEvent(new Event('change', { bubbles: true }));
        }, true);
        requestAnimationFrame(() => { if (input.isConnected) input.focus(); });
    });
    addListener(modelInput, 'input', () => { session.state.draft.model = modelInput.value; });
    addListener(container.querySelector('#phone-api-preset-model-list'), 'click', () => {
        const current = asText(modelInput.value);
        showSettingsOptionSheet({
            title: t("模型列表"), runtime: pageRuntime,
            groups: [{ options: session.state.models.map(model => ({ value: model, label: model, selected: model === current })) }],
            onSelect: model => {
                if (modelInput.disabled || !container.contains(modelInput)) return;
                modelInput.value = model;
                modelInput.dispatchEvent(new Event('input', { bubbles: true }));
            },
        });
    });
    addListener(container.querySelector('#phone-api-preset-delete-btn'), 'click', () => {
        const name = asText(session.state.draft.name) || t("当前 API 预设");
        showConfirmDialog(container, t("删除 API 预设"), t`确定删除「${name}」吗？`, () => { void session.remove(); }, t("删除"), t("取消"), pageRuntime);
    });
}

export function createApiPresetsPage(ctx) {
    const session = createApiPresetSession(ctx);
    let unbindGrouped = () => {};
    const paint = () => {
        unbindGrouped();
        ctx.container.innerHTML = buildApiPresetsPageHtml(session.state);
        bindApiPresetInteractions(ctx, session);
        unbindGrouped = bindSettingsGroupedControls(ctx.container, ctx.pageRuntime, () => !session.state.loading && !session.state.busy);
    };
    return {
        mount() {
            session.activate();
            paint();
            void session.load('', false);
        },
        update() { paint(); },
        dispose() {
            unbindGrouped();
            session.deactivate();
        },
    };
}

export function renderApiPresetsPage(ctx) {
    createApiPresetsPage(ctx).mount();
}
