const { assert, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

async function testSceneRegistryRenderAndSnapshots() {
    const { buildBuiltinTheaterSnapshot, getBuiltinImageCanvases } = await importModule('modules/phone-theater/builtin/model.js');
    const { THEATER_SCENES } = await importModule('modules/phone-theater/scenes/index.js');
    const { buildTableNavigationContext } = await importModule('modules/table-navigation/catalog.js');
    const { buildTheaterSceneViewModel } = await importModule('modules/phone-theater/data.js');
    const { buildTheaterScenePageHtml } = await importModule('modules/phone-theater/templates.js');
    const { renderTheaterScene } = await importModule('modules/phone-theater/render.js');
    const { createStableImageOwnershipTarget } = await importModule('modules/image-generation/stable-image-ownership.js');

    const env = installFakeDom();
    try {
        const page = env.document.createElement('div');
        env.document.body.appendChild(page);
        let unrelatedReads = 0;
        const otherHeader = [{ toString() { unrelatedReads += 1; return '无关列'; } }];
        const calendar = {
            sheet_other: { name: '普通表', content: [otherHeader, ['内容']] },
            sheet_day: { name: '小日历表', content: [['日期', '与今天的关系', '内容'], ['2026-12-30', '今天', '今天的安排']] },
        };
        renderTheaterScene(page, 'calendar', {
            initialTableData: calendar,
            initialNavigationContext: buildTableNavigationContext(calendar),
            navigationSheetKey: 'sheet_day',
        });
        assert.match(page.innerHTML, /今天的安排/);
        assert.equal(page.__phoneTheaterSceneState.navigationSheetKey, 'sheet_day');
        assert.equal(unrelatedReads, 0, '目录和小日历首屏都无需解析无关表头');

        const styles = readSource('styles/phone-theater/index.css');
        for (const scene of THEATER_SCENES) {
            const sample = { sheet_main: { name: scene.primaryTableName, content: [['row_id'], ['1']] } };
            const nav = buildTableNavigationContext(sample);
            assert.equal(nav.targetBySheetKey.get('sheet_main').sceneId, scene.id);
            assert.equal(nav.theaterScenes[0].primarySheetKey, 'sheet_main');
            assert.equal(typeof scene.mountBuiltin === 'function', scene.id !== 'calendar', scene.id);
            assert.notEqual(typeof scene.mountBuiltin === 'function', typeof scene.renderContent === 'function', scene.id);
            const fallback = buildTheaterSceneViewModel({}, scene.id);
            assert.equal(fallback.available, false);
            assert.ok(buildTheaterScenePageHtml(fallback).includes(scene.emptyText), scene.id);
            const { styleFile, requiredClasses } = scene.contract;
            assert.ok(styles.includes(styleFile.replace('styles/phone-theater/', './')), styleFile);
            const css = readSource(styleFile);
            for (const key of requiredClasses) assert.ok(css.includes('.' + key), `${styleFile} 缺少 ${key}`);
        }

        const raw = { sheet_square: { name: '广场表', content: [['帖子ID', '发帖账号名', '图片描述', '视频描述'], ['old', '旧人', '旧图', ''], ['new', '新人', '新图', '新视频']] } };
        const snapshot = buildBuiltinTheaterSnapshot(raw, 'sheet_square', 'square');
        assert.deepEqual(snapshot.rows.map((r) => r[0]), ['new', 'old']);
        assert.equal(raw.sheet_square.content[1][0], 'old');
        assert.deepEqual(snapshot.records.map((r) => r.rowIndex), [1, 0]);
        const canvases = getBuiltinImageCanvases(snapshot, snapshot.records[0]);
        assert.deepEqual(canvases.map((c) => c.promptFields), [['发帖账号名', '图片描述'], ['发帖账号名', '视频描述']]);
        assert.deepEqual(canvases.map((c) => c.canvas), ['image', 'video']);
        assert.equal(getBuiltinImageCanvases(snapshot, snapshot.records[1]).length, 1);
        assert.equal(getBuiltinImageCanvases(snapshot, { fields: {} }).length, 0);

        const forum = buildBuiltinTheaterSnapshot({ sheet_forum: { name: '论坛表', content: [['发帖账号名', '帖子标题', '帖子正文'], ['网友', '标题', '内容']] } }, 'sheet_forum', 'forum');
        const cover = getBuiltinImageCanvases(forum, forum.records[0])[0];
        assert.doesNotThrow(() => createStableImageOwnershipTarget({
            chatScope: 'chat:one',
            physicalTable: 'sheet_forum',
            identityFields: cover.stableIdentityFields,
            identityValues: forum.records[0].fields,
            canvas: 'cover',
        }));
    } finally {
        env.restore();
    }
}

async function testMountedImagesSharedCoverAndAvatars() {
    const { mountBuiltinTheater } = await importModule('modules/phone-theater/builtin/runtime.js');
    const { createBuiltinImageController } = await importModule('modules/phone-theater/builtin/image-controller.js');
    const { buildBuiltinTheaterSnapshot } = await importModule('modules/phone-theater/builtin/model.js');
    const { createBuiltinTheaterAssets } = await importModule('modules/phone-theater/builtin/host-assets.js');
    const { avatarSlot } = await importModule('modules/phone-theater/builtin/shared.js');

    const env = installFakeDom();
    try {
        // 1. Mounted images reuse initial data, track staleness, block duplicate identity & clean up on dispose
        const rawData = { sheet_square: { name: '广场表', content: [['帖子ID', '发帖账号名', '图片描述', '视频描述'], ['old', '旧人', '旧图', ''], ['new', '新人', '新图', '新视频']] } };
        const page = env.document.createElement('div');
        env.document.body.appendChild(page);
        let latest = structuredClone(rawData);
        let reads = 0;
        let update;
        let request;
        const loaded = [];
        const scene = {
            id: 'square',
            mountBuiltin(context) {
                const render = () => {
                    const frame = env.document.createElement('div');
                    frame.dataset.imageCanvas = 'image';
                    frame.dataset.recordIndex = '0';
                    context.root.replaceChildren(frame);
                    context.mountImages();
                };
                render();
                return context.subscribe(render);
            },
        };
        const dispose = mountBuiltinTheater(page, { scene, rawData, sheetKey: 'sheet_square', lifecycle: { isActive: () => true } }, {
            getRawData() { reads += 1; return latest; },
            getChatScope: () => '模拟聊天',
            getSettings: () => ({ imageGeneration: { enabled: true, theaterEnabled: { square: true } } }),
            subscribeTables(cb) { update = cb; },
            subscribeSettings() {},
            imageService: {
                getState: (input) => ({ key: input.rowValues['帖子ID'], busy: false }),
                read(input) { loaded.push(input.rowValues['帖子ID']); },
                generate(input) { request = input; return { ok: true }; },
                subscribe: () => () => {},
            },
        });
        await new Promise(setImmediate);
        assert.deepEqual(loaded, ['new']);
        assert.equal(reads, 0);
        latest.sheet_square.content.push(['next', '下一人', '另一张图', '']);
        update();
        assert.equal(reads, 1);
        assert.deepEqual(loaded, ['new', 'next']);
        const button = page.querySelector('[data-theater-generate]');
        latest.sheet_square.content[3][2] = '已经修改';
        button.click();
        await new Promise(setImmediate);
        assert.equal(request.rowValues['图片描述'], '另一张图');
        assert.equal(request.candidateRows[0]['图片描述'], '已经修改');
        assert.equal(request.requestContext.isStillCurrent(), false);
        latest.sheet_square.content[3][2] = '另一张图';
        assert.equal(request.requestContext.isStillCurrent(), true);
        latest.sheet_square.content.push(['next', '另一人', '同名', '']);
        update();
        assert.equal(page.querySelector('[data-theater-generate]').disabled, true);
        assert.equal(request.requestContext.isStillCurrent(), false);
        dispose();
        const readsAtDispose = reads;
        update();
        assert.equal(reads, readsAtDispose);

        // 2. Shared cover image updates matching frames without checking unrelated frame
        const root = env.document.createElement('div');
        env.document.body.appendChild(root);
        const pending = createDeferred();
        const coverCtrl = new AbortController();
        const snapshot = buildBuiltinTheaterSnapshot({
            sheet_forum: { name: '论坛表', content: [['帖子标题', '帖子正文'], ['甲', '文本'], ['乙', '其他']] },
        }, 'sheet_forum', 'forum');
        const frames = [1, 1, 0].map((index) => {
            const frame = env.document.createElement('div');
            frame.dataset.imageCanvas = 'cover';
            frame.dataset.recordIndex = String(index);
            root.appendChild(frame);
            return frame;
        });
        const images = createBuiltinImageController({
            root, signal: coverCtrl.signal, sceneId: 'forum',
            getChatScope: () => 'chat', isCurrent: () => true, getSettings: () => ({}),
            service: {
                read: (input) => (input.rowValues['帖子标题'] === '甲' ? pending.promise : null),
                getState: (input) => ({ key: input.rowValues['帖子标题'] }),
                subscribe: () => () => {},
            },
        });
        images.mount(snapshot);
        await new Promise(setImmediate);
        let unrelatedChecks = 0;
        const origContains = root.contains.bind(root);
        root.contains = (node) => { if (node === frames[2]) unrelatedChecks += 1; return origContains(node); };
        pending.resolve({ imagePath: '甲.png' });
        await new Promise(setImmediate);
        assert.deepEqual(frames.map((f) => f.querySelector('img')?.src), ['甲.png', '甲.png', undefined]);
        assert.equal(unrelatedChecks, 0);
        coverCtrl.abort();

        // 3. Character avatar resolution, dedup, lease reuse, refresh replacement & abort cleanup
        const avatarCtrl = new AbortController();
        let activeConversations = [
            { kind: 'private', formalName: '林小玉', avatarAssetId: 'asset-v1' },
            { kind: 'private', formalName: '重名', avatarAssetId: 'asset-dup-1' },
            { kind: 'private', formalName: '重名', avatarAssetId: 'asset-dup-2' },
        ];
        let convQueries = 0;
        const renderCalls = [];
        const releasedLeases = [];
        const assets = createBuiltinTheaterAssets({
            chatScope: 'chat-avatar-test',
            isCurrent: () => !avatarCtrl.signal.aborted,
            signal: avatarCtrl.signal,
            facade: {
                query: {
                    async conversations(input) { assert.deepEqual(input, { kind: 'private' }); convQueries += 1; return { conversations: activeConversations }; },
                    async mediaRender({ assetId }) { renderCalls.push(assetId); return { render: { leaseId: `lease-${assetId}-${renderCalls.length}`, url: `blob:${assetId}` } }; },
                },
                intent: { async releaseMediaRender({ leaseId }) { releasedLeases.push(leaseId); } },
            },
        });
        const slot = avatarSlot('林小玉');
        const [u1, u2, uDup] = await Promise.all([
            assets.presetAssets.getUrl(slot),
            assets.presetAssets.getUrl(slot),
            assets.presetAssets.getUrl(avatarSlot('重名')),
        ]);
        assert.equal(u1, 'blob:asset-v1');
        assert.equal(u2, 'blob:asset-v1');
        assert.equal(uDup, '');
        assert.equal(convQueries, 1);
        assert.deepEqual(renderCalls, ['asset-v1']);
        assert.equal(await assets.presetAssets.getUrl(slot), 'blob:asset-v1');
        assert.deepEqual(releasedLeases, []);

        activeConversations = [{ kind: 'private', formalName: '林小玉', avatarAssetId: 'asset-v2' }];
        assert.equal(await assets.presetAssets.getUrl(slot), 'blob:asset-v2');
        assert.deepEqual(renderCalls, ['asset-v1', 'asset-v2']);
        assert.deepEqual(releasedLeases, ['lease-asset-v1-1']);
        avatarCtrl.abort();
        assert.deepEqual(releasedLeases, ['lease-asset-v1-1', 'lease-asset-v2-2']);
    } finally {
        env.restore();
    }
}

function attachHtmlMaterializer(env, materialize) {
    const htmlDesc = Object.getOwnPropertyDescriptor(env.FakeElement.prototype, 'innerHTML');
    const origCreate = env.document.createElement.bind(env.document);
    const enhance = (el) => {
        el.after = (node) => el.parentNode?.insertBefore(node, el.nextElementSibling);
        Object.defineProperty(el, 'innerHTML', {
            get() { return htmlDesc.get.call(this); },
            set(value) { htmlDesc.set.call(this, value); materialize(this, this._innerHTML, enhance); },
        });
        return el;
    };
    env.document.createElement = (tag) => enhance(origCreate(tag));
    return enhance;
}

async function testLiveAndForumActionsAndEscaping() {
    const { mount: mountLive } = await importModule('modules/phone-theater/builtin/live.js');
    const { mount: mountForum } = await importModule('modules/phone-theater/builtin/forum.js');

    // 1. Live: raw-first avatar/stats splitting, HTML escaping, follow toggle & heart animationend cleanup
    const liveEnv = installFakeDom({ globals: { ResizeObserver: class { observe() {} disconnect() {} } } });
    const liveCtrl = new AbortController();
    try {
        const makeEl = (tag, attrs = {}) => {
            const el = liveEnv.document.createElement(tag);
            for (const [k, v] of Object.entries(attrs)) {
                if (k === 'className') el.className = v;
                else if (k === 'textContent') el.textContent = v;
                else el.setAttribute(k, v);
            }
            return el;
        };
        const enhance = attachHtmlMaterializer(liveEnv, (el, html) => {
            if (html.includes('class="yuzi-theater-live"')) {
                const page = makeEl('section', { className: 'yuzi-theater-live' });
                page.appendChild(makeEl('div', { id: 'yuzi-theater-live-room' }));
                el.appendChild(page);
            } else if (html.includes('yuzi-theater-live-story-head')) {
                el.append(makeEl('button'), makeEl('p', { className: 'yuzi-theater-live-story-excerpt' }));
            } else if (html.includes('data-yuzi-theater-live-action="follow"')) {
                el.append(
                    makeEl('button', { className: 'yuzi-theater-live-follow', 'data-yuzi-theater-live-action': 'follow', textContent: '关注' }),
                    makeEl('button', { className: 'yuzi-theater-live-action', 'data-yuzi-theater-live-action': 'like' }),
                    makeEl('section', { className: 'yuzi-theater-live-title-panel' }),
                );
            }
        });
        const root = liveEnv.document.createElement('div');
        liveEnv.document.body.appendChild(root);
        const dispose = mountLive({
            root,
            signal: liveCtrl.signal,
            getState: () => ({
                headers: ['直播间名', '直播标题', '观看/互动数据', '剧情舞台概述', '剧情弹幕串'],
                rows: [['"星光" & <LIVE>', 'Title <script>alert(1)</script>', '1.2w & 热; "3.4k"赞', '舞台', '观众A: It\'s <ok>']],
            }),
            subscribe: () => () => {},
            mountImages: () => {},
            isVisible: () => false,
            actions: {},
        });

        const room = root.querySelector('#yuzi-theater-live-room');
        assert.ok(room.innerHTML.includes('<span class="yuzi-theater-live-avatar">&quot;</span>'));
        assert.ok(room.innerHTML.includes('本场点赞 &quot;3.4k&quot;赞'));
        assert.ok(room.innerHTML.includes('<span class="yuzi-theater-live-count">1.2w &amp; 热</span>'));
        assert.ok(!room.innerHTML.includes('<script>') && !room.innerHTML.includes('<LIVE>'));

        const followBtn = root.querySelector('[data-yuzi-theater-live-action="follow"]');
        const likeBtn = root.querySelector('[data-yuzi-theater-live-action="like"]');
        const heartLayer = root.querySelector('.yuzi-theater-live-heart-layer');
        assert.equal(followBtn.textContent, '关注');
        followBtn.click();
        assert.equal(followBtn.classList.contains('is-active'), true);
        assert.equal(followBtn.textContent, '已关注');
        followBtn.click();
        assert.equal(followBtn.classList.contains('is-active'), false);
        assert.equal(followBtn.textContent, '关注');

        likeBtn.click();
        const hearts = heartLayer.querySelectorAll('.yuzi-theater-live-float-heart');
        assert.equal(hearts.length, 5);
        hearts[0].dispatchEvent(new liveEnv.FakeEvent('animationend'));
        assert.equal(heartLayer.querySelectorAll('.yuzi-theater-live-float-heart').length, 4);
        dispose();
    } finally {
        liveCtrl.abort();
        liveEnv.restore();
    }

    // 2. Forum: raw-first splitting/count extraction, card/detail escaping & entity semicolon safety
    const forumEnv = installFakeDom();
    const forumCtrl = new AbortController();
    try {
        const makeEl = (tag, id, cls) => {
            const el = forumEnv.document.createElement(tag);
            if (id) el.id = id;
            if (cls) el.className = cls;
            return el;
        };
        const enhance = attachHtmlMaterializer(forumEnv, (el, html) => {
            if (html.includes('class="yuzi-theater-forum"')) {
                const page = makeEl('section', '', 'yuzi-theater-forum');
                const feed = makeEl('section', 'yuzi-theater-forum-feed');
                feed.append(makeEl('button', 'yuzi-theater-forum-prev'), makeEl('button', 'yuzi-theater-forum-next'), makeEl('section', 'yuzi-theater-forum-grid'));
                const detail = makeEl('section', 'yuzi-theater-forum-detail');
                detail.hidden = true;
                page.append(feed, detail);
                el.appendChild(page);
            }
        });
        const root = forumEnv.document.createElement('div');
        forumEnv.document.body.appendChild(root);
        const dispose = mountForum({
            root,
            signal: forumCtrl.signal,
            theme: { mode: 'light' },
            getState: () => ({
                canPrevious: false,
                canNext: false,
                headers: ['分区/版面名', '发帖账号名', '账号标签', '帖子标题', '帖子正文', '附加信息', '评论串', '热度/回应数据', '时间文本'],
                rows: [[
                    'A&B', '"<script>alert(1)</script>', '标签', '标题 "quoted" & <tag>',
                    '正文 It\'s fine', 'A&B; "quoted"; #C<D>',
                    'Alice: It\'s "great" & >>1楼; <Bob>: <script>xss()</script>',
                    "It's 1.2w 赞", '刚刚',
                ]],
            }),
            subscribe: () => () => {},
            mountImages: () => {},
            actions: {},
        });

        const card = root.querySelector('[data-post-index="0"]');
        assert.ok(card);
        assert.ok(card.innerHTML.includes('<span class="yuzi-theater-forum-avatar">&quot;</span>'));
        assert.ok(card.innerHTML.includes('1.2w</span>'));
        assert.ok(!card.innerHTML.includes('<script>'));

        card.click();
        const detail = root.querySelector('#yuzi-theater-forum-detail');
        assert.equal(detail.hidden, false);
        assert.ok(detail.innerHTML.includes('<h3>评论 2</h3>'));
        assert.ok(detail.innerHTML.includes('<span class="yuzi-theater-forum-topic">#A&amp;B</span><span class="yuzi-theater-forum-topic">#&quot;quoted&quot;</span><span class="yuzi-theater-forum-topic">#C&lt;D&gt;</span>'));
        assert.ok(detail.innerHTML.includes('<p>It&#39;s &quot;great&quot; &amp; &gt;&gt;1楼</p>'));
        assert.ok(detail.innerHTML.includes('<span class="yuzi-theater-forum-avatar">&lt;</span><div><strong>&lt;Bob&gt;</strong><p>&lt;script&gt;xss()&lt;/script&gt;</p></div>'));
        assert.ok(detail.innerHTML.includes('<span data-social-count>1.2w</span>'));
        assert.ok(!detail.innerHTML.includes('<script>'));
        dispose();
    } finally {
        forumCtrl.abort();
        forumEnv.restore();
    }
}

runSuite('theater-builtin-behavior', [
    ['scene registry, lazy calendar render, snapshot order & image canvases', testSceneRegistryRenderAndSnapshots],
    ['mounted images staleness/dedup, shared cover & avatar lease lifecycle', testMountedImagesSharedCoverAndAvatars],
    ['live follow/like actions, forum raw-first splitting & HTML escaping', testLiveAndForumActionsAndEscaping],
]);
