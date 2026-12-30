const DEFAULT_THRESHOLD = 42;
const DEFAULT_AXIS_THRESHOLD = 6;
const CLICK_SUPPRESS_MS = 500;

export function resolveConversationSwipe(start, end, { threshold = DEFAULT_THRESHOLD } = {}) {
    const initial = start && typeof start === 'object' ? start : {};
    const current = end && typeof end === 'object' ? end : {};
    const horizontal = Number(current.x) - Number(initial.x);
    const vertical = Math.abs(Number(current.y) - Number(initial.y));
    if (!Number.isFinite(horizontal) || !Number.isFinite(vertical)) return 'ignore';
    if (vertical > Math.abs(horizontal)) return 'close';
    if (Math.abs(horizontal) < threshold) return 'ignore';
    return horizontal < 0 ? 'open' : 'close';
}

export function clampConversationSwipeOffset(offset, revealWidth) {
    const width = Math.max(0, Number(revealWidth) || 0);
    const value = Number(offset);
    if (!Number.isFinite(value) || width === 0) return 0;
    return Math.min(0, Math.max(-width, value));
}

// 会话行按下即捕获指针。消息行等到确实左滑再捕获，保留气泡内按钮的点击。
export function bindRowSwipe(row, { axisThreshold = DEFAULT_AXIS_THRESHOLD, start, move, finish, cancel, reset }) {
    let activePointer = null;
    let suppressClickUntil = 0;
    const capture = (id) => {
        try { row.setPointerCapture?.(id); } catch {}
    };
    const release = () => {
        const id = activePointer?.pointerId;
        activePointer = null;
        if (id == null) return;
        try { if (row.hasPointerCapture?.(id)) row.releasePointerCapture(id); } catch {}
    };
    const suppressClick = () => { suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS; };
    const point = (event) => ({ x: Number(event.clientX) || 0, y: Number(event.clientY) || 0 });
    const current = (event) => activePointer?.pointerId === event.pointerId ? activePointer : null;

    const handlePointerDown = (event) => {
        if (event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return;
        activePointer = { pointerId: event.pointerId, origin: point(event), axis: '' };
        start?.(activePointer, capture);
    };
    const handlePointerMove = (event) => {
        const state = current(event);
        if (!state) return;
        const { x, y } = point(event);
        const horizontal = x - state.origin.x;
        const vertical = y - state.origin.y;
        if (!state.axis) {
            if (Math.max(Math.abs(horizontal), Math.abs(vertical)) < axisThreshold) return;
            state.axis = Math.abs(horizontal) >= Math.abs(vertical) ? 'horizontal' : 'vertical';
        }
        move(state, horizontal, event, capture);
    };
    const handlePointerUp = (event) => {
        const state = current(event);
        if (!state) return;
        finish(state, { x: event.clientX, y: event.clientY }, event, suppressClick);
        release();
    };
    const handlePointerCancel = (event) => {
        const state = current(event);
        if (!state) return;
        cancel(state, 'cancel');
        release();
    };
    const handleLostPointerCapture = (event) => {
        const state = current(event);
        if (!state) return;
        cancel(state, 'capture-lost');
        activePointer = null;
    };

    const handleClick = (event) => {
        if (Date.now() > suppressClickUntil) return;
        suppressClickUntil = 0;
        event.preventDefault();
        event.stopPropagation();
    };

    const preventNativeDrag = (event) => event.preventDefault();

    row.addEventListener('pointerdown', handlePointerDown);
    row.addEventListener('pointermove', handlePointerMove);
    row.addEventListener('pointerup', handlePointerUp);
    row.addEventListener('pointercancel', handlePointerCancel);
    row.addEventListener('lostpointercapture', handleLostPointerCapture);
    row.addEventListener('dragstart', preventNativeDrag);
    row.addEventListener('click', handleClick, true);

    return () => {
        row.removeEventListener('pointerdown', handlePointerDown);
        row.removeEventListener('pointermove', handlePointerMove);
        row.removeEventListener('pointerup', handlePointerUp);
        row.removeEventListener('pointercancel', handlePointerCancel);
        row.removeEventListener('lostpointercapture', handleLostPointerCapture);
        row.removeEventListener('dragstart', preventNativeDrag);
        row.removeEventListener('click', handleClick, true);
        reset();
        activePointer = null;
    };
}

export function bindConversationSwipeGesture({
    shell,
    row,
    deleteAction,
    threshold = DEFAULT_THRESHOLD,
    axisThreshold = DEFAULT_AXIS_THRESHOLD,
    onSettle = () => {},
} = {}) {
    if (!(shell instanceof HTMLElement) || !(row instanceof HTMLElement) || !(deleteAction instanceof HTMLElement)) {
        return () => {};
    }

    const readRevealWidth = () => Math.max(
        1,
        deleteAction.getBoundingClientRect().width || deleteAction.offsetWidth || 0,
    );

    const resetDragVisual = (open) => {
        shell.classList.remove('is-dragging', 'is-revealing');
        shell.style.removeProperty('--yuzi-qq-swipe-offset');
        shell.classList.toggle('is-swiped', open);
    };

    const settle = (open, reason) => {
        resetDragVisual(open);
        onSettle({ open, reason });
    };

    return bindRowSwipe(row, {
        axisThreshold,
        start(state, capture) {
            state.startOpen = shell.classList.contains('is-swiped');
            capture(state.pointerId);
        },
        move(state, horizontal, event) {
            if (state.axis === 'vertical') {
                if (!state.verticalSettled) settle(false, 'vertical');
                state.verticalSettled = true;
                return;
            }
            event.preventDefault();
            const width = readRevealWidth();
            const offset = clampConversationSwipeOffset((state.startOpen ? -width : 0) + horizontal, width);
            shell.classList.add('is-dragging');
            shell.classList.toggle('is-revealing', offset < 0);
            shell.style.setProperty('--yuzi-qq-swipe-offset', `${offset}px`);
        },
        finish(state, end, event, suppressClick) {
            if (state.axis) suppressClick();
            if (state.axis !== 'horizontal') return;
            const direction = resolveConversationSwipe(state.origin, end, { threshold });
            event.preventDefault();
            settle(direction === 'ignore' ? state.startOpen : direction === 'open', direction);
        },
        cancel: (state, reason) => settle(state.axis === 'vertical' ? false : state.startOpen, reason),
        reset: () => resetDragVisual(false),
    });
}
