import { t } from '../../i18n/index.js';
import { escapeHtml } from '../../utils/dom-escape.js';
import { QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS } from '../../qq-v2/prompt/placeholders.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { downloadTextFile } from '../services/media-upload/download.js';
import { showAlertDialog, showConfirmDialog } from '../ui/confirm-dialog.js';
import { createPresetEditorPage } from './preset-editor.js';
import {
    iosActionRow, iosEmptyRow, iosGroup, iosInputRow, iosMiniBtn,
    iosOptionsHtml, iosSegRow, iosSelectRow, iosTextareaRow,
} from '../ui/ios-builders.js';
import { asArray, asText, bindHiddenFilePicker, filenamePart, getErrorMessage } from '../ui/page-helpers.js';
import {
    AI_INSTRUCTION_PROMPT_ROLES, createAiInstructionDraft, createNewAiInstructionDraft,
    findMisreadControlMessages, removeMisreadControlMessages,
} from './ai-instruction-preset-draft.js';

function hasDraftChanges(draft, saved) {
    if (!saved || draft.name !== saved.name || draft.messages.length !== saved.messages.length) return true;
    return draft.messages.some((message, index) => {
        const original = saved.messages[index];
        return message.name !== original.name || message.role !== original.role || message.content !== original.content;
    });
}

const presetLabelOf = p => `${p?.name || t('未命名预设')}${p?.isBuiltIn === true ? t('（内置）') : ''}`;

function buildPresetOptions(presets, selectedPresetId) {
    const selectedId = asText(selectedPresetId);
    const opts = selectedId ? [] : [{ value: '', label: t('新建 AI 指令预设（未保存）'), selected: true }];
    asArray(presets).forEach(p => opts.push({ value: asText(p?.presetId), label: presetLabelOf(p), selected: asText(p?.presetId) === selectedId }));
    return iosOptionsHtml(opts);
}

function buildMessageBlocks(messages, disabled) {
    if (!messages.length) return iosGroup({ body: iosEmptyRow(t('当前预设没有消息块。')) });
    const roleOptions = AI_INSTRUCTION_PROMPT_ROLES.map(role => ({ value: role, label: role }));
    return messages.map((m, i) => `<article class="phone-ios-group phone-ai-preset-segment-card" data-message-index="${i}">
        <div class="phone-ai-preset-segment-toolbar">
            <span class="phone-ai-preset-segment-index">#${i + 1}</span>
            <div class="phone-ai-preset-segment-toolbar-actions">
                ${iosMiniBtn({ label: t`上移`, className: 'phone-ai-message-up-btn', disabled: i === 0 || disabled, attrs: `data-message-index="${i}"` })}
                ${iosMiniBtn({ label: t`下移`, className: 'phone-ai-message-down-btn', disabled: i === messages.length - 1 || disabled, attrs: `data-message-index="${i}"` })}
                ${iosMiniBtn({ label: t`删除`, danger: true, className: 'phone-ai-message-delete-btn', disabled, attrs: `data-message-index="${i}"` })}
            </div>
        </div>
        ${iosInputRow({ label: t`消息块名称`, value: m.name, maxlength: 120, disabled, inputClass: 'phone-ai-message-name' })}
        ${iosSegRow({ selectId: `phone-ai-message-role-${i}`, label: t`角色`, value: m.role, options: roleOptions, disabled, selectClass: 'phone-ai-message-role' })}
        ${iosTextareaRow({ label: t`内容`, value: m.content, rows: 8, disabled, textareaClass: 'phone-ai-message-content' })}
    </article>`).join('');
}

function buildAiInstructionPresetsPageHtml(pageState) {
    const draft = pageState.draft || createNewAiInstructionDraft();
    const disabled = Boolean(pageState.loading || pageState.busy);
    const canDelete = Boolean(draft.presetId && !draft.isBuiltIn && !disabled);
    const canRestoreCurrent = Boolean(draft.presetId && draft.isBuiltIn && !disabled);
    const suspiciousEmptyCount = findMisreadControlMessages(draft.messages).indexes.length;
    const preset = pageState.presets.find(item => item.presetId === pageState.selectedPresetId);
    const isDirty = hasDraftChanges(draft, pageState.savedDraft);

    const bodyHtml = [
        pageState.loading || pageState.error
            ? iosGroup({ body: pageState.error ? iosEmptyRow(pageState.error, { danger: true, role: 'alert' }) : iosEmptyRow(t('正在读取 AI 指令预设...'), { role: 'status' }) })
            : '',
        iosGroup({
            header: t('AI 指令预设'),
            body: iosSelectRow({
                selectId: 'phone-ai-instruction-preset-select', label: t`选择预设`, selectClass: '', deferSync: true, disabled,
                labelExtra: `<span class="phone-ios-badge is-danger" id="phone-ai-instruction-dirty-badge"${isDirty ? '' : ' hidden'}>${t`未保存`}</span>`,
                valueText: preset ? presetLabelOf(preset) : t('新建 AI 指令预设（未保存）'),
                optionsHtml: buildPresetOptions(pageState.presets, pageState.selectedPresetId),
            })
                + iosInputRow({ id: 'phone-ai-instruction-preset-name', label: t`预设名称`, value: draft.name, maxlength: 120, disabled })
                + iosActionRow({ id: 'phone-ai-instruction-new-btn', label: t('新建 AI 指令预设'), disabled }),
        }),
        iosGroup({
            header: t('导入、导出与恢复'),
            footer: t('导入 JSON 文件。「恢复当前」仅对内置预设可用；「恢复全部」恢复全部内置预设，自定义预设不会删除。'),
            body: iosActionRow({ id: 'phone-ai-instruction-import-btn', label: t('导入'), disabled })
                + iosActionRow({ id: 'phone-ai-instruction-export-current-btn', label: t('导出当前'), disabled: !draft.presetId || disabled })
                + iosActionRow({ id: 'phone-ai-instruction-export-all-btn', label: t('导出全部'), disabled: !pageState.presets.length || disabled })
                + iosActionRow({ id: 'phone-ai-instruction-restore-current-btn', label: t('恢复当前'), disabled: !canRestoreCurrent })
                + iosActionRow({ id: 'phone-ai-instruction-restore-all-btn', label: t('恢复全部'), disabled })
                + `<input type="file" id="phone-ai-instruction-import-file" accept="application/json,.json" hidden${disabled ? ' disabled' : ''}>`,
        }),
        iosGroup({
            header: t('保存'),
            footer: t('名称不能与已有预设重复；内置预设不可删除。'),
            body: iosActionRow({ id: 'phone-ai-instruction-save-btn', label: t('保存预设'), disabled })
                + iosActionRow({ id: 'phone-ai-instruction-save-as-btn', label: t('另存为'), disabled })
                + iosActionRow({ id: 'phone-ai-instruction-delete-btn', label: t('删除预设'), danger: true, disabled: !canDelete })
                + iosActionRow({ id: 'phone-ai-instruction-cleanup-btn', label: t`清理疑似异常空块（${suspiciousEmptyCount}）`, disabled, hidden: suspiciousEmptyCount < 3 }),
        }),
        `<h2 class="phone-ios-group-header">${t('消息块')}</h2>
        <div class="phone-ai-preset-segment-stack">
            ${iosGroup({ body: iosActionRow({ id: 'phone-ai-instruction-add-message-top-btn', label: `＋ ${t('添加消息块')}`, disabled }) })}
            <div id="phone-ai-instruction-message-stack" class="phone-ai-preset-segment-stack">${buildMessageBlocks(draft.messages, disabled)}</div>
            ${iosGroup({ body: iosActionRow({ id: 'phone-ai-instruction-add-message-btn', label: `＋ ${t('添加消息块')}`, disabled }) })}
        </div>
        <p class="phone-ios-group-footer">${t('消息块按顺序拼成请求，可用上移 / 下移调整顺序。')}</p>`,
        iosGroup({
            header: t('占位符说明'), extraClass: 'phone-ai-preset-placeholder-grid',
            footer: t('把占位符写入任意消息块内容，发起请求时会替换为对应资料。'),
            body: QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS.map(({ token, description }) => `<div class="phone-ios-row is-block phone-ai-preset-placeholder-row"><code>${escapeHtml(token)}</code><span class="phone-ios-row-sub">${escapeHtml(t(description))}</span></div>`).join(''),
        }),
    ].join('');

    return buildSettingsPageFrame({
        title: t('AI 指令预设'),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page phone-ai-instruction-presets-page',
        bodyHtml,
    });
}

function createAiInstructionPresetSession(ctx, { state, canEdit, isActive, repaint, notify, findPreset, runMutation }) {
    state.draft = createNewAiInstructionDraft();
    const showNameConflict = () => showAlertDialog(ctx.container, t('预设名称重复'), t('已经存在同名 AI 指令预设，请修改名称后再保存。'), t('知道了'), ctx.pageRuntime);
    const setSelectedDraft = (preset) => {
        state.selectedPresetId = asText(preset?.presetId);
        state.draft = preset ? createAiInstructionDraft(preset) : createNewAiInstructionDraft();
        state.savedDraft = createAiInstructionDraft(state.draft);
    };

    const runExport = async (op, failMsg, okMsg, toFile) => {
        if (!canEdit()) return false;
        const res = await op();
        if (!isActive()) return false;
        if (res?.ok !== true) { notify(getErrorMessage(res, failMsg), true); return false; }
        const [filename, presets] = toFile(res);
        downloadTextFile(filename, JSON.stringify({ presets }, null, 2), 'application/json');
        notify(okMsg);
        return true;
    };

    const save = async (draft, saveAs = false) => {
        if (!canEdit()) return false;
        const nextDraft = createAiInstructionDraft(draft);
        const ignoredId = saveAs ? '' : nextDraft.presetId;
        if (state.presets.some(p => asText(p?.presetId) !== asText(ignoredId) && asText(p?.name) === asText(nextDraft.name))) { showNameConflict(); return false; }
        state.draft = nextDraft;
        const preset = { ...(!saveAs && nextDraft.presetId ? { id: nextDraft.presetId } : {}), name: nextDraft.name, messages: nextDraft.messages };
        return runMutation({
            op: () => ctx.qqV2PresetService.savePromptPreset({ preset }),
            failMsg: t('保存 AI 指令预设失败'), okMsg: saveAs ? t('AI 指令预设已另存为新预设') : t('AI 指令预设已保存'),
            nextId: r => r.promptPreset?.presetId,
            onFailure: r => (r?.error?.code === 'prompt_preset_name_conflict' ? (repaint(), showNameConflict(), true) : false),
        });
    };

    const updateMessages = (draft, messages) => { state.draft = createAiInstructionDraft({ ...draft, messages }); repaint(); };

    return {
        state, save,
        selectLoaded: preset => setSelectedDraft(preset || state.presets[0] || null),
        saveAs: draft => save(draft, true),
        select(presetId) {
            if (!canEdit()) return;
            setSelectedDraft(presetId ? findPreset(presetId) : null);
            repaint();
        },
        remove: () => (state.draft.presetId && !state.draft.isBuiltIn ? runMutation({
            op: () => ctx.qqV2PresetService.deletePromptPreset({ promptPresetId: state.draft.presetId }),
            failMsg: t('删除 AI 指令预设失败'), okMsg: t('AI 指令预设已删除'), nextId: '',
        }) : false),
        restoreCurrent: () => (state.draft.presetId && state.draft.isBuiltIn ? runMutation({
            op: () => ctx.qqV2PresetService.restoreBuiltInPromptPreset({ promptPresetId: state.draft.presetId }),
            failMsg: t('恢复内置预设失败'), okMsg: t('内置预设已恢复'), nextId: r => r.promptPreset?.presetId,
        }) : false),
        restoreAll: () => runMutation({
            op: () => ctx.qqV2PresetService.restoreAllBuiltInPromptPresets(),
            failMsg: t('恢复全部内置预设失败'), okMsg: t('五份内置预设已恢复'), nextId: () => state.selectedPresetId,
        }),
        async importFile(file) {
            if (!canEdit() || !file || typeof file.text !== 'function') return false;
            let source;
            try { source = JSON.parse(await file.text()); }
            catch { notify(t('导入文件不是有效的 JSON'), true); return false; }
            return runMutation({
                op: () => ctx.qqV2PresetService.importPromptPresets({ source }),
                failMsg: t('导入 AI 指令预设失败'), okMsg: t('AI 指令预设已导入'), nextId: r => r.promptPresets?.[0]?.presetId || '',
            });
        },
        exportCurrent: () => (state.draft.presetId ? runExport(
            () => ctx.qqV2PresetService.exportPromptPreset({ promptPresetId: state.draft.presetId }),
            t('导出当前预设失败'), t('当前 AI 指令预设已导出'),
            r => [`qq-v2-ai-${filenamePart(r.promptPreset?.name)}.json`, [r.promptPreset]],
        ) : false),
        exportAll: () => runExport(
            () => ctx.qqV2PresetService.exportAllPromptPresets(),
            t('导出全部预设失败'), t('全部 AI 指令预设已导出'),
            r => ['qq-v2-ai-presets.json', r.promptPresets],
        ),
        addMessage(draft, atStart = false) {
            const msg = { id: '', name: '新消息块', role: 'system', content: '' };
            updateMessages(draft, atStart ? [msg, ...draft.messages] : [...draft.messages, msg]);
        },
        moveMessage(draft, from, to) {
            const messages = [...draft.messages];
            if (from < 0 || to < 0 || from >= messages.length || to >= messages.length) return;
            const [message] = messages.splice(from, 1);
            messages.splice(to, 0, message);
            updateMessages(draft, messages);
        },
        deleteMessage: (draft, index) => updateMessages(draft, draft.messages.filter((_, i) => i !== index)),
        cleanupMessages(draft) {
            const result = removeMisreadControlMessages(draft.messages);
            updateMessages(draft, result.messages);
            return result.removedCount;
        },
    };
}

function bindAiInstructionPresetInteractions(ctx, session) {
    const { container, state, render, pageRuntime } = ctx;
    const addListener = (target, type, listener) => pageRuntime?.addEventListener?.(target, type, listener);
    const nameInput = container.querySelector('#phone-ai-instruction-preset-name');
    const badge = container.querySelector('#phone-ai-instruction-dirty-badge');
    const readMessage = (block, index) => ({
        id: session.state.draft.messages[index]?.id || '',
        name: asText(block.querySelector('.phone-ai-message-name')?.value) || '未命名消息块',
        role: block.querySelector('.phone-ai-message-role')?.value || 'system',
        content: block.querySelector('.phone-ai-message-content')?.value || '',
    });
    const readDraft = () => ({
        ...session.state.draft, name: asText(nameInput?.value),
        messages: [...container.querySelectorAll('.phone-ai-preset-segment-card')].map(readMessage),
    });
    const confirm = (title, msg, okText, onOk) => showConfirmDialog(container, title, msg, onOk, okText, t('取消'), pageRuntime);
    const switchPreset = (select) => {
        const nextId = select?.value || '';
        if (!hasDraftChanges(readDraft(), session.state.savedDraft)) return session.select(nextId);
        if (select) select.value = session.state.selectedPresetId;
        confirm(t('放弃未保存的修改？'), t('当前草稿的修改尚未保存，切换后将丢失。'), t('放弃'), () => session.select(nextId));
    };

    // 输入只同步当前卡片。保存、切换和调整顺序前仍从页面完整读取。
    const syncEdit = ({ target }) => {
        const { draft, savedDraft } = session.state;
        if (target === nameInput) draft.name = asText(target.value);
        else {
            const block = target.closest('.phone-ai-preset-segment-card');
            if (!block) return;
            const index = Number(block.dataset.messageIndex);
            draft.messages[index] = readMessage(block, index);
        }
        if (badge) badge.hidden = !hasDraftChanges(draft, savedDraft);
    };
    addListener(container, 'input', syncEdit);
    addListener(container, 'change', event => {
        if (event.target.classList.contains('phone-ai-message-role')) syncEdit(event);
    });
    addListener(container.querySelector('#phone-ai-instruction-preset-select'), 'change', event => switchPreset(event.currentTarget));
    bindHiddenFilePicker(container, addListener, '#phone-ai-instruction-import-btn', '#phone-ai-instruction-import-file', file => void session.importFile(file));

    addListener(container, 'click', (event) => {
        const btn = event.target?.closest?.('button');
        if (!btn || !container.contains(btn)) return;
        if (btn.classList.contains('phone-nav-back')) { state.mode = 'home'; render(); return; }
        if (btn.classList.contains('phone-ai-message-up-btn')) { const i = Number(btn.dataset.messageIndex); session.moveMessage(readDraft(), i, i - 1); return; }
        if (btn.classList.contains('phone-ai-message-down-btn')) { const i = Number(btn.dataset.messageIndex); session.moveMessage(readDraft(), i, i + 1); return; }
        if (btn.classList.contains('phone-ai-message-delete-btn')) {
            const i = Number(btn.dataset.messageIndex), draft = readDraft();
            confirm(t('删除消息块'), t`确定删除「${draft.messages[i]?.name || t('未命名消息块')}」吗？删除后需保存预设才会生效。`, t('删除'), () => session.deleteMessage(draft, i));
            return;
        }
        ({
            'phone-ai-instruction-new-btn': () => switchPreset(),
            'phone-ai-instruction-save-btn': () => void session.save(readDraft()),
            'phone-ai-instruction-save-as-btn': () => void session.saveAs(readDraft()),
            'phone-ai-instruction-add-message-btn': () => session.addMessage(readDraft()),
            'phone-ai-instruction-add-message-top-btn': () => session.addMessage(readDraft(), true),
            'phone-ai-instruction-export-current-btn': () => void session.exportCurrent(),
            'phone-ai-instruction-export-all-btn': () => void session.exportAll(),
            'phone-ai-instruction-restore-all-btn': () => confirm(t('恢复全部内置预设'), t('将恢复五份内置预设，自定义预设不会删除。'), t('恢复'), () => void session.restoreAll()),
            'phone-ai-instruction-restore-current-btn': () => confirm(t('恢复内置预设'), t`将用内置内容覆盖「${readDraft().name}」，当前修改会丢失。`, t('恢复'), () => void session.restoreCurrent()),
            'phone-ai-instruction-delete-btn': () => confirm(t('删除 AI 指令预设'), t`确定删除「${asText(readDraft().name) || t('当前 AI 指令预设')}」吗？`, t('删除'), () => void session.remove()),
            'phone-ai-instruction-cleanup-btn': () => {
                const draft = readDraft(), count = findMisreadControlMessages(draft.messages).indexes.length;
                confirm(t('清理疑似异常空块'), t`将从当前草稿移除 ${count} 个“未命名 / system / 空内容”消息块。清理后请检查并手动保存。`, t('清理'), () => session.cleanupMessages(draft));
            },
        })[btn.id]?.();
    });
}

export function createAiInstructionPresetsPage(ctx) {
    return createPresetEditorPage(ctx, {
        resource: 'promptPresets', readError: t('读取 AI 指令预设失败'),
        rerender: ctx.rerenderAiInstructionPresetsKeepScroll, createSession: createAiInstructionPresetSession,
        buildHtml: buildAiInstructionPresetsPageHtml, bind: bindAiInstructionPresetInteractions,
    });
}

export function renderAiInstructionPresetsPage(ctx) { createAiInstructionPresetsPage(ctx).mount(); }
