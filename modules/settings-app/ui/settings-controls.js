import { showSettingsOptionSheet } from './settings-layer.js';

const STEP_SELECTOR = '.phone-ios-stepper[data-settings-stepper] .phone-ios-stepper-btn';
const findById = (container, id) => (id ? container.querySelector(`#${CSS.escape(id)}`) : null);
const dispatch = (target, ...types) => types.forEach(type => target.dispatchEvent(new Event(type, { bubbles: true })));

const readOption = option => ({
    value: option.value,
    label: option.dataset.label || option.textContent.trim(),
    sub: option.dataset.sub || '',
    badge: option.dataset.badge || '',
    selected: option.selected,
    disabled: option.disabled || option.parentElement?.disabled === true,
});

function collectOptionGroups(selectEl) {
    const groups = [];
    let loose = null;
    [...selectEl.children].forEach((child) => {
        if (child.tagName === 'OPTGROUP') {
            groups.push({ header: child.label, options: [...child.children].map(readOption) });
            return;
        }
        if (child.tagName !== 'OPTION') return;
        if (!loose) { loose = { header: '', options: [] }; groups.push(loose); }
        loose.options.push(readOption(child));
    });
    return groups;
}

function syncSelectRow(row, selectEl) {
    const valueEl = row.querySelector('.phone-ios-row-value-text');
    const current = selectEl.selectedOptions?.[0];
    if (valueEl && current) valueEl.textContent = current.dataset.short || current.textContent.trim();
}

function syncSegment(seg, selectEl) {
    seg.querySelectorAll('[data-value]').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.value === selectEl.value)));
}

function syncStepper(stepper, inputEl) {
    const output = stepper.querySelector('.phone-ios-stepper-value');
    const rounded = Math.round(Number(inputEl.value) * 1000) / 1000;
    if (output) output.textContent = `${Number.isFinite(rounded) ? rounded : ''}${stepper.dataset.unit || ''}`;
    const value = Number(inputEl.value);
    const [minus, plus] = stepper.querySelectorAll('.phone-ios-stepper-btn');
    if (minus) minus.disabled = inputEl.disabled || value <= Number(inputEl.min);
    if (plus) plus.disabled = inputEl.disabled || value >= Number(inputEl.max);
}

export function bindSettingsGroupedControls(container, runtime = null, canInteract = () => true) {
    if (!container || typeof container.addEventListener !== 'function') return () => {};

    let hold = null, repeatTimer = null, suppressedClick = null;
    const step = (button, commit = true) => {
        if (!canInteract() || !container.contains(button) || button.disabled) return null;
        const stepper = button.closest('.phone-ios-stepper');
        const input = findById(container, stepper.dataset.settingsStepper);
        if (!input || input.disabled) return null;
        const amount = (Number(stepper.dataset.step) || 1) * (Number(button.dataset.direction) || 0);
        const next = Math.min(Number(input.max), Math.max(Number(input.min), (Number(input.value) || 0) + amount));
        const value = String(Math.round(next * 1000) / 1000);
        if (input.value === value) return null;
        input.value = value;
        syncStepper(stepper, input);
        dispatch(input, ...(commit ? ['input', 'change'] : ['input']));
        return input;
    };

    const toggleHoldListeners = (add) => {
        const fn = add ? 'addEventListener' : 'removeEventListener';
        document[fn]('pointerup', onPointerEnd, true);
        document[fn]('pointercancel', onPointerEnd, true);
        document[fn]('pointermove', onPointerMove, add ? { capture: true, passive: true } : true);
        document[fn]('visibilitychange', onVisibility);
        window[fn]('blur', finishHold);
    };
    const finishHold = (cancelled = false) => {
        if (!hold) return;
        clearTimeout(repeatTimer);
        repeatTimer = null;
        const current = hold;
        hold = null;
        toggleHoldListeners(false);
        if (current.input || cancelled) suppressedClick = { button: current.button, until: Date.now() + 700 };
        if (current.input) dispatch(current.input, 'change');
    };
    const onPointerEnd = (event) => { if (event.pointerId === hold?.pointerId) finishHold(event.type === 'pointercancel'); };
    const onVisibility = () => { if (document.hidden) finishHold(true); };
    const onPointerMove = (event) => {
        if (!hold || event.pointerId !== hold.pointerId) return;
        const rect = hold.button.getBoundingClientRect();
        if (Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10
            || event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) finishHold(true);
    };
    const repeat = () => {
        if (!hold) return;
        if (!canInteract() || !hold.button.isConnected) { finishHold(true); return; }
        const input = step(hold.button, false);
        if (!hold || !input) return;
        hold.input = input;
        repeatTimer = setTimeout(repeat, 90);
    };
    const onPointerDown = (event) => {
        if (hold || event.button !== 0 || event.isPrimary === false || !canInteract()) return;
        const button = event.target?.closest?.(STEP_SELECTOR);
        if (!button || !container.contains(button) || button.disabled || !button.closest('[data-settings-repeat]')) return;
        suppressedClick = null;
        hold = { button, pointerId: event.pointerId, x: event.clientX, y: event.clientY, input: null };
        toggleHoldListeners(true);
        repeatTimer = setTimeout(repeat, 350);
    };
    const onContextMenu = (event) => { if (hold && hold.button.contains(event.target)) event.preventDefault(); };

    container.querySelectorAll('.phone-ios-seg[data-settings-seg]').forEach((seg) => {
        const selectEl = findById(container, seg.dataset.settingsSeg);
        if (selectEl) syncSegment(seg, selectEl);
    });
    container.querySelectorAll('.phone-ios-stepper[data-settings-stepper]').forEach((stepper) => {
        const inputEl = findById(container, stepper.dataset.settingsStepper);
        if (inputEl) syncStepper(stepper, inputEl);
    });

    const onClick = (event) => {
        if (!canInteract()) return;
        const selectRow = event.target?.closest?.('[data-settings-select]');
        if (selectRow && container.contains(selectRow)) {
            const selectEl = findById(container, selectRow.dataset.settingsSelect);
            if (!selectEl || selectEl.disabled) return;
            showSettingsOptionSheet({
                title: selectRow.dataset.sheetTitle || selectRow.querySelector('.phone-ios-row-label')?.textContent?.trim() || '',
                subtitle: selectRow.dataset.sheetSubtitle || '',
                footer: selectRow.dataset.sheetFooter || '',
                className: selectRow.dataset.settingsLayerClass || '',
                groups: collectOptionGroups(selectEl),
                runtime,
                onSelect: (value) => {
                    if (selectEl.value === value || !canInteract()) return;
                    selectEl.value = value;
                    if (!selectRow.hasAttribute('data-settings-defer-sync')) syncSelectRow(selectRow, selectEl);
                    dispatch(selectEl, 'change');
                },
            });
            return;
        }
        const segButton = event.target?.closest?.('.phone-ios-seg[data-settings-seg] [data-value]');
        if (segButton && container.contains(segButton)) {
            const seg = segButton.closest('.phone-ios-seg');
            const selectEl = findById(container, seg.dataset.settingsSeg);
            if (!selectEl || selectEl.value === segButton.dataset.value) return;
            selectEl.value = segButton.dataset.value;
            syncSegment(seg, selectEl);
            dispatch(selectEl, 'change');
            return;
        }
        const stepButton = event.target?.closest?.(STEP_SELECTOR);
        if (stepButton && container.contains(stepButton)) {
            if (event.detail !== 0 && suppressedClick?.button === stepButton && Date.now() <= suppressedClick.until) {
                suppressedClick = null;
                event.preventDefault();
                return;
            }
            step(stepButton);
        }
    };

    const onInput = (event) => {
        if (!event.target?.id) return;
        const escaped = CSS.escape(event.target.id);
        const stepper = container.querySelector(`.phone-ios-stepper[data-settings-stepper="${escaped}"]`);
        if (stepper) syncStepper(stepper, event.target);
        const seg = container.querySelector(`.phone-ios-seg[data-settings-seg="${escaped}"]`);
        if (seg) syncSegment(seg, event.target);
    };

    const listeners = [['pointerdown', onPointerDown], ['contextmenu', onContextMenu], ['click', onClick], ['input', onInput], ['change', onInput]];
    listeners.forEach(([type, handler]) => container.addEventListener(type, handler));
    return () => {
        finishHold();
        listeners.forEach(([type, handler]) => container.removeEventListener(type, handler));
    };
}
