const { assert, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');

const FILES = {
    controller: 'modules/table-viewer/list-page-controller.js',
    renderer: 'modules/table-viewer/list-page-renderer.js',
    template: 'modules/table-viewer/list-page-template.js',
    runtime: 'modules/table-viewer/generic-runtime.js',
};

async function testListProjectionReviewFilterAndCache() {
    const { createGenericListProjection } = await importModule(FILES.renderer);
    const { setReviewState, resetReviewState } = await importModule('modules/table-update-review/store.js');

    const sheetKey = 'sheet_search';
    try {
        setReviewState({ tables: [{ sheetKey, updatedRowIds: ['a', 'c'], updatedRowIndexes: [1, 3] }] });
        const projection = createGenericListProjection({
            sheetKey,
            headers: ['row_id', '名称'],
            rows: Object.freeze([['a', '命中'], ['b', '命中'], ['c', '其他'], ['', '命中']]),
            state: { onlyShowReviewUpdates: true, listSearchQuery: '命中', listSortDescending: true },
        });
        const list = projection.read();
        assert.equal(list.reviewUpdatedRowCount, 3);
        assert.deepEqual(list.filteredRows.map((r) => r.rowIndex), [3, 0]);
        assert.deepEqual(projection.getRowOrder(), [3, 0]);
    } finally {
        resetReviewState();
    }

    const state = { deleteManageMode: true, selectedDeleteRowIndexes: [0], deletingRowIndex: -1 };
    const rows = [['1', 'A B', '旧词'], ['2', 'C', '新词']];
    const headers = ['row_id', '名称', '描述'];
    const viewer = createGenericListProjection({ rows, headers, rawHeaders: headers, state });
    const first = viewer.read().filteredRows[0];
    rows[0][1] = 'A  B';
    const renamed = viewer.read().filteredRows[0];
    assert.equal(renamed.title, 'A  B');
    assert.notEqual(renamed.rowVersion, first.rowVersion);
    assert.equal(viewer.read('A B').filteredRows[0].rowVersion, renamed.rowVersion);
    state.selectedDeleteRowIndexes = [];
    assert.notEqual(viewer.read().filteredRows[0].rowVersion, renamed.rowVersion);
    state.selectedDeleteRowIndexes = [0];
    rows[0][2] = '新词';
    assert.equal(viewer.read('旧词').visibleCount, 0);
    assert.equal(viewer.read('新词').visibleCount, 2);
    state.lockState = { rows: [0] };
    const locked = viewer.read('新词').filteredRows[0];
    assert.ok(locked.rowLocked && !locked.deleteSelected);
    assert.deepEqual(viewer.getVisibleDeleteRowIndexes('新词'), [1]);
    state.lockState.rows = [];
    assert.equal(viewer.read().filteredRows[0].deleteSelected, true);
    rows.reverse();
    assert.equal(viewer.read('A B').filteredRows[0].rowIndex, 1);
}

async function testSearchImeCompositionFocusAndCleanup() {
    const env = installFakeDom();
    try {
        const { bindGenericListPageController } = await importModule(FILES.controller);
        const { createRuntimeScope } = await importModule('modules/runtime-manager.js');

        const container = env.document.createElement('div');
        env.document.body.appendChild(container);
        const runtime = createRuntimeScope('list-search-check');
        let input;

        const emit = (type, isComposing = false) => {
            input.dispatchEvent(new env.FakeEvent(type, { bubbles: true, isComposing }));
        };

        for (const [deleteManageMode, selected, expectedCalls, expectedSelection] of [
            [false, [1, 2], 0, [1, 2]],
            [true, [], 0, []],
            [true, [1, 2], 1, [2]],
        ]) {
            let calls = 0;
            const state = { deleteManageMode, selectedDeleteRowIndexes: selected, set(patch) { Object.assign(this, patch); } };
            container.replaceChildren();
            input = env.document.createElement('input');
            input.id = 'phone-generic-list-search';
            input.value = '查询';
            container.appendChild(input);

            bindGenericListPageController({ container, state, runtime, getVisibleDeleteRowIndexes: () => { calls += 1; return [2]; } });
            emit('input', true);
            assert.equal(state.listSearchQuery, undefined);
            emit('compositionstart');
            emit('input');
            assert.equal(state.listSearchQuery, undefined);
            emit('compositionend');
            assert.equal(state.listSearchQuery, '查询');
            assert.equal(env.document.activeElement, null);
            assert.equal(calls, expectedCalls);
            assert.deepEqual(state.selectedDeleteRowIndexes, expectedSelection);
            assert.equal(input.listenerCount('input'), 0);
        }

        env.document.activeElement = input;
        input.selectionStart = input.selectionEnd = 1;
        input.setSelectionRange = () => assert.fail('光标未变时不重设选区');
        emit('input');
        for (const type of ['compositionstart', 'compositionend', 'input']) {
            assert.equal(container.listenerCount(type), 1);
        }
        runtime.dispose();
        assert.equal(container.listenerCount('input'), 0);
    } finally {
        env.restore();
    }
}

async function testExternalRowCountTransitionsAndDetailLockLabels() {
    const env = installFakeDom();
    try {
        const { createGenericTableViewerRuntime } = await importModule(FILES.runtime);
        const { renderGenericListPage } = await importModule(FILES.renderer);
        const { renderGenericDetailPage } = await importModule('modules/table-viewer/detail-page-renderer.js');
        const locks = await importModule('modules/phone-core/data-api/lock-repository.js');
        const { DEFAULT_GENERIC_TEMPLATE_ID } = await importModule('modules/phone-beautify-templates/constants.js');
        const { createRuntimeScope } = await importModule('modules/runtime-manager.js');

        // Bug #20: 0 -> 2 -> 1 -> 2 -> 0 external updates preserve FAB, sort disabled state, and single read/lock budget
        let currentRows = [];
        let lockReads = 0;
        env.window.AutoCardUpdaterAPI = {
            exportTableAsJson: () => ({
                sheet_ext_update: { name: '空表转有数据', content: [['row_id', '标题'], ...currentRows.map((r) => [...r])] },
            }),
            getTableLockState: () => { lockReads += 1; return { rows: [], cols: [], cells: [] }; },
        };

        const host = env.document.createElement('div');
        env.document.body.appendChild(host);
        const makeRegion = (cls, attr, val) => {
            const el = env.document.createElement('div');
            if (cls) el.className = cls;
            if (attr) el.setAttribute(attr, val);
            return el;
        };
        const rootEl = makeRegion('phone-generic-root');
        const navRegion = makeRegion('', 'data-generic-list-region', 'nav');
        const toolbarRegion = makeRegion('', 'data-generic-list-region', 'toolbar');
        const toolbarActionsRegion = makeRegion('', 'data-generic-toolbar-region', 'actions');
        const toolbarInfoRegion = makeRegion('', 'data-generic-toolbar-region', 'info');
        const contentRegion = makeRegion('', 'data-generic-list-region', 'content');
        const bottomBarRegion = makeRegion('', 'data-generic-list-region', 'bottom-bar');

        // Mirror search input DOM node when toolbarRegion.innerHTML updates (so preserveToolbarSearch activates on 2 -> 1)
        const attachRegionChildren = () => {
            rootEl.append(navRegion, toolbarRegion, contentRegion, bottomBarRegion);
            host.appendChild(rootEl);
        };
        const origToolbarHtmlDesc = Object.getOwnPropertyDescriptor(env.FakeElement.prototype, 'innerHTML');
        Object.defineProperty(toolbarRegion, 'innerHTML', {
            get() { return origToolbarHtmlDesc.get.call(this); },
            set(val) {
                origToolbarHtmlDesc.set.call(this, val);
                if (this._innerHTML.includes('id="phone-generic-list-search"')) {
                    const searchInput = env.document.createElement('input');
                    searchInput.id = 'phone-generic-list-search';
                    searchInput.disabled = /id="phone-generic-list-search"[^>]*\bdisabled\b/.test(this._innerHTML);
                    this.append(searchInput, toolbarActionsRegion, toolbarInfoRegion);
                }
            },
        });
        const origHostHtmlDesc = Object.getOwnPropertyDescriptor(env.FakeElement.prototype, 'innerHTML');
        Object.defineProperty(host, 'innerHTML', {
            get() { return origHostHtmlDesc.get.call(this); },
            set(val) { origHostHtmlDesc.set.call(this, val); attachRegionChildren(); },
        });
        attachRegionChildren();

        const scope = createRuntimeScope('ext-update-check');
        const viewerRuntime = Object.assign(scope, { bindExternalTableUpdate() {}, setSuppressExternalTableUpdate() {} });
        let readCalls = 0;
        const tableRuntime = createGenericTableViewerRuntime(host, {
            sheetKey: 'sheet_ext_update',
            tableName: '空表转有数据',
            headers: ['row_id', '标题'],
            rawHeaders: ['row_id', '标题'],
            rows: [],
            genericMatch: { template: { id: DEFAULT_GENERIC_TEMPLATE_ID, render: { rendererKey: 'generic_table' } } },
        }, {
            viewerRuntime,
            renderListPage(options) {
                const origRead = options.listProjection.read;
                options.listProjection.read = (...args) => { readCalls += 1; return origRead(...args); };
                renderGenericListPage(options);
            },
        });
        tableRuntime.start();
        assert.equal(bottomBarRegion.innerHTML, '');
        assert.equal(toolbarRegion.innerHTML, '');

        currentRows = [['1', '第一条'], ['2', '第二条']];
        readCalls = 0;
        lockReads = 0;
        tableRuntime.handleTableUpdate();
        assert.equal(readCalls, 1);
        assert.equal(lockReads, 1);
        assert.match(bottomBarRegion.innerHTML, /id="phone-list-add-btn"/);
        assert.match(toolbarRegion.innerHTML, /data-action="toggle-sort"/);
        assert.doesNotMatch(toolbarRegion.innerHTML, /data-toggle-sort="1"[^>]*disabled/);
        assert.match(contentRegion.innerHTML, /第一条/);

        currentRows = [['1', '唯一一条']];
        readCalls = 0;
        lockReads = 0;
        tableRuntime.handleTableUpdate();
        assert.equal(readCalls, 1);
        assert.equal(lockReads, 1);
        assert.match(toolbarActionsRegion.innerHTML, /data-toggle-sort="1"[^>]*disabled/);

        currentRows = [['1', '第一条'], ['2', '第二条']];
        tableRuntime.handleTableUpdate();
        assert.doesNotMatch(toolbarActionsRegion.innerHTML, /data-toggle-sort="1"[^>]*disabled/);

        currentRows = [];
        tableRuntime.handleTableUpdate();
        assert.equal(bottomBarRegion.innerHTML, '');
        scope.dispose();

        // Bug #36: whole-row locked item distinguishes row-lock vs explicit cell-lock badge & button state
        env.window.AutoCardUpdaterAPI = { getTableLockState: () => ({ rows: [0], cols: [], cells: ['0:1'] }) };
        const detailContainer = env.document.createElement('div');
        renderGenericDetailPage({
            container: detailContainer,
            state: { rowIndex: 0, editMode: true, cellLockManageMode: true, draftValues: {}, syncLockState() {} },
            sheetKey: 'sheet_detail_lock_label',
            headers: ['普通字段', '单独锁字段'],
            rawHeaders: ['普通字段', '单独锁字段'],
            rows: [['值A', '值B']],
            ddlFieldMetadata: { byRawIndex: {} },
            getTableLockState: locks.getTableLockState,
            isTableRowLocked: locks.isTableRowLocked,
            isTableCellLocked: locks.isTableCellLocked,
        });
        const fields = detailContainer.innerHTML.split('phone-row-detail-kv phone-generic-slot-detail-field').slice(1);
        assert.equal(fields.length, 2);
        assert.match(fields[0], /is-locked/);
        assert.match(fields[0], />整行锁定</);
        assert.match(fields[0], /<textarea[^>]*disabled>/);
        assert.match(fields[0], /class="phone-cell-lock-btn\s*"[^>]*disabled>锁定</);
        assert.match(fields[1], /is-locked/);
        assert.match(fields[1], />字段锁定</);
        assert.match(fields[1], /class="phone-cell-lock-btn locked"[^>]*disabled>已锁定</);
    } finally {
        env.restore();
    }
}

async function testListSearchTemplateAndSourceContracts() {
    const src = Object.fromEntries(Object.entries(FILES).map(([k, p]) => [k, readSource(p)]));
    const { buildGenericListPageHtml } = await importModule(FILES.template);
    const reviewPage = buildGenericListPageHtml({ genericStylePayload: {}, totalRowCount: 2, onlyShowReviewUpdates: true, reviewUpdatedRowCount: 0 });
    assert.ok(reviewPage.includes('本楼更新 0') && reviewPage.includes('data-empty-action="show-all"'));

    const required = [
        [src.controller, 'restoreSearchSelection(container, 0, 0);'],
        [src.controller, 'let deleteOutcome = normalizeDeleteOutcome(false);'],
        [src.renderer, 'if (preserveToolbarSearch) {'],
        [src.renderer, 'if (existingSearchInput.value !== nextSearchValue) {'],
        [src.renderer, 'if (existingSearchInput.disabled !== nextSearchDisabled) {'],
        [src.renderer, 'toolbarSearchState: {'],
        [src.renderer, "|| changedKeySet.has('deletingRowIndex')"],
        [src.renderer, 'const referenceNode = list.children[targetIndex] || null;'],
        [src.renderer, 'list.insertBefore(node, referenceNode);'],
        [src.renderer, 'contentRegion.innerHTML = regionHtml.getContentHtml();'],
        [src.renderer, "Logger.withScope({ scope: 'table-viewer/list-page-renderer'"],
        [src.renderer, 'getFullPageHtml()'],
        [src.renderer, 'container.innerHTML = nextRegionHtml.getFullPageHtml();'],
        [src.renderer, 'getUpdatedRowsForSheet(sheetKey, { includeChanges: false })'],
        [src.renderer, "changedKeySet.has('onlyShowReviewUpdates')"],
        [src.template, 'data-generic-toolbar-region="search"'],
        [src.template, 'id="phone-generic-list-search"'],
        [src.template, 'data-generic-list-region="toolbar"'],
        [src.template, 'data-row-key='],
        [src.template, 'data-row-version='],
        [src.template, 'data-action="toggle-review-updates-only"'],
        [src.template, "${!onlyShowReviewUpdates && reviewCount <= 0 ? 'disabled' : ''}"],
        [src.template, "emptyAction = 'toggle-review-updates-only';"],
        [src.runtime, 'const LIST_STATE_REFRESH_KEYS = new Set(['],
        [src.runtime, "'listSearchQuery'"],
        [src.runtime, "'listSortDescending'"],
        [src.runtime, "'deletingRowIndex'"],
        [src.runtime, "'onlyShowReviewUpdates'"],
        [src.runtime, "if (state.mode !== 'list') return;"],
        [src.runtime, 'activeListRefreshHandler(Array.isArray(changedKeys) ? changedKeys : []);'],
        [src.runtime, "safeChangedKeys.includes('listSearchQuery')"],
        [src.runtime, 'viewerRuntime.requestAnimationFrame(() => {'],
    ];
    for (const [text, snippet] of required) {
        assert.ok(text.includes(snippet), `缺少列表搜索契约片段: ${snippet}`);
    }
    assert.match(src.controller, /if \(deleteOutcome\.deleted\) \{\s*refreshListAfterDataMutation\(container\);\s*\}/m);
    assert.ok(!src.controller.includes('function updateDeleteManageRowUi(container) {'));
    assert.ok(!src.controller.includes('updateDeleteManageRowUi(container);'));
    assert.ok(!src.renderer.includes('insertBefore(rowNode, cursor)'));
    assert.ok(!src.renderer.includes('rawData: getTableData()'));
    assert.ok(!src.renderer.includes('hasReviewUpdatesForRow(sheetKey'));
}

runSuite('table-viewer-list-search-contract', [
    ['list projection review filter, row version cache & lock semantics', testListProjectionReviewFilterAndCache],
    ['search IME composition, focus preservation & listener cleanup', testSearchImeCompositionFocusAndCleanup],
    ['Bug #20 0->2->1->2->0 external updates & Bug #36 detail row/cell lock labels', testExternalRowCountTransitionsAndDetailLockLabels],
    ['controller, renderer, template & runtime search contracts', testListSearchTemplateAndSourceContracts],
]);
