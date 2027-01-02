const fs = require('node:fs');
const path = require('node:path');
const { assert, ROOT, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');
const { extractFunctionBody } = require('./helpers/source-functions.cjs');

const FILES = {
    config: 'modules/phone-theater/config.js',
    data: 'modules/phone-theater/data.js',
    deleteService: 'modules/phone-theater/delete-service.js',
    render: 'modules/phone-theater/render.js',
    templates: 'modules/phone-theater/templates.js',
    interactions: 'modules/phone-theater/interactions.js',
    coreTableIndex: 'modules/phone-theater/core/table-index.js',
    coreDeleteKey: 'modules/phone-theater/core/delete-key.js',
    coreRenderKit: 'modules/phone-theater/core/render-kit.js',
    scenesIndex: 'modules/phone-theater/scenes/index.js',
    squareScene: 'modules/phone-theater/scenes/square.js',
    forumScene: 'modules/phone-theater/scenes/forum.js',
    liveScene: 'modules/phone-theater/scenes/live.js',
    calendarScene: 'modules/phone-theater/scenes/calendar.js',
    diaryScene: 'modules/phone-theater/scenes/diary.js',
    homeViewModel: 'modules/phone-home/view-model.js',
    routeRenderer: 'modules/phone-core/route-renderer.js',
    navigationUi: 'modules/phone-core/navigation-ui.js',
    visibilitySettings: 'modules/settings-app/services/appearance-settings/visibility-settings.js',
    iconUploadService: 'modules/settings-app/services/appearance-settings/icon-upload-service.js',
    iconSlots: 'modules/settings-app/services/appearance-settings/icon-slots.js',
    theaterCss: 'styles/06-phone-theater.css',
    theaterCssIndex: 'styles/phone-theater/index.css',
    theaterCoreCss: 'styles/phone-theater/00-core.css',
    squareCss: 'styles/phone-theater/builtin/square.css',
    forumCss: 'styles/phone-theater/builtin/forum.css',
    liveCss: 'styles/phone-theater/builtin/live.css',
    calendarCss: 'styles/phone-theater/calendar.css',
    diaryCss: 'styles/phone-theater/builtin/diary.css',
    homeCss: 'styles/phone-base/02-page-home.css',
    rootCss: 'style.css',
    specDoc: 'docs/reference/theater-scene-extension-spec.md',
    architectureGuide: 'docs/architecture-guide.md',
};

const SCENES = [
    {
        key: 'squareScene', cssKey: 'squareCss', id: 'square', exportName: 'squareScene', appKey: '__theater_square',
        tables: ['广场表'], roles: ['posts'], deleteRoles: ['post'],
        requiredFieldSnippets: ['图片描述', '视频描述', '评论串'],
        forbiddenSnippets: ['广场主贴表', '广场精选评论表', '广场普通评论分栏表', 'featuredComments', 'commentBands'],
        requiredDeletionFields: ['帖子ID', '帖子唯一标识'], requiredIdentityAliases: ['帖子ID', '帖子唯一标识'], requiredEditableRoles: ['posts'],
    },
    {
        key: 'forumScene', cssKey: 'forumCss', id: 'forum', exportName: 'forumScene', appKey: '__theater_forum',
        tables: ['论坛表'], roles: ['threads'], deleteRoles: ['thread'],
        requiredFieldSnippets: ['评论串'],
        forbiddenSnippets: ['论坛主贴表', '论坛精选回应表', 'featuredReplies', 'sidebar'],
        requiredDeletionFields: ['帖子标题'], requiredEditableRoles: ['threads'],
    },
    {
        key: 'liveScene', cssKey: 'liveCss', id: 'live', exportName: 'liveScene', appKey: '__theater_live',
        tables: ['直播表'], roles: ['rooms'], deleteRoles: ['room'],
        requiredFieldSnippets: ['剧情弹幕串', '推角弹幕串', '对线弹幕串'],
        forbiddenSnippets: ['直播间主表', '直播间弹幕分栏表', '所属直播间名', 'barrageBands'],
        requiredDeletionFields: ['直播间名'], requiredEditableRoles: ['rooms'],
    },
    {
        key: 'calendarScene', cssKey: 'calendarCss', id: 'calendar', exportName: 'calendarScene', appKey: '__theater_calendar',
        tables: ['小日历表'], roles: ['days'], deleteRoles: [],
        requiredClasses: ['phone-theater-calendar-page', 'phone-theater-calendar-header', 'phone-theater-calendar-columns', 'phone-theater-calendar-days', 'phone-theater-calendar-day', 'phone-theater-calendar-detail'],
        requiredDeletionFields: [], requiredEditableRoles: ['days'],
    },
    {
        key: 'diaryScene', cssKey: 'diaryCss', id: 'diary', exportName: 'diaryScene', appKey: '__theater_diary',
        tables: ['小日记表'], roles: ['entries'], deleteRoles: ['entry'],
        requiredFieldSnippets: ['row_id', '日期', '角色', '内容', 'POSTSCRIPT_PATTERN', 'parseDiaryInlineTokens', 'DIARY_MAX_ENTRIES'],
        requiredDeletionFields: ['row_id'], requiredEditableRoles: ['entries'],
    },
];

const has = (src, s) => String(src || '').includes(s);
const hasAny = (src, list) => list.some((s) => has(src, s));
const idxOrInf = (src, s) => { const i = src.indexOf(s); return i < 0 ? Infinity : i; };

function assertOrdered(haystack, tokens, label) {
    let cursor = -1;
    for (const token of tokens) {
        const next = haystack.indexOf(token, cursor + 1);
        assert.ok(next !== -1, `${label} 缺少片段：${token}`);
        assert.ok(next > cursor, `${label} 片段顺序错误：${token}`);
        cursor = next;
    }
}

function testTheaterArchitectureAndSceneContracts() {
    for (const rel of Object.values(FILES)) {
        assert.ok(fs.existsSync(path.join(ROOT, rel)), `缺少文件 ${rel}`);
    }
    const c = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, readSource(rel)]));

    // 1. Registry & uniqueness
    assert.ok(has(c.config, "from './scenes/index.js'") && has(c.config, 'THEATER_SCENES as THEATER_SCENE_DEFINITIONS'));
    for (const s of SCENES) assert.ok(has(c.scenesIndex, `import { ${s.exportName} }`) && has(c.scenesIndex, s.exportName));
    for (const tok of [
        'export const THEATER_ROUTE_PREFIX', 'export function buildTheaterRoute', 'export function isTheaterRoute',
        'export const THEATER_SCENES', 'export const THEATER_SCENE_IDS', 'export const THEATER_APP_KEYS',
        'getTheaterSceneDefinitionByTableName', 'getTheaterSceneDefinitionByAppKey', 'getTheaterSceneDefinitionByRoute',
        'assertUnique(ids', 'assertUnique(appKeys', 'assertUnique(routes', 'assertUnique(tableNames',
        'text.startsWith(THEATER_ROUTE_PREFIX)', 'text.slice(THEATER_ROUTE_PREFIX.length).trim()',
    ]) assert.ok(has(c.scenesIndex, tok), `scenesIndex 缺少 ${tok}`);
    assert.ok(!has(c.scenesIndex, "replace(THEATER_ROUTE_PREFIX, '')"));
    assert.equal(new Set(SCENES.map((s) => s.id)).size, SCENES.length);
    assert.equal(new Set(SCENES.map((s) => s.appKey)).size, SCENES.length);
    assert.equal(new Set(SCENES.flatMap((s) => s.tables)).size, SCENES.flatMap((s) => s.tables).length);

    // 2. Per-scene contracts
    for (const s of SCENES) {
        const src = c[s.key];
        const css = c[s.cssKey];
        for (const tok of [
            `export const ${s.exportName} = Object.freeze`, `id: '${s.id}'`, `appKey: '${s.appKey}'`,
            'primaryTableRole:', 'fieldSchema: Object.freeze', 'contract: Object.freeze',
            'function buildViewModel(', 'buildViewModel,', 'function collectDeletableKeys(', 'collectDeletableKeys,',
            'function deleteEntities(', 'deleteEntities,',
            ...s.tables, ...s.roles.map((r) => `${r}:`), ...(s.requiredFieldSnippets || []), ...s.requiredDeletionFields,
        ]) assert.ok(has(src, tok), `${s.id} 缺少 ${tok}`);

        if (s.forbiddenSnippets) {
            assert.ok(!hasAny(src, s.forbiddenSnippets), `${s.id} 不得残留旧多表片段`);
            assert.ok(!hasAny(css, s.forbiddenSnippets), `${s.id} CSS 不得残留旧多表片段`);
        }
        for (const role of s.deleteRoles) {
            const okRole = has(src, `buildTheaterDeleteKey('${role}'`)
                || (s.id === 'diary' && has(src, `const DIARY_DELETE_ROLE = '${role}'`) && has(src, 'buildTheaterDeleteKey(DIARY_DELETE_ROLE'));
            assert.ok(okRole, `${s.id} 必须使用 typed delete key (${role})`);
        }
        if (s.requiredEditableRoles?.length) {
            assert.ok(has(src, 'editableTables: Object.freeze') && s.requiredEditableRoles.every((r) => has(src, `role: '${r}'`)));
            assert.ok(has(c.scenesIndex, 'function normalizeEditableTables') && has(c.data, 'function buildEditableTableEntries'));
        }
        if (s.requiredIdentityAliases?.length) {
            assert.ok(has(src, 'identityAliases') && s.requiredIdentityAliases.every((f) => has(src, f)));
            assert.ok(has(c.deleteService, 'function getIdentityAliases') && has(c.deleteService, 'resolveIdentityByAliases'));
        }
        assert.ok(!hasAny(src, ['deleteKey: postId', 'deleteKey: title', 'deleteKey: roomName', 'deleteKey: `sidebar:', "startsWith('sidebar:')"]));
        if (s.requiredClasses) {
            assert.ok(has(css, `[data-theater-scene="${s.id}"]`) && s.requiredClasses.every((cls) => has(src, cls) && has(css, cls)));
        } else {
            const builtinSrc = readSource(`modules/phone-theater/builtin/${s.id}.js`);
            const rootCls = `yuzi-theater-${s.id}`;
            assert.ok(has(src, `../builtin/${s.id}.js`) && has(builtinSrc, rootCls) && has(css, `.${rootCls}`));
        }
    }

    // Scene-specific parsing/display invariants
    assert.ok(has(c.squareScene, 'search(/[:：]/)') && has(c.squareScene, 'posts.reverse();') && has(c.squareScene, "buildTheaterDeleteKey('post', rowIndex, postId)"));
    assert.ok(has(c.forumScene, 'search(/[:：]/)') && has(c.forumScene, 'threads.reverse();') && has(c.forumScene, "buildTheaterDeleteKey('thread', rowIndex, title)"));
    assert.ok(has(c.liveScene, 'search(/[:：]/)'));
    const liveBuiltin = readSource('modules/phone-theater/builtin/live.js');
    const diaryBuiltin = readSource('modules/phone-theater/builtin/diary.js');
    const forumBuiltin = readSource('modules/phone-theater/builtin/forum.js');
    assert.ok(has(liveBuiltin, '暂停弹幕') && has(liveBuiltin, '继续弹幕') && has(liveBuiltin, 'stopRotation()') && has(liveBuiltin, 'startRotation()'));
    assert.ok(has(diaryBuiltin, 'document.createTextNode(part)') && has(diaryBuiltin, 'textContent: item.value'));
    assert.ok(has(forumBuiltin, 'escapeRecord(rawRecord)') && has(forumBuiltin, 'detailMarkup(record)'));
    assert.ok(!hasAny(c.calendarScene, ['buildMonthGrid', 'renderYearPicker', 'YEAR_PICKER_RANGE', 'toggle-year-picker', 'prev-month', 'next-month', '<select', 'FALLBACK_ANCHOR']));
    assert.ok(has(c.calendarScene, 'aria-pressed') && has(c.calendarScene, 'calendarSelectedDateKey') && has(c.calendarScene, 'data-calendar-date-key') && has(c.calendarScene, 'disabled'));
    assert.ok(has(c.diaryScene, 'const POSTSCRIPT_PATTERN = /^\\s*(PS|PPS)\\s*[：:]/i;') && has(c.diaryScene, '.slice(0, DIARY_MAX_ENTRIES)') && has(c.diaryScene, "identity: 'row_id'"));

    // 3. No scene branches in core modules
    const forbiddenCore = [
        "sceneId === 'square'", "sceneId === 'forum'", "sceneId === 'live'", "sceneId === 'diary'",
        'collectSquareDeletion', 'collectForumDeletion', 'collectLiveDeletion', 'collectDiaryDeletion',
        'buildSquareViewModel', 'buildForumViewModel', 'buildLiveViewModel', 'buildDiaryViewModel',
        'renderSquareContent', 'renderForumContent', 'renderLiveContent', 'renderDiaryContent',
    ];
    for (const key of ['data', 'deleteService', 'render', 'templates', 'interactions']) {
        assert.ok(!hasAny(c[key], forbiddenCore), `${key} 不得包含具体 sceneId 分支`);
    }
    assert.ok(!hasAny(c.interactions, ['phone-theater-barrage-toggle', 'is-barrage-paused', '暂停弹幕', '继续弹幕']));

    // 4. Core data / delete-key / render-kit / delete-service / render / templates / interactions
    for (const [key, toks] of [
        ['data', ['export function getAvailableTheaterScenes(rawData)', 'export function getGroupedTheaterSheetKeys(rawData)', 'export function resolveTheaterSceneBySheetKey(rawData, sheetKey)', 'scene.buildViewModel(resolved, helpers)', 'export function resolveTheaterNavigationSheetKey(rawData, viewModel, requestedSheetKey)']],
        ['coreDeleteKey', ['export function buildTheaterDeleteKey', 'export function parseTheaterDeleteKey', 'export function buildDeleteTargets', 'export function hasDeleteTarget', 'encodeURIComponent', 'target.rowIndex === rowIndex']],
        ['coreRenderKit', ['function normalizeClassTokenList', 'replace(/[^a-zA-Z0-9_-]/g', 'safeClassName']],
        ['deleteService', ['deleteTableRowsBatch', 'async function executeTheaterDeletionPlans(scene, plans = [])', 'const result = await deleteTableRowsBatch(plan.tableName, plan.rowIndexes);', 'function validateSelectedTargets', 'function buildDeleteRoleMappings', "identitySpec.split('|')", 'dispatchTableUpdated(sheetKey)', 'function createDeletionPlanTracker()', 'function normalizeRemovedCount']],
        ['render', ['export function renderTheaterScene(container, sceneId', 'viewModel?.scene?.collectDeletableKeys', 'function createTheaterLifecycleContext', 'blocked: options.readOnly || state.deleteManageMode || state.deleting']],
        ['templates', ['export function buildTheaterScenePageHtml(viewModel, uiState = {})', 'buildPhoneNavBar({', 'buildPhoneBackButton()', 'buildPhoneNavTitleSwitcher({', 'has-inline-actions', 'phone-nav-inline-actions phone-theater-nav-actions', 'data-theater-scene="${escapeHtmlAttr(sceneId)}"', 'toggle-theater-delete-mode', 'theater-confirm-delete']],
        ['interactions', ['export function bindTheaterSceneInteractions(container, options = {})', 'options?.scene?.bindInteractions', 'navigateToReplacingHistoryTop', '`table-generic:${sheetKey}`', 'toggle-theater-edit-menu', 'requestTableNavigationSwitch(sheetKey, direction, {', 'showConfirmDialog', '__phoneTheaterClickHandler']],
    ]) {
        for (const tok of toks) assert.ok(has(c[key], tok), `${key} 缺少 ${tok}`);
    }
    assert.ok(!has(c.coreRenderKit, 'phone-theater-tag ${className}'));
    assert.ok(!hasAny(c.deleteService, ['saveTableData', 'refreshProjection', 'refreshPhoneTableProjection', "startsWith('sidebar:')", 'table.rows = keptRows', 'table.rowCount = keptRows.length']));
    assert.ok(!hasAny(c.templates, ['has-secondary-actions', 'phone-nav-secondary-actions phone-theater-nav-actions', '<span>返回</span>', 'phone-theater-subtitle', 'phone-generic-table-navigation', 'phone-special-table-navigation', 'phone-theater-square-feed', 'phone-theater-forum-home', 'phone-theater-live-page']));
    assert.ok(idxOrInf(c.deleteService, 'const validation = validateSelectedTargets(scene, tables, selectedSet);') < idxOrInf(c.deleteService, 'scene.deleteEntities('));
    assert.ok(idxOrInf(c.deleteService, 'scene.deleteEntities(') < idxOrInf(c.deleteService, 'executeTheaterDeletionPlans(scene, deletionPlans)'));

    const titleNavSrc = c.templates.slice(idxOrInf(c.templates, 'function renderTitleNavigation'), idxOrInf(c.templates, 'function renderNavActions'));
    const navActSrc = c.templates.slice(idxOrInf(c.templates, 'function renderNavActions'), idxOrInf(c.templates, 'function renderNav('));
    assert.ok(has(titleNavSrc, "action: 'theater-table-navigation-previous'") && has(titleNavSrc, "action: 'theater-table-navigation-next'"));
    assert.ok(has(navActSrc, 'phone-theater-nav-actions') && !has(navActSrc, 'theater-table-navigation-previous'));
    assert.ok(idxOrInf(c.navigationUi, "${isTitleOnly ? '' : previousSlot}") < idxOrInf(c.navigationUi, '<span class="phone-nav-title">')
        && idxOrInf(c.navigationUi, '<span class="phone-nav-title">') < idxOrInf(c.navigationUi, "${isTitleOnly ? '' : nextSlot}"));

    // 5. CSS, routing, home, settings & docs contracts
    assert.ok(has(c.rootCss, "@import url('./styles/06-phone-theater.css')"));
    assert.ok(has(c.theaterCss, "@import url('./phone-theater/index.css')") && !has(c.theaterCss, '[data-theater-scene="square"]'));
    assert.equal(c.theaterCssIndex.match(/@import url\('([^']+)'\)/)?.[1], './00-core.css');
    assert.ok(has(c.theaterCssIndex, './empty.css'));
    assert.ok(has(c.theaterCoreCss, '.phone-theater-delete-toggle') && has(c.theaterCoreCss, '[data-theater-delete-key]:not(.phone-theater-select-toggle)') && has(c.theaterCoreCss, '.phone-theater-edit-toggle'));
    assert.ok(!hasAny(c.theaterCoreCss, ['phone-theater-square-post', 'phone-theater-forum-note-card', 'phone-theater-live-room', 'max-content', 'fit-content', '--phone-theater-nav-side-reserve', '.phone-theater-nav.has-secondary-actions .phone-nav-trailing']));
    assert.ok(!/\.phone-nav-back\s+svg\s*\{[^}]*\bfill\s*:/.test(c.calendarCss));
    assert.ok(!hasAny(c.calendarCss, ['.phone-theater-calendar-grid', '.phone-theater-calendar-year-picker', '.phone-theater-calendar-dot', '.phone-theater-calendar-day.is-outside-month']));
    assert.ok(has(c.homeCss, '.phone-app-icon-svg .phone-dock-text-icon'));
    assert.ok(has(c.homeViewModel, 'buildTableNavigationContext(rawData)') && has(c.homeViewModel, 'groupedTheaterSheetKeys.has(key)') && !has(c.homeViewModel, 'route: scene.route'));
    assert.ok(has(c.routeRenderer, 'isTheaterRoute(route)') && has(c.routeRenderer, 'renderTheaterScene(page, sceneId, { renderToken })') && has(c.routeRenderer, "routeType: 'table-generic'"));
    assert.ok(has(c.visibilitySettings, "import { collectAppearanceIconSlots } from './icon-slots.js';") && has(c.iconUploadService, "import { collectAppearanceIconSlots } from './icon-slots.js';") && has(c.iconSlots, 'navigationContext.theaterScenes.map'));
    assert.ok(has(c.specDoc, 'Scene module 必填契约') && has(c.specDoc, 'node scripts/check-theater-contract.cjs') && has(c.architectureGuide, 'table-generic:<sheetKey>'));
}

async function testTheaterLifecycleContractsAndBehavior() {
    const routeRenderer = readSource('modules/phone-core/route-renderer.js');
    const render = readSource('modules/phone-theater/render.js');
    const interactions = readSource('modules/phone-theater/interactions.js');

    assert.match(routeRenderer, /async function loadRouteRenderer\s*\(\s*route\s*,\s*renderToken(?:\s*,[^)]*)?\)/);
    assert.ok(routeRenderer.includes('renderTheaterScene(page, sceneId, { renderToken });'));

    const lifecycleBody = extractFunctionBody(render, 'createTheaterLifecycleContext', /function\s+createTheaterLifecycleContext\s*\([^)]*\)\s*{/);
    for (const tok of ['const renderToken = normalizeRenderToken(options.renderToken);', 'phoneRuntime.isDisposed()', '!container.isConnected', 'container.__phoneTheaterSceneState?.sceneId !== expectedSceneId', 'getPhoneCoreState().routeRenderToken !== renderToken']) {
        assert.ok(lifecycleBody.includes(tok), `theater lifecycle 缺少 ${tok}`);
    }

    const renderBody = extractFunctionBody(render, 'renderTheaterScene', /export\s+function\s+renderTheaterScene\s*\([^)]*\)\s*{/);
    assertOrdered(renderBody, [
        'const lifecycle = options.lifecycle || createTheaterLifecycleContext(container, state.sceneId, options);',
        'if (!lifecycle.isActive()) return;',
        'container.innerHTML = buildTheaterScenePageHtml(viewModel, uiState);',
        'lifecycle,',
    ], 'renderTheaterScene');

    const executeBody = extractFunctionBody(interactions, 'executeConfirmedDelete', /async\s+function\s+executeConfirmedDelete\s*\([^)]*\)\s*{/);
    assertOrdered(executeBody, [
        'if (!isTheaterInteractionActive(container, options)) return;',
        'state.deleting = true;',
        'requestRenderIfActive(container, options);',
        'if (!isTheaterInteractionActive(container, options)) return;',
        'state.deleting = false;',
    ], 'executeConfirmedDelete');
    assert.ok(!executeBody.includes('requestRender(options);') && !executeBody.includes('showToast(container,'));

    for (const fn of ['setDeleteMode', 'selectAllCurrent', 'clearSelection', 'toggleSelection']) {
        const body = extractFunctionBody(interactions, fn, new RegExp(`function\\s+${fn}\\s*\\([^)]*\\)\\s*{`));
        assert.ok(body.includes('if (!isTheaterInteractionActive(container, options)) return;') && body.includes('requestRenderIfActive(container, options);'), `${fn} 缺少 lifecycle guard`);
    }
    const switchBody = extractFunctionBody(interactions, 'switchTheaterTable', /function\s+switchTheaterTable\s*\([^)]*\)\s*{/);
    assert.ok(switchBody.includes('if (!isTheaterInteractionActive(container, options)) return;') && switchBody.includes('blocked: state.deleteManageMode || state.deleting') && switchBody.includes('isActive: () => isTheaterInteractionActive(container, options)'));

    // Behavioral check: deleting after leaving page neither submits old confirm nor mutates stale UI after commit
    const env = installFakeDom();
    env.window.setTimeout = setTimeout;
    env.window.clearTimeout = clearTimeout;
    const origCreate = env.document.createElement.bind(env.document);
    const htmlDesc = Object.getOwnPropertyDescriptor(env.FakeElement.prototype, 'innerHTML');
    env.document.createElement = (tag) => {
        const el = origCreate(tag);
        Object.defineProperty(el, 'innerHTML', {
            get() { return htmlDesc.get.call(this); },
            set(html) {
                htmlDesc.set.call(this, html);
                for (const [, cls] of String(html || '').matchAll(/<button[^>]* class="([^"]+)"/g)) {
                    const btn = origCreate('button');
                    btn.className = cls;
                    el.appendChild(btn);
                }
            },
        });
        return el;
    };

    try {
        const { bindTheaterSceneInteractions } = await importModule('modules/phone-theater/interactions.js');
        const pending = createDeferred();
        let reads = 0;
        let writes = 0;
        let updates = 0;
        env.window.dispatchEvent = () => { updates += 1; return true; };
        env.window.AutoCardUpdaterAPI = {
            exportTableAsJson() { reads += 1; return { sheet_posts: { name: '广场表', content: [['帖子ID'], ['A']] } }; },
            deleteRow() { writes += 1; return pending.promise; },
        };

        const container = env.document.createElement('div');
        env.document.body.appendChild(container);
        const target = env.document.createElement('button');
        target.dataset.action = 'theater-confirm-delete';
        container.appendChild(target);
        let active = true;
        let renders = 0;
        const state = { deleteManageMode: true, selectedKeys: new Set(['post:0:A']) };
        bindTheaterSceneInteractions(container, { sceneId: 'square', state, lifecycle: { isActive: () => active }, render() { renders += 1; } });

        const openConfirm = () => {
            target.click();
            return container.querySelector('.phone-confirm-dialog-confirm');
        };
        const oldConfirm = openConfirm();
        active = false;
        oldConfirm.click();
        await new Promise(setImmediate);
        assert.equal(reads, 0);
        assert.equal(renders, 0);

        active = true;
        openConfirm().click();
        await new Promise(setImmediate);
        assert.equal(reads, 1);
        assert.equal(writes, 1);

        const rendersBeforeLeave = renders;
        active = false;
        pending.resolve(true);
        await new Promise(setImmediate);
        assert.equal(updates, 1);
        assert.equal(renders, rendersBeforeLeave);
        assert.equal(state.selectedKeys.has('post:0:A'), true);
        assert.equal(container.querySelector('.phone-toast'), null);
    } finally {
        env.restore();
    }
}

runSuite('theater-contract', [
    ['theater architecture, scene registry, CSS, routing & docs contracts', testTheaterArchitectureAndSceneContracts],
    ['theater lifecycle guards & delete-after-navigation behavior', testTheaterLifecycleContractsAndBehavior],
]);
