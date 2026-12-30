import { t } from '../i18n/index.js';
import { ErrorCodes, assert } from '../error-handler.js';
import { createBeautifyTemplatePage } from './pages/beautify.js';
import { createPersonalizationPageRenderers } from './page-renderers/personalization-renderers.js';
import { createPresetPageRenderers } from './page-renderers/preset-renderers.js';
import { createTableContentReplacementPageRenderers } from './page-renderers/table-content-replacement-renderers.js';
import { createSettingsPageContexts, createSettingsRendererServices } from './page-renderers/page-context-builders.js';

function assertFunctionDeps(groupName, group, keys = []) {
    const safeGroup = group && typeof group === 'object' ? group : {};
    keys.forEach((key) => {
        assert(typeof safeGroup[key] === 'function', t`[玉子手机] settings renderer 缺少 ${groupName}.${key}`, ErrorCodes.INVALID_SETTINGS);
    });
}

function assertObjectDep(groupName, group) {
    assert(group && typeof group === 'object', t`[玉子手机] settings renderer 缺少有效的 ${groupName}`, ErrorCodes.INVALID_SETTINGS);
}

const REQUIRED_FN_DEPS = [
    ['navigation', ['navigateBack']],
    ['feedback', ['showToast']],
    ['scroll', [
        'captureScroll', 'restoreScroll', 'rerenderHomeKeepScroll', 'rerenderAppearanceKeepScroll',
        'rerenderApiPresetsKeepScroll', 'rerenderBeautifyKeepScroll', 'rerenderAiInstructionPresetsKeepScroll',
        'rerenderWorldbookReadingKeepScroll', 'rerenderImageGenerationKeepScroll',
    ]],
    ['qqV2Presets', [
        'readSharedResources', 'saveApiPreset', 'deleteApiPreset', 'loadModels', 'savePromptPreset',
        'deletePromptPreset', 'restoreBuiltInPromptPreset', 'restoreAllBuiltInPromptPresets',
        'importPromptPresets', 'exportPromptPreset', 'exportAllPromptPresets',
    ]],
    ['buttonStyle', ['getPhoneSettings', 'savePhoneSetting']],
    ['contentPresetWorkshop', [
        'getSnapshot', 'subscribe', 'getViewModel', 'prepareImport', 'importPrepared', 'exportPreset',
        'deletePreset', 'applyPreset', 'setQQActive', 'setActive', 'clearActive', 'clearAllActive',
    ]],
    ['worldbookReading', ['load', 'listBookNames', 'setSource', 'setSelected', 'setBlockedKeywords', 'subscribe']],
    ['imageGeneration', ['loadViewModel', 'saveConfig', 'testGenerate']],
];

function validateSettingsRendererDeps(deps = {}) {
    const common = deps.common && typeof deps.common === 'object' ? deps.common : {};
    const hasHTMLElement = typeof HTMLElement !== 'undefined';
    assert(!hasHTMLElement || common.container instanceof HTMLElement, t("[玉子手机] settings renderer 缺少有效的 common.container"), ErrorCodes.DOM_ELEMENT_NOT_FOUND);
    assert(common.state && typeof common.state === 'object', t("[玉子手机] settings renderer 缺少有效的 common.state"), ErrorCodes.INVALID_SETTINGS);
    assert(typeof common.render === 'function', t("[玉子手机] settings renderer 缺少 common.render"), ErrorCodes.INVALID_SETTINGS);

    REQUIRED_FN_DEPS.forEach(([groupName, keys]) => assertFunctionDeps(groupName, deps[groupName], keys));
    assertFunctionDeps('appearance', deps.appearance, [
        'getLayoutValue', 'getPhoneSettings', 'buildAppearanceAppCatalog', 'setupBgUpload', 'setupIconLayoutSettings',
        'setupAppearanceToggles', 'renderHiddenTableAppsList', 'renderIconUploadList', 'importAppearanceResourcePackFromData',
        'listAppearancePacks', 'importAppearancePackToRepository', 'applyAppearancePackFromRepository',
        'deleteAppearancePackFromRepository', 'getAppearancePackRepositoryStats', 'exportAppearanceResourcePack',
        'clearAppearanceResourcePoolIcons', 'getAppearanceFontLibraryViewModel', 'importAppearanceFontFile',
        'importAppearanceFontCssUrl', 'selectAppearanceFont', 'deleteAppearanceFont', 'applyAppearanceFontLibrary',
        'getReadableTextScalePercentValue', 'applyReadableTextScale', 'setupReadableTextScaleSettings',
        'getHomeAppLabelColorModeValue', 'setupHomeAppLabelColorSettings', 'getPhoneThemeModeValue',
        'applyPhoneThemeMode', 'setupPhoneThemeModeSettings',
    ]);
    if (deps.tableContentReplacement) {
        assertFunctionDeps('tableContentReplacement', deps.tableContentReplacement, ['loadViewModel', 'saveArea', 'deleteArea', 'readConfig']);
    }
    if (deps.inputShortcuts !== undefined) {
        assertFunctionDeps('inputShortcuts', deps.inputShortcuts, ['readConfig', 'saveRule', 'setEnabled', 'setRuleEnabled', 'removeRule']);
    }
    if (deps.fullscreenOverlay !== undefined) {
        assertObjectDep('fullscreenOverlay', deps.fullscreenOverlay);
        assertFunctionDeps('scroll', deps.scroll, ['rerenderFullscreenOverlayKeepScroll']);
    }
}

export function createSettingsPageRenderers(deps = {}) {
    validateSettingsRendererDeps(deps);
    const services = createSettingsRendererServices(deps);
    const pageContexts = createSettingsPageContexts(services);
    const rendererScope = { deps, services, pageContexts };
    return {
        pages: {
            ...createPersonalizationPageRenderers(rendererScope).pages,
            ...createPresetPageRenderers(rendererScope).pages,
            beautify: { createPage: () => createBeautifyTemplatePage(pageContexts.beautifyTemplate) },
            ...createTableContentReplacementPageRenderers(rendererScope).pages,
        },
    };
}
