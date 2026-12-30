import { createInputShortcutsPage } from '../pages/input-shortcuts.js';
import { createLogsPage } from '../pages/logs.js';
import { createTtsPage } from '../pages/tts.js';
import { createCommAiContextPage, createCommHubPage, createCommMediaLibraryPage, createCommProactivePage, createCommWorldbookPage } from '../pages/comm-settings.js';
import { createBodyDialoguePage } from '../pages/body-dialogue.js';
import { createAppearancePage } from '../pages/appearance.js';
import { createButtonStylePage } from '../pages/button-style.js';
import { createHomePage } from '../pages/home.js';
import { createWorldbookReadingPage } from '../pages/worldbook-reading.js';
import { createImageGenerationPage } from '../pages/image-generation.js';
import { createFullscreenOverlayPage } from '../pages/fullscreen-overlay.js';
import {
    buildAppearancePageContext, buildButtonStylePageContext, buildFullscreenOverlayPageContext,
    buildHomePageContext, buildImageGenerationPageContext, buildInputShortcutsPageContext,
    buildLogsPageContext, buildWorldbookReadingPageContext,
} from './page-context-builders.js';

export function createPersonalizationPageRenderers(rendererScope = {}) {
    const pageContexts = rendererScope?.pageContexts && typeof rendererScope.pageContexts === 'object' ? rendererScope.pageContexts : {};
    const deps = rendererScope?.deps && typeof rendererScope.deps === 'object' ? rendererScope.deps : rendererScope;
    const ctx = (key, builder) => pageContexts[key] || builder(deps);
    const homeContext = ctx('home', buildHomePageContext);
    const fullscreenOverlayContext = ctx('fullscreenOverlay', buildFullscreenOverlayPageContext);

    return {
        pages: {
            comm: { createPage: () => createCommHubPage(homeContext) },
            comm_ai_context: { createPage: () => createCommAiContextPage(homeContext) },
            comm_proactive: { createPage: () => createCommProactivePage(homeContext) },
            comm_worldbook: { createPage: () => createCommWorldbookPage(homeContext) },
            comm_media_library: { createPage: () => createCommMediaLibraryPage(homeContext) },
            body_dialogue: { createPage: () => createBodyDialoguePage(homeContext) },
            tts: { createPage: () => createTtsPage(homeContext) },
            home: { createPage: () => createHomePage(homeContext) },
            input_shortcuts: { createPage: () => createInputShortcutsPage(ctx('inputShortcuts', buildInputShortcutsPageContext)) },
            logs: { createPage: () => createLogsPage(ctx('logs', buildLogsPageContext)) },
            appearance: { createPage: () => createAppearancePage(ctx('appearance', buildAppearancePageContext)) },
            button_style: { createPage: () => createButtonStylePage(ctx('buttonStyle', buildButtonStylePageContext)) },
            worldbook_reading: { createPage: () => createWorldbookReadingPage(ctx('worldbookReading', buildWorldbookReadingPageContext)) },
            image_generation: { createPage: () => createImageGenerationPage(ctx('imageGeneration', buildImageGenerationPageContext)) },
            fullscreen_overlay: {
                createPage() {
                    return createFullscreenOverlayPage(fullscreenOverlayContext);
                },
            },
        },
    };
}
