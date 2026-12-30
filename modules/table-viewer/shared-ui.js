import { bindPhoneScrollGuards } from '../phone-core/scroll-guards.js';
import { resolveViewerRuntime } from './runtime.js';

export function showInlineToast(container, msg, isError = false) {
    const root = container.querySelector('.phone-app-page') || container;
    root.querySelector('.phone-inline-toast')?.remove();

    const el = document.createElement('div');
    el.className = `phone-inline-toast ${isError ? 'is-error' : 'is-success'}`;
    el.textContent = String(msg || '');
    root.appendChild(el);

    const runtime = resolveViewerRuntime(root instanceof HTMLElement ? root : container);
    const setTimer = typeof runtime?.setTimeout === 'function' ? runtime.setTimeout.bind(runtime) : window.setTimeout.bind(window);
    setTimer(() => el.classList.add('show'), 10);
    setTimer(() => {
        el.classList.remove('show');
        setTimer(() => el.remove(), 220);
    }, 1600);
}

export const getPhoneBody = container => container.querySelector('.phone-app-body');
export const bindWheelBridge = container => bindPhoneScrollGuards(container);
