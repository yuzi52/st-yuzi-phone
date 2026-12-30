import { bindRowSwipe } from './conversation-swipe.js';

const DEFAULT_THRESHOLD = 42;

export function resolveMessageQuoteSwipe(start, end, { threshold = DEFAULT_THRESHOLD } = {}) {
    const initial = start && typeof start === 'object' ? start : {};
    const current = end && typeof end === 'object' ? end : {};
    const horizontal = Number(current.x) - Number(initial.x);
    const vertical = Math.abs(Number(current.y) - Number(initial.y));
    const distance = Math.abs(Number(threshold) || DEFAULT_THRESHOLD);
    if (!Number.isFinite(horizontal) || !Number.isFinite(vertical)) return 'ignore';
    if (vertical > Math.abs(horizontal)) return 'ignore';
    return horizontal <= -distance ? 'quote' : 'ignore';
}

export function bindMessageQuoteSwipeGesture({
    row,
    onQuote = () => {},
    threshold = DEFAULT_THRESHOLD,
    axisThreshold,
} = {}) {
    if (!(row instanceof HTMLElement) || typeof onQuote !== 'function') return () => {};

    const resetDragVisual = () => {
        row.classList.remove('is-quote-swiping');
        row.style.removeProperty('--yuzi-qq-message-quote-swipe-offset');
    };

    return bindRowSwipe(row, {
        axisThreshold,
        move(state, horizontal, event, capture) {
            if (state.axis !== 'horizontal' || horizontal >= 0) {
                resetDragVisual();
                return;
            }
            capture(state.pointerId);
            event.preventDefault();
            row.classList.add('is-quote-swiping');
            const offset = Math.max(-Math.abs(Number(threshold) || DEFAULT_THRESHOLD), horizontal);
            row.style.setProperty('--yuzi-qq-message-quote-swipe-offset', `${offset}px`);
        },
        finish(state, end, event, suppressClick) {
            if (state.axis === 'horizontal' && resolveMessageQuoteSwipe(state.origin, end, { threshold }) === 'quote') {
                event.preventDefault();
                suppressClick();
                onQuote(Object.freeze({ reason: 'left-swipe' }));
            }
            resetDragVisual();
        },
        cancel: resetDragVisual,
        reset: resetDragVisual,
    });
}
