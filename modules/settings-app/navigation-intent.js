import { navigateTo } from '../phone-core/routing.js';

let pendingSettingsIntent = null;

export function setSettingsNavigationIntent(intent = null) {
    if (!intent || typeof intent !== 'object') {
        pendingSettingsIntent = null;
        return;
    }
    const mode = String(intent.mode || '').trim();
    pendingSettingsIntent = mode
        ? {
            mode,
            returnOnBack: intent.returnOnBack === true,
        }
        : null;
}

export function consumeSettingsNavigationIntent() {
    const next = pendingSettingsIntent;
    pendingSettingsIntent = null;
    return next;
}

export function openSettingsEntry(mode = 'comm', { returnOnBack = true } = {}) {
    setSettingsNavigationIntent({ mode, returnOnBack });
    navigateTo('settings');
}
