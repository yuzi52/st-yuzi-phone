import { asArray, asText, getErrorMessage } from '../ui/page-helpers.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';

// 两页共用加载、回读与离页处理。草稿、默认选中项和写入内容由各页决定。
export function createPresetEditorPage(ctx, { resource, readError, rerender, createSession, buildHtml, bind }) {
    const state = { loading: true, busy: false, error: '', presets: [], selectedPresetId: '' };
    let active = false;
    let unbindGrouped;
    const isActive = () => active;
    const canEdit = () => active && !state.loading && !state.busy;
    const findPreset = id => state.presets.find(p => asText(p?.presetId) === asText(id)) || null;
    const repaint = () => {
        if (active) (rerender || ctx.render)?.();
    };
    const notify = (message, error = false) => {
        if (active) ctx.showToast?.(ctx.container, message, error, ctx.pageRuntime);
    };

    async function load(selectedId) {
        state.loading = true;
        state.error = '';
        const result = await ctx.qqV2PresetService.readSharedResources({ include: [resource] });
        if (!active) return false;
        state.loading = false;
        if (result?.ok === true) {
            state.presets = asArray(result[resource]);
            session.selectLoaded(findPreset(selectedId) || findPreset(state.selectedPresetId));
        } else {
            state.error = getErrorMessage(result, readError);
        }
        repaint();
        return result?.ok === true;
    }

    async function runMutation({ op, failMsg, okMsg, nextId, onFailure }) {
        if (!canEdit()) return false;
        state.busy = true;
        repaint();
        const result = await op();
        if (!active) return false;
        state.busy = false;
        if (result?.ok !== true) {
            if (!onFailure?.(result)) {
                notify(getErrorMessage(result, failMsg), true);
                repaint();
            }
            return false;
        }
        notify(okMsg);
        return load(typeof nextId === 'function' ? nextId(result) : nextId);
    }

    const session = createSession(ctx, { state, canEdit, isActive, repaint, notify, findPreset, runMutation });
    function paint() {
        unbindGrouped?.();
        ctx.container.innerHTML = buildHtml(state);
        bind(ctx, session);
        unbindGrouped = bindSettingsGroupedControls(ctx.container, ctx.pageRuntime, canEdit);
    }
    return {
        mount() { active = true; paint(); void load(''); },
        update: paint,
        dispose() { active = false; unbindGrouped?.(); },
    };
}
