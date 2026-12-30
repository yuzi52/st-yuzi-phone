import { getPhoneCoreState } from '../phone-core/state.js';
import { isContentPresetFullPageRuntimeEnabled } from './activation-gate.js';
import { commitContentPresetIndex, markContentPresetIndexUnavailable } from './index-state.js';
import { loadContentPresetIndex } from './repository.js';
import { convergeCurrentContentPresetRoute } from './route-convergence.js';

const DEFAULT_STARTUP_DEPS = Object.freeze({
    commitContentPresetIndex, convergeCurrentContentPresetRoute, getPhoneCoreState,
    isContentPresetFullPageRuntimeEnabled, loadContentPresetIndex, markContentPresetIndexUnavailable,
});

function createContentPresetIndexInitializer(overrides = {}) {
    const runtimeDeps = { ...DEFAULT_STARTUP_DEPS, ...overrides };
    let startupPromise = null;
    return () => {
        if (!runtimeDeps.isContentPresetFullPageRuntimeEnabled()) return Promise.resolve(null);
        if (startupPromise) return startupPromise;
        const state = runtimeDeps.getPhoneCoreState();
        const initialRoute = String(state.currentRoute || '');
        const initialRenderToken = state.routeRenderToken;
        startupPromise = (async () => {
            let pageByTable;
            let snapshot;
            try {
                const index = await runtimeDeps.loadContentPresetIndex();
                pageByTable = index.pageByTable;
                snapshot = runtimeDeps.commitContentPresetIndex({
                    status: 'ready',
                    error: null,
                    metadata: new Map(index.metadata.map(entry => [entry.id, entry])),
                    pageByTable,
                    popupByTable: index.popupByTable,
                    bottomByTable: index.bottomByTable,
                    activeByTable: pageByTable,
                });
            } catch (error) {
                runtimeDeps.markContentPresetIndexUnavailable(error);
                return null;
            }
            if (String(state.currentRoute || '') === initialRoute && state.routeRenderToken === initialRenderToken) {
                try { await runtimeDeps.convergeCurrentContentPresetRoute([...pageByTable.keys()]); } catch {}
            }
            return snapshot;
        })();
        return startupPromise;
    };
}

const initializeContentPresetIndexImpl = createContentPresetIndexInitializer();
export const initializeContentPresetIndex = () => initializeContentPresetIndexImpl();
export const __test__createContentPresetIndexInitializer = (overrides = {}) => createContentPresetIndexInitializer(overrides);
