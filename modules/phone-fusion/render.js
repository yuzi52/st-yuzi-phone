import { navigateBack } from '../phone-core/routing.js';
import { showNotification } from '../integration/toast-bridge.js';
import { Logger } from '../error-handler.js';
import { buildFusionPageHtml } from './templates.js';
import { cleanupFusionPageResources, createFusionPageRuntime } from './runtime.js';
import { createFusionInteractionController } from './interactions.js';

const FUSION_PAGE_INSTANCE_KEY = '__yuziFusionPageInstance';

export function renderFusion(container) {
    if (!(container instanceof HTMLElement)) return;

    container[FUSION_PAGE_INSTANCE_KEY]?.dispose?.();
    cleanupFusionPageResources();

    const runtime = createFusionPageRuntime(container);
    if (!runtime) return;

    let disposed = false;
    const controller = createFusionInteractionController({
        navigateBack,
        Logger,
        showNotification,
        runtime,
    });

    const instance = {
        runtime,
        dispose() {
            if (disposed) return;
            disposed = true;
            runtime.dispose?.();
            if (container[FUSION_PAGE_INSTANCE_KEY] === instance) {
                delete container[FUSION_PAGE_INSTANCE_KEY];
            }
        },
        mount() {
            if (disposed) return;
            controller.reset();
            container.innerHTML = buildFusionPageHtml();
            runtime.registerCleanup?.(controller.bind(container));
        },
    };

    container[FUSION_PAGE_INSTANCE_KEY] = instance;
    instance.mount();
}
