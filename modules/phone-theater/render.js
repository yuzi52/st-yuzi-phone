import { mountBuiltinTheater } from './builtin/runtime.js';
import { getTableData } from '../phone-core/data-api.js';
import { navigateBack } from '../phone-core/routing.js';
import { getPhoneCoreState, phoneRuntime } from '../phone-core/state.js';
import { buildTableNavigationContext } from '../table-navigation/catalog.js';
import { buildTableNavigationControlState } from '../table-navigation/controls.js';
import { createRuntimeScrollPreserver } from '../ui-runtime/scroll-preserver-core.js';
import { buildTheaterSceneViewModel, resolveTheaterNavigationSheetKey } from './data.js';
import { normalizeTheaterSceneId } from './config.js';
import { buildTheaterScenePageHtml } from './templates.js';
import { bindTheaterSceneInteractions } from './interactions.js';

const normalizeText = value => String(value ?? '').trim();
const normalizeRenderToken = value => (Number.isFinite(Number(value)) ? Number(value) : null);

function createTheaterLifecycleContext(container, sceneId, options = {}) {
    const expectedSceneId = normalizeText(sceneId);
    const renderToken = normalizeRenderToken(options.renderToken);
    const allowDetachedInitialRender = options.allowDetachedInitialRender !== false;
    return Object.freeze({
        renderToken,
        sceneId: expectedSceneId,
        phoneRuntime,
        runtime: phoneRuntime,
        addEventListener: (...args) => phoneRuntime.addEventListener(...args),
        setTimeout: (...args) => phoneRuntime.setTimeout(...args),
        clearTimeout: (...args) => phoneRuntime.clearTimeout(...args),
        registerCleanup: (...args) => phoneRuntime.registerCleanup(...args),
        isDisposed: () => typeof phoneRuntime?.isDisposed === 'function' && phoneRuntime.isDisposed(),
        isActive(activeOptions = {}) {
            const allowDetached = activeOptions.allowDetached === true && allowDetachedInitialRender;
            if (!(container instanceof HTMLElement)) return false;
            if (!allowDetached && !container.isConnected) return false;
            if (typeof phoneRuntime?.isDisposed === 'function' && phoneRuntime.isDisposed()) return false;
            if (container.__phoneTheaterSceneState?.sceneId !== expectedSceneId) return false;
            if (renderToken !== null && getPhoneCoreState().routeRenderToken !== renderToken) return false;
            return true;
        },
    });
}

function getTheaterRenderState(container, sceneId) {
    const normalized = normalizeText(sceneId);
    if (!container.__phoneTheaterSceneState || container.__phoneTheaterSceneState.sceneId !== normalized) {
        container.__phoneTheaterSceneState = {
            sceneId: normalized, navigationSheetKey: '', deleteManageMode: false,
            selectedKeys: new Set(), deleting: false, bodyScrollTop: 0, editMenuOpen: false,
        };
    }
    const state = container.__phoneTheaterSceneState;
    if (!(state.selectedKeys instanceof Set)) {
        state.selectedKeys = new Set(Array.isArray(state.selectedKeys) ? state.selectedKeys.map(normalizeText).filter(Boolean) : []);
    }
    return state;
}

function buildUiState(state, viewModel) {
    const collector = viewModel?.scene?.collectDeletableKeys;
    const rawKeys = typeof collector === 'function' ? collector(viewModel) : [];
    const deletableKeys = [...new Set((Array.isArray(rawKeys) ? rawKeys : []).map(normalizeText).filter(Boolean))];
    const availableKeys = new Set(deletableKeys);
    state.selectedKeys = new Set([...state.selectedKeys].filter(key => availableKeys.has(key)));
    const editableTables = Array.isArray(viewModel?.editableTables) ? viewModel.editableTables : [];
    const canDelete = deletableKeys.length > 0 && viewModel?.scene?.deletable !== false;
    const canEdit = editableTables.some(entry => entry?.available);
    if (!canDelete && state.deleteManageMode) {
        state.deleteManageMode = false;
        state.selectedKeys.clear();
    }
    if (!canEdit && state.editMenuOpen) state.editMenuOpen = false;
    return {
        deleteManageMode: !!state.deleteManageMode,
        selectedKeys: state.selectedKeys,
        selectedCount: state.selectedKeys.size,
        totalCount: deletableKeys.length,
        deleting: !!state.deleting,
        canDelete,
        canEdit,
        editMenuOpen: !!state.editMenuOpen,
        editableTables,
    };
}

function bindTheaterSceneEvents(container, lifecycle) {
    const backButton = container.querySelector('.phone-nav-back');
    if (!(backButton instanceof HTMLElement)) return;
    const runtime = lifecycle?.runtime;
    if (runtime?.addEventListener && typeof runtime.isDisposed === 'function' && !runtime.isDisposed()) {
        runtime.addEventListener(backButton, 'click', navigateBack);
    } else {
        backButton.addEventListener('click', navigateBack);
    }
}

export function renderTheaterScene(container, sceneId, options = {}) {
    if (!(container instanceof HTMLElement)) return;

    container.__yuziBuiltinDispose?.();
    const state = getTheaterRenderState(container, sceneId);
    const lifecycle = options.lifecycle || createTheaterLifecycleContext(container, state.sceneId, options);
    const runtime = lifecycle.runtime || phoneRuntime;
    const scrollPreserver = createRuntimeScrollPreserver(container, state, '.phone-app-body.phone-theater-body', runtime);
    const hasExistingBody = !!container.querySelector('.phone-app-body.phone-theater-body');
    const prevHeight = Math.max(0, container.offsetHeight || 0);
    const nextRenderOptions = options.initialTableData || options.initialNavigationContext
        ? { ...options, initialTableData: undefined, initialNavigationContext: undefined }
        : options;
    const renderCurrentScene = () => {
        if (!lifecycle.isActive()) return;
        renderTheaterScene(container, state.sceneId, nextRenderOptions);
    };

    const rawData = options.initialTableData || getTableData();
    const navigationContext = options.initialNavigationContext || buildTableNavigationContext(rawData);
    const id = normalizeTheaterSceneId(state.sceneId);
    const scene = navigationContext.theaterScenes.find(item => item.id === id);
    const viewModel = scene?.mountBuiltin
        ? { available: true, scene }
        : buildTheaterSceneViewModel(rawData, id, scene?.childSheetKeys);
    state.navigationSheetKey = resolveTheaterNavigationSheetKey(rawData, viewModel, options.navigationSheetKey);
    const uiState = scene?.mountBuiltin ? {} : buildUiState(state, viewModel);
    if (options.readOnly) { uiState.canEdit = false; uiState.canDelete = false; }
    uiState.tableNavigation = state.navigationSheetKey
        ? buildTableNavigationControlState(rawData, state.navigationSheetKey, {
            blocked: options.readOnly || state.deleteManageMode || state.deleting,
            navigationContext,
        })
        : null;

    if (!lifecycle.isActive({ allowDetached: true })) return;

    if (hasExistingBody) {
        scrollPreserver.captureScroll('bodyScrollTop');
        if (prevHeight > 0) container.style.minHeight = `${prevHeight}px`;
    }

    try {
        if (scene?.mountBuiltin) {
            mountBuiltinTheater(container, {
                scene, sheetKey: state.navigationSheetKey, rawData, navigation: uiState.tableNavigation,
                lifecycle, actions: options.actions, readOnly: options.readOnly,
                isVisible: options.isVisible, subscribeActivity: options.subscribeActivity,
            });
            return;
        }
        container.innerHTML = buildTheaterScenePageHtml(viewModel, uiState);
        if (!options.readOnly) bindTheaterSceneEvents(container, lifecycle);
        bindTheaterSceneInteractions(container, {
            scene: viewModel.scene,
            sceneId: state.sceneId,
            state,
            viewModel,
            tableNavigation: uiState.tableNavigation,
            render: renderCurrentScene,
            lifecycle,
            readOnly: options.readOnly,
        });
    } finally {
        if (hasExistingBody) {
            scrollPreserver.restoreScroll('bodyScrollTop');
            runtime.requestAnimationFrame(() => runtime.requestAnimationFrame(() => {
                if (container.isConnected) container.style.removeProperty('min-height');
            }));
        }
    }
}
