import { escapeHtml as esc } from '../utils/dom-escape.js';
import { createLibraryLoader } from '../utils/observers.js';
import { showSettingsSheet } from '../settings-app/ui/settings-layer.js';
import { iosEmptyRow, iosGroup, iosMiniBtn, iosSearchRow } from '../settings-app/ui/ios-builders.js';
import { resolveMessagingPlatformLabel } from '../qq-v2/platforms.js';
import { capturePeopleScope, readDirectory } from './directory.js';
import { readPreviewAvatar } from './dialogue.js';
import { dialogueOptionsHtml, readDialogueOptions } from './options.js';

function personRow(entry, index) {
    const { name, sources, action, disabled, ambiguous } = entry;
    const hint = ambiguous ? ' · 同名好友仅取姓名' : '';
    return `<button type="button" class="phone-ios-row is-tappable" data-candidate="${index}" aria-pressed="false"${disabled ? ' disabled' : ''}>
        <span class="phone-ios-thumb" aria-hidden="true">${esc(Array.from(name)[0])}</span>
        <span class="phone-ios-row-label"><span class="phone-ios-row-title">${esc(name)}</span>
        <span class="phone-ios-row-sub">${esc(sources + hint)}</span></span>
        ${disabled || action ? `<span class="phone-ios-badge${disabled ? ' is-muted' : ''}">${esc(disabled || action)}</span>` : ''}
        ${disabled ? '' : '<span class="phone-people-check" aria-hidden="true">✓</span>'}
    </button>`;
}

export function openPersonPicker({
    platform = '', single = false, scope = capturePeopleScope(), initial, copyable, container, runtime, onSubmit,
}) {
    let closed = false, busy = false, composing = false, filter = 'all';
    let entries = [], rows = [], visible = [], selectable = [];
    const selected = new Set(), urls = [];
    let loader;
    const current = () => !closed && scope.current() && overlay.isConnected;
    const tabs = [['all', '全部'], ['database', '数据库'], ...(platform ? [['body', '正文']] : []), ['friends', '好友']];
    const subtitle = single ? '填入新建人物' : platform ? '添加到' + resolveMessagingPlatformLabel(platform) : '添加到正文人物';
    const sheet = showSettingsSheet({
        title: '选择人物', subtitle, runtime, container, local: single, className: 'phone-settings-page phone-people-picker',
        doneText: single ? '选用' : '添加', canDismiss: () => !busy,
        onDone: () => { void submit(); return false; },
        onClose: () => {
            closed = true;
            loader?.dispose();
            urls.forEach(url => URL.revokeObjectURL(url));
        },
        bodyHtml: `<div class="phone-people-tools">
            ${iosSearchRow({ label: '搜索人物姓名', placeholder: '搜索人物姓名' })}
            <div class="phone-ios-seg" role="group" aria-label="人物来源">
            ${tabs.map(([key, title]) => `<button type="button" class="phone-ios-seg-item" data-source="${key}" aria-pressed="${key === 'all'}">${title}</button>`).join('')}
            </div>
            <div class="phone-people-count">
                <span aria-live="polite">正在读取名单…</span>
                ${single ? '' : iosMiniBtn({ label: '全选可添加', disabled: true, attrs: 'data-select-all' })}
            </div>
        </div>
        <div class="phone-ios-group-footer" role="status" hidden></div>
        ${dialogueOptionsHtml({ scope, platform, initial, copyable })}
        ${iosGroup({ groupAttrs: 'data-candidates' })}`,
    });
    if (!sheet) return;
    const { overlay, bind, close } = sheet;
    const q = selector => overlay.querySelector(selector);
    const list = q('[data-candidates]'), status = q('[role="status"]'), search = q('[type="search"]');
    const done = q('.phone-ios-sheet-done'), all = q('[data-select-all]'), count = q('.phone-people-count span');
    const cancel = done.cloneNode(false);
    cancel.classList.add('phone-people-cancel');
    cancel.textContent = '取消';
    done.before(cancel);
    bind(cancel, 'click', close);
    done.disabled = true;
    const notice = message => {
        status.textContent = message;
        status.hidden = !message;
        if (message) q('.phone-ios-sheet-body').scrollTop = 0;
    };
    const allSelected = () => selectable.length > 0 && selectable.every(item => selected.has(item));
    function sync() {
        const special = selected.size === 1 && [...selected][0].action;
        done.disabled = busy || !selected.size;
        done.textContent = busy ? '处理中…' : single ? '选用' : special || '添加';
        cancel.disabled = busy;
        count.textContent = `共 ${visible.length} 人` + (single ? '' : ` · 已选 ${selected.size} 人`);
        if (all) {
            all.disabled = busy || !selectable.length || Boolean(special);
            all.textContent = allSelected() ? '取消全选' : '全选可添加';
        }
        q('.phone-ios-sheet-body').inert = busy;
        for (const index of visible) {
            const entry = entries[index], row = rows[index];
            const pressed = selected.has(entry);
            if (row.getAttribute('aria-pressed') !== String(pressed)) row.setAttribute('aria-pressed', String(pressed));
            const disabled = Boolean(entry.disabled || (!pressed && selected.size && (special || entry.action)));
            if (row.disabled !== disabled) row.disabled = disabled;
        }
    }

    function applyFilter() {
        q('.phone-ios-sheet-body').scrollTop = 0;
        const term = search.value.trim().toLowerCase();
        visible = [];
        selectable = [];
        entries.forEach((entry, index) => {
            const matches = (filter === 'all' || entry[filter]) && entry.name.toLowerCase().includes(term);
            rows[index].hidden = !matches;
            if (!matches) return;
            visible.push(index);
            if (!entry.disabled && !entry.action) selectable.push(entry);
        });
        const empty = list.querySelector('.phone-ios-row-empty');
        empty.hidden = Boolean(visible.length);
        empty.textContent = term ? '没有匹配的人物' : filter === 'database' ? '当前表格中未找到人物姓名' : '暂无可选人物';
        sync();
    }

    async function submit() {
        if (busy || !selected.size) return;
        if (!current()) { notice('聊天已切换，请重新打开名单'); return; }
        busy = true;
        sync();
        try {
            const afterClose = await onSubmit([...selected], readDialogueOptions(overlay), scope, current);
            if (closed || afterClose === false) return;
            close();
            afterClose?.();
        } catch (error) {
            notice(error.message || '操作失败，请重试');
        } finally {
            busy = false;
            if (!closed) sync();
        }
    }

    bind(search, 'compositionstart', () => { composing = true; });
    bind(search, 'compositionend', () => { composing = false; applyFilter(); });
    bind(search, 'input', () => { if (!composing) applyFilter(); });
    bind(overlay, 'click', event => {
        if (busy) return;
        const tab = event.target.closest('[data-source]');
        if (tab) {
            filter = tab.dataset.source;
            overlay.querySelectorAll('[data-source]').forEach(node => node.setAttribute('aria-pressed', String(node === tab)));
            applyFilter();
        }
        const row = event.target.closest('[data-candidate]');
        if (!row || row.disabled) return;
        const entry = entries[Number(row.dataset.candidate)];
        if (selected.has(entry)) selected.delete(entry);
        else {
            if (single) selected.clear();
            selected.add(entry);
        }
        sync();
    });
    bind(all, 'click', () => {
        const clear = allSelected();
        selectable.forEach(item => clear ? selected.delete(item) : selected.add(item));
        sync();
    });
    list.innerHTML = iosEmptyRow('');
    if (!platform) q('.phone-people-options').hidden = true;
    void readDirectory({ platform, scope }).then(result => {
        if (!current()) { close(); return; }
        entries = result.entries;
        if (!platform) q('.phone-people-options').hidden = copyable?.length === 0 || !entries.some(item => item.friend && !item.disabled);
        notice(result.warnings.join('，'));
        list.innerHTML = entries.map(personRow).join('') + iosEmptyRow('');
        rows = [...list.querySelectorAll('[data-candidate]')];
        applyFilter();
        loader = createLibraryLoader({ root: q('.phone-ios-sheet-body') });
        rows.forEach((row, i) => {
            if (!entries[i].friend && !entries[i].body?.avatar) return;
            loader.loadWhenVisible(row, async () => {
                const blob = await readPreviewAvatar(entries[i]);
                if (!current() || !(blob instanceof Blob)) return;
                const image = document.createElement('img');
                image.className = 'phone-ios-thumb';
                image.alt = '';
                image.src = URL.createObjectURL(blob);
                urls.push(image.src);
                row.querySelector('.phone-ios-thumb').replaceWith(image);
            });
        });
    }).catch(error => notice(error.message || '读取人物失败'));
    return sheet;
}
