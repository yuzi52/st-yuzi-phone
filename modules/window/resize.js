import { PHONE_CONTAINER_SIZE_LIMITS, constrainPosition, savePhoneSettingsPatch } from '../settings.js';
import { RESIZE_BOUND_ATTR, getWindowInteractionRuntime } from './runtime.js';
import { clearPhoneTemporaryLayers } from '../phone-core/shell-temporary-layer-host.js';

const resizeDeps = {
    constrainPosition,
    savePhoneSettingsPatch,
    getWindowInteractionRuntime,
};

function resolveResizeBounds(startLeft, startTop) {
    const widthLimit = PHONE_CONTAINER_SIZE_LIMITS.width;
    const heightLimit = PHONE_CONTAINER_SIZE_LIMITS.height;
    const viewportWidth = Number.isFinite(window.innerWidth) ? window.innerWidth : widthLimit.max;
    const viewportHeight = Number.isFinite(window.innerHeight) ? window.innerHeight : heightLimit.max;
    const availableWidth = Math.max(0, viewportWidth - startLeft);
    const availableHeight = Math.max(0, viewportHeight - startTop);

    return {
        minWidth: widthLimit.min,
        minHeight: heightLimit.min,
        maxWidth: Math.max(widthLimit.min, Math.min(widthLimit.max, availableWidth)),
        maxHeight: Math.max(heightLimit.min, Math.min(heightLimit.max, availableHeight)),
    };
}

export function __test__setDeps(overrides = {}) {
    if (!overrides || typeof overrides !== 'object') return;
    Object.assign(resizeDeps, overrides);
}

export function initPhoneShellResize() {
    const phoneEl = document.getElementById('yuzi-phone-standalone');
    if (!phoneEl) return;

    const runtime = resizeDeps.getWindowInteractionRuntime();

    phoneEl.querySelectorAll('.yuzi-phone-resize').forEach((handle) => {
        if (!(handle instanceof HTMLElement)) return;
        if (handle.dataset[RESIZE_BOUND_ATTR] === '1') return;

        handle.dataset[RESIZE_BOUND_ATTR] = '1';

        let isResizing = false;
        let pointerId = null;
        let dir = '';
        let startX = 0;
        let startY = 0;
        let startWidth = 0;
        let startHeight = 0;
        let startLeft = 0;
        let startTop = 0;
        let resizeBounds = null;
        let nextWidth = 0;
        let nextHeight = 0;
        let hasResized = false;
        let frameId = null;

        function applySize() {
            phoneEl.style.width = `${Math.round(nextWidth)}px`;
            phoneEl.style.height = `${Math.round(nextHeight)}px`;
        }

        function renderSize() {
            frameId = null;
            applySize();
        }

        function onContextMenu(event) {
            event.preventDefault();
        }

        function onPointerDown(event) {
            event.preventDefault();
            event.stopPropagation();
            window.dispatchEvent(new CustomEvent('yuzi-phone-resize-start'));
            clearPhoneTemporaryLayers();

            if (frameId !== null) {
                runtime.cancelAnimationFrame(frameId);
                frameId = null;
            }

            dir = handle.getAttribute('data-dir') || '';
            const rect = phoneEl.getBoundingClientRect();

            isResizing = true;
            pointerId = event.pointerId;
            startX = event.clientX;
            startY = event.clientY;
            startWidth = rect.width;
            startHeight = rect.height;
            startLeft = rect.left;
            startTop = rect.top;
            resizeBounds = resolveResizeBounds(startLeft, startTop);
            nextWidth = Math.max(resizeBounds.minWidth, Math.min(startWidth, resizeBounds.maxWidth));
            nextHeight = Math.max(resizeBounds.minHeight, Math.min(startHeight, resizeBounds.maxHeight));
            hasResized = false;

            handle.setPointerCapture(event.pointerId);
            phoneEl.classList.add('resizing');
        }

        function onPointerMove(event) {
            if (!isResizing || event.pointerId !== pointerId) return;

            event.preventDefault();

            const {
                minWidth,
                minHeight,
                maxWidth,
                maxHeight,
            } = resizeBounds || resolveResizeBounds(startLeft, startTop);

            let width = Math.max(minWidth, Math.min(startWidth, maxWidth));
            let height = Math.max(minHeight, Math.min(startHeight, maxHeight));

            const deltaX = event.clientX - startX;
            const deltaY = event.clientY - startY;

            if (dir.includes('e')) {
                width = Math.max(minWidth, Math.min(startWidth + deltaX, maxWidth));
            }
            if (dir.includes('s')) {
                height = Math.max(minHeight, Math.min(startHeight + deltaY, maxHeight));
            }

            nextWidth = width;
            nextHeight = height;
            hasResized = true;

            if (frameId === null) {
                frameId = runtime.requestAnimationFrame(renderSize);
            }
        }

        function onPointerUp(event) {
            if (!isResizing || event.pointerId !== pointerId) return;

            isResizing = false;
            if (frameId !== null) {
                runtime.cancelAnimationFrame(frameId);
                frameId = null;
            }
            if (hasResized) {
                applySize();
            }

            try {
                handle.releasePointerCapture(event.pointerId);
            } catch {}
            phoneEl.classList.remove('resizing');

            const left = parseInt(phoneEl.style.left, 10) || 0;
            const top = parseInt(phoneEl.style.top, 10) || 0;
            const constrained = resizeDeps.constrainPosition(left, top, phoneEl.offsetWidth, phoneEl.offsetHeight);

            phoneEl.style.left = constrained.x + 'px';
            phoneEl.style.top = constrained.y + 'px';
            window.dispatchEvent(new CustomEvent('yuzi-phone-resize-end'));

            resizeDeps.savePhoneSettingsPatch({
                phoneContainerX: constrained.x,
                phoneContainerY: constrained.y,
                phoneContainerWidth: phoneEl.offsetWidth,
                phoneContainerHeight: phoneEl.offsetHeight,
            });

            pointerId = null;
            dir = '';
            resizeBounds = null;
            hasResized = false;
        }

        runtime.addEventListener(handle, 'contextmenu', onContextMenu);
        runtime.addEventListener(handle, 'pointerdown', onPointerDown);
        runtime.addEventListener(handle, 'pointermove', onPointerMove);
        runtime.addEventListener(handle, 'pointerup', onPointerUp);
        runtime.addEventListener(handle, 'pointercancel', onPointerUp);

        runtime.registerCleanup(() => {
            if (frameId !== null) {
                runtime.cancelAnimationFrame(frameId);
                frameId = null;
            }
            isResizing = false;
            pointerId = null;
            dir = '';
            resizeBounds = null;
            hasResized = false;
            phoneEl.classList.remove('resizing');
            delete handle.dataset[RESIZE_BOUND_ATTR];
        });
    });
}
