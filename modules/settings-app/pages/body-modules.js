import { escapeHtml as esc, escapeHtmlAttr as attr } from '../../utils/dom-escape.js';
import { bodyDialogueService as service } from '../../body-dialogue/runtime.js';
import { BODY_MODULE_BYTES, BODY_TIME_ID } from '../../body-dialogue/beautify-modules.js';
import { pickJsonPackFile } from '../../qq-v2/ui/json-pack-actions.js';
import { downloadTextFile } from '../services/media-upload/download.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { showToast } from '../ui/toast.js';
import { CHEVRON_HTML, iosActionRow, iosFooter, iosMiniBtn, iosSwitchControl, iosSwitchRow } from '../ui/ios-builders.js';
import { createBusyRunner } from '../ui/page-helpers.js';

export const buildBodyPromptEditorHtml = ({
    id, label, value, dirty = false, busy = false,
    editorAttrs = '', textareaAttrs = '', restoreAttrs = '', dirtyAttrs = '', saveAttrs = '',
    dirtyHidden = !dirty, saveDisabled = !dirty || busy,
}) => `<div class="yuzi-body-prompt-editor"${editorAttrs ? ` ${editorAttrs}` : ''}>
    <label class="phone-ios-field-label" for="${attr(id)}">${esc(label)}</label>
    <textarea class="phone-ios-field" id="${attr(id)}"${textareaAttrs ? ` ${textareaAttrs}` : ''}>${esc(value)}</textarea>
    <div class="yuzi-body-prompt-actions">${iosMiniBtn({ label: '恢复默认', attrs: restoreAttrs })}<span class="phone-ios-badge is-danger"${dirtyAttrs ? ` ${dirtyAttrs}` : ''}${dirtyHidden ? ' hidden' : ''}>未保存</span>${iosMiniBtn({ label: '保存', disabled: saveDisabled, attrs: saveAttrs })}</div>
</div>`;

export const buildBodyDisclosureHtml = ({ panelId, title, content, expanded = false, expandAttr = '', toggleHtml = '', footerHtml = '' }) => `<div class="yuzi-body-module"><div class="yuzi-body-module-head"><button type="button" class="phone-ios-row is-tappable" ${expandAttr} aria-expanded="${expanded}" aria-controls="${attr(panelId)}"><span class="phone-ios-row-label">${esc(title)}</span>${CHEVRON_HTML}</button>${toggleHtml}</div><div class="yuzi-body-module-content" id="${attr(panelId)}"${expanded ? '' : ' hidden'}>${content}</div>${footerHtml}</div>`;

export function toggleBodyDisclosure(root, expanded, id, button, panelPrefix) {
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    const isOpen = expanded.has(id);
    button.setAttribute('aria-expanded', String(isOpen));
    const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(id)
        : String(id).replace(/["\\]/g, '\\$&');
    const panel = root.querySelector(`#${panelPrefix}${escapedId}`);
    if (panel) panel.hidden = !isOpen;
}

/** The host builds the settings controls; author code only runs in enabled prose views. */
export function createBodyModuleSettings({ container, pageRuntime, onChange }) {
    let root = null, events = null, disposed = false, confirmation = null, cancelPick = () => {};
    let entries = service.getModules();
    const drafts = new Map(), expanded = new Set();
    const key = (id, control = '') => `${id}:${control}`;
    const findPrompt = (entry, control) => (control ? entry.controls.find(i => i.id === control)?.prompt : entry.prompt);
    const toast = (value, isError = false) => { if (!disposed) showToast(container, isError ? (value?.message || String(value)) : value, isError, pageRuntime); };
    const error = value => toast(value, true);
    const runner = createBusyRunner({ isActive: () => !disposed, onError: error });
    const toggleAttrs = (entry, control) => `data-module-toggle="${attr(entry.id)}" data-module-control="${attr(control?.id || '')}"`;
    const switchHtml = (entry, control) => iosSwitchControl({
        role: 'switch', checked: control ? control.value : entry.enabled,
        ariaLabel: control?.label || entry.name, attrs: toggleAttrs(entry, control),
    });
    const editor = (entry, control = '') => {
        const prompt = findPrompt(entry, control), draftKey = key(entry.id, control);
        if (!drafts.has(draftKey)) drafts.set(draftKey, prompt.value);
        return buildBodyPromptEditorHtml({
            id: `yuzi-body-module-prompt-${entry.id}-${control ? `control-${control}` : 'main'}`,
            label: control ? '附加提示词' : '模块提示词', value: drafts.get(draftKey),
            dirtyHidden: true, saveDisabled: false,
            editorAttrs: `data-module-editor="${attr(entry.id)}" data-module-control="${attr(control)}"`,
            textareaAttrs: `data-module-prompt="${attr(entry.id)}" data-module-control="${attr(control)}"`,
            restoreAttrs: 'data-module-restore', dirtyAttrs: 'data-module-dirty', saveAttrs: 'data-module-save',
        });
    };
    const disclosure = (id, label, toggle, content, footerHtml = '') => buildBodyDisclosureHtml({
        panelId: `yuzi-body-module-panel-${id}`, title: label, content,
        expanded: expanded.has(id), expandAttr: `data-module-expand="${attr(id)}"`, toggleHtml: toggle, footerHtml,
    });

    function render() {
        if (!root || disposed) return;
        const scroll = root.closest('.phone-settings-scroll'), top = scroll?.scrollTop;
        root.innerHTML = entries.map(entry => disclosure(
            entry.id, entry.name, switchHtml(entry),
            iosFooter(entry.description) + editor(entry)
                + entry.controls.map(control => (control.prompt
                    ? disclosure(`${entry.id}--${control.id}`, control.label, switchHtml(entry, control), iosFooter(control.description) + editor(entry, control.id))
                    : iosSwitchRow({ label: control.label, role: 'switch', checked: control.value, ariaLabel: control.label, inputAttrs: toggleAttrs(entry, control) }) + iosFooter(control.description))).join('')
                + (entry.id === BODY_TIME_ID ? '' : iosActionRow({ label: '删除模块', danger: true, attrs: `data-module-delete="${attr(entry.id)}"` })),
            iosFooter('', { className: 'is-danger', role: 'status', hidden: true, attrs: `data-module-error="${attr(entry.id)}"` }),
        )).join('')
            + iosFooter('', { className: 'is-danger', role: 'status', hidden: true, attrs: 'data-module-error="library"' })
            + iosActionRow({ label: '导入模块', attrs: 'data-module-import' })
            + iosActionRow({ label: '导出模块', attrs: 'data-module-export' });
        update();
        if (scroll) scroll.scrollTop = top;
    }
    function updateErrors() {
        if (!root || disposed) return;
        const errors = service.getModuleErrors();
        root.querySelectorAll('[data-module-error]').forEach((node) => {
            node.textContent = (errors[node.dataset.moduleError] || '').slice(0, 180);
            node.hidden = !node.textContent;
        });
    }
    function updateEditor(node) {
        const id = node.dataset.moduleEditor, control = node.dataset.moduleControl;
        const entry = entries.find(i => i.id === id), draft = drafts.get(key(id, control));
        const dirty = draft !== findPrompt(entry, control).value;
        const input = node.querySelector('textarea');
        if (input.value !== draft) input.value = draft;
        node.querySelector('[data-module-dirty]').hidden = !dirty;
        node.querySelector('[data-module-save]').disabled = runner.busy || !dirty;
        node.querySelector('[data-module-restore]').disabled = runner.busy;
    }
    function update() {
        if (!root || disposed) return;
        updateErrors();
        root.querySelectorAll('[data-module-toggle]').forEach((input) => {
            const entry = entries.find(i => i.id === input.dataset.moduleToggle), control = input.dataset.moduleControl;
            input.checked = control ? entry.controls.find(i => i.id === control).value : entry.enabled;
            input.disabled = runner.busy;
        });
        root.querySelectorAll('[data-module-editor]').forEach(updateEditor);
        root.querySelectorAll('[data-module-import], [data-module-export], [data-module-delete]').forEach(btn => { btn.disabled = runner.busy; });
    }
    function sync() {
        const next = service.getModules(), changed = next.map(e => e.id).join('|') !== entries.map(e => e.id).join('|');
        const liveDrafts = new Set(), liveExpanded = new Set();
        for (const entry of next) {
            liveExpanded.add(entry.id);
            const promptControls = entry.controls.filter(i => i.prompt).map(i => i.id);
            promptControls.forEach(cid => liveExpanded.add(`${entry.id}--${cid}`));
            const previous = entries.find(i => i.id === entry.id);
            for (const cid of ['', ...promptControls]) {
                const draftKey = key(entry.id, cid);
                liveDrafts.add(draftKey);
                if (!drafts.has(draftKey) || drafts.get(draftKey) === (previous && findPrompt(previous, cid)?.value)) {
                    drafts.set(draftKey, findPrompt(entry, cid).value);
                }
            }
        }
        for (const dk of drafts.keys()) if (!liveDrafts.has(dk)) drafts.delete(dk);
        for (const id of expanded) if (!liveExpanded.has(id)) expanded.delete(id);
        entries = next;
        if (changed) render(); else update();
        onChange();
    }
    const run = operation => runner.run(operation, { onStart: update, onFinally: () => { if (!disposed) update(); } });

    function click(event) {
        const button = event.target.closest('button');
        if (!button || !root.contains(button)) return;
        if (button.dataset.moduleExpand) { toggleBodyDisclosure(root, expanded, button.dataset.moduleExpand, button, 'yuzi-body-module-panel-'); return; }
        if (runner.busy) return;
        const promptNode = button.closest('[data-module-editor]');
        if (promptNode) {
            const id = promptNode.dataset.moduleEditor, controlId = promptNode.dataset.moduleControl;
            const entry = entries.find(i => i.id === id);
            if (button.hasAttribute('data-module-restore')) { drafts.set(key(id, controlId), findPrompt(entry, controlId).default); updateEditor(promptNode); }
            if (button.hasAttribute('data-module-save')) void run(() => service.saveModule(id, controlId ? { controlId, controlPrompt: drafts.get(key(id, controlId)) } : { prompt: drafts.get(key(id)) }));
        }
        if (button.hasAttribute('data-module-import')) {
            cancelPick();
            cancelPick = pickJsonPackFile(source => run(async () => {
                toast(`已新增 ${await service.importModules(source)} 个模块，默认关闭`);
            }), { runtime: pageRuntime, maxBytes: BODY_MODULE_BYTES, onError: error });
        }
        if (button.hasAttribute('data-module-export')) void run(async () => {
            const pack = await service.exportModules();
            if (disposed) return;
            downloadTextFile('玉子手机-正文美化模块.json', JSON.stringify(pack, null, 2), 'application/json');
            toast(`已导出全部 ${pack.modules.length} 个模块`);
        });
        if (button.dataset.moduleDelete) {
            const id = button.dataset.moduleDelete, entry = entries.find(i => i.id === id);
            confirmation?.close();
            confirmation = showConfirmDialog(container, '删除模块', `删除「${entry.name}」？对应正文将恢复原文，同名的其他模块不受影响。`,
                () => void run(() => service.deleteModule(id)), '删除', '取消', pageRuntime);
        }
    }
    const unsubscribe = service.subscribe((reason) => {
        if (disposed) return;
        if (reason === 'modules') sync();
        else if (reason === 'module-errors') updateErrors();
    });
    void service.loadModules().catch(error);
    return {
        mount(element) {
            events?.abort(); root = element; events = new AbortController(); render();
            const opts = { signal: events.signal };
            root.addEventListener('click', click, opts);
            root.addEventListener('input', (e) => {
                if (!e.target.dataset.modulePrompt) return;
                drafts.set(key(e.target.dataset.modulePrompt, e.target.dataset.moduleControl), e.target.value);
                updateEditor(e.target.closest('[data-module-editor]'));
            }, opts);
            root.addEventListener('change', (e) => {
                const id = e.target.dataset.moduleToggle, controlId = e.target.dataset.moduleControl;
                if (!id) return;
                if (runner.busy) { update(); return; }
                void run(() => service.saveModule(id, controlId ? { controlId, controlValue: e.target.checked } : { enabled: e.target.checked }));
            }, opts);
        },
        dispose() { disposed = true; events?.abort(); unsubscribe(); cancelPick(); confirmation?.close(); drafts.clear(); expanded.clear(); root = null; },
    };
}
