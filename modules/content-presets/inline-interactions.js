export function createContentPresetInlineInteractions(options = {}) {
    const documentRef = options.document ?? globalThis.document;
    const findComposer = options.findComposer ?? (() => documentRef?.querySelector?.('#send_textarea') ?? null);
    const createEvent = options.createEvent ?? ((type, init) => new Event(type, init));
    const { onStateChange } = options;
    let state = {
        expanded: options.initialState?.expanded === true,
        activeTab: options.initialState?.activeTab ?? null,
    };

    const publish = (patch) => {
        state = { ...state, ...patch };
        const next = { ...state };
        onStateChange?.(next);
        return next;
    };

    return {
        getState: () => ({ ...state }),
        expand: nextExpanded => publish({ expanded: typeof nextExpanded === 'boolean' ? nextExpanded : !state.expanded }),
        tab: tabId => publish({ activeTab: tabId ?? null }),
        appendToComposer(text) {
            const composer = findComposer();
            if (!composer || typeof composer.value !== 'string') return { ok: false, reason: 'composer-not-found' };
            composer.value += String(text ?? '');
            const end = composer.value.length;
            composer.selectionStart = end;
            composer.selectionEnd = end;
            composer.dispatchEvent?.(createEvent('input', { bubbles: true }));
            composer.dispatchEvent?.(createEvent('change', { bubbles: true }));
            composer.focus?.();
            return { ok: true, value: composer.value };
        },
    };
}
