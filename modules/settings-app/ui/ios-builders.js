import { t } from '../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';

export const CHEVRON_HTML = '<span class="phone-ios-row-chevron" aria-hidden="true">›</span>';

const joinClass = (...parts) => parts.filter(Boolean).join(' ');
const boolAttr = (name, flag) => (flag ? ` ${name}` : '');
const attrPart = (name, value) => (value !== '' && value !== null && value !== undefined ? ` ${name}="${escapeHtmlAttr(String(value))}"` : '');
const rawAttrPart = attrs => (attrs ? ` ${String(attrs).trim()}` : '');

export function iosOptionsHtml(options = [], selectedValue = undefined) {
    return (Array.isArray(options) ? options : []).map((opt) => {
        if (!opt) return '';
        const value = String(opt.value ?? '');
        const isSelected = opt.selected !== undefined ? Boolean(opt.selected) : value === String(selectedValue ?? '');
        return `<option value="${escapeHtmlAttr(value)}"${rawAttrPart(opt.attrs)}${boolAttr('selected', isSelected)}${boolAttr('disabled', opt.disabled)}>${escapeHtml(opt.label ?? value)}</option>`;
    }).join('');
}

export function iosFallbackOptionsHtml(items = [], { placeholder = '', hasSelection = false, stale = null, mapItem } = {}) {
    const opts = placeholder ? [{ value: '', label: placeholder, selected: !hasSelection }] : [];
    if (stale) opts.push({ selected: true, ...stale });
    (Array.isArray(items) ? items : []).forEach((item, index) => {
        const mapped = mapItem(item, index);
        if (mapped) opts.push(mapped);
    });
    return iosOptionsHtml(opts);
}

export function iosFooter(text = '', { className = '', id = '', role = '', attrs = '', hidden = false, raw = '' } = {}) {
    const content = raw || (text ? escapeHtml(text) : '');
    if (!content && !id && !attrs) return '';
    return `<p class="${joinClass('phone-ios-group-footer', className)}"${attrPart('id', id)}${attrPart('role', role)}${rawAttrPart(attrs)}${boolAttr('hidden', hidden)}>${content}</p>`;
}

export function iosGroup({
    header = '', rawHeader = '', body = '', footer = '', rawFooter = '', id = '', extraClass = '',
    headerTag = 'h2', headerClass = '', headerAttrs = '', groupAttrs = '', footerClass = '', footerId = '', footerAttrs = '',
} = {}) {
    const headContent = rawHeader || (header ? escapeHtml(header) : '');
    const headHtml = headContent ? `<${headerTag} class="${joinClass('phone-ios-group-header', headerClass)}"${rawAttrPart(headerAttrs)}>${headContent}</${headerTag}>` : '';
    const footHtml = rawFooter || footer
        ? iosFooter(footer, { raw: rawFooter, className: footerClass, id: footerId, attrs: footerAttrs })
        : '';
    return `${headHtml}<section class="${joinClass('phone-ios-group', extraClass)}"${attrPart('id', id)}${rawAttrPart(groupAttrs)}>${body}</section>${footHtml}`;
}

export function iosSwitchControl({ id = '', name = '', checked = false, disabled = false, role = '', className = '', ariaLabel = '', attrs = '' } = {}) {
    return `<span class="phone-ios-switch"><input type="checkbox"${attrPart('id', id)}${attrPart('name', name)}${attrPart('class', className)}${attrPart('role', role)}${attrPart('aria-label', ariaLabel)}${rawAttrPart(attrs)}${boolAttr('checked', checked)}${boolAttr('disabled', disabled)}><span class="phone-ios-switch-track" aria-hidden="true"></span></span>`;
}

export function iosSwitchRow({
    id = '', name = '', label = '', rawLabel = '', sub = '', strong = '', small = '',
    checked = false, disabled = false, role = '', rowClass = '', labelClass = '', inputClass = '',
    ariaLabel = '', inputAttrs = '', rowAttrs = '', tag = 'label', labelExtra = '', trailingExtra = '',
} = {}) {
    const labelHtml = strong
        ? `<span><strong>${escapeHtml(strong)}</strong>${small ? `<small>${escapeHtml(small)}</small>` : ''}</span>`
        : `<span class="${joinClass('phone-ios-row-label', labelClass)}">${rawLabel || escapeHtml(label)}${labelExtra}${sub ? `<span class="phone-ios-row-sub">${escapeHtml(sub)}</span>` : ''}</span>`;
    const input = `<input type="checkbox"${attrPart('id', id)}${attrPart('name', name)}${attrPart('class', inputClass)}${attrPart('role', role)}${attrPart('aria-label', ariaLabel)}${rawAttrPart(inputAttrs)}${boolAttr('checked', checked)}${boolAttr('disabled', disabled)}>`;
    const switchWrap = tag === 'div' && id
        ? `<label class="phone-ios-switch" for="${escapeHtmlAttr(id)}">${input}<span class="phone-ios-switch-track"></span></label>`
        : `<span class="phone-ios-switch">${input}<span class="phone-ios-switch-track" aria-hidden="true"></span></span>`;
    return `<${tag} class="${joinClass('phone-ios-row', disabled && 'is-disabled', rowClass)}"${tag === 'label' && id ? attrPart('for', id) : ''}${rawAttrPart(rowAttrs)}>${labelHtml}${trailingExtra}${switchWrap}</${tag}>`;
}

export function iosSelectRow({
    selectId, label = '', rawLabel = '', valueText = '', disabled = false, rowClass = '',
    labelExtra = '', valueAttrs = '', sheetTitle = '', sheetSubtitle = '', sheetFooter = '',
    deferSync = false, ariaLabel = '', buttonAttrs = '', optionsHtml = null,
    selectClass = 'phone-settings-select', selectAttrs = '', hiddenSelect = true,
} = {}) {
    const button = `<button type="button" class="${joinClass('phone-ios-row is-tappable', rowClass)}" data-settings-select="${escapeHtmlAttr(selectId)}"${boolAttr('data-settings-defer-sync', deferSync)}${attrPart('data-sheet-title', sheetTitle)}${attrPart('data-sheet-subtitle', sheetSubtitle)}${attrPart('data-sheet-footer', sheetFooter)}${attrPart('aria-label', ariaLabel)} aria-haspopup="dialog"${rawAttrPart(buttonAttrs)}${boolAttr('disabled', disabled)}><span class="phone-ios-row-label">${rawLabel || escapeHtml(label)}${labelExtra}</span><span class="phone-ios-row-value"><span class="phone-ios-row-value-text"${rawAttrPart(valueAttrs)}>${escapeHtml(valueText)}</span>${CHEVRON_HTML}</span></button>`;
    if (optionsHtml === null || !hiddenSelect) return button;
    return `${button}<select id="${escapeHtmlAttr(selectId)}"${attrPart('class', selectClass)}${rawAttrPart(selectAttrs)}${boolAttr('disabled', disabled)} hidden>${optionsHtml}</select>`;
}

export function iosSegRow({
    selectId, label = '', value = '', options = [], block = false, disabled = false,
    rowClass = '', title = '', ariaLabel = '', selectClass = 'phone-settings-select', selectAttrs = '', hiddenSelect = true,
} = {}) {
    const current = String(value ?? '');
    const itemsHtml = options.map((opt) => {
        const optVal = String(opt.value ?? '');
        return `<button type="button" class="phone-ios-seg-item" data-value="${escapeHtmlAttr(optVal)}" aria-pressed="${optVal === current ? 'true' : 'false'}"${boolAttr('disabled', disabled)}>${escapeHtml(opt.label ?? optVal)}</button>`;
    }).join('');
    const labelEl = `<span class="${block ? 'phone-ios-field-label' : 'phone-ios-row-label'}">${escapeHtml(label)}</span>`;
    const selectHtml = hiddenSelect
        ? `<select id="${escapeHtmlAttr(selectId)}"${attrPart('class', selectClass)}${rawAttrPart(selectAttrs)}${boolAttr('disabled', disabled)} hidden>${iosOptionsHtml(options, current)}</select>`
        : '';
    return `<div class="${joinClass('phone-ios-row', block && 'is-block', rowClass)}"${attrPart('title', title)}>${labelEl}<div class="phone-ios-seg" role="group" aria-label="${escapeHtmlAttr(ariaLabel || label)}" data-settings-seg="${escapeHtmlAttr(selectId)}">${itemsHtml}</div>${selectHtml}</div>`;
}

export function iosStepperRow({
    inputId, label = '', value = 0, min = 0, max = 100, step = 1, inputStep = '', unit = '', suffix = '',
    disabled = false, editable = false, editableAttrs = '', repeat = false, rowClass = '', rowTitle = '',
    inputClass = '', inputAttrs = '', hiddenInput = true, valueTag = 'output', valueDisplay = null, decLabel = '', incLabel = '',
} = {}) {
    const numVal = Number(value);
    const display = valueDisplay !== null ? String(valueDisplay) : `${Number.isFinite(numVal) ? Math.round(numVal * 1000) / 1000 : value}${unit}`;
    const valueHtml = editable
        ? `<button type="button" class="phone-ios-stepper-value is-editable"${rawAttrPart(editableAttrs)}${boolAttr('disabled', disabled)}>${escapeHtml(display)}</button>`
        : `<${valueTag} class="phone-ios-stepper-value">${escapeHtml(display)}</${valueTag}>`;
    const stepper = `<div class="phone-ios-stepper" data-settings-stepper="${escapeHtmlAttr(inputId)}"${boolAttr('data-settings-repeat', repeat)} data-step="${escapeHtmlAttr(step)}" data-unit="${escapeHtmlAttr(unit)}"><button type="button" class="phone-ios-stepper-btn" data-direction="-1" aria-label="${escapeHtmlAttr(decLabel || t`减少${label}`)}"${boolAttr('disabled', disabled)}>−</button>${valueHtml}<button type="button" class="phone-ios-stepper-btn" data-direction="1" aria-label="${escapeHtmlAttr(incLabel || t`增加${label}`)}"${boolAttr('disabled', disabled)}>+</button></div>`;
    const controlHtml = suffix ? `<span class="phone-fullscreen-overlay-parameter-control">${stepper}<span class="phone-fullscreen-overlay-parameter-unit">${escapeHtml(suffix)}</span></span>` : stepper;
    const inputEl = `<input type="number" id="${escapeHtmlAttr(inputId)}"${attrPart('class', inputClass)} min="${escapeHtmlAttr(min)}" max="${escapeHtmlAttr(max)}"${attrPart('step', inputStep || (hiddenInput ? '' : step))} value="${escapeHtmlAttr(value)}"${rawAttrPart(inputAttrs)}${boolAttr('disabled', disabled)}${boolAttr('hidden', hiddenInput)}>`;
    return `<div class="${joinClass('phone-ios-row', rowClass)}"${attrPart('title', rowTitle)}><span class="${suffix ? 'phone-fullscreen-overlay-parameter-label' : 'phone-ios-row-label'}">${escapeHtml(label)}</span>${controlHtml}${inputEl}</div>`;
}

export function iosInputRow({
    id = '', name = '', label = '', rawLabel = '', value = '', type = 'text', placeholder = '', title = '',
    maxlength = '', disabled = false, required = false, block = false, rowClass = '', labelClass = '',
    inputClass = '', inputAttrs = '', rowAttrs = '', autocomplete = '',
} = {}) {
    const resolvedLabelClass = labelClass || (block ? 'phone-ios-field-label' : 'phone-ios-row-field-label');
    const resolvedInputClass = joinClass(block ? 'phone-ios-field' : 'phone-ios-inline-input', inputClass);
    return `<label class="${joinClass('phone-ios-row', block && 'is-block', rowClass)}"${attrPart('for', id)}${rawAttrPart(rowAttrs)}><span class="${resolvedLabelClass}">${rawLabel || escapeHtml(label)}</span><input type="${escapeHtmlAttr(type)}"${attrPart('id', id)}${attrPart('name', name)} class="${resolvedInputClass}"${attrPart('maxlength', maxlength)} value="${escapeHtmlAttr(String(value ?? ''))}"${attrPart('placeholder', placeholder)}${attrPart('title', title)}${attrPart('autocomplete', autocomplete)}${rawAttrPart(inputAttrs)}${boolAttr('disabled', disabled)}${boolAttr('required', required)}></label>`;
}

export function iosSearchRow({ id = '', label = '', placeholder = '', value = '' } = {}) {
    return `<label class="phone-ios-search-row">
        <input type="search"${attrPart('id', id)} class="phone-ios-field" value="${escapeHtmlAttr(value)}"${attrPart('aria-label', label)}${attrPart('placeholder', placeholder)} autocomplete="off">
    </label>`;
}

export function iosTextareaRow({
    id = '', label = '', value = '', rows = 4, placeholder = '', disabled = false,
    rowClass = '', textareaClass = '', textareaAttrs = '', rowAttrs = '', spellcheck = null, hidden = false,
} = {}) {
    const spell = spellcheck === null ? '' : ` spellcheck="${spellcheck ? 'true' : 'false'}"`;
    return `<label class="${joinClass('phone-ios-row is-block', rowClass)}"${rawAttrPart(rowAttrs)}${boolAttr('hidden', hidden)}><span class="phone-ios-field-label">${escapeHtml(label)}</span><textarea${attrPart('id', id)} class="${joinClass('phone-ios-field', textareaClass)}" rows="${escapeHtmlAttr(rows)}"${attrPart('placeholder', placeholder)}${spell}${rawAttrPart(textareaAttrs)}${boolAttr('disabled', disabled)}>${escapeHtml(String(value ?? ''))}</textarea></label>`;
}

export function iosActionRow({ id = '', label = '', danger = false, disabled = false, hidden = false, className = '', attrs = '' } = {}) {
    return `<button type="button" class="${joinClass('phone-ios-row is-action', danger && 'is-danger', className)}"${attrPart('id', id)}${rawAttrPart(attrs)}${boolAttr('disabled', disabled)}${boolAttr('hidden', hidden)}>${escapeHtml(label)}</button>`;
}

export function iosEntryRow({
    label = '', rawLabel = '', value = '', rawValue = '', valueAttrs = '', valueWrapAttrs = '',
    chevron = true, className = '', labelClass = '', attrs = '', hidden = false, disabled = false,
} = {}) {
    const valHtml = rawValue || (value || valueAttrs ? `<span class="phone-ios-row-value-text"${rawAttrPart(valueAttrs)}>${escapeHtml(value)}</span>` : '');
    return `<button type="button" class="${joinClass('phone-ios-row is-tappable', className)}"${rawAttrPart(attrs)}${boolAttr('hidden', hidden)}${boolAttr('disabled', disabled)}><span class="${joinClass('phone-ios-row-label', labelClass)}">${rawLabel || escapeHtml(label)}</span><span class="phone-ios-row-value"${rawAttrPart(valueWrapAttrs)}>${valHtml}${chevron ? CHEVRON_HTML : ''}</span></button>`;
}

export function iosEmptyRow(text, { danger = false, className = '', role = '', tag = 'div', attrs = '' } = {}) {
    return `<${tag} class="${joinClass('phone-ios-row phone-ios-row-empty', danger && 'is-danger', className)}"${attrPart('role', role)}${rawAttrPart(attrs)}>${escapeHtml(text)}</${tag}>`;
}

export function iosMiniBtn({ id = '', label = '', rawLabel = '', danger = false, disabled = false, className = '', attrs = '', type = 'button' } = {}) {
    return `<button type="${escapeHtmlAttr(type)}" class="${joinClass('phone-ios-mini-btn', danger && 'is-danger', className)}"${attrPart('id', id)}${rawAttrPart(attrs)}${boolAttr('disabled', disabled)}>${rawLabel || escapeHtml(label)}</button>`;
}

export function iosReorderButtons({ index = 0, total = 0, disabled = false, upClass = '', downClass = '', deleteClass = '', attrs = '' } = {}) {
    return iosMiniBtn({ label: t`上移`, className: upClass, disabled: disabled || index === 0, attrs })
        + iosMiniBtn({ label: t`下移`, className: downClass, disabled: disabled || index === total - 1, attrs })
        + iosMiniBtn({ label: t`删除`, danger: true, className: deleteClass, disabled, attrs });
}

export function iosSliderRow({
    id, label = '', value = 0, min = 0, max = 100, step = 1, outputId = '', outputText = '',
    leftGlyph = '', rightGlyph = '', rightGlyphLarge = false, ariaLabel = '', disabled = false,
    outputTag = 'output', outputClass = 'phone-ios-slider-value', labelAttrs = '', block = false,
} = {}) {
    const labelHtml = label ? `<label class="${block ? 'phone-ios-field-label' : 'phone-ios-row-field-label'}" for="${escapeHtmlAttr(id)}"${rawAttrPart(labelAttrs)}>${escapeHtml(label)}</label>` : '';
    const leftHtml = leftGlyph ? `<span class="phone-ios-slider-glyph" aria-hidden="true">${escapeHtml(leftGlyph)}</span>` : '';
    const rightHtml = rightGlyph ? `<span class="${joinClass('phone-ios-slider-glyph', rightGlyphLarge && 'is-large')}" aria-hidden="true">${escapeHtml(rightGlyph)}</span>` : '';
    const outputHtml = outputText !== '' ? `<${outputTag}${outputTag === 'output' ? attrPart('for', id) : ''}${attrPart('id', outputId)} class="${outputClass}">${escapeHtml(outputText)}</${outputTag}>` : '';
    return `<div class="${joinClass('phone-ios-row', block && 'is-block')}">${labelHtml}<div class="phone-ios-slider-row">${leftHtml}<input type="range" id="${escapeHtmlAttr(id)}" min="${escapeHtmlAttr(min)}" max="${escapeHtmlAttr(max)}" step="${escapeHtmlAttr(step)}" value="${escapeHtmlAttr(value)}"${attrPart('aria-label', ariaLabel)}${boolAttr('disabled', disabled)}>${rightHtml}${outputHtml}</div></div>`;
}
