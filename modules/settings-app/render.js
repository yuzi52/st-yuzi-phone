import { createInputShortcutsSettingsService } from '../input-shortcuts/settings-service.js';
import { getTableData, getTableDataAsync } from '../phone-core/data-api.js';
import { navigateBack } from '../phone-core/routing.js';
import { applySettingsMotionAttribute } from '../phone-core/route-motion.js';
import { bindPhoneScrollGuards } from '../phone-core/scroll-guards.js';
import { getPhoneSettings, savePhoneSetting } from '../settings.js';
import { createContentPresetWorkshopService, createUnavailableContentPresetWorkshopService } from '../content-presets/workshop-service.js';
import { isContentPresetFullPageRuntimeEnabled } from '../content-presets/activation-gate.js';
import { createScrollPreserver } from './ui/settings-scroll-binding.js';
import { showToast } from './ui/toast.js';
import { qqV2PresetSettingsService } from './services/qq-v2-preset-facade.js';
import { sillyTavernWorldbookReadingCatalog } from '../worldbook-reading/st-catalog-adapter.js';
import { buildCharacterMappingModel, composeCharacterImagePrompt } from '../image-generation/character-mapping.js';
import { sharedImageGenerationService } from '../image-generation/runtime.js';
import { createImageGenerationSettingsService } from '../image-generation/settings-service.js';
import { contentPresetImageGenerationHost } from '../content-presets/image-generation-host.js';
import {
    setupBgUpload,
    buildAppearanceAppCatalog,
    renderIconUploadList,
    setupAppearanceToggles,
    renderHiddenTableAppsList,
    setupIconLayoutSettings,
    importAppearanceResourcePackFromData,
    listAppearancePacks,
    importAppearancePackToRepository,
    applyAppearancePackFromRepository,
    deleteAppearancePackFromRepository,
    getAppearancePackRepositoryStats,
    exportAppearanceResourcePack,
    clearAppearanceResourcePoolIcons,
    getAppearanceFontLibraryViewModel,
    importAppearanceFontFile,
    importAppearanceFontCssUrl,
    selectAppearanceFont,
    deleteAppearanceFont,
    applyAppearanceFontLibrary,
    getReadableTextScalePercentValue,
    applyReadableTextScale,
    setupReadableTextScaleSettings,
    getHomeAppLabelColorModeValue,
    setupHomeAppLabelColorSettings,
    getPhoneThemeModeValue,
    applyPhoneThemeMode,
    setupPhoneThemeModeSettings,
    savePhoneLanguage,
    getLayoutValue,
} from './services/appearance-settings.js';
import { createSettingsPageRenderers } from './page-renderers.js';
import { createSettingsAppState } from './state-machine.js';
import { createPageRuntimeManager } from './page-runtime.js';
import { consumeSettingsNavigationIntent } from './navigation-intent.js';
import { stopActiveCommSpotlightTour } from './pages/comm-onboarding-guide.js';
import { applyTableContentReplacementArea } from '../phone-core/background-services.js';
import { createTableContentReplacementSettingsService } from './services/table-content-replacement.js';
import { createFullscreenOverlaySettingsService } from './services/fullscreen-overlay.js';

const selectContentPresetWorkshop = (enabled, createAvailable, createUnavailable) => (enabled ? createAvailable() : createUnavailable());
const normalizeSettingsMode = (mode, enabled) => (mode === 'beautify' && !enabled ? 'home' : mode);

function createImageGenerationSettingsRuntime(options = {}) {
    const host = options.contentPresetImageGenerationHost || contentPresetImageGenerationHost;
    return createImageGenerationSettingsService({
        getPhoneSettings: options.getPhoneSettings || getPhoneSettings,
        savePhoneSetting: options.savePhoneSetting || savePhoneSetting,
        tableReader: options.tableReader || getTableDataAsync,
        characterMapping: options.characterMapping || { buildCharacterMappingModel, composeCharacterImagePrompt },
        imageGenerationService: options.imageGenerationService || sharedImageGenerationService,
        qqV2PresetService: options.qqV2PresetService || qqV2PresetSettingsService,
        getTableDisplaySources: input => (typeof host?.getTableDisplaySources === 'function' ? host.getTableDisplaySources(input) : []),
    });
}

export const __test__settingsGate = Object.freeze({
    normalizeSettingsMode,
    selectContentPresetWorkshop,
    createImageGenerationSettingsRuntime,
});

const imageGenerationSettingsService = createImageGenerationSettingsRuntime();
const tableContentReplacementSettingsService = createTableContentReplacementSettingsService({
    getPhoneSettings, savePhoneSetting, tableReader: getTableDataAsync,
    replacementService: { applyArea: applyTableContentReplacementArea },
});
const fullscreenOverlaySettingsService = createFullscreenOverlaySettingsService({
    getPhoneSettings, savePhoneSetting, tableReader: getTableDataAsync,
});

export function renderSettings(container) {
    const state = createSettingsAppState();
    const initialIntent = consumeSettingsNavigationIntent();
    if (initialIntent?.mode) {
        state.mode = initialIntent.mode;
        state.commReturnOnBack = initialIntent.returnOnBack === true;
    }
    let disposed = false, currentPageSession = null;
    const contentPresetWorkshop = selectContentPresetWorkshop(
        isContentPresetFullPageRuntimeEnabled(),
        () => createContentPresetWorkshopService({ getTableData }),
        () => createUnavailableContentPresetWorkshopService(),
    );
    applyPhoneThemeMode();

    const { pageRuntime, createCurrentPageRuntime, disposeCurrentPageRuntime, registerPageCleanup, bindPageEvent } = createPageRuntimeManager();
    const disposeCurrentPageSession = () => {
        currentPageSession?.page?.dispose?.();
        disposeCurrentPageRuntime();
        currentPageSession = null;
    };
    const { captureScroll, restoreScroll, createRerenderWithScroll } = createScrollPreserver(container, state, undefined, pageRuntime);

    const render = () => {
        if (disposed) return;
        const requestedMode = String(normalizeSettingsMode(state.mode, isContentPresetFullPageRuntimeEnabled()) || 'home');
        const nextMode = Object.hasOwn(pageRenderers.pages, requestedMode) ? requestedMode : 'home';
        state.mode = nextMode;
        const pageDefinition = pageRenderers.pages[nextMode];
        const currentPage = currentPageSession?.mode === nextMode ? currentPageSession.page : null;
        const previousMode = currentPageSession?.mode || '';
        const canUpdateInPlace = Boolean(currentPage && typeof currentPage.update === 'function');

        if (currentPageSession?.mode === 'home') captureScroll('homeScrollTop');
        if (!canUpdateInPlace) {
            disposeCurrentPageSession();
            currentPageSession = { mode: nextMode, page: pageDefinition.createPage() };
        } else {
            disposeCurrentPageRuntime();
        }
        createCurrentPageRuntime(nextMode);
        currentPageSession.page[canUpdateInPlace ? 'update' : 'mount']();
        if (!canUpdateInPlace) applySettingsMotionAttribute({ container, previousMode, nextMode });
        bindPhoneScrollGuards(container);
        if (nextMode === 'home') restoreScroll('homeScrollTop');
    };

    const rerenderAppearanceKeepScroll = createRerenderWithScroll('appearanceScrollTop', render);
    const scroll = {
        captureScroll,
        restoreScroll,
        rerenderHomeKeepScroll: createRerenderWithScroll('homeScrollTop', render),
        rerenderAppearanceKeepScroll,
        rerenderApiPresetsKeepScroll: createRerenderWithScroll('apiPresetsScrollTop', render),
        rerenderBeautifyKeepScroll: createRerenderWithScroll('beautifyScrollTop', render),
        rerenderAiInstructionPresetsKeepScroll: createRerenderWithScroll('aiInstructionPresetsScrollTop', render),
        rerenderImageGenerationKeepScroll: createRerenderWithScroll('imageGenerationScrollTop', render),
        rerenderTableContentReplacementKeepScroll: createRerenderWithScroll('tableContentReplacementScrollTop', render),
        rerenderFullscreenOverlayKeepScroll: createRerenderWithScroll('fullscreenOverlayScrollTop', render),
        rerenderWorldbookReadingKeepScroll: createRerenderWithScroll('worldbookReadingScrollTop', render),
    };

    const pageRenderers = createSettingsPageRenderers({
        common: { container, state, render, registerCleanup: registerPageCleanup, bindPageEvent, pageRuntime },
        navigation: { navigateBack },
        scroll,
        feedback: { showToast },
        appearance: {
            getLayoutValue, getPhoneSettings, buildAppearanceAppCatalog, setupBgUpload, setupIconLayoutSettings,
            setupAppearanceToggles, renderHiddenTableAppsList, renderIconUploadList, importAppearanceResourcePackFromData,
            listAppearancePacks, importAppearancePackToRepository, applyAppearancePackFromRepository,
            deleteAppearancePackFromRepository, getAppearancePackRepositoryStats, exportAppearanceResourcePack,
            clearAppearanceResourcePoolIcons, getAppearanceFontLibraryViewModel, importAppearanceFontFile,
            importAppearanceFontCssUrl, selectAppearanceFont, deleteAppearanceFont, applyAppearanceFontLibrary,
            getReadableTextScalePercentValue, applyReadableTextScale, setupReadableTextScaleSettings,
            getHomeAppLabelColorModeValue, setupHomeAppLabelColorSettings, getPhoneThemeModeValue,
            applyPhoneThemeMode, setupPhoneThemeModeSettings, savePhoneLanguage,
        },
        qqV2Presets: qqV2PresetSettingsService,
        buttonStyle: { getPhoneSettings, savePhoneSetting },
        contentPresetWorkshop: { ...contentPresetWorkshop },
        worldbookReading: sillyTavernWorldbookReadingCatalog,
        imageGeneration: imageGenerationSettingsService,
        qqV2PresetService: qqV2PresetSettingsService,
        tableContentReplacement: tableContentReplacementSettingsService,
        fullscreenOverlay: fullscreenOverlaySettingsService,
        inputShortcuts: createInputShortcutsSettingsService({ getPhoneSettings, savePhoneSetting }),
    });

    render();
    return () => {
        if (disposed) return;
        disposed = true;
        stopActiveCommSpotlightTour();
        disposeCurrentPageSession();
    };
}
