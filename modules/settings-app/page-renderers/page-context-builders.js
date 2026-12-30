const SERVICE_KEYS = [
    'common', 'navigation', 'scroll', 'feedback', 'appearance', 'qqV2Presets', 'buttonStyle',
    'contentPresetWorkshop', 'worldbookReading', 'imageGeneration', 'tableContentReplacement',
    'fullscreenOverlay', 'inputShortcuts',
];

const ensureObject = value => (value && typeof value === 'object' ? value : {});
const getServices = (deps = {}) => (
    deps && typeof deps === 'object' && SERVICE_KEYS.every(k => Object.prototype.hasOwnProperty.call(deps, k))
        ? deps : createSettingsRendererServices(deps)
);

export function createSettingsRendererServices(deps = {}) {
    return {
        ...Object.fromEntries(SERVICE_KEYS.map(k => [k, ensureObject(deps[k])])),
        fullscreenOverlay: ensureObject(deps.fullscreenOverlay),
    };
}

function buildAppearancePageService(services) {
    return {
        getLayoutValue: services.appearance.getLayoutValue,
        getPhoneSettings: services.appearance.getPhoneSettings,
        buildAppearanceAppCatalog: services.appearance.buildAppearanceAppCatalog,
        setupBgUpload: services.appearance.setupBgUpload,
        setupIconLayoutSettings: services.appearance.setupIconLayoutSettings,
        setupAppearanceToggles: services.appearance.setupAppearanceToggles,
        renderHiddenTableAppsList: services.appearance.renderHiddenTableAppsList,
        renderIconUploadList: services.appearance.renderIconUploadList,
        importAppearanceResourcePackFromData: services.appearance.importAppearanceResourcePackFromData,
        listAppearancePacks: services.appearance.listAppearancePacks,
        importAppearancePackToRepository: services.appearance.importAppearancePackToRepository,
        applyAppearancePackFromRepository: services.appearance.applyAppearancePackFromRepository,
        deleteAppearancePackFromRepository: services.appearance.deleteAppearancePackFromRepository,
        getAppearancePackRepositoryStats: services.appearance.getAppearancePackRepositoryStats,
        exportAppearanceResourcePack: services.appearance.exportAppearanceResourcePack,
        clearAppearanceResourcePoolIcons: services.appearance.clearAppearanceResourcePoolIcons,
        getAppearanceFontLibraryViewModel: services.appearance.getAppearanceFontLibraryViewModel,
        importAppearanceFontFile: services.appearance.importAppearanceFontFile,
        importAppearanceFontCssUrl: services.appearance.importAppearanceFontCssUrl,
        selectAppearanceFont: services.appearance.selectAppearanceFont,
        deleteAppearanceFont: services.appearance.deleteAppearanceFont,
        applyAppearanceFontLibrary: services.appearance.applyAppearanceFontLibrary,
        getReadableTextScalePercentValue: services.appearance.getReadableTextScalePercentValue,
        applyReadableTextScale: services.appearance.applyReadableTextScale,
        setupReadableTextScaleSettings: services.appearance.setupReadableTextScaleSettings,
        getHomeAppLabelColorModeValue: services.appearance.getHomeAppLabelColorModeValue,
        setupHomeAppLabelColorSettings: services.appearance.setupHomeAppLabelColorSettings,
        savePhoneLanguage: services.appearance.savePhoneLanguage,
        getPhoneThemeModeValue: services.appearance.getPhoneThemeModeValue,
        applyPhoneThemeMode: services.appearance.applyPhoneThemeMode,
        setupPhoneThemeModeSettings: services.appearance.setupPhoneThemeModeSettings,
    };
}

const buildFullscreenOverlayPageContextFromServices = (services) => ({
    ...services.common,
    showToast: services.feedback.showToast,
    rerenderFullscreenOverlayKeepScroll: services.scroll.rerenderFullscreenOverlayKeepScroll,
    fullscreenOverlaySettingsService: services.fullscreenOverlay,
});

const buildAppearancePageContextFromServices = (services) => {
    const appearancePageService = buildAppearancePageService(services);
    return {
        ...services.common,
        showToast: services.feedback.showToast,
        rerenderAppearanceKeepScroll: services.scroll.rerenderAppearanceKeepScroll,
        appearancePageService,
    };
};

const WORKSHOP_KEYS = [
    'getSnapshot', 'subscribe', 'getViewModel', 'prepareImport', 'importPrepared', 'exportPreset', 'deletePreset',
    'applyPreset', 'setQQActive', 'setPageActive', 'clearPageActive', 'clearAllPageActive', 'setPopupActive',
    'clearPopupActive', 'clearAllPopupActive', 'setBottomActive', 'clearBottomActive', 'clearAllBottomActive',
    'setActive', 'clearActive', 'clearAllActive',
];

const CONTEXT_BUILDERS = {
    home: services => ({ ...services.common, navigateBack: services.navigation.navigateBack }),
    logs: services => ({ ...services.common, showToast: services.feedback.showToast }),
    inputShortcuts: services => ({ ...services.common, showToast: services.feedback.showToast, inputShortcutsSettingsService: services.inputShortcuts }),
    appearance: buildAppearancePageContextFromServices,
    buttonStyle: services => ({ ...services.common, buttonStylePageService: { getPhoneSettings: services.buttonStyle.getPhoneSettings, savePhoneSetting: services.buttonStyle.savePhoneSetting, showToast: services.feedback.showToast } }),
    worldbookReading: services => ({ ...services.common, rerenderWorldbookReadingKeepScroll: services.scroll.rerenderWorldbookReadingKeepScroll, worldbookReadingCatalog: services.worldbookReading }),
    imageGeneration: services => ({ ...services.common, showToast: services.feedback.showToast, rerenderImageGenerationKeepScroll: services.scroll.rerenderImageGenerationKeepScroll, imageGenerationSettingsService: services.imageGeneration, qqV2PresetService: services.qqV2Presets, subscribeContentPresetIndex: services.contentPresetWorkshop.subscribe }),
    tableContentReplacement: services => ({ ...services.common, showToast: services.feedback.showToast, rerenderTableContentReplacementKeepScroll: services.scroll.rerenderTableContentReplacementKeepScroll, tableContentReplacementSettingsService: services.tableContentReplacement }),
    fullscreenOverlay: buildFullscreenOverlayPageContextFromServices,
    beautifyTemplate: services => ({
        ...services.common,
        showToast: services.feedback.showToast,
        rerenderBeautifyKeepScroll: services.scroll.rerenderBeautifyKeepScroll,
        contentPresetWorkshopService: Object.fromEntries(WORKSHOP_KEYS.map(k => [k, services.contentPresetWorkshop[k]])),
    }),
    aiInstructionPresets: services => ({ ...services.common, showToast: services.feedback.showToast, rerenderAiInstructionPresetsKeepScroll: services.scroll.rerenderAiInstructionPresetsKeepScroll, qqV2PresetService: services.qqV2Presets }),
    apiPresets: services => ({ ...services.common, showToast: services.feedback.showToast, rerenderApiPresetsKeepScroll: services.scroll.rerenderApiPresetsKeepScroll, qqV2PresetService: services.qqV2Presets }),
};

export const buildHomePageContext = (deps = {}) => CONTEXT_BUILDERS.home(getServices(deps));
export const buildLogsPageContext = (deps = {}) => CONTEXT_BUILDERS.logs(getServices(deps));
export const buildInputShortcutsPageContext = (deps = {}) => CONTEXT_BUILDERS.inputShortcuts(getServices(deps));
export const buildAppearancePageContext = (deps = {}) => CONTEXT_BUILDERS.appearance(getServices(deps));
export const buildButtonStylePageContext = (deps = {}) => CONTEXT_BUILDERS.buttonStyle(getServices(deps));
export const buildWorldbookReadingPageContext = (deps = {}) => CONTEXT_BUILDERS.worldbookReading(getServices(deps));
export const buildImageGenerationPageContext = (deps = {}) => CONTEXT_BUILDERS.imageGeneration(getServices(deps));
export const buildTableContentReplacementPageContext = (deps = {}) => CONTEXT_BUILDERS.tableContentReplacement(getServices(deps));
export const buildFullscreenOverlayPageContext = (deps = {}) => CONTEXT_BUILDERS.fullscreenOverlay(getServices(deps));
export const buildBeautifyTemplatePageContext = (deps = {}) => CONTEXT_BUILDERS.beautifyTemplate(getServices(deps));
export const buildAiInstructionPresetsPageContext = (deps = {}) => CONTEXT_BUILDERS.aiInstructionPresets(getServices(deps));
export const buildApiPresetsPageContext = (deps = {}) => CONTEXT_BUILDERS.apiPresets(getServices(deps));

export function createSettingsPageContexts(deps = {}) {
    const services = getServices(deps);
    return {
        ...Object.fromEntries(Object.entries(CONTEXT_BUILDERS).map(([k, fn]) => [k, fn(services)])),
        fullscreenOverlay: buildFullscreenOverlayPageContextFromServices(services),
    };
}
