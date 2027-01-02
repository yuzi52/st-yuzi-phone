import { t } from '../i18n/index.js';
import { savePhoneSetting } from '../settings.js';
import { isTableSortDescending, setTableSortDescending } from '../settings/table-sort.js';
import { getSheetKeys, getTableData } from '../phone-core/data-api.js';
import { subscribeTableUpdate } from '../phone-core/callbacks.js';
import { createRuntimeScope } from '../runtime-manager.js';
import { applyAppearanceFontLibrary } from '../settings-app/services/appearance-settings/font-library-service.js';
import { applyPhoneThemeMode } from '../settings-app/services/appearance-settings/theme-settings.js';
import { getReviewState, subscribeReviewState } from '../table-update-review/store.js';
import { buildTableUpdateReviewContentHtml } from '../table-update-review/templates.js';
import { buildNavigation, buildTableContent, controls, formatDeleteRowButtonMeta, iconButton } from './view.js';
import { createBottomOptions } from './options.js';
import { openBottomSettings } from './settings-dialog.js';
import { bindBottomScrollChain } from './scroll-chain.js';
import { createBottomLayout } from './layout.js';
import { createBottomContentRenderer } from './content-renderer.js';
import { createBottomEditSession } from './edit-session.js';
import { createBottomDeleteSession } from './delete-session.js';
import { showConfirmDialog } from '../settings-app/ui/confirm-dialog.js';
import { resizeDetailTextarea } from '../table-viewer/detail-edit-field.js';
import { showInlineToast } from '../table-viewer/shared-ui.js';
import { escapeHtml as html } from '../utils/dom-escape.js';

export function createBottomVisualization(initialSettings) {
    const scope = createRuntimeScope('bottom-visualization');
    const root = document.createElement('div');
    root.className = 'yuzi-bottom-root';
    root.innerHTML = `<div class="yuzi-bottom-edge-background" aria-hidden="true" hidden></div>
        <section class="yuzi-bottom-panel" hidden><header class="yuzi-bottom-heading"></header><div class="yuzi-bottom-content"></div></section>
        <div class="yuzi-bottom-dock"><nav class="yuzi-bottom-nav"></nav>
            ${iconButton('toggle-rail', t('收起表格列表'), 'm15 6-6 6 6 6')}
            <button type="button" class="yuzi-bottom-bar" data-action="expand" hidden>玉子 <span aria-hidden="true">⌃</span></button></div>
        <button type="button" class="yuzi-bottom-launch" data-action="launch" aria-label="${t('展开')}" hidden>Y</button>`;
    const edgeBackground = root.querySelector('.yuzi-bottom-edge-background');
    const panel = root.querySelector('.yuzi-bottom-panel');
    const heading = panel.querySelector('.yuzi-bottom-heading');
    const dock = root.querySelector('.yuzi-bottom-dock');
    const nav = root.querySelector('.yuzi-bottom-nav');
    const railToggle = dock.querySelector('[data-action="toggle-rail"]');
    railToggle.hidden = true;
    railToggle.setAttribute('aria-controls', 'yuzi-bottom-tabs');
    const content = root.querySelector('.yuzi-bottom-content');
    const bar = root.querySelector('.yuzi-bottom-bar');
    const launch = root.querySelector('.yuzi-bottom-launch');
    let active = '', requestedSheet = '', lastEdge = 'review', collapsed = false;
    let raw = null, config;
    let sheetKeys = [];
    let unsubscribeTable = null;
    let refreshFrame = null;
    let tableDataDirty = false;
    let renderedSheet = '', renderedMode = 'view';
    let lastNavHtml = '', lastNavBusy = false;
    let lastHeadingHtml = '', lastContentHtml = null;
    const scrolls = new Map();
    const editor = createBottomEditSession(() => !scope.isDisposed());
    scope.registerCleanup(editor.cancel);
    const deletion = createBottomDeleteSession(() => !scope.isDisposed());
    let deleteDialog = null;
    const cancelDelete = () => { deleteDialog?.dispose(); deleteDialog = null; deletion.cancel(); };
    scope.registerCleanup(cancelDelete);
    document.body.append(root);
    scope.registerCleanup(() => root.remove());
    const options = createBottomOptions(scope, root);
    bindBottomScrollChain(scope, [panel, dock]);
    function setRailCollapsed(value) {
        dock.classList.toggle('is-rail-collapsed', value);
        const label = value ? t('展开表格列表') : t('收起表格列表');
        railToggle.title = label;
        railToggle.setAttribute('aria-label', label);
        railToggle.setAttribute('aria-expanded', String(!value));
    }
    const closePanel = () => { active = requestedSheet = ''; editor.cancel(); cancelDelete(); };
    const resizeEditFields = () => content.querySelectorAll('textarea[data-input-col]').forEach(resizeDetailTextarea);
    const layout = createBottomLayout(scope, root, () => { closePanel(); render(); }, resizeEditFields);
    const beautify = createBottomContentRenderer(content, {
        onBeforeChange: () => {
            lastContentHtml = null;
            scrolls.set(`${renderedSheet}:${renderedMode}`, captureScroll());
        },
        onChange: () => render(true, { capturePreviousScroll: false }),
    });
    scope.registerCleanup(() => beautify.dispose());
    function captureScroll() {
        if (content.dataset.beautified === 'true') {
            return { top: content.scrollTop, left: content.scrollLeft, cards: new Map() };
        }
        return { top: content.scrollTop, left: content.scrollLeft, cards: new Map([...content.querySelectorAll('[data-row]')].filter(node => !node.closest('[data-staging]')).map(node => [node.dataset.row, node.scrollTop])) };
    }
    function render(preserveScroll = false, { capturePreviousScroll = true, layoutIfChanged = false } = {}) {
        if (!config) return;
        const mode = editor.active ? 'edit' : deletion.active ? 'delete' : 'view';
        const busy = editor.saving || deletion.deleting;
        if (capturePreviousScroll && renderedSheet) scrolls.set(`${renderedSheet}:${renderedMode}`, captureScroll());
        const descending = isTableSortDescending(requestedSheet, config);
        const edge = config.position === 'edge';
        const table = requestedSheet && requestedSheet !== 'review' ? buildTableContent(raw, requestedSheet, descending, editor, deletion) : null;
        if (requestedSheet && requestedSheet !== 'review' && !table) closePanel();
        const beautified = beautify.update(editor.active || deletion.active ? '' : requestedSheet, raw);
        if (beautify.pending) return;
        active = requestedSheet;
        const scroll = preserveScroll || active !== renderedSheet || mode !== renderedMode
            ? scrolls.get(`${active}:${mode}`) : null;
        if (lastEdge !== 'review' && !raw?.[lastEdge]) lastEdge = 'review';
        const nextNavHidden = edge ? !active : collapsed;
        const nextRailToggleHidden = !edge || !active;
        const nextBarHidden = edge || !collapsed;
        const nextLaunchHidden = !edge || !!active;
        const nextPanelHidden = !active;
        const visibilityChanged = nav.hidden !== nextNavHidden
            || railToggle.hidden !== nextRailToggleHidden
            || bar.hidden !== nextBarHidden
            || launch.hidden !== nextLaunchHidden
            || panel.hidden !== nextPanelHidden;
        nav.hidden = nextNavHidden;
        railToggle.hidden = nextRailToggleHidden;
        bar.hidden = nextBarHidden;
        launch.hidden = nextLaunchHidden;
        const navHtml = `<div id="yuzi-bottom-tabs" class="yuzi-bottom-tabs">${buildNavigation(raw, active, sheetKeys)}</div><div class="yuzi-bottom-controls">${controls()}</div>`;
        const navChanged = navHtml !== lastNavHtml;
        if (navChanged) {
            const railTop = edge || preserveScroll ? nav.querySelector('.yuzi-bottom-tabs')?.scrollTop || 0 : 0;
            nav.innerHTML = navHtml;
            lastNavHtml = navHtml;
            nav.querySelector('.yuzi-bottom-tabs').scrollTop = railTop;
        }
        if (navChanged || busy !== lastNavBusy) {
            nav.querySelectorAll('[data-sheet]').forEach(button => { button.disabled = busy; });
            lastNavBusy = busy;
        }
        panel.hidden = nextPanelHidden;
        content.dataset.review = String(active === 'review');
        content.dataset.editing = String(editor.active);
        panel.setAttribute('aria-busy', String(busy));
        let headingChanged = false, contentChanged = false;
        if (active) {
            const resize = iconButton('resize', t('长按调整高度'), 'M8 9h8M8 15h8');
            const editButtons = editor.active
                ? `<div class="yuzi-bottom-edit-actions">${iconButton('save', editor.saving ? t('保存中...') : t('保存所有修改'), 'm5 12 4 4L19 6', editor.saving)}${iconButton('cancel-edit', t('退出编辑'), 'm6 6 12 12M6 18 18 6')}</div>`
                : deletion.active ? iconButton('cancel-delete', t('完成'), 'm5 12 4 4L19 6', busy)
                    : table ? iconButton('edit', t('进入编辑'), 'm16 3 5 5-12 12-6 1 1-6L16 3M14 5l5 5') + iconButton('delete', t('进入删除模式'), 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7') : '';
            const deleteActions = deletion.active ? `<div class="yuzi-bottom-delete-actions"><button type="button" class="phone-ios-mini-btn" data-action="select-all-delete"${busy ? ' disabled' : ''}>${t('全选')}</button><button type="button" class="phone-ios-mini-btn" data-action="clear-delete"${busy ? ' disabled' : ''}>${t('取消选择')}</button><button type="button" class="phone-ios-mini-btn is-danger" data-action="delete-selected"${busy || !deletion.count ? ' disabled' : ''}>${busy ? t('删除中...') : t`删 ${deletion.count}`}</button></div>` : '';
            const headingHtml = `<div><strong>${html(table?.title || t('审核'))}</strong>${table ? `<small>${t`共 ${table.count} 项`}${editor.active ? ` · ${t('编辑中')}` : ''}</small>` : ''}</div><div class="yuzi-bottom-controls">${table && !beautified ? iconButton('sort', descending ? t('倒序') : t('正序'), 'M7 20V4m-4 4 4-4 4 4M17 4v16m-4-4 4 4 4-4', busy) : ''}${editButtons}${resize}${iconButton('close', t('关闭'), 'm6 6 12 12M6 18 18 6', busy)}</div>${deleteActions}`;
            headingChanged = headingHtml !== lastHeadingHtml;
            if (headingChanged) {
                heading.innerHTML = headingHtml;
                lastHeadingHtml = headingHtml;
            }
        }
        if (!beautified) {
            const bodyHtml = active === 'review'
                ? `<div class="yuzi-bottom-review tur-page tur-content">${buildTableUpdateReviewContentHtml(getReviewState(), { readOnly: true })}</div>`
                : active ? table?.html ?? '' : '';
            contentChanged = bodyHtml !== lastContentHtml;
            if (contentChanged) {
                content.innerHTML = bodyHtml;
                lastContentHtml = bodyHtml;
            }
        }
        const layoutChanged = !layoutIfChanged || visibilityChanged || navChanged || headingChanged;
        if (layoutChanged) layout.update(config);
        if (editor.active && (contentChanged || layoutChanged)) resizeEditFields();
        if (active && (contentChanged || beautified || layoutChanged)) {
            content.scrollTop = scroll?.top || 0; content.scrollLeft = scroll?.left || 0;
            if (scroll && !beautified && scroll.cards.size > 0) {
                content.querySelectorAll('[data-row]').forEach(node => { node.scrollTop = scroll.cards.get(node.dataset.row) || 0; });
            }
        }
        renderedSheet = active; renderedMode = mode;
    }
    function refreshContent(renderOptions = {}) {
        render(true, renderOptions);
        options.update(raw, config.optionsEnabled, sheetKeys);
    }
    function readTableData() {
        raw = getTableData();
        sheetKeys = getSheetKeys(raw);
    }
    function refreshTableData(renderOptions = {}) {
        tableDataDirty = false;
        readTableData();
        const interrupted = editor.sync(raw);
        const deleteInterrupted = deletion.sync(raw);
        if (deleteInterrupted) { deleteDialog?.dispose(); deleteDialog = null; }
        refreshContent(renderOptions);
        if (interrupted && active) showInlineToast(panel, t('表格已更新，已退出编辑'), true);
        if (deleteInterrupted && active) showInlineToast(panel, t('表格已更新，请重新选择要删除的条目'), true);
    }
    function queueRefresh(readTables) {
        tableDataDirty ||= readTables;
        if (refreshFrame !== null) return;
        refreshFrame = scope.requestAnimationFrame(() => {
            refreshFrame = null;
            if (tableDataDirty) refreshTableData({ layoutIfChanged: true });
            else if (active === 'review') render(true, { layoutIfChanged: true });
        });
    }
    async function settleMutation(pending) {
        render(true);
        const result = await pending;
        if (scope.isDisposed()) return null;
        readTableData();
        render(true);
        return result;
    }
    function applySettings(settings, key) {
        const edge = settings.bottomVisualization.position === 'edge';
        setRailCollapsed(edge && settings.bottomVisualizationRailCollapsed);
        if (key === 'bottomVisualizationRailCollapsed') {
            if (edge && active) {
                layout.update(config);
                if (editor.active) resizeEditFields();
            }
            return;
        }
        const positionChanged = config && config.position !== settings.bottomVisualization.position;
        if (positionChanged) { closePanel(); collapsed = false; }
        config = settings.bottomVisualization;
        if (!key || key === 'phoneThemeMode') applyPhoneThemeMode(settings.phoneThemeMode);
        if (!key || key === 'appearanceFontLibrary') applyAppearanceFontLibrary(null, settings.appearanceFontLibrary);
        for (const surface of [root, dock]) {
            surface.style.fontSize = `${13 * settings.phoneReadableTextScalePercent / 100}px`;
            surface.style.setProperty('--yuzi-phone-readable-text-scale', settings.phoneReadableTextScalePercent / 100);
            surface.style.setProperty('--yuzi-phone-bottom-opacity', config.opacity / 100);
            surface.lang = settings.phoneLanguage;
        }
        launch.setAttribute('aria-label', t('展开'));
        root.style.setProperty('--yuzi-phone-bottom-card-width', `${config.cardWidth}px`);
        const background = value => typeof value === 'string' && /^data:image\//i.test(value) ? 'url(' + JSON.stringify(value) + ')' : '';
        if (!key || positionChanged || key === 'bottomVisualizationPanelImage') {
            const image = background(settings.bottomVisualizationPanelImage);
            root.dataset.edgeBackground = edge && image ? 'true' : 'false';
            edgeBackground.style.backgroundImage = edge ? image : '';
            panel.style.backgroundImage = edge ? '' : image;
        }
        if (!key || positionChanged || key === 'bottomVisualizationNavImage') {
            const image = background(settings.bottomVisualizationNavImage);
            nav.style.backgroundImage = edge ? '' : image;
            bar.style.backgroundImage = image;
        }
        // 初次加载、整体恢复或数据库不能推送更新时，仍从数据库取当前表。
        if (key && unsubscribeTable && raw && !tableDataDirty) refreshContent();
        else refreshTableData();
        // 美化加载中，render 会保留旧面板；只在这时单独更新它的位置。
        if (beautify.pending) layout.update(config);
    }
    function syncDeleteButtonState(button, rowLocks = null) {
        if (!button) return;
        const rowIndex = Number(button.dataset.rowIndex);
        if (!Number.isInteger(rowIndex)) return;
        const locked = rowLocks ? rowLocks.has(rowIndex) : deletion.locked(rowIndex);
        const selected = !locked && deletion.has(rowIndex);
        const label = button.dataset.rowLabel || `#${rowIndex + 1}`;
        const meta = formatDeleteRowButtonMeta(label, { selected, locked });
        button.disabled = deletion.deleting || locked;
        if (button.getAttribute('aria-pressed') !== meta.ariaPressed) button.setAttribute('aria-pressed', meta.ariaPressed);
        if (button.getAttribute('aria-label') !== meta.ariaLabel) button.setAttribute('aria-label', meta.ariaLabel);
        if (button.textContent !== meta.text) button.textContent = meta.text;
    }
    function patchDeleteSelectionUi(targetButton = null) {
        if (!deletion.active || renderedMode !== 'delete' || renderedSheet !== active) {
            render(true);
            return;
        }
        const deleteSelectedBtn = heading.querySelector('[data-action="delete-selected"]');
        if (!deleteSelectedBtn) {
            render(true);
            return;
        }
        if (targetButton) {
            syncDeleteButtonState(targetButton);
        } else {
            const rowLocks = deletion.lockedRows();
            content.querySelectorAll('button[data-action="toggle-delete-row"]').forEach((button) => {
                syncDeleteButtonState(button, rowLocks);
            });
        }
        const busy = editor.saving || deletion.deleting;
        deleteSelectedBtn.disabled = busy || !deletion.count;
        deleteSelectedBtn.textContent = busy ? t('删除中...') : t`删 ${deletion.count}`;
        lastHeadingHtml = '';
        lastContentHtml = null;
    }
    const handleClick = async event => {
        const button = event.target.closest('button');
        if (!button || !event.currentTarget.contains(button)) return;
        if (button === railToggle) {
            if (!railToggle.hidden) savePhoneSetting('bottomVisualizationRailCollapsed', !dock.classList.contains('is-rail-collapsed'));
            return;
        }
        if (deletion.deleting || button.disabled) return;
        if (deletion.active && button.dataset.action === 'toggle-delete-row' && content.contains(button)) {
            deletion.toggle(Number(button.dataset.rowIndex)); patchDeleteSelectionUi(button); return;
        }
        if (content.contains(button)) return;
        if (button.dataset.action === 'resize') return;
        if (button.dataset.action === 'settings') { openBottomSettings(scope); return; }
        if (button.dataset.sheet) {
            if (editor.saving) return;
            cancelDelete();
            requestedSheet = requestedSheet === button.dataset.sheet ? '' : button.dataset.sheet;
            if (!requestedSheet) editor.cancel();
            if (requestedSheet && config.position === 'edge') lastEdge = requestedSheet;
        }
        if (['edit', 'delete', 'sort'].includes(button.dataset.action)) requestedSheet = active;
        if (button.dataset.action === 'edit') { readTableData(); editor.begin(raw); }
        if (button.dataset.action === 'delete') { readTableData(); deletion.begin(raw, active); }
        if (button.dataset.action === 'cancel-delete') cancelDelete();
        if (button.dataset.action === 'select-all-delete') { deletion.selectAll(); patchDeleteSelectionUi(); return; }
        if (button.dataset.action === 'clear-delete') { deletion.clear(); patchDeleteSelectionUi(); return; }
        if (button.dataset.action === 'delete-selected') {
            if (deleteDialog || !deletion.count) return;
            deleteDialog = createRuntimeScope('bottom-delete-confirm');
            const confirmation = deleteDialog;
            showConfirmDialog(panel, t('批量删除条目'), t`确认删除当前选中的 ${deletion.count} 条记录吗？此操作无法撤销。`, async () => {
                confirmation.dispose(); deleteDialog = null;
                const result = await settleMutation(deletion.remove());
                if (!result) return;
                if (result.status === 'updated') showInlineToast(panel, t('表格已更新，请重新选择要删除的条目'), true);
                if (result.status === 'finished') showInlineToast(panel, result.message || t('删除失败'), !result.ok || result.refreshed === false);
            }, t('删除'), t('取消'), confirmation, { onCancel: () => { confirmation.dispose(); deleteDialog = null; } });
            return;
        }
        if (button.dataset.action === 'cancel-edit') { editor.cancel(); readTableData(); }
        if (button.dataset.action === 'save') {
            const result = await settleMutation(editor.save());
            if (!result) return;
            if (result.status === 'failed') showInlineToast(panel, t`保存失败：${result.message}（已保存 ${result.saved} 行，其余修改保留）`, true);
            if (result.status === 'updated') showInlineToast(panel, t('表格已更新，已退出编辑'), true);
            if (result.status === 'saved' && result.saved) showInlineToast(panel, t('保存成功'));
            return;
        }
        if (button.dataset.action === 'sort') {
            setTableSortDescending(active, !isTableSortDescending(active, config));
            return;
        }
        if (button.dataset.action === 'close') closePanel();
        if (button.dataset.action === 'collapse') { closePanel(); collapsed = true; }
        if (button.dataset.action === 'expand') collapsed = false;
        if (button.dataset.action === 'launch') requestedSheet = lastEdge;
        render();
    };
    for (const surface of [panel, dock, launch]) scope.addEventListener(surface, 'click', handleClick);
    const handleFieldEdit = event => {
        const input = event.target;
        const selector = event.type === 'change' ? 'select[data-input-col]' : 'textarea[data-input-col]';
        if (!input?.matches?.(selector)) return;
        const card = input.closest('.yuzi-bottom-edit-card');
        if (!card || !content.contains(card)) return;
        editor.change(card.dataset.sheet, Number(card.dataset.rowIndex), Number(input.dataset.inputCol), input.value);
        resizeDetailTextarea(input);
    };
    scope.addEventListener(content, 'input', handleFieldEdit);
    scope.addEventListener(content, 'change', handleFieldEdit);
    function connect(attempt = 0) {
        if (scope.isDisposed()) return;
        unsubscribeTable = subscribeTableUpdate(() => queueRefresh(true));
        if (unsubscribeTable) { scope.registerCleanup(unsubscribeTable); if (attempt) refreshTableData({ layoutIfChanged: true }); }
        else if (attempt < 20) scope.setTimeout(() => connect(attempt + 1), 500);
    }
    applySettings(initialSettings);
    connect();
    scope.registerCleanup(subscribeReviewState(() => {
        if (active === 'review') queueRefresh(false);
    }, { notifyOnly: true }));
    return { applySettings, dispose: () => scope.dispose() };
}

