import { t } from '../../i18n/index.js';
import { pickJsonPackFile } from '../../utils/json-file-picker.js';

export function createBeautifyPageBehavior(params = {}, deps = {}) {
    const { container, runtime, waitForCommittedRefresh, onBack } = params;
    const { contentPresetWorkshopService: service, downloadTextFile, showConfirmDialog, showToast } = deps;
    let busy = false;
    const isDisposed = () => runtime?.isDisposed?.() === true;
    const notify = (message, isError = false) => showToast?.(container, message, isError, runtime);
    const revertSelect = (el) => { if (el?.isConnected && el.dataset?.contentPresetCurrentValue !== undefined) el.value = el.dataset.contentPresetCurrentValue; };
    const confirm = (title, message, confirmText, operation, onCancel) => (
        showConfirmDialog?.(container, title, message, operation, confirmText, t("取消"), runtime, { onCancel })
    );

    const run = async (control, operation, successMessage, onError = null) => {
        if (busy || isDisposed()) return;
        busy = true;
        if (control) control.disabled = true;
        try {
            const result = await operation();
            if (isDisposed()) return;
            await waitForCommittedRefresh?.();
            if (isDisposed()) return;
            notify(typeof successMessage === 'function' ? successMessage(result) : successMessage);
        } catch (error) {
            if (onError?.(error)) return;
            if (control?.dataset?.contentPresetCurrentValue !== undefined) control.value = control.dataset.contentPresetCurrentValue;
            if (!isDisposed()) notify(error?.message || t("操作失败"), true);
        } finally {
            busy = false;
            if (control?.isConnected) control.disabled = false;
        }
    };

    const runPopupApplication = (select, sheetKey, presetId) => run(
        select,
        () => service.setPopupActive(sheetKey, presetId),
        t("已设为当前弹窗美化"),
        (error) => {
            if (error?.code !== 'CONTENT_PRESET_POPUP_REPLACE_CONFIRMATION_REQUIRED') return false;
            confirm(
                t("需要整体替换组合展示"),
                t("这套弹窗美化会同时应用到关联表。确认后会一起替换关联表当前的弹窗美化，避免组合只生效一半。"),
                t("确认一起替换"),
                () => run(select, () => service.setPopupActive(sheetKey, presetId, { replace: true }), t("已设为当前弹窗美化")),
                () => revertSelect(select),
            );
            return true;
        },
    );

    const importFile = (button) => {
        if (busy || isDisposed()) return;
        pickJsonPackFile(async (source) => {
            if (isDisposed()) return;
            const prepared = await service.prepareImport(source);
            if (isDisposed()) return;
            const commit = () => run(button, () => service.importPrepared(prepared, prepared.replacesExisting),
                prepared.replacesExisting ? t("已覆盖。原来使用它的表格和 QQ 需要重新选择预设。") : t("预设已导入"));
            const materials = prepared.record.qq?.resources || [];
            const summary = materials.length ? t`将追加保留 ${materials.length} 个 QQ 素材和 ${prepared.record.qq?.outfits?.length || 0} 套装饰；相同素材不重复入库。` : '';
            if (prepared.replacesExisting) {
                confirm(t("覆盖已有预设？"), t`预设 ${prepared.record.id} 已存在。覆盖后，原来使用它的表格和 QQ 需要重新选择预设。已导入 QQ 图库的素材会保留。` + summary, t("确认覆盖"), commit);
            } else if (materials.length) {
                confirm(t('导入 QQ 美化素材？'), `${summary}\n${materials.map(i => `${i.library} / ${i.id}`).join('\n')}`, t('确认导入'), commit);
            } else await commit();
        }, { runtime, onError: msg => { if (!isDisposed()) notify(t`导入失败：${msg}`, true); } });
    };

    const handleApplicationChange = (select) => {
        const qqKind = select?.dataset?.qqPresetApplication;
        if (qqKind) { void run(select, () => service.setQQActive(qqKind, select.value), t('QQ 美化应用已更新')); return; }
        const app = String(select?.dataset?.contentPresetApplication || '');
        const sheetKey = String(select?.dataset?.sheetKey || '');
        const selected = select?.selectedOptions?.[0];
        if (app === 'bottom') {
            const binding = selected?.dataset?.builtinScene ? { kind: 'builtin' } : { presetId: selected?.dataset?.presetId, itemId: selected?.dataset?.itemId };
            void run(select, () => (select.value ? service.setBottomActive(sheetKey, binding) : service.clearBottomActive(sheetKey)), t("底部美化已保存，重开面板后生效"));
            return;
        }
        if (app !== 'page' && app !== 'popup') return;
        const isPage = app === 'page';
        const setActive = isPage ? (service?.setPageActive || service?.setActive) : service?.setPopupActive;
        const clearActive = isPage ? (service?.clearPageActive || service?.clearActive) : service?.clearPopupActive;
        const label = isPage ? t("页面美化") : t("弹窗美化");
        if (!sheetKey || typeof (select?.value ? setActive : clearActive) !== 'function') { notify(t`${label}暂不可用`, true); return; }
        if (!select.value) { void run(select, () => clearActive(sheetKey), isPage ? t("该表已恢复默认页面") : t("该表已恢复内置展示")); return; }
        const presetId = String(selected?.dataset?.presetId || ''), itemId = String(selected?.dataset?.itemId || '');
        if (!presetId || (isPage && !itemId)) { notify(t("所选美化预设无效"), true); return; }
        if (isPage) void run(select, () => setActive(sheetKey, presetId, itemId), t`已设为当前${label}`);
        else void runPopupApplication(select, sheetKey, presetId);
    };

    const handleAction = (button) => {
        const { action, presetId, itemId, sheetKey } = button.dataset;
        const map = {
            import: () => importFile(button),
            export: () => void run(button, async () => {
                const res = await service.exportPreset(presetId);
                downloadTextFile(res.filename, res.text, res.mimeType);
            }, t("预设已导出")),
            'apply-preset': () => void run(button, () => service.applyPreset(presetId), r => (
                t`已应用：页面 ${r.pageCount}、弹窗 ${r.popupCount}、底部 ${r.bottomCount}、QQ ${r.qqCount} 项`
                + (r.skippedCount ? t`；${r.skippedCount} 项未匹配或不可用` : '')
            )),
            delete: () => confirm(t("删除完整预设？"), t`删除预设 ${presetId} 后，表格和 QQ 将不再使用它。已导入 QQ 图库的素材会保留。`, t("确认删除"),
                () => run(button, () => service.deletePreset(presetId), t("预设已删除"))),
            activate: () => void run(button, () => service.setActive(sheetKey, presetId, itemId), t("已设为当前美化")),
            clear: () => void run(button, () => service.clearActive(sheetKey), t("该表已恢复默认展示")),
            'clear-all-page': () => confirm(t("全部恢复页面默认？"), t("将清除全部表格美化应用，但保留弹窗应用和已导入预设。"), t("确认清除"),
                () => run(button, () => (service.clearAllPageActive || service.clearAllActive)(), t("全部页面已恢复默认展示"))),
            'clear-all-popup': () => confirm(t("全部清空弹窗应用？"), t("将移除全部自定义弹窗应用，但保留页面美化、内置展示和已导入预设。"), t("确认清除"),
                () => run(button, () => service.clearAllPopupActive(), t("全部弹窗应用已清空"))),
            'clear-all-bottom': () => confirm(t("全部恢复底部默认？"), t("将清除全部底部可视化美化应用，但保留页面美化、弹窗应用和已导入预设。"), t("确认清除"),
                () => run(button, () => service.clearAllBottomActive(), t("全部底部可视化已恢复默认"))),
        };
        (map[action] || (action === 'clear-all' ? map['clear-all-page'] : null))?.();
    };

    const attachPageInteractions = () => {
        const handleClick = (e) => {
            if (!(e.target instanceof Element)) return;
            if (e.target.closest('.phone-nav-back')) { onBack?.(); return; }
            const btn = e.target.closest('[data-action]');
            if (btn instanceof HTMLButtonElement) handleAction(btn);
        };
        const handleChange = e => handleApplicationChange(e?.target);
        container?.addEventListener?.('click', handleClick);
        container?.addEventListener?.('change', handleChange);
        return () => {
            container?.removeEventListener?.('click', handleClick);
            container?.removeEventListener?.('change', handleChange);
        };
    };

    return { attachPageInteractions, canInteract: () => !busy && !isDisposed() };
}
