import { getPhoneSettings, savePhoneSetting, subscribePhoneSettingsUpdates } from '../../settings.js';
import { buildSettingsHomePageHtml } from '../layout/frame.js';
import { createPageBinder, createSimplePageFactory } from '../ui/page-helpers.js';

export const createHomePage = createSimplePageFactory(renderHomePage);

export function renderHomePage(ctx) {
    const { container, state, render, navigateBack, pageRuntime } = ctx;
    container.innerHTML = buildSettingsHomePageHtml();

    const { runtime, bind } = createPageBinder(pageRuntime);
    const bottomToggle = container.querySelector('#yuzi-bottom-enabled');
    bind(bottomToggle, 'click', () => {
        savePhoneSetting('bottomVisualization', {
            ...getPhoneSettings().bottomVisualization,
            enabled: bottomToggle.getAttribute('aria-checked') !== 'true',
        });
    });
    runtime?.registerCleanup?.(subscribePhoneSettingsUpdates(() => {
        if (bottomToggle) bottomToggle.setAttribute('aria-checked', String(getPhoneSettings().bottomVisualization.enabled));
    }));
    bind(container.querySelector('.phone-nav-back'), 'click', navigateBack);
    container.querySelectorAll('.phone-settings-home-trigger').forEach((button) => {
        bind(button, 'click', () => {
            const entry = String(button.dataset.entry || '').trim();
            if (!entry) return;
            state.mode = entry;
            render();
        });
    });
}
