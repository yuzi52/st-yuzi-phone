import { getPhoneSettings, subscribePhoneSettingsUpdates } from '../settings.js';
import { getAppearanceFontFamily } from '../settings-app/services/appearance-settings/font-library-service.js';

const NOOP = () => {};

function readSafely(read, fallback) {
    try { return typeof read === 'function' ? read() : fallback; }
    catch { return fallback; }
}

function createReadonlySource(readState, subscribeSettings, settingKey) {
    return Object.freeze({
        getState: readState,
        subscribe(listener) {
            if (typeof listener !== 'function') return NOOP;
            try {
                const unsubscribe = subscribeSettings?.((detail) => {
                    if (!detail?.key || detail.key === settingKey) listener(readState());
                });
                return typeof unsubscribe === 'function' ? unsubscribe : NOOP;
            } catch { return NOOP; }
        },
    });
}

export function createContentPresetHostAppearance(options = {}) {
    const getSettings = options.getPhoneSettings || getPhoneSettings;
    const getFontFamily = options.getAppearanceFontFamily || getAppearanceFontFamily;
    const subscribeSettings = options.subscribeSettings || subscribePhoneSettingsUpdates;

    return Object.freeze({
        theme: createReadonlySource(
            () => Object.freeze({ mode: String(readSafely(getSettings, null)?.phoneThemeMode ?? '').trim().toLowerCase() === 'dark' ? 'dark' : 'light' }),
            subscribeSettings,
            'phoneThemeMode',
        ),
        font: createReadonlySource(
            () => Object.freeze({ family: String(readSafely(getFontFamily, '') ?? '').trim() }),
            subscribeSettings,
            'appearanceFontLibrary',
        ),
    });
}

const readSourceState = source => (
    typeof source?.getState === 'function' ? source.getState()
        : (typeof source?.getSnapshot === 'function' ? source.getSnapshot() : (source || null))
);

export function createContentPresetAppearanceBridge(root, declaration, appearance = {}) {
    const subscriptions = [];
    const integrations = declaration?.integrations || {};
    const bindings = [
        [integrations.theme === true, appearance.theme, '--yuzi-content-preset-theme-mode', s => (typeof s === 'string' ? s : String(s?.mode ?? s?.theme ?? ''))],
        [integrations.font === true, appearance.font, '--yuzi-content-preset-font-family', s => (typeof s === 'string' ? s : String(s?.family ?? s?.fontFamily ?? ''))],
    ];

    for (const [enabled, source, variable, valueOf] of bindings) {
        if (!enabled) continue;
        const apply = state => root?.style?.setProperty?.(variable, String(valueOf(state ?? readSourceState(source)) ?? ''));
        apply(readSourceState(source));
        const unsub = source?.subscribe?.(apply);
        if (typeof unsub === 'function') subscriptions.push(unsub);
    }

    return () => {
        for (const unsub of subscriptions.splice(0)) { try { unsub(); } catch {} }
        for (const [enabled, , variable] of bindings) {
            if (enabled) { try { root?.style?.removeProperty?.(variable); } catch {} }
        }
    };
}
