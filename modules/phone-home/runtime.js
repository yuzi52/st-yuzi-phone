import { phoneRuntime } from '../phone-core/state.js';
import { registerRoutePageCleanup } from '../phone-core/route-page-lifecycle.js';
import { createRuntimeScope } from '../runtime-manager.js';

const runtimes = new WeakMap();

export function ensureHomeInteractionRuntime(container) {
    const previous = runtimes.get(container);
    if (previous && !previous.isDisposed()) return previous;

    const runtime = createRuntimeScope('phone-home');
    runtimes.set(container, runtime);
    const releasePage = registerRoutePageCleanup(container, runtime.dispose);
    const releasePhone = phoneRuntime.registerCleanup(runtime.dispose);
    runtime.registerCleanup(() => {
        releasePage();
        releasePhone();
        runtimes.delete(container);
    });
    return runtime;
}
