const DEFAULT_LAYER_ID = 'yuzi-phone-fullscreen-overlay-layer';
const DEFAULT_LAYER_CLASS = 'yuzi-phone-fullscreen-overlay-layer';

function removeAllChildren(element) {
    if (!element) return;
    if (typeof element.replaceChildren === 'function') return element.replaceChildren();
    while (element.firstChild) element.removeChild(element.firstChild);
}

export function createFullscreenOverlayLayerRuntime(options = {}) {
    const documentRef = options.documentRef || globalThis.document;
    const layerId = String(options.layerId || DEFAULT_LAYER_ID);
    const layerClassName = String(options.layerClassName || DEFAULT_LAYER_CLASS);
    let disposed = false;
    let layerElement = null;

    const getElement = () => {
        if (disposed) return null;
        if (layerElement?.parentNode) return layerElement;
        layerElement = documentRef?.getElementById?.(layerId) || null;
        return layerElement;
    };

    const mount = () => {
        if (disposed) return null;
        let element = getElement();
        if (!element) {
            if (!documentRef?.body || typeof documentRef.createElement !== 'function') return null;
            element = documentRef.createElement('div');
            element.id = layerId;
            layerElement = element;
        }
        element.className = layerClassName;
        element.setAttribute?.('aria-hidden', 'true');
        element.setAttribute?.('role', 'presentation');
        if (documentRef?.body && element.parentNode !== documentRef.body) {
            documentRef.body.appendChild(element);
        }
        return element;
    };

    return {
        mount,
        getElement,
        clear: () => removeAllChildren(getElement()),
        dispose() {
            if (disposed) return;
            const mounted = getElement();
            removeAllChildren(mounted);
            mounted?.remove?.();
            layerElement = null;
            disposed = true;
        },
        isMounted: () => Boolean(getElement()?.parentNode),
        isDisposed: () => disposed,
    };
}
