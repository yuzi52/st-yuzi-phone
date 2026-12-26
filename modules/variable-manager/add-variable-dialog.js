import { t } from '../i18n/index.js';
import { mountSettingsLayer, showSettingsOptionSheet } from '../settings-app/ui/settings-layer.js';
import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';
import { addFloorVariable } from './variable-api.js';
import { findVariableGroup, isVariableGroup, isVariableKey } from './variable-path.js';

function childGroups(data, location) {
    return Object.entries(findVariableGroup(data, location) || {})
        .filter(([key, value]) => isVariableKey(key) && isVariableGroup(value))
        .map(([key]) => key);
}

function automaticType(text) {
    const trimmed = text.trim();
    // Codes such as 001 and long integer identifiers should stay as entered.
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) return 'text';
    const value = Number(trimmed);
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)) ? 'number' : 'text';
}

function hasEditableKeys(value) {
    if (Array.isArray(value)) return value.every(hasEditableKeys);
    return !isVariableGroup(value) || Object.entries(value)
        .every(([key, child]) => isVariableKey(key) && hasEditableKeys(child));
}

function readContent(raw, type) {
    const text = raw.trim();
    switch (type === 'auto' ? automaticType(raw) : type) {
        case 'number':
            if (text && Number.isFinite(Number(text))) return Number(text);
            throw new Error(t("请输入数字，例如 100。"));
        case 'boolean':
            if (/^(true|yes|是)$/i.test(text)) return true;
            if (/^(false|no|否)$/i.test(text)) return false;
            throw new Error(t("请输入「是」或「否」。"));
        case 'json': {
            let value;
            try { value = JSON.parse(text); } catch { /* Invalid JSON retains the draft. */ }
            if (value !== null && typeof value !== 'object') throw new Error(t("请输入有效的 JSON 数组、对象或 null。"));
            if (!hasEditableKeys(value)) throw new Error(t("JSON 对象中的名称不能含有点号、方括号、换行或使用保留名称。"));
            return value;
        }
        default:
            return raw;
    }
}

function buildAddVariableForm() {
    return `
        <form class="vm-dialog vm-add-dialog" novalidate>
            <div class="vm-dialog-title" id="vm-add-title">${t`添加变量`}</div>
            <div class="vm-dialog-body">
                <div class="vm-dialog-field">
                    <div class="vm-dialog-label" id="vm-add-location-label">${t`添加位置`}</div>
                    <div class="vm-add-location" role="group" aria-labelledby="vm-add-location-label"></div>
                    <p class="vm-dialog-hint" data-vm-add-location-hint hidden></p>
                </div>
                <div class="vm-dialog-field">
                    <label class="vm-dialog-label" for="vm-add-name">${t`变量名称`}</label>
                    <input type="text" class="phone-ios-field" id="vm-add-name" placeholder="${t`例如：体力`}" autocomplete="off" spellcheck="false" required>
                </div>
                <div class="vm-dialog-field">
                    <label class="vm-dialog-label" for="vm-add-value">${t`变量内容`}</label>
                    <textarea class="phone-ios-field" id="vm-add-value" rows="3" placeholder="${t`例如：100 或 开心`}" spellcheck="false"></textarea>
                </div>
                <div class="vm-dialog-field phone-ios-group">
                    <button type="button" class="phone-ios-row is-tappable" data-vm-add-action="type" aria-haspopup="dialog">
                        <span class="phone-ios-row-label">${t`内容类型`}</span>
                        <span class="phone-ios-row-value" data-vm-add-type></span>
                        <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
                    </button>
                </div>
            </div>
            <div class="vm-add-error" role="alert" id="vm-add-error" hidden></div>
            <div class="vm-dialog-buttons">
                <button type="button" class="vm-dialog-btn vm-dialog-cancel" data-vm-add-action="cancel">${t`取消`}</button>
                <button type="submit" class="vm-dialog-btn vm-dialog-confirm">${t`添加`}</button>
            </div>
        </form>
    `;
}

export function showAddVariableDialog(page, { target, runtime, onAdded }) {
    const mountRoot = page.querySelector('.vm-page') || page;
    if (mountRoot.querySelector('.vm-add-dialog')) return;

    const overlay = document.createElement('div');
    overlay.className = 'vm-dialog-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'vm-add-title');
    overlay.innerHTML = buildAddVariableForm();
    const form = overlay.firstElementChild;
    const locationRow = form.querySelector('.vm-add-location');
    const locationHint = form.querySelector('[data-vm-add-location-hint]');
    const nameInput = form.querySelector('#vm-add-name');
    const valueInput = form.querySelector('#vm-add-value');
    const typeValue = form.querySelector('[data-vm-add-type]');
    const errorBox = form.querySelector('#vm-add-error');
    const submit = form.querySelector('button[type="submit"]');
    const typeLabels = { auto: t("自动识别"), text: t("文字"), number: t("数字"), boolean: t("是 / 否"), json: t("JSON（数组、对象或空值）") };
    let location = [];
    let contentType = 'auto';
    let closePicker = null;
    let saving = false;

    const layer = mountSettingsLayer(overlay, runtime, () => closePicker?.(), mountRoot, {
        local: true,
        canDismiss: () => !saving,
        initialFocus: nameInput,
    });
    if (!layer) return;

    const setError = (message = '', field = null) => {
        for (const input of [nameInput, valueInput]) {
            if (input === field) {
                input.setAttribute('aria-invalid', 'true');
                input.setAttribute('aria-describedby', errorBox.id);
            } else {
                input.removeAttribute('aria-invalid');
                input.removeAttribute('aria-describedby');
            }
        }
        errorBox.textContent = message;
        errorBox.hidden = !message;
        field?.focus();
    };

    const renderLocation = () => {
        const canGoDeeper = location.length > 0 && childGroups(target.data, location).length > 0;
        const other = t("其他");
        locationRow.innerHTML = (location.length ? location : [other]).map((key, index) => `
            ${index ? '<span class="vm-add-path-chevron" aria-hidden="true">›</span>' : ''}
            <span class="vm-add-path-chip">
                <button type="button" class="phone-ios-mini-btn vm-add-path-choice" data-vm-add-location="${index}" title="${escapeHtmlAttr(key)}" aria-haspopup="dialog">${escapeHtml(key)}</button>
                ${index ? `<button type="button" class="phone-ios-mini-btn vm-add-path-remove" data-vm-add-remove="${index}" aria-label="${escapeHtmlAttr(t`去掉「${key}」这一级`)}">×</button>` : ''}
            </span>
        `).join('') + (canGoDeeper ? `
            <span class="vm-add-path-chevron" aria-hidden="true">›</span>
            <button type="button" class="phone-ios-mini-btn vm-add-path-next" data-vm-add-location="${location.length}" aria-haspopup="dialog">${t`＋ 选子分组`}</button>` : '');
        locationHint.hidden = !canGoDeeper;
        locationHint.textContent = canGoDeeper ? t`不选子分组，也可以直接加到「${location.at(-1)}」。` : '';
    };

    const renderType = () => {
        typeValue.textContent = contentType === 'auto'
            ? t`自动识别（${typeLabels[automaticType(valueInput.value)]}）`
            : typeLabels[contentType];
    };

    const changeLocation = (next) => {
        location = next;
        renderLocation();
        setError();
        locationRow.querySelector(`[data-vm-add-location="${Math.max(0, location.length - 1)}"]`)?.focus();
    };

    const choose = (title, groups, onSelect) => {
        closePicker = showSettingsOptionSheet({
            title, groups, runtime, onSelect,
            onClose: () => {
                closePicker = null;
                overlay.inert = false;
            },
        });
        overlay.inert = Boolean(closePicker);
    };

    layer.bind(form, 'click', (event) => {
        const button = event.target.closest('button');
        if (!button || saving || closePicker) return;
        if (button.dataset.vmAddRemove !== undefined) {
            changeLocation(location.slice(0, Number(button.dataset.vmAddRemove)));
        } else if (button.dataset.vmAddLocation !== undefined) {
            const index = Number(button.dataset.vmAddLocation);
            const parent = location.slice(0, index);
            const keys = childGroups(target.data, parent);
            const options = (index === 0 ? ['', ...keys] : keys).map(value => ({
                value, label: value || t("其他"), selected: value === (location[index] ?? ''),
            }));
            choose(index === 0 ? t("选择添加位置") : t("选择子分组"), [{ options }], value => {
                changeLocation(value ? [...parent, value] : []);
            });
        } else if (button.dataset.vmAddAction === 'type') {
            const optionsFor = keys => keys.map(value => ({ value, label: typeLabels[value], selected: value === contentType }));
            choose(t("内容类型"), [
                { options: optionsFor(['auto', 'text', 'number', 'boolean']) },
                { header: t("高级选项"), options: optionsFor(['json']) },
            ], (value) => {
                contentType = value;
                renderType();
                setError();
            });
        } else if (button.dataset.vmAddAction === 'cancel') {
            layer.close();
        }
    });

    layer.bind(form, 'input', () => {
        setError();
        renderType();
    });

    layer.bind(form, 'submit', async (event) => {
        event.preventDefault();
        if (saving || closePicker) return;
        const name = nameInput.value.trim();
        if (!name) return setError(t("请填写变量名称。"), nameInput);
        if (!isVariableKey(name)) return setError(t("变量名称不能含有点号、方括号、换行或使用保留名称。"), nameInput);
        let value;
        try {
            value = readContent(valueInput.value, contentType);
        } catch (error) {
            return setError(error.message, valueInput);
        }

        setError();
        saving = true;
        const controls = [...form.elements];
        for (const control of controls) control.disabled = true;
        form.setAttribute('aria-busy', 'true');
        submit.textContent = t("添加中…");
        let added;
        let failure;
        try {
            added = await addFloorVariable(target.messageId, {
                source: target.source, location, name, value, isCurrent: target.isCurrent,
            });
        } catch (error) {
            failure = error;
        }
        if (!overlay.isConnected) return;
        if (added) {
            layer.close();
            onAdded(added);
            return;
        }
        saving = false;
        for (const control of controls) control.disabled = false;
        form.removeAttribute('aria-busy');
        submit.textContent = t("添加");
        const field = failure?.code === 'duplicate' ? nameInput : null;
        setError(failure?.message || t("添加失败"), field);
        if (!field) submit.focus({ preventScroll: true });
    });

    renderLocation();
    renderType();
}
