import { t } from '../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { showSettingsSheet } from '../../settings-app/ui/settings-layer.js';
import { asArray, asObject } from '../../utils/value-coercion.js';
import { createElement, createButton } from './qq-elements.js';

const qqSettingsControlId = (name) => `yuzi-qq-settings-${String(name).replace(/[^a-zA-Z0-9_-]/gu, '-')}`;

export const qqSettingsGroupHeader = (label) => {
    return createElement('h2', 'phone-ios-group-header yuzi-qq-settings-group-header', label);
};

export const qqSettingsCard = (...children) => {
    const group = createElement('section', 'phone-ios-group yuzi-qq-settings-group');
    group.append(...children.filter(Boolean));
    return group;
};

const qqSettingsNativeControl = (tagName, name, type = '', value = '') => {
    const control = createElement(tagName, 'yuzi-qq-settings-native-control');
    control.id = qqSettingsControlId(name);
    control.name = name;
    if (type) control.type = type;
    if (value !== undefined && value !== null) control.value = value;
    control.tabIndex = -1;
    control.setAttribute('aria-hidden', 'true');
    return control;
};

const bindQQSettingsRowKeyboard = (row) => {
    row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        row.click();
    });
};

export const qqSettingsSelect = (label, name, value, options, {
    footer = '',
    onChange = null,
} = {}) => {
    const id = qqSettingsControlId(name);
    const row = createElement('div', 'phone-ios-row is-tappable yuzi-qq-settings-row yuzi-qq-settings-select-row');
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.setAttribute('aria-haspopup', 'dialog');
    row.dataset.settingsSelect = id;
    row.dataset.sheetTitle = label;
    row.dataset.settingsLayerClass = 'yuzi-qq-settings-layer';
    if (footer) row.dataset.sheetFooter = footer;

    const labelEl = createElement('span', 'phone-ios-row-label', label);
    const valueEl = createElement('span', 'phone-ios-row-value');
    const valueText = createElement('span', 'phone-ios-row-value-text');
    const chevron = createElement('span', 'phone-ios-row-chevron', '›');
    valueEl.append(valueText, chevron);

    const select = qqSettingsNativeControl('select', name);
    asArray(options).forEach(([optionValue, optionLabel]) => {
        const option = createElement('option');
        option.value = optionValue;
        option.textContent = optionLabel;
        option.selected = optionValue === value;
        select.append(option);
    });

    row.append(labelEl, valueEl, select);
    bindQQSettingsRowKeyboard(row);
    const syncValue = () => {
        const selected = select.selectedOptions?.[0];
        valueText.textContent = selected?.textContent?.trim() || '';
    };
    select.addEventListener('change', () => {
        syncValue();
        onChange?.(select);
    });
    syncValue();
    return row;
};

export const qqSettingsSwitch = (label, name, checked) => {
    const row = createElement('label', 'phone-ios-row yuzi-qq-settings-row yuzi-qq-settings-switch-row');
    const labelEl = createElement('span', 'phone-ios-row-label', label);
    const switchEl = createElement('span', 'phone-ios-switch yuzi-qq-settings-switch');
    const input = qqSettingsNativeControl('input', name, 'checkbox');
    input.tabIndex = 0;
    input.removeAttribute('aria-hidden');
    input.checked = checked === true;
    input.setAttribute('aria-label', label);
    const track = createElement('span', 'phone-ios-switch-track');
    track.setAttribute('aria-hidden', 'true');
    switchEl.append(input, track);
    row.append(labelEl, switchEl);
    return row;
};

export const qqSettingsNumber = (label, name, value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
    const id = qqSettingsControlId(name);
    const row = createElement('div', 'phone-ios-row yuzi-qq-settings-row yuzi-qq-settings-number-row');
    const labelEl = createElement('span', 'phone-ios-row-label', label);
    const stepper = createElement('div', 'phone-ios-stepper yuzi-qq-settings-stepper');
    stepper.dataset.settingsStepper = id;
    stepper.dataset.step = '1';
    stepper.dataset.label = label;
    const minus = createButton('−', 'phone-ios-stepper-btn', {
        'aria-label': t`减少${label}`,
        'data-direction': '-1',
    });
    const output = createButton('', 'phone-ios-stepper-value is-editable', {
        type: 'button',
        'data-qq-number-editor': id,
        'aria-label': t`编辑${label}`,
    });
    const plus = createButton('+', 'phone-ios-stepper-btn', {
        'aria-label': t`增加${label}`,
        'data-direction': '1',
    });
    const input = qqSettingsNativeControl('input', name, 'number', value);
    input.min = String(min);
    input.max = String(max);
    stepper.append(minus, output, plus);
    row.append(labelEl, stepper, input);
    return row;
};

export const qqSettingsInlineText = (label, name, value) => {
    const row = createElement('label', 'phone-ios-row yuzi-qq-profile-editor-row');
    const labelEl = createElement('span', 'phone-ios-row-label', label);
    const input = createElement('input', 'phone-ios-inline-input yuzi-qq-profile-editor-input');
    input.id = qqSettingsControlId(name);
    input.name = name;
    input.type = 'text';
    input.value = value ?? '';
    input.autocomplete = 'off';
    row.append(labelEl, input);
    return row;
};

export const qqSettingsText = (label, name, value, {
    placeholder = '',
    description = '',
} = {}) => {
    const row = createElement('div', 'phone-ios-row is-block yuzi-qq-settings-row yuzi-qq-settings-text-row');
    const labelEl = createElement('label', 'phone-ios-field-label', label);
    const input = createElement('input', 'phone-ios-field yuzi-qq-settings-text-input');
    input.id = qqSettingsControlId(name);
    labelEl.htmlFor = input.id;
    input.name = name;
    input.type = 'text';
    input.value = value ?? '';
    input.autocomplete = 'off';
    input.spellcheck = false;
    if (placeholder) input.placeholder = placeholder;
    if (description) {
        const descriptionEl = createElement('p', 'phone-ios-row-sub yuzi-qq-settings-field-description');
        descriptionEl.id = `${qqSettingsControlId(name)}-description`;
        descriptionEl.textContent = description;
        input.setAttribute('aria-describedby', descriptionEl.id);
        row.append(labelEl, input, descriptionEl);
    } else {
        row.append(labelEl, input);
    }
    return row;
};

export const qqSettingsRange = (label, name, value, { min = 0, max = 100, onInput = null } = {}) => {
    const row = createElement('div', 'phone-ios-row is-block yuzi-qq-settings-row yuzi-qq-settings-range-row');
    const labelEl = createElement('label', 'phone-ios-field-label');
    labelEl.id = `${qqSettingsControlId(name)}-label`;
    labelEl.textContent = label;
    const sliderRow = createElement('div', 'phone-ios-slider-row');
    const low = createElement('span', 'phone-ios-slider-glyph', '私聊');
    const input = qqSettingsNativeControl('input', name, 'range', value);
    input.tabIndex = 0;
    input.removeAttribute('aria-hidden');
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.setAttribute('aria-labelledby', labelEl.id);
    const high = createElement('span', 'phone-ios-slider-glyph', '群聊');
    sliderRow.append(low, input, high);
    row.append(labelEl, sliderRow);
    input.addEventListener('input', () => onInput?.(input, labelEl));
    return row;
};

export const qqSettingsSegment = (label, name, value, options, {
    onChange = null,
    inline = false,
} = {}) => {
    const row = createElement(
        'div',
        [
            'phone-ios-row',
            inline ? 'is-inline' : 'is-block',
            'yuzi-qq-settings-row',
            'yuzi-qq-settings-segment-row',
        ].join(' '),
    );
    const labelEl = createElement('span', inline ? 'phone-ios-row-label' : 'phone-ios-field-label', label);
    const select = qqSettingsNativeControl('select', name);
    asArray(options).forEach(([optionValue, optionLabel]) => {
        const option = createElement('option');
        option.value = optionValue;
        option.textContent = optionLabel;
        option.selected = optionValue === value;
        select.append(option);
    });
    const segment = createElement('div', 'phone-ios-seg');
    segment.dataset.settingsSeg = select.id;
    segment.setAttribute('role', 'group');
    segment.setAttribute('aria-label', label);
    asArray(options).forEach(([optionValue, optionLabel]) => {
        const button = createButton(optionLabel, 'phone-ios-seg-item', {
            'data-value': optionValue,
            'aria-pressed': String(optionValue === value),
        });
        segment.append(button);
    });
    row.append(labelEl, segment, select);
    select.addEventListener('change', () => onChange?.(select));
    return row;
};

export const settingTimeWindow = (timeWindow = {}) => {
    const source = asObject(timeWindow);
    const mode = source.mode === 'all' ? 'all' : 'relative';
    const value = Number.isInteger(Number(source.value)) ? Number(source.value) : 1;
    const unit = ['hour', 'day', 'month', 'year'].includes(source.unit) ? source.unit : 'month';
    const modeRow = qqSettingsSegment(t("时间范围"), 'timeWindowMode', mode, [
        ['relative', t("最近一段时间")],
        ['all', t("全部消息")],
    ], { inline: true });
    const valueRow = qqSettingsNumber(t("时间范围"), 'timeWindowValue', value, { min: 1 });
    const unitRow = qqSettingsSegment(t("单位"), 'timeWindowUnit', unit, [
        ['hour', t("小时")],
        ['day', t("天")],
        ['month', t("月")],
        ['year', t("年")],
    ]);
    const valueStepper = valueRow.querySelector('.phone-ios-stepper');
    const valueInput = valueRow.querySelector('.yuzi-qq-settings-native-control');
    const unitSegment = unitRow.querySelector('.phone-ios-seg');
    const unitSelect = unitRow.querySelector('.yuzi-qq-settings-native-control');
    const subRow = createElement(
        'div',
        'phone-ios-row yuzi-qq-settings-row yuzi-qq-settings-time-window-subrow yuzi-qq-settings-number-row yuzi-qq-settings-segment-row',
    );
    subRow.append(valueStepper, unitSegment, valueInput, unitSelect);
    const syncDisabled = () => {
        const disabled = modeRow.querySelector('select')?.value === 'all';
        if (valueInput) valueInput.disabled = disabled;
        valueStepper?.querySelectorAll('.phone-ios-stepper-btn').forEach((button) => {
            button.disabled = disabled;
        });
        if (unitSelect) unitSelect.disabled = disabled;
        unitSegment?.querySelectorAll('.phone-ios-seg-item').forEach((button) => {
            button.disabled = disabled;
        });
        subRow.classList.toggle('is-disabled', disabled);
        subRow.setAttribute('aria-disabled', String(disabled));
    };
    modeRow.querySelector('select')?.addEventListener('change', syncDisabled);
    syncDisabled();
    const field = createElement('div', 'yuzi-qq-settings-time-window');
    field.append(modeRow, subRow);
    return field;
};

export const bindQQSettingsNumberEditors = (form) => {
    const onClick = (event) => {
        const button = event.target?.closest?.('[data-qq-number-editor]');
        if (!button || !form.contains(button)) return;
        const input = form.querySelector(`#${CSS.escape(button.dataset.qqNumberEditor || '')}`);
        if (!input || input.disabled) return;
        const label = button.getAttribute('aria-label') || t("编辑数值");
        const sheet = showSettingsSheet({
            title: label,
            doneText: t("确定"),
            bodyHtml: `
                <div class="yuzi-qq-number-editor-form phone-settings-page">
                    <section class="phone-ios-group">
                        <label class="phone-ios-row is-block">
                            <span class="phone-ios-field-label">${escapeHtml(label)}</span>
                            <input class="phone-ios-field" type="number"
                                inputmode="numeric"
                                min="${escapeHtmlAttr(input.min)}"
                                max="${escapeHtmlAttr(input.max)}"
                                step="${escapeHtmlAttr(input.step || '1')}"
                                value="${escapeHtmlAttr(input.value)}"
                                aria-label="${escapeHtmlAttr(label)}">
                        </label>
                    </section>
                    <p class="yuzi-qq-form-error" role="alert"></p>
                </div>
            `,
            className: 'yuzi-qq-settings-layer yuzi-qq-number-editor-sheet',
            onDone: (overlay) => {
                const editor = overlay.querySelector('input');
                const status = overlay.querySelector('.yuzi-qq-form-error');
                const next = Number(editor?.value);
                const min = Number(input.min);
                const max = Number(input.max);
                if (!Number.isInteger(next) || next < min || next > max) {
                    if (status) status.textContent = t("请输入有效的整数");
                    editor?.focus();
                    return false;
                }
                input.value = String(next);
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            },
        });
        if (!sheet) return;
        const editor = sheet.overlay.querySelector('input');
        if (editor) {
            editor.value = input.value;
            editor.min = input.min;
            editor.max = input.max;
            editor.step = '1';
            editor.setAttribute('aria-label', button.getAttribute('aria-label') || '');
            requestAnimationFrame(() => editor.focus({ preventScroll: true }));
        }
        event.preventDefault();
    };
    form.addEventListener('click', onClick);
    return () => form.removeEventListener('click', onClick);
};
