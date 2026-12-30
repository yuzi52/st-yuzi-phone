import { t } from '../../i18n/index.js';
import { buildBeautifyTemplatePageHtml } from '../layout/frame.js';
import { downloadTextFile } from '../services/media-upload/download.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { createScrollPreserver } from '../ui/settings-scroll-binding.js';
import { createBeautifyPageBehavior } from './beautify-behavior.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';

const loadingViewModel = () => Object.freeze({ status: 'loading', error: null, presets: [], tables: [] });

export function createBeautifyTemplatePage(ctx) {
    const { container, contentPresetWorkshopService, pageRuntime, showToast } = ctx;
    const { createRerenderWithScroll } = createScrollPreserver(container, ctx.state || {}, undefined, pageRuntime);
    let viewModel = loadingViewModel(), disposed = false, detachInteractions = () => {}, unsubscribe = () => {};
    let requestedRevision = -1, renderedRevision = -1, refreshPromise = null, refreshFailure = null;

    const render = () => {
        if (disposed) return;
        detachInteractions();
        container.innerHTML = buildBeautifyTemplatePageHtml(viewModel);
        const behavior = createBeautifyPageBehavior({
            container, runtime: pageRuntime, waitForCommittedRefresh,
            onBack: () => { if (ctx.state && typeof ctx.render === 'function') { ctx.state.mode = 'home'; ctx.render(); } },
        }, { contentPresetWorkshopService, downloadTextFile, showConfirmDialog, showToast });
        const detachBehavior = behavior.attachPageInteractions();
        const detachGrouped = bindSettingsGroupedControls(container, pageRuntime, behavior.canInteract);
        detachInteractions = () => { detachGrouped(); detachBehavior(); };
    };
    const renderKeepScroll = createRerenderWithScroll('beautifyScrollTop', render);

    function requestRefresh(revision = contentPresetWorkshopService.getSnapshot?.().revision ?? 0) {
        requestedRevision = Math.max(requestedRevision, Number(revision) || 0);
        if (refreshPromise) return refreshPromise;
        refreshPromise = (async () => {
            while (!disposed && renderedRevision < requestedRevision) {
                const targetRevision = requestedRevision;
                let nextViewModel;
                try {
                    nextViewModel = await contentPresetWorkshopService.getViewModel();
                    refreshFailure = null;
                } catch (error) {
                    nextViewModel = Object.freeze({ status: 'error', error, revision: targetRevision, presets: [], tables: [] });
                    refreshFailure = { revision: targetRevision, error };
                }
                if (disposed) return;
                const resolved = Math.max(targetRevision, Number(nextViewModel.revision) || 0);
                if (resolved < requestedRevision) continue;
                viewModel = nextViewModel; renderedRevision = resolved; renderKeepScroll();
            }
        })().finally(() => { refreshPromise = null; });
        return refreshPromise;
    }

    async function waitForCommittedRefresh() {
        const revision = contentPresetWorkshopService.getSnapshot?.().revision ?? renderedRevision;
        if (renderedRevision < revision) await requestRefresh(revision);
        if (refreshFailure && refreshFailure.revision >= revision) {
            const error = new Error(t`操作已提交，但模板工坊刷新失败：${refreshFailure.error?.message || t("读取最新状态失败")}`);
            error.code = 'CONTENT_PRESET_WORKSHOP_REFRESH_FAILED_AFTER_COMMIT';
            error.cause = refreshFailure.error;
            throw error;
        }
    }

    return {
        mount() {
            disposed = false; render();
            unsubscribe = contentPresetWorkshopService.subscribe(snap => void requestRefresh(snap?.revision));
            void requestRefresh(contentPresetWorkshopService.getSnapshot?.().revision ?? 0);
        },
        update() { render(); },
        dispose() { disposed = true; detachInteractions(); unsubscribe(); },
    };
}

export function renderBeautifyTemplatePage(ctx) {
    const page = createBeautifyTemplatePage(ctx);
    page.mount();
    ctx.pageRuntime?.registerCleanup?.(() => page.dispose());
}
