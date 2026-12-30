import { t } from '../../i18n/index.js';
import { generateUniqueId } from '../../utils/object.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { formatShortcut, shortcutFromEvent } from '../../input-shortcuts/config.js';
import { createScrollPreserver } from '../ui/settings-scroll-binding.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import {
    iosActionRow,
    iosEmptyRow,
    iosGroup,
    iosMiniBtn,
    iosSegRow,
    iosSwitchRow,
    iosTextareaRow,
} from '../ui/ios-builders.js';

export function buildInputShortcutsPageHtml({ enabled, rules, recordingId = '', dirtyIds = [] }) {
    const intro = iosGroup({
        extraClass: 'yuzi-input-shortcut-intro',
        footer: t("在酒馆输入框中，用按键插入文字或包裹选区。"),
        body: iosSwitchRow({ label: t`启用`, role: 'switch', ariaLabel: t`启用输入快捷键`, checked: enabled, inputAttrs: 'data-field="enabled"' }),
    }) + iosGroup({
        extraClass: 'yuzi-input-shortcut-toolbar',
        body: `<div class="phone-ios-row"><span class="phone-ios-row-sub">${t`${rules.length} 条规则 · 修改后点击保存`}</span></div>`
            + iosActionRow({ label: t`新增规则`, attrs: 'data-action="add"' }),
    });

    const cards = rules.map((rule, index) => {
        const id = escapeHtmlAttr(rule.id);
        const selectId = `shortcut-action-${rule.id}`;
        const field = (name, label, value, rows = 2) => iosTextareaRow({
            label, value, rows, spellcheck: false,
            textareaClass: 'phone-settings-textarea',
            textareaAttrs: `data-field="${name}"`,
            hidden: name === 'text' ? rule.action !== 'insert' : rule.action !== 'wrap',
        });
        return `<div data-rule-id="${id}">${iosGroup({
            header: t`规则 ${index + 1}`,
            headerAttrs: `id="shortcut-title-${id}"`,
            groupAttrs: `aria-labelledby="shortcut-title-${id}"`,
            body: [
                iosSwitchRow({ label: t`启用`, role: 'switch', ariaLabel: t`启用规则 ${index + 1}`, checked: rule.enabled, inputAttrs: 'data-field="rule-enabled"' }),
                `<div class="phone-ios-row"><span class="phone-ios-row-label">${t`快捷键`}</span>
                    ${iosMiniBtn({
                        label: recordingId === rule.id ? t("请按键…") : formatShortcut(rule.shortcut),
                        className: `yuzi-input-shortcut-key${rule.shortcut ? '' : ' is-empty'}`,
                        attrs: `data-action="record" aria-label="${escapeHtmlAttr(t`录制规则 ${index + 1} 的快捷键`)}" aria-pressed="${recordingId === rule.id}"`,
                    })}</div>`,
                iosSegRow({
                    selectId, label: t`动作`, value: rule.action, ariaLabel: t`规则 ${index + 1} 动作`,
                    options: [{ value: 'insert', label: t`插入文本` }, { value: 'wrap', label: t`成对包裹` }],
                    selectAttrs: 'data-field="action"',
                }),
                field('text', t("插入内容"), rule.text, 3),
                field('left', t("左侧内容"), rule.left),
                field('right', t("右侧内容"), rule.right),
                `<div class="phone-ios-row">
                    <span class="phone-ios-row-label" data-rule-status role="status">${dirtyIds.includes(rule.id) ? escapeHtml(t("未保存")) : ''}</span>
                    <span class="phone-ios-row-actions">
                        ${iosMiniBtn({ label: t`删除`, danger: true, attrs: 'data-action="delete"' })}
                        ${iosMiniBtn({ label: t`保存`, attrs: 'data-action="save"' })}
                    </span>
                </div>`,
            ].join(''),
        })}</div>`;
    }).join('');

    return buildSettingsPageFrame({
        title: t("输入快捷键"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page yuzi-input-shortcuts',
        bodyHtml: intro + (cards || iosGroup({ body: iosEmptyRow(t("还没有规则，点击「新增规则」开始。"), { tag: 'p' }) })),
    });
}

export function createInputShortcutsPage(ctx) {
    const { container, state, render, pageRuntime, inputShortcutsSettingsService: service, showToast } = ctx;
    const scroll = createScrollPreserver(container, state, undefined, pageRuntime);
    let rules = service.readConfig().rules, recording = null, unbindGrouped = () => {};
    const dirtyIds = new Set();

    const markDirty = (id, card) => {
        dirtyIds.add(id);
        const status = card?.querySelector('[data-rule-status]');
        if (status) status.textContent = t("未保存");
    };
    const stopRecording = (commit = false) => {
        if (!recording) return;
        const { button, rule, candidate } = recording;
        recording = null;
        if (commit && candidate) { rule.shortcut = candidate; markDirty(rule.id, button.closest('[data-rule-id]')); }
        button.textContent = formatShortcut(rule.shortcut);
        button.classList.toggle('is-empty', !rule.shortcut);
        button.setAttribute('aria-pressed', 'false');
    };
    const draw = () => {
        stopRecording();
        container.innerHTML = buildInputShortcutsPageHtml({ enabled: service.readConfig().enabled, rules, dirtyIds: [...dirtyIds] });
    };
    const redraw = scroll.createRerenderWithScroll('inputShortcutsScrollTop', draw);
    const feedback = (result, success = '') => {
        if (!result.ok || success) showToast?.(container, result.ok ? success : result.error, !result.ok, pageRuntime);
        return result.ok;
    };
    const locate = (target) => {
        const card = target.closest('[data-rule-id]');
        return { card, rule: rules.find(i => i.id === card?.dataset.ruleId) };
    };
    const handleRecordingKey = (event) => {
        if (!recording || event.target !== recording.button || event.isComposing || event.keyCode === 229) return;
        event.preventDefault(); event.stopImmediatePropagation();
        if (event.repeat) return;
        if (event.type === 'keydown') recording.candidate = shortcutFromEvent(event);
        else stopRecording(true);
    };

    return {
        mount() {
            draw();
            unbindGrouped = bindSettingsGroupedControls(container, pageRuntime);
            scroll.restoreScroll('inputShortcutsScrollTop');
            pageRuntime.addEventListener(container, 'click', (event) => {
                const button = event.target.closest('button');
                if (!button || !container.contains(button)) return;
                if (button.matches('.phone-nav-back')) { stopRecording(); state.mode = 'home'; render(); return; }
                const action = button.dataset.action;
                if (action === 'add') {
                    const rule = { id: generateUniqueId('shortcut'), enabled: true, shortcut: null, action: 'insert', text: '', left: '', right: '' };
                    rules.push(rule); dirtyIds.add(rule.id); redraw(); return;
                }
                const { rule } = locate(button);
                if (!rule) return;
                if (action === 'record') {
                    const wasRecording = recording?.button === button;
                    stopRecording();
                    if (wasRecording) return;
                    recording = { button, rule, candidate: null };
                    button.textContent = t("请按键…"); button.classList.remove('is-empty');
                    button.setAttribute('aria-pressed', 'true'); button.focus({ preventScroll: true });
                } else if (action === 'save') {
                    const result = service.saveRule(rule);
                    if (!result.ok) { feedback(result); return; }
                    rules = rules.map(i => (i.id === rule.id ? result.config.rules.find(s => s.id === rule.id) : i));
                    dirtyIds.delete(rule.id); redraw(); feedback(result, t("规则已保存"));
                } else if (action === 'delete') {
                    const saved = service.readConfig().rules.some(i => i.id === rule.id);
                    if (saved && !feedback(service.removeRule(rule.id))) return;
                    rules = rules.filter(i => i.id !== rule.id); dirtyIds.delete(rule.id); redraw();
                }
            });
            pageRuntime.addEventListener(container, 'change', (event) => {
                const target = event.target;
                if (target.dataset.field === 'enabled') { const res = service.setEnabled(target.checked); redraw(); feedback(res); return; }
                const { rule, card } = locate(target);
                if (!rule) return;
                if (target.dataset.field === 'rule-enabled') {
                    const saved = service.readConfig().rules.some(i => i.id === rule.id);
                    if (saved) { const res = service.setRuleEnabled(rule.id, target.checked); if (!res.ok) { redraw(); feedback(res); return; } }
                    rule.enabled = target.checked;
                    if (!saved) markDirty(rule.id, card);
                    redraw();
                } else if (target.dataset.field === 'action') {
                    rule.action = target.value; markDirty(rule.id, card); redraw();
                }
            });
            pageRuntime.addEventListener(container, 'input', (event) => {
                const { rule, card } = locate(event.target);
                const field = event.target.dataset.field;
                if (rule && ['text', 'left', 'right'].includes(field)) { rule[field] = event.target.value; markDirty(rule.id, card); }
            });
            pageRuntime.addEventListener(container, 'keydown', handleRecordingKey, true);
            pageRuntime.addEventListener(container, 'keyup', handleRecordingKey, true);
            pageRuntime.addEventListener(container, 'focusout', e => { if (e.target === recording?.button) stopRecording(); });
        },
        dispose() { stopRecording(); unbindGrouped(); scroll.captureScroll('inputShortcutsScrollTop'); },
    };
}
