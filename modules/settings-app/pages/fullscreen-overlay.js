import { t } from '../../i18n/index.js';
import { buildFullscreenOverlayPageHtml } from '../layout/page-builders/fullscreen-overlay-builders.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import {
    createFullscreenOverlayColorControl,
    createFullscreenOverlaySingleColorControl,
    normalizeFullscreenOverlayPalette,
} from '../ui/color-control.js';
import { asText, cloneJson, createCleanupBag, openNumericInputSheet } from '../ui/page-helpers.js';
import {
    INLINE_TABLE_POPUP_MODEL_ID,
    SCROLLING_BARRAGE_MODEL_ID,
    TABLE_POPUP_MODEL_ID,
} from '../../fullscreen-overlay/settings.js';

const ACTION_MESSAGES = {
    no_enabled_sources: '请先勾选至少一个可用表格来源。',
    disabled: '请先开启总开关再测试。',
    'no-ai-message': '暂无可插入的 AI 正文。',
    runtime_unavailable: '全屏浮层运行时尚未就绪，请稍后重试。',
    settings_save_failed: '弹幕设置保存失败，请稍后重试。',
    test_failed: '弹幕测试失败，请稍后重试。',
    clear_failed: '清空浮层失败，请稍后重试。',
};

const getActionMessage = (code, fallback) => (ACTION_MESSAGES[asText(code)] ? t(ACTION_MESSAGES[asText(code)]) : fallback);

function moveItem(list, item, direction) {
    const next = [...list];
    const index = next.indexOf(item);
    const target = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= next.length) return next;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
}

function updateModel(config, modelId, patch) {
    const next = cloneJson(config);
    const models = next.models && typeof next.models === 'object' ? next.models : {};
    const current = models[modelId] && typeof models[modelId] === 'object' ? models[modelId] : {};
    next.models = { ...models, [modelId]: { ...current, ...patch } };
    return next;
}

const getModel = (config, modelId) => config?.models?.[modelId] || {};

export function createFullscreenOverlayPage(ctx) {
    const service = ctx.fullscreenOverlaySettingsService;
    const state = {
        status: 'loading',
        error: null,
        config: typeof service?.readConfig === 'function' ? service.readConfig() : {},
        tables: [],
        eyeDropperSupported: typeof globalThis?.EyeDropper === 'function',
        selectedModelId: SCROLLING_BARRAGE_MODEL_ID,
    };
    const bag = createCleanupBag({ runtime: ctx.pageRuntime });
    let active = false, generation = 0, colorControl = null, saveQueue = Promise.resolve(), saveRevision = 0, repaintPending = false;

    const notify = (message, isError = false) => ctx.showToast?.(ctx.container, message, isError, ctx.pageRuntime);
    const isCurrent = token => active && token === generation;
    const q = sel => ctx.container?.querySelector?.(sel);
    const qAll = sel => ctx.container?.querySelectorAll?.(sel) || [];
    const clearBindings = () => { colorControl?.dispose?.(); colorControl = null; bag.dispose(); };
    const requestRerender = () => {
        if (typeof ctx.rerenderFullscreenOverlayKeepScroll === 'function') ctx.rerenderFullscreenOverlayKeepScroll();
        else paint();
    };

    const syncTablesFromConfig = (tables = state.tables) => {
        const enabledMap = state.config?.sourceEnabledBySheetKey || {};
        const orderIndex = new Map((Array.isArray(state.config?.sourceOrder) ? state.config.sourceOrder : []).map((k, i) => [k, i]));
        state.tables = [...tables]
            .map(table => ({
                ...table,
                enabled: table.availability === 'available' && enabledMap[table.sheetKey] === true,
                modelId: state.config?.sourceModelBySheetKey?.[table.sheetKey] || table.modelId,
            }))
            .sort((a, b) => (orderIndex.get(a.sheetKey) ?? Number.MAX_SAFE_INTEGER) - (orderIndex.get(b.sheetKey) ?? Number.MAX_SAFE_INTEGER));
    };

    const persist = async (nextConfig, successMessage = '', repaint = true) => {
        if (!active || typeof service?.saveConfig !== 'function') return false;
        const token = generation, revision = ++saveRevision, previousConfig = state.config;
        state.config = cloneJson(nextConfig);
        repaintPending ||= repaint;
        const pending = saveQueue.then(() => service.saveConfig(nextConfig));
        saveQueue = pending.catch(() => {});
        const result = await pending.catch(() => ({ ok: false }));
        if (!isCurrent(token) || revision !== saveRevision) return false;
        if (result?.ok !== true) {
            state.config = cloneJson(service.readConfig?.() || previousConfig);
            repaintPending = false;
            requestRerender();
            notify(getActionMessage(result?.code, t("弹幕设置保存失败，请稍后重试。")), true);
            return false;
        }
        state.config = cloneJson(result.config);
        syncTablesFromConfig(Array.isArray(result.tables) ? result.tables : state.tables);
        if (successMessage) notify(successMessage);
        const shouldRepaint = repaintPending;
        repaintPending = false;
        if (shouldRepaint) requestRerender();
        else colorControl?.refresh();
        return true;
    };

    const bindNumeric = (selector, modelId, key, scale = 1) => {
        const input = q(selector);
        bag.bind(input, 'change', async () => {
            const patch = { [key]: Number(input.value) * scale };
            if (await persist(updateModel(state.config, modelId, patch), '', false) && input.isConnected) {
                input.value = String(state.config.models[modelId][key] / scale);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
    };

    const bindEvents = () => {
        clearBindings();
        bag.bind(q('.phone-nav-back'), 'click', () => { ctx.state.mode = 'home'; ctx.render(); });
        if (state.status !== 'ready') return;

        bag.bind(q('#phone-fullscreen-overlay-enabled'), 'change', e => void persist({ ...cloneJson(state.config), enabled: e.currentTarget.checked === true }));
        qAll('[data-fullscreen-overlay-source]').forEach(input => bag.bind(input, 'change', () => {
            const sheetKey = asText(input.getAttribute('data-fullscreen-overlay-source'));
            if (!sheetKey || input.disabled) return;
            void persist({ ...cloneJson(state.config), sourceEnabledBySheetKey: { ...(state.config?.sourceEnabledBySheetKey || {}), [sheetKey]: input.checked === true } }, '', false);
        }));
        qAll('[data-fullscreen-overlay-source-model]').forEach(input => bag.bind(input, 'change', () => {
            const sheetKey = asText(input.getAttribute('data-fullscreen-overlay-source-model'));
            const modelId = asText(input.value);
            if (!sheetKey || !modelId || input.disabled) return;
            void persist({ ...cloneJson(state.config), sourceModelBySheetKey: { ...(state.config?.sourceModelBySheetKey || {}), [sheetKey]: modelId } });
        }));
        qAll('[data-fullscreen-overlay-move]').forEach(btn => bag.bind(btn, 'click', () => {
            const order = Array.isArray(state.config?.sourceOrder) ? state.config.sourceOrder : state.tables.map(item => item.sheetKey);
            void persist({ ...cloneJson(state.config), sourceOrder: moveItem(order, asText(btn.getAttribute('data-sheet-key')), asText(btn.getAttribute('data-fullscreen-overlay-move'))) });
        }));

        bag.bind(q('#phone-fullscreen-overlay-playback-model'), 'change', (e) => {
            state.selectedModelId = [TABLE_POPUP_MODEL_ID, INLINE_TABLE_POPUP_MODEL_ID].includes(e.currentTarget.value)
                ? e.currentTarget.value : SCROLLING_BARRAGE_MODEL_ID;
            requestRerender();
        });

        const cardModelId = state.selectedModelId === INLINE_TABLE_POPUP_MODEL_ID ? INLINE_TABLE_POPUP_MODEL_ID : TABLE_POPUP_MODEL_ID;
        const modelBindings = [
            ['#phone-fullscreen-overlay-area', SCROLLING_BARRAGE_MODEL_ID, el => ({ areaPercent: Number(el.value) })],
            ['#phone-fullscreen-overlay-eternal', SCROLLING_BARRAGE_MODEL_ID, el => ({ eternalEnabled: el.checked === true })],
            ['#phone-fullscreen-overlay-popup-area', TABLE_POPUP_MODEL_ID, el => ({ areaPercent: Number(el.value) })],
            ['#phone-fullscreen-overlay-popup-placement', TABLE_POPUP_MODEL_ID, el => ({ placementMode: el.value === 'center' ? 'center' : 'random' })],
            ['#phone-fullscreen-overlay-popup-column-count', cardModelId, el => ({ columnCount: Number(el.value) })],
            ['#phone-fullscreen-overlay-popup-size', cardModelId, el => ({ sizePreset: el.value })],
        ];
        modelBindings.forEach(([sel, modelId, toPatch]) => bag.bind(q(sel), 'change', e => void persist(updateModel(state.config, modelId, toPatch(e.currentTarget)))));

        const numericSpecs = [
            ['#phone-fullscreen-overlay-density', SCROLLING_BARRAGE_MODEL_ID, 'maxConcurrent', 1],
            ['#phone-fullscreen-overlay-interval', SCROLLING_BARRAGE_MODEL_ID, 'intervalMs', 1000],
            ['#phone-fullscreen-overlay-duration', SCROLLING_BARRAGE_MODEL_ID, 'durationMs', 1000],
            ['#phone-fullscreen-overlay-font-size', SCROLLING_BARRAGE_MODEL_ID, 'fontSizePx', 1],
            ['#phone-fullscreen-overlay-opacity', SCROLLING_BARRAGE_MODEL_ID, 'opacity', 1],
            ['#phone-fullscreen-overlay-popup-max-concurrent', TABLE_POPUP_MODEL_ID, 'maxConcurrent', 1],
            ['#phone-fullscreen-overlay-popup-interval', TABLE_POPUP_MODEL_ID, 'intervalMs', 1000],
            ['#phone-fullscreen-overlay-popup-duration', TABLE_POPUP_MODEL_ID, 'durationMs', 1000],
            ['#phone-fullscreen-overlay-popup-radius', cardModelId, 'borderRadiusPx', 1],
            ['#phone-fullscreen-overlay-popup-opacity', cardModelId, 'opacity', 1],
        ];
        numericSpecs.forEach(([sel, modelId, key, scale]) => bindNumeric(sel, modelId, key, scale));

        qAll('[data-fullscreen-overlay-precise]').forEach(button => bag.bind(button, 'click', () => {
            const inputId = button.getAttribute('data-fullscreen-overlay-precise');
            const input = inputId ? q(`#${CSS.escape(inputId)}`) : null;
            if (!input || input.disabled) return;
            const title = button.closest('.phone-fullscreen-overlay-parameter-row')?.querySelector('.phone-fullscreen-overlay-parameter-label')?.textContent?.trim() || t("输入数值");
            openNumericInputSheet({
                title, min: input.min, max: input.max, step: input.step, value: input.value, runtime: ctx.pageRuntime,
                onConfirm: (val) => { input.value = String(val); input.dispatchEvent(new Event('change', { bubbles: true })); },
            });
        }));

        colorControl = state.selectedModelId !== SCROLLING_BARRAGE_MODEL_ID
            ? createFullscreenOverlaySingleColorControl({
                container: ctx.container, pageRuntime: ctx.pageRuntime, showToast: notify, scope: globalThis,
                getColor: () => getModel(state.config, cardModelId).backgroundColor,
                onColorChange: backgroundColor => void persist(updateModel(state.config, cardModelId, { backgroundColor }), '', false),
            })
            : createFullscreenOverlayColorControl({
                container: ctx.container, pageRuntime: ctx.pageRuntime, showToast: notify, scope: globalThis,
                getPalette: () => getModel(state.config, SCROLLING_BARRAGE_MODEL_ID).palette,
                onPaletteChange: (palette) => {
                    const repaint = palette.length !== getModel(state.config, SCROLLING_BARRAGE_MODEL_ID).palette.length;
                    void persist(updateModel(state.config, SCROLLING_BARRAGE_MODEL_ID, { palette: normalizeFullscreenOverlayPalette(palette) }), '', repaint);
                },
            });

        const bindServiceAction = (sel, method, argsFn, okMsg, failMsg) => bag.bind(q(sel), 'click', async () => {
            if (typeof service?.[method] !== 'function') return;
            const token = generation;
            const result = await service[method](...(argsFn ? argsFn() : []));
            if (!isCurrent(token)) return;
            notify(result?.ok === true ? okMsg : getActionMessage(result?.code, failMsg), result?.ok !== true);
        });
        bindServiceAction('#phone-fullscreen-overlay-test', 'testSelectedSources', () => [state.config], t("已按当前设置发送测试内容。"), t("弹幕测试失败，请稍后重试。"));
        bindServiceAction('#phone-fullscreen-overlay-clear', 'clearOverlay', null, t("已清空当前内容。"), t("清空浮层失败，请稍后重试。"));

        bag.add(bindSettingsGroupedControls(ctx.container, ctx.pageRuntime, () => state.status === 'ready'));
    };

    function paint() {
        if (!active || !ctx.container) return;
        ctx.container.innerHTML = buildFullscreenOverlayPageHtml(state);
        bindEvents();
    }

    const load = async () => {
        if (typeof service?.loadViewModel !== 'function') {
            state.status = 'error';
            state.error = { code: 'service_unavailable', message: t("弹幕设置服务不可用。") };
            requestRerender();
            return;
        }
        const token = generation;
        const viewModel = await service.loadViewModel();
        if (!isCurrent(token)) return;
        state.status = viewModel?.status || 'error';
        state.error = viewModel?.error || null;
        state.config = cloneJson(viewModel?.config || {});
        state.tables = Array.isArray(viewModel?.tables) ? cloneJson(viewModel.tables) : [];
        state.eyeDropperSupported = viewModel?.eyeDropperSupported === true;
        requestRerender();
    };

    return {
        mount() { active = true; generation += 1; paint(); void load(); },
        update() { paint(); },
        dispose() { active = false; generation += 1; clearBindings(); },
    };
}

export function renderFullscreenOverlayPage(ctx) {
    createFullscreenOverlayPage(ctx).mount();
}
