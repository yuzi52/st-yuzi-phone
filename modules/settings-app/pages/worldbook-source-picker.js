import { t } from '../../i18n/index.js';
import { escapeHtmlAttr } from '../../utils/dom-escape.js';
import { iosActionRow, iosEmptyRow, iosEntryRow, iosGroup, iosMiniBtn, iosSearchRow, iosSwitchRow } from '../ui/ios-builders.js';
import { showSettingsOptionSheet, showSettingsSheet } from '../ui/settings-layer.js';

function modes() {
    return [
        { value: 'character', label: t('角色世界书'), sub: t('默认读取角色主书和附加书') },
        { value: 'chat', label: t('聊天世界书'), sub: t('跟随当前聊天绑定的世界书') },
        { value: 'combined', label: t('角色世界书 + 聊天世界书'), summary: t('角色 + 聊天'), sub: t('合并读取，同一本书只读一次') },
        { value: 'custom', label: t('自定义选择世界书'), sub: t('从全部世界书中选择，可多选'), allowReselect: true },
    ];
}

function issueLabel(issue) {
    switch (issue.code) {
        case 'chat': return t('无法获取当前聊天绑定的世界书');
        case 'unbound': return t('当前聊天未绑定世界书');
        case 'character': return t('无法获取当前角色绑定的世界书');
        default: return t`无法读取《${issue.name}》，请检查书名或刷新。`;
    }
}

export function buildWorldbookSourceGroup({ snapshot = {}, loading }) {
    const { chatKey, readingSource, issues = [] } = snapshot;
    const choices = modes();
    const current = choices.find(item => item.value === readingSource?.mode) || choices[0];
    const value = current.value === 'custom' ? t`自定义 · ${readingSource.names.length} 本` : current.summary || current.label;
    const notice = issues.length ? iosEmptyRow(issues.map(issueLabel).join(' · '), {
        danger: true, className: 'phone-ios-row-label', role: 'status', attrs: 'aria-live="polite"',
    }) : '';
    return iosGroup({
        header: t('读取来源'),
        body: iosEntryRow({
            label: t('选择世界书'), value, disabled: loading || !chatKey,
            attrs: 'id="phone-worldbook-reading-source" aria-haspopup="dialog"',
        }) + notice,
        footer: !chatKey && !loading ? t('请先打开一个酒馆聊天') : t('按当前聊天保存，五个通讯应用共用。'),
    });
}

function openCustomBooks({ runtime, catalog, source, save, onClose }) {
    const selected = new Set(source.names);
    const sheet = showSettingsSheet({
        runtime, title: t('自定义世界书'), doneText: t('确认'), onClose,
        bodyHtml: iosSearchRow({ label: t('搜索世界书'), placeholder: t('搜索世界书名称') }) + iosGroup({
            body: `<div class="phone-ios-row phone-worldbook-reading-summary">
                <span class="phone-ios-row-label" aria-live="polite" data-book-count></span>
                ${iosMiniBtn({ label: t('取消'), attrs: 'data-cancel-books' })}
            </div>`,
        }) + iosGroup({
            extraClass: 'is-scrollable', groupAttrs: 'data-book-list',
            body: iosEmptyRow(t('正在读取世界书…'), { role: 'status' }),
        }),
        onDone() {
            if (!selected.size) return false;
            save({ mode: 'custom', names: [...selected] });
        },
    });
    if (!sheet) return null;
    const q = selector => sheet.overlay.querySelector(selector);
    const list = q('[data-book-list]');
    const search = q('input[type="search"]');
    const done = q('.phone-ios-sheet-done');
    const count = q('[data-book-count]');
    let names = [];
    let available = new Set();
    const updateCount = () => {
        count.textContent = selected.size ? t`已选 ${selected.size} 本` : t('请至少选择一本世界书');
        done.disabled = !selected.size;
    };
    const renderList = () => {
        const query = search.value.trim().toLocaleLowerCase();
        const matches = names.filter(name => name.toLocaleLowerCase().includes(query));
        list.innerHTML = matches.map(name => iosSwitchRow({
            label: name, checked: selected.has(name),
            sub: available.has(name) ? '' : t('已不在书库中，可取消选择'),
            inputAttrs: `value="${escapeHtmlAttr(name)}"`,
        })).join('') || iosEmptyRow(query ? t('未找到匹配的世界书') : t('暂无可选世界书'));
        list.scrollTop = 0;
    };
    sheet.bind(q('[data-cancel-books]'), 'click', sheet.close);
    sheet.bind(list, 'change', ({ target }) => {
        if (target.checked) selected.add(target.value);
        else selected.delete(target.value);
        updateCount();
    });
    sheet.bind(search, 'input', renderList);
    search.disabled = done.disabled = true;
    count.textContent = t('正在读取书名…');
    const load = async () => {
        try {
            const books = await catalog.listBookNames();
            if (!sheet.overlay.isConnected) return;
            available = new Set(books);
            names = [...new Set([...selected, ...books])];
            search.disabled = false;
            updateCount();
            renderList();
        } catch {
            if (!sheet.overlay.isConnected) return;
            count.textContent = t('读取世界书列表失败');
            list.innerHTML = iosActionRow({ label: t('重试') });
            sheet.bind(list.querySelector('button'), 'click', () => {
                list.innerHTML = iosEmptyRow(t('正在读取书名…'));
                void load();
            });
        }
    };
    void load();
    return sheet.close;
}

export function createWorldbookSourcePicker({ runtime, catalog, onClose }) {
    let close = null;
    const closed = () => {
        close = null;
        // 从来源菜单进入多选时，两个弹层之间不刷新底页。
        queueMicrotask(() => { if (!close) onClose(); });
    };
    return {
        isOpen: () => Boolean(close),
        close: () => close?.(),
        open(source, save) {
            close = showSettingsOptionSheet({
                runtime, title: t('选择读取来源'), onClose: closed,
                groups: [{ options: modes().map(item => ({ ...item, selected: item.value === source.mode })) }],
                onSelect(mode) {
                    if (mode === 'custom') close = openCustomBooks({ runtime, catalog, source, save, onClose: closed });
                    else save({ mode });
                },
            });
        },
    };
}
