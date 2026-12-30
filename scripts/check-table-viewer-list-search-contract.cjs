const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();

const FILES = {
    controller: 'modules/table-viewer/list-page-controller.js',
    renderer: 'modules/table-viewer/list-page-renderer.js',
    template: 'modules/table-viewer/list-page-template.js',
    runtime: 'modules/table-viewer/generic-runtime.js',
};

function read(relativePath) {
    return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function has(content, snippet) {
    return content.includes(snippet);
}

function check(results, fileKey, description, ok) {
    results.push({ file: FILES[fileKey], description, ok });
}

async function main() {
    const contents = Object.fromEntries(
        Object.entries(FILES).map(([key, relativePath]) => [key, read(relativePath)])
    );

    const assert = require('node:assert/strict');
    const { createGenericListProjection } = await import('../modules/table-viewer/list-page-renderer.js');
    const { setReviewState, resetReviewState } = await import('../modules/table-update-review/store.js');
    const sheetKey = 'sheet_search';
    setReviewState({ tables: [{ sheetKey, updatedRowIds: ['a', 'c'], updatedRowIndexes: [1, 3] }] });
    const projection = createGenericListProjection({
        sheetKey, headers: ['row_id', '名称'],
        rows: Object.freeze([['a', '命中'], ['b', '命中'], ['c', '其他'], ['', '命中']]),
        state: { onlyShowReviewUpdates: true, listSearchQuery: '命中', listSortDescending: true },
    });
    const list = projection.read();
    assert.equal(list.reviewUpdatedRowCount, 3, '本楼更新总数不受搜索影响');
    assert.deepEqual(list.filteredRows.map(row => row.rowIndex), [3, 0], '只显示命中的更新行：有 ID 按 ID，无 ID 才按行号');
    assert.deepEqual(projection.getRowOrder(), [3, 0], '详情翻页沿用列表显示的倒序');
    resetReviewState();

    const state = { deleteManageMode: true, selectedDeleteRowIndexes: [0], deletingRowIndex: -1 };
    const rows = [['1', 'A B', '旧词'], ['2', 'C', '新词']];
    const headers = ['row_id', '名称', '描述'];
    const viewer = createGenericListProjection({ rows, headers, rawHeaders: headers, state });
    const first = viewer.read().filteredRows[0];
    rows[0][1] = 'A  B';
    const renamed = viewer.read().filteredRows[0];
    assert.equal(renamed.title, 'A  B', '标题保留原始空白，即使两个标题的搜索文本相同');
    assert.notEqual(renamed.rowVersion, first.rowVersion);
    assert.equal(viewer.read('A B').filteredRows[0].rowVersion, renamed.rowVersion, '只有搜索条件变化时复用未变行');
    state.selectedDeleteRowIndexes = [];
    assert.notEqual(viewer.read().filteredRows[0].rowVersion, renamed.rowVersion, '取消选择后必须更新该行');
    state.selectedDeleteRowIndexes = [0];
    rows[0][2] = '新词';
    assert.equal(viewer.read('旧词').visibleCount, 0, '原地编辑后不再命中旧内容');
    assert.equal(viewer.read('新词').visibleCount, 2);
    state.lockState = { rows: [0] };
    const locked = viewer.read('新词').filteredRows[0];
    assert.ok(locked.rowLocked && !locked.deleteSelected);
    assert.deepEqual(viewer.getVisibleDeleteRowIndexes('新词'), [1]);
    state.lockState.rows = [];
    assert.equal(viewer.read().filteredRows[0].deleteSelected, true);
    rows.reverse();
    assert.equal(viewer.read('A B').filteredRows[0].rowIndex, 1, '位置变化后使用新行号');

    const { getEventListeners } = require('node:events');
    const { bindGenericListPageController } = await import('../modules/table-viewer/list-page-controller.js');
    const { createRuntimeScope } = await import('../modules/runtime-manager.js');
    global.HTMLElement = class extends EventTarget { dataset = {}; };
    global.HTMLInputElement = class extends HTMLElement { id = 'phone-generic-list-search'; value = '查询'; };
    global.document = { activeElement: null };
    const container = new HTMLElement();
    const runtime = createRuntimeScope('list-search-check');
    let input;
    container.querySelector = () => input;
    const emit = (type, isComposing = false) => {
        // Node 的 EventTarget 没有 DOM 树；把输入框事件派送到它的容器。
        const event = Object.assign(new Event(type), { isComposing });
        Object.defineProperty(event, 'target', { value: input });
        container.dispatchEvent(event);
    };
    for (const [deleteManageMode, selected, expectedCalls, expectedSelection] of [
        [false, [1, 2], 0, [1, 2]], [true, [], 0, []], [true, [1, 2], 1, [2]],
    ]) {
        let calls = 0;
        const state = { deleteManageMode, selectedDeleteRowIndexes: selected,
            set(patch) { Object.assign(this, patch); } };
        input = new HTMLInputElement();
        bindGenericListPageController({ container, state, runtime, getVisibleDeleteRowIndexes: () => { calls++; return [2]; } });
        emit('input', true);
        assert.equal(state.listSearchQuery, undefined, '浏览器标记组合输入时不筛选');
        emit('compositionstart'); emit('input');
        assert.equal(state.listSearchQuery, undefined, '中文候选未确认时不筛选');
        emit('compositionend');
        assert.equal(state.listSearchQuery, '查询');
        assert.equal(document.activeElement, null, '未聚焦的输入不抢焦点');
        assert.equal(calls, expectedCalls, '仅删除模式有选中项时计算候选');
        assert.deepEqual(state.selectedDeleteRowIndexes, expectedSelection);
        assert.equal(getEventListeners(input, 'input').length, 0, '换框不留下独立的输入监听');
    }
    document.activeElement = input;
    input.selectionStart = input.selectionEnd = 1;
    input.setSelectionRange = () => assert.fail('光标未变时不重设选区');
    emit('input');
    for (const type of ['compositionstart', 'compositionend', 'input']) {
        assert.equal(getEventListeners(container, type).length, 1, '换框不重复绑定');
    }
    runtime.dispose();
    assert.equal(getEventListeners(container, 'input').length, 0, '离开查看器后解绑');

    const results = [];
    check(results, 'controller', 'clear-search 继续显式恢复到输入起点', has(contents.controller, "restoreSearchSelection(container, 0, 0);"));
    check(results, 'controller', '删除链路已移除 updateDeleteManageRowUi() 旁路函数', !has(contents.controller, 'function updateDeleteManageRowUi(container) {'));
    check(results, 'controller', '删除链路不再直接调用 updateDeleteManageRowUi()', !has(contents.controller, 'updateDeleteManageRowUi(container);'));
    check(results, 'controller', '删除成功与否通过结构化 deleteOutcome.deleted 区分后续刷新', has(contents.controller, 'let deleteOutcome = normalizeDeleteOutcome(false);'));
    check(results, 'controller', '删除失败时不再无条件 refreshListAfterDataMutation()', /if \(deleteOutcome\.deleted\) \{\s*refreshListAfterDataMutation\(container\);\s*\}/m.test(contents.controller));

    check(results, 'renderer', 'renderer 继续支持 preserveToolbarSearch 路径', has(contents.renderer, 'if (preserveToolbarSearch) {'));
    check(results, 'renderer', 'renderer 对搜索框 value 改为差异写入', has(contents.renderer, 'if (existingSearchInput.value !== nextSearchValue) {'));
    check(results, 'renderer', 'renderer 对搜索框 disabled 改为差异写入', has(contents.renderer, 'if (existingSearchInput.disabled !== nextSearchDisabled) {'));
    check(results, 'renderer', 'renderer 继续保留 toolbarSearchState 作为搜索节点 patch 数据源', has(contents.renderer, 'toolbarSearchState: {'));
    check(results, 'renderer', 'renderer 将 deletingRowIndex 纳入 content patch 条件', has(contents.renderer, "|| changedKeySet.has('deletingRowIndex')"));
    check(results, 'renderer', 'renderer 行级 patch 不再使用易失效 cursor insertBefore', !has(contents.renderer, 'insertBefore(rowNode, cursor)'));
    check(results, 'renderer', 'renderer 行级 patch 使用实时 children 锚点重排', has(contents.renderer, 'const referenceNode = list.children[targetIndex] || null;'));
    check(results, 'renderer', 'renderer 行级 patch 使用实时锚点 insertBefore', has(contents.renderer, 'list.insertBefore(node, referenceNode);'));
    check(results, 'renderer', 'renderer 行级 patch 失败时回退到全量内容刷新', has(contents.renderer, 'contentRegion.innerHTML = regionHtml.getContentHtml();'));
    check(results, 'renderer', 'renderer 行级 patch 失败日志接入 Logger', has(contents.renderer, "Logger.withScope({ scope: 'table-viewer/list-page-renderer'"));
    check(results, 'renderer', 'renderer 仅在 fallback 时生成整页 HTML', has(contents.renderer, 'getFullPageHtml()')
        && has(contents.renderer, 'container.innerHTML = nextRegionHtml.getFullPageHtml();')
        && !has(contents.renderer, 'rawData: getTableData()'));
    check(results, 'renderer', 'renderer 使用审核 store 单次轻量读取当前表更新集合', has(contents.renderer, 'getUpdatedRowsForSheet(sheetKey, { includeChanges: false })') && !has(contents.renderer, 'hasReviewUpdatesForRow(sheetKey'));
    check(results, 'renderer', 'renderer 将只看本楼更新纳入 toolbar actions/info/content/nav patch', has(contents.renderer, "changedKeySet.has('onlyShowReviewUpdates')") && has(contents.renderer, 'updateToolbarActions') && has(contents.renderer, 'updateToolbarInfo') && has(contents.renderer, 'updateContent'));

    check(results, 'template', '模板继续提供搜索 region', has(contents.template, 'data-generic-toolbar-region="search"'));
    check(results, 'template', '模板继续提供稳定搜索输入 id', has(contents.template, 'id="phone-generic-list-search"'));
    check(results, 'template', '模板继续暴露 toolbar region 容器', has(contents.template, 'data-generic-list-region="toolbar"'));
    check(results, 'template', '模板行节点继续暴露 data-row-key', has(contents.template, 'data-row-key='));
    check(results, 'template', '模板行节点继续暴露 data-row-version', has(contents.template, 'data-row-version='));
    check(results, 'template', '模板提供只看本楼更新按钮与 aria-pressed', has(contents.template, 'data-action="toggle-review-updates-only"') && has(contents.template, 'aria-pressed="${onlyShowReviewUpdates ? \'true\' : \'false\'}"'));
    check(results, 'template', '模板允许已开启的本楼更新过滤被关闭', has(contents.template, "${!onlyShowReviewUpdates && reviewCount <= 0 ? 'disabled' : ''}"));
    check(results, 'template', '模板 review-only 空态提供显示全部动作', has(contents.template, "emptyAction = 'toggle-review-updates-only';") && has(contents.template, "emptyActionType = 'show-all';"));
    const { buildGenericListPageHtml } = await import('../modules/table-viewer/list-page-template.js');
    const reviewPage = buildGenericListPageHtml({ genericStylePayload: {}, totalRowCount: 2, onlyShowReviewUpdates: true, reviewUpdatedRowCount: 0 });
    check(results, 'template', '模板把 review 过滤状态传入 toolbar 和 content', has(reviewPage, '本楼更新 0') && has(reviewPage, 'data-empty-action="show-all"'));

    check(results, 'runtime', 'runtime 继续维护 LIST_STATE_REFRESH_KEYS', has(contents.runtime, 'const LIST_STATE_REFRESH_KEYS = new Set(['));
    check(results, 'runtime', 'runtime 继续对 listSearchQuery 触发局部刷新', has(contents.runtime, "'listSearchQuery'"));
    check(results, 'runtime', 'runtime 继续对 listSortDescending 触发局部刷新', has(contents.runtime, "'listSortDescending'"));
    check(results, 'runtime', 'runtime 已将 deletingRowIndex 纳入局部刷新键', has(contents.runtime, "'deletingRowIndex'"));
    check(results, 'runtime', 'runtime 已将 onlyShowReviewUpdates 纳入局部刷新键', has(contents.runtime, "'onlyShowReviewUpdates'"));
    check(results, 'runtime', 'runtime 继续在 list 模式下派发订阅刷新', has(contents.runtime, "if (state.mode !== 'list') return;"));
    check(results, 'runtime', 'runtime 继续通过 activeListRefreshHandler 驱动局部刷新', has(contents.runtime, 'activeListRefreshHandler(Array.isArray(changedKeys) ? changedKeys : []);'));
    check(results, 'runtime', 'runtime 将连续搜索输入合并到下一帧', has(contents.runtime, "safeChangedKeys.includes('listSearchQuery')")
        && has(contents.runtime, 'viewerRuntime.requestAnimationFrame(() => {'));

    const failed = results.filter((item) => !item.ok);
    if (failed.length > 0) {
        console.error('[table-viewer-list-search-contract-check] 检查失败：');
        for (const item of failed) {
            console.error(`- ${item.file}: ${item.description}`);
        }
        process.exitCode = 1;
        return;
    }

    console.log('[table-viewer-list-search-contract-check] 检查通过');
    for (const item of results) {
        console.log(`- OK | ${item.file} | ${item.description}`);
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
