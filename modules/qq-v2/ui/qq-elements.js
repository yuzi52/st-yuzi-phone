import { t } from '../../i18n/index.js';

export function asText(value) {
    return String(value ?? '').trim();
}

export function asInteger(value, fallback = 0) {
    const number = Number(value);
    return Number.isInteger(number) ? number : fallback;
}

export function initial(value) {
    return Array.from(asText(value))[0] || '?';
}

export function createElement(tagName, className = '', text) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

export function createButton(label, className = '', attributes = {}) {
    const button = createElement('button', className);
    button.type = 'button';
    button.textContent = label;
    Object.entries(attributes).forEach(([name, value]) => button.setAttribute(name, value));
    return button;
}

export function createCancelButton(onCancel) {
    const button = createButton(t("取消"), 'yuzi-qq-secondary-button');
    button.addEventListener('click', onCancel);
    return button;
}
