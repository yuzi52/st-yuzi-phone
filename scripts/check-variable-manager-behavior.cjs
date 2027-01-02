const {
    assert,
    importModule,
    readSource,
    flushMicrotasks,
    withGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

async function testMvuFallbackDeleteAcrossLayers() {
    const { deleteFloorVariable } = await importModule('modules/variable-manager/variable-api.js');

    const runFallbackDelete = async (mvuData, variablePath, messageId = 7) => {
        let replaced = null;
        await withGlobals({
            _: undefined,
            window: {
                Mvu: {
                    getMvuData(scope) { assert.deepEqual(scope, { type: 'message', message_id: messageId }); return mvuData; },
                    async replaceMvuData(nextData, scope) { replaced = { nextData, scope }; return true; },
                },
            },
        }, async () => {
            assert.equal(await deleteFloorVariable(messageId, variablePath), true);
        });
        assert.ok(replaced);
        assert.deepEqual(replaced.scope, { type: 'message', message_id: messageId });
        return replaced.nextData;
    };

    // 1. Deletes across stat_data, display_data, delta_data while preserving siblings
    const allLayers = {
        stat_data: { role: { name: 'stat', nested: { value: 1 } } },
        display_data: { role: { name: 'display', nested: { value: 2 } } },
        delta_data: { role: { name: 'delta', nested: { value: 3 } } },
    };
    await runFallbackDelete(allLayers, 'role.nested.value');
    for (const [layer, name] of [['stat_data', 'stat'], ['display_data', 'display'], ['delta_data', 'delta']]) {
        assert.equal(Object.hasOwn(allLayers[layer].role.nested, 'value'), false);
        assert.equal(allLayers[layer].role.name, name);
    }

    // 2. Missing sibling layers, non-object layers & missing intermediate path do not throw/mutate
    const statOnly = { stat_data: { role: { value: 1 } } };
    await runFallbackDelete(statOnly, 'role.value');
    assert.equal(Object.hasOwn(statOnly.stat_data.role, 'value'), false);

    const nonObj = { stat_data: { role: { value: 1 } }, display_data: 'not-an-object', delta_data: null };
    await runFallbackDelete(nonObj, 'role.value');
    assert.equal(Object.hasOwn(nonObj.stat_data.role, 'value'), false);
    assert.equal(nonObj.display_data, 'not-an-object');
    assert.equal(nonObj.delta_data, null);

    const missingMid = { stat_data: { role: { name: 'stat' } }, display_data: { role: { name: 'display' } }, delta_data: { role: { name: 'delta' } } };
    await runFallbackDelete(missingMid, 'role.missing.value');
    assert.equal(missingMid.stat_data.role.name, 'stat');
    assert.equal(missingMid.display_data.role.name, 'display');
    assert.equal(missingMid.delta_data.role.name, 'delta');
}

async function testVirtualMiscGroupDelete() {
    const { createRuntimeScope } = await importModule('modules/runtime-manager.js');
    const { flattenToGroups, renderGroupsHtml, VIRTUAL_MISC_GROUP_PATH } = await importModule('modules/variable-manager/flat-view.js');
    const { bindVariableManagerInteractions } = await importModule('modules/variable-manager/interactions.js');

    const groups = flattenToGroups({ user: { hp: 10 }, alpha: 'one', beta: 2 }, { isMvu: false });
    const miscGroup = groups.find((g) => g.groupPath === VIRTUAL_MISC_GROUP_PATH);
    assert.ok(miscGroup && miscGroup.isVirtualGroup === true);
    assert.ok(renderGroupsHtml(groups, { deleteMode: true }).includes('data-group-path="__misc__" data-virtual-group="true"'));

    const env = installFakeDom({ globals: { _: undefined } });
    env.window.setTimeout = setTimeout;
    env.window.clearTimeout = clearTimeout;
    const origCreate = env.document.createElement.bind(env.document);
    const htmlDesc = Object.getOwnPropertyDescriptor(env.FakeElement.prototype, 'innerHTML');
    env.document.createElement = (tag) => {
        const el = origCreate(tag);
        Object.defineProperty(el, 'innerHTML', {
            get() { return htmlDesc.get.call(this); },
            set(val) {
                htmlDesc.set.call(this, val);
                if (this._innerHTML.includes('vm-dialog-overlay')) {
                    const overlay = origCreate('div');
                    overlay.className = 'vm-dialog-overlay';
                    const confirmBtn = origCreate('button');
                    confirmBtn.setAttribute('data-vm-dialog-action', 'confirm');
                    overlay.appendChild(confirmBtn);
                    el.appendChild(overlay);
                }
            },
        });
        return el;
    };

    const buildMiscPage = (childPaths) => {
        const page = env.document.createElement('div');
        page.classList.add('vm-delete-mode');
        env.document.body.appendChild(page);
        const content = env.document.createElement('div');
        content.className = 'vm-content';
        const group = env.document.createElement('div');
        group.className = 'vm-group';
        group.setAttribute('data-group-path', '__misc__');
        group.setAttribute('data-virtual-group', 'true');
        const header = env.document.createElement('div');
        header.className = 'vm-group-header vm-delete-selectable vm-delete-selected';
        header.setAttribute('data-delete-path', '__misc__');
        header.setAttribute('data-delete-kind', 'group');
        header.setAttribute('data-delete-label', '其他');
        header.setAttribute('data-delete-leaf-count', String(childPaths.length));
        header.setAttribute('data-virtual-group', 'true');
        const body = env.document.createElement('div');
        body.className = 'vm-group-body';
        for (const p of childPaths) {
            const card = env.document.createElement('div');
            card.className = 'vm-card';
            card.setAttribute('data-delete-path', p);
            card.setAttribute('data-delete-kind', 'leaf');
            card.setAttribute('data-delete-label', p);
            card.setAttribute('data-delete-leaf-count', '1');
            body.appendChild(card);
        }
        group.append(header, body);
        content.appendChild(group);
        const confirmBtn = env.document.createElement('button');
        confirmBtn.setAttribute('data-vm-action', 'confirm-delete');
        page.append(content, confirmBtn);
        return { page, body, confirmBtn };
    };

    const confirmDelete = async (page, btn) => {
        btn.click();
        const dlgBtn = page.querySelector('[data-vm-dialog-action="confirm"]');
        assert.ok(dlgBtn);
        dlgBtn.click();
        await new Promise(setImmediate);
    };

    try {
        // Case 1: __misc__ + duplicate alpha selected -> expands & dedups to alpha + beta only
        const replaceHistory = [];
        const mvuData = {
            stat_data: { user: { hp: 10 }, alpha: 'one', beta: 2 },
            display_data: { user: { hp: 10 }, alpha: 'one', beta: 2 },
            delta_data: { user: { hp: 10 }, alpha: 'one', beta: 2 },
        };
        env.window.Mvu = {
            getMvuData: () => mvuData,
            async replaceMvuData(next) { replaceHistory.push(Object.keys(next.stat_data).sort().join(',')); return true; },
        };
        const rt1 = createRuntimeScope('vm-misc-1');
        let refreshes = 0;
        const { page: p1, body: b1, confirmBtn: btn1 } = buildMiscPage(['alpha', 'beta']);
        b1.children[0].classList.add('vm-delete-selected');
        bindVariableManagerInteractions(p1, { runtime: rt1, getMessageId: () => 5, refreshView: () => { refreshes += 1; } });
        await confirmDelete(p1, btn1);
        assert.equal(Object.hasOwn(mvuData.stat_data, 'alpha'), false);
        assert.equal(Object.hasOwn(mvuData.stat_data, 'beta'), false);
        assert.equal(mvuData.stat_data.user.hp, 10);
        assert.equal(replaceHistory.length, 2);
        assert.equal(refreshes, 1);
        assert.equal(p1.querySelector('.vm-toast')?.textContent, '已删除 2 项');
        rt1.dispose();

        // Case 2: empty __misc__ -> 0 deletes, no refresh, error toast
        let emptyDeletes = 0;
        delete env.window.Mvu;
        env.window.TavernHelper = { async deleteVariable(v) { emptyDeletes += 1; throw new Error(v); } };
        const rt2 = createRuntimeScope('vm-misc-2');
        let emptyRefreshes = 0;
        const { page: p2, confirmBtn: btn2 } = buildMiscPage([]);
        bindVariableManagerInteractions(p2, { runtime: rt2, getMessageId: () => 5, refreshView: () => { emptyRefreshes += 1; } });
        await confirmDelete(p2, btn2);
        assert.equal(emptyDeletes, 0);
        assert.equal(emptyRefreshes, 0);
        assert.equal(p2.querySelector('.vm-toast')?.textContent, '删除失败');
        rt2.dispose();

        // Case 3: partial failure reports exact success/failure counts with error toast
        const attempted = [];
        env.window.TavernHelper = {
            async deleteVariable(v) { attempted.push(v); if (v === 'beta') throw new Error('denied'); return true; },
        };
        const rt3 = createRuntimeScope('vm-misc-3');
        try {
            const { page: p3, confirmBtn: btn3 } = buildMiscPage(['alpha', 'beta']);
            bindVariableManagerInteractions(p3, { runtime: rt3, getMessageId: () => 5, refreshView: () => {} });
            await confirmDelete(p3, btn3);
            assert.deepEqual([...attempted].sort(), ['alpha', 'beta']);
            assert.equal(p3.querySelector('.vm-toast')?.textContent, '已删除 1 项（删除失败 1）');
            assert.equal(p3.querySelector('.vm-toast')?.classList.contains('vm-toast-error'), true);
        } finally {
            rt3.dispose();
        }
    } finally {
        env.restore();
    }
}

async function testTreeAndDeleteSemantics() {
    const { flattenToGroups, renderGroupsHtml } = await importModule('modules/variable-manager/flat-view.js');
    const interactionsSrc = readSource('modules/variable-manager/interactions.js');
    const styleSrc = readSource('styles/12-variable-manager.css');

    const findNode = (nodes, p) => {
        for (const n of nodes || []) {
            if (n?.path === p) return n;
            if (n?.kind === 'object') { const hit = findNode(n.children, p); if (hit) return hit; }
        }
        return null;
    };
    const leafKeys = (n) => (n?.children || []).filter((c) => c?.kind === 'leaf').map((c) => c.key);

    const groups = flattenToGroups({
        user: {
            战技: { 微型苍拳: { 熟练度: 1, 描述: '将复杂小型尸骸聚合成大型战斗单位' } },
            生得术式: { 名称: '死灵权柄（死冥操术）', 属性: '尸骸重构/操控', 熟练度: 0, 描述: '支配' },
            扩展术式: { 骸骨聚合: { 熟练度: 1, 描述: '聚合' } },
            行囊: {},
            公开身份: ['咒术高专一年级学生'],
        },
    }, { isMvu: false });

    assert.equal(groups.length, 1);
    const u = groups[0];
    assert.equal(u.groupPath, 'user');
    assert.equal(findNode(u.nodes, 'user.战技')?.depth, 0);
    const micro = findNode(u.nodes, 'user.战技.微型苍拳');
    assert.equal(micro?.kind, 'object');
    assert.equal(micro?.depth, 1);
    assert.deepEqual(leafKeys(micro), ['熟练度', '描述']);
    assert.deepEqual(leafKeys(findNode(u.nodes, 'user.生得术式')), ['名称', '属性', '熟练度', '描述']);
    assert.deepEqual(leafKeys(findNode(u.nodes, 'user.扩展术式.骸骨聚合')), ['熟练度', '描述']);

    const bag = findNode(u.nodes, 'user.行囊');
    assert.equal(bag?.kind, 'leaf');
    assert.equal(bag?.deleteKind, 'object');
    assert.equal(bag?.valueType, 'object');
    const idNode = findNode(u.nodes, 'user.公开身份');
    assert.equal(idNode?.kind, 'leaf');
    assert.equal(idNode?.valueType, 'array');

    const html = renderGroupsHtml(groups, { deleteMode: true, selectedPaths: new Set(['user.战技.微型苍拳']) });
    for (const tok of [
        'class="vm-object-title', 'class="vm-object-chevron"',
        'data-delete-path="user.战技"', 'data-delete-path="user.战技.微型苍拳"',
        'data-delete-kind="object"', 'data-delete-kind="leaf"', 'data-delete-kind="group"',
        'data-delete-label="微型苍拳"', 'data-delete-leaf-count="2"',
        'style="--yuzi-variable-manager-node-indent: 12px;"',
    ]) assert.ok(html.includes(tok), `树状渲染缺少 ${tok}`);

    // Test normalizeDeleteTargets edge cases directly
    const f1 = interactionsSrc.match(/^function normalizeDeleteTarget\(target\) \{[\s\S]*?^\}/m)?.[0];
    const f2 = interactionsSrc.match(/^function normalizeDeleteTargets\(targets\) \{[\s\S]*?^\}/m)?.[0];
    assert.ok(f1 && f2);
    const normalizeDeleteTargets = new Function(`${f1}\n${f2}\nreturn normalizeDeleteTargets;`)();
    const paths = (arr) => normalizeDeleteTargets(arr.map((p) => ({ path: p }))).map((t) => t.path);
    assert.deepEqual(paths(['user.a.child', 'user.a']), ['user.a']);
    assert.deepEqual(paths(['user.b', 'user.a']), ['user.b', 'user.a']);
    assert.deepEqual(paths(['user.ab', 'user.a']), ['user.a', 'user.ab']);
    assert.deepEqual(normalizeDeleteTargets([
        { path: ' user.a ', kind: 'leaf', label: '旧', leafCount: 1 },
        { path: 'user.a', kind: 'object', label: '新', leafCount: 3 },
    ]), [{ path: 'user.a', kind: 'object', label: '新', leafCount: 3 }]);
    assert.deepEqual(paths(['root..leaf', 'root.']), ['root.']);
    assert.deepEqual(paths(['root.leaf', 'root.']), ['root.', 'root.leaf']);
    assert.deepEqual(paths(['.child', 'child', '..leaf', '.']), ['child', '.', '.child']);

    for (const cls of ['.vm-state-loading', '.vm-state-error', '.vm-state-unavailable', '.vm-tree-node', '.vm-object-title', '.vm-card-description', '.vm-object-collapsed > .vm-object-children']) {
        assert.ok(styleSrc.includes(cls), `CSS 缺少 ${cls}`);
    }
    assert.ok(!styleSrc.includes('.vm-sub-group-path'));
}

async function testMvuReadinessDisplayDataGuardAndTuplePreservation() {
    const api = await importModule('modules/variable-manager/variable-api.js');
    const { clearTavernHelperCache } = await importModule('modules/integration/tavern-helper-bridge.js');
    const { flattenToGroups, renderGroupsHtml } = await importModule('modules/variable-manager/flat-view.js');

    // 1. Waits for Mvu initialization & reads stat_data (never display_data)
    clearTavernHelperCache();
    let helperCalls = 0;
    let waitCalls = 0;
    const win = { TavernHelper: { getVariables() { helperCalls += 1; return { fallback: 'helper' }; } } };
    await withGlobals({
        window: win,
        waitGlobalInitialized: async (name) => {
            waitCalls += 1;
            assert.equal(name, 'Mvu');
            win.Mvu = { getMvuData: ({ message_id }) => ({ stat_data: { fromMvu: message_id }, display_data: { ignored: true } }) };
        },
    }, async () => {
        const res = await api.getFloorVariablesAsync(7, { timeoutMs: 20, retryIntervalMs: 1 });
        assert.equal(waitCalls, 1);
        assert.equal(helperCalls, 0);
        assert.equal(res.status, 'ready');
        assert.equal(res.isMvu, true);
        assert.deepEqual(res.data, { fromMvu: 7 });
        assert.equal(res.meta.source, 'mvu');
        assert.equal(res.meta.waitedMvu, true);
        assert.equal(res.meta.mvuInitiallyAvailable, false);
        assert.equal(res.meta.mvuAvailableAfterWait, true);
    });

    // 2. Falls back to TavernHelper when Mvu stays unavailable
    clearTavernHelperCache();
    delete win.Mvu;
    await withGlobals({ window: win, waitGlobalInitialized: async () => { waitCalls += 1; } }, async () => {
        const res = await api.getFloorVariablesAsync(8, { timeoutMs: 5, retryIntervalMs: 1 });
        assert.equal(res.status, 'ready');
        assert.equal(res.isMvu, false);
        assert.deepEqual(res.data, { fallback: 'helper' });
        assert.equal(res.meta.source, 'tavern-helper');
        assert.equal(res.meta.mvuAvailableAfterWait, false);
    });

    // 3. Non-display_data edit guard: empty stat_data + populated display_data NEVER returns display_data
    clearTavernHelperCache();
    await withGlobals({
        window: { Mvu: { getMvuData: () => ({ stat_data: {}, display_data: { onlyDisplay: 'forbidden' } }) } },
    }, async () => {
        const res = await api.getFloorVariablesAsync(9, { timeoutMs: 5, retryIntervalMs: 1 });
        assert.equal(res.status, 'empty');
        assert.equal(res.isMvu, true);
        assert.deepEqual(res.data, {});
        assert.equal(Object.hasOwn(res.data, 'onlyDisplay'), false, '绝不能把 display_data 当作可编辑变量树返回');
    });

    // 4. Tuple description preservation on setFloorVariable + MVU-only tuple decoding in flat-view
    const tupleMvuData = { stat_data: { hero: { hp: [100, '当前生命值'] } } };
    let persisted = null;
    await withGlobals({
        _: undefined,
        window: {
            Mvu: {
                getMvuData: () => tupleMvuData,
                async setMvuVariable(data, path, newValue) {
                    // Simulate MVU overwriting tuple with bare value
                    data.stat_data.hero.hp = newValue;
                },
                async replaceMvuData(nextData, scope) {
                    persisted = { nextData: structuredClone(nextData), scope };
                    return true;
                },
            },
        },
    }, async () => {
        const ok = await api.setFloorVariable(7, 'hero.hp', 80);
        assert.equal(ok, true);
        assert.deepEqual(persisted?.nextData?.stat_data?.hero?.hp, [80, '当前生命值'], 'setFloorVariable 必须保留 MVU tuple 字段说明');
        assert.deepEqual(persisted?.scope, { type: 'message', message_id: 7 });
    });

    const mvuGroups = flattenToGroups({ hero: { hp: [80, '当前生命值'] } }, { isMvu: true });
    const mvuLeaf = mvuGroups[0].nodes[0];
    assert.equal(mvuLeaf.value, 80);
    assert.equal(mvuLeaf.mvu?.isTupleLeaf, true);
    assert.equal(mvuLeaf.mvu?.description, '当前生命值');
    assert.equal(mvuLeaf.valueType, 'number');
    assert.ok(renderGroupsHtml(mvuGroups).includes('vm-card-description'));

    const plainGroups = flattenToGroups({ hero: { hp: [80, '当前生命值'] } }, { isMvu: false });
    assert.equal(plainGroups[0].nodes[0].valueType, 'array', '非 MVU 模式不得把二元数组误解释为 tuple');
}

async function testLifecycleDomDisconnectLoadingAndStaleGuards() {
    const routeRendererSrc = readSource('modules/phone-core/route-renderer.js');
    assert.ok(routeRendererSrc.includes('renderVariableManager(page, { renderToken });'));

    const env = installFakeDom();
    env.window.setTimeout = setTimeout;
    env.window.clearTimeout = clearTimeout;
    const htmlDesc = Object.getOwnPropertyDescriptor(env.FakeElement.prototype, 'innerHTML');
    const origCreate = env.document.createElement.bind(env.document);
    env.document.createElement = (tag) => origCreate(tag);

    // Build a page container whose innerHTML materializes .vm-content so index.js can write status/groups into it
    const makeVmHost = () => {
        const host = env.document.createElement('div');
        const content = env.document.createElement('div');
        content.className = 'vm-content';
        const badge = env.document.createElement('span');
        badge.className = 'vm-mvu-badge';
        const floor = env.document.createElement('span');
        floor.className = 'vm-floor-label';
        Object.defineProperty(host, 'innerHTML', {
            get() { return htmlDesc.get.call(this); },
            set(val) {
                htmlDesc.set.call(this, val);
                host.append(content, badge, floor);
            },
        });
        return { host, content };
    };

    try {
        const { renderVariableManager } = await importModule('modules/variable-manager/index.js');
        const { getPhoneCoreState, resetPhoneCoreState } = await importModule('modules/phone-core/state.js');
        const { clearTavernHelperCache } = await importModule('modules/integration/tavern-helper-bridge.js');
        const { bindVariableManagerInteractions } = await importModule('modules/variable-manager/interactions.js');
        const { createRuntimeScope } = await importModule('modules/runtime-manager.js');

        // 1. Mounts loading immediately; if disconnected or routeRenderToken changes during async wait, never writes stale data
        clearTavernHelperCache();
        resetPhoneCoreState();
        getPhoneCoreState().routeRenderToken = 42;
        const pendingMvu = createDeferred();
        env.window.getContext = () => ({ chatId: 'chat-vm', chat: [{ swipe_id: 0 }] });
        env.window.SillyTavern = { getContext: env.window.getContext };
        env.window.TavernHelper = { getLastMessageId: () => 0 };
        delete env.window.Mvu;
        await withGlobals({ waitGlobalInitialized: () => pendingMvu.promise }, async () => {
            const { host, content } = makeVmHost();
            env.document.body.appendChild(host);
            renderVariableManager(host, { renderToken: 42 });
            assert.match(content.innerHTML, /vm-state-loading/, '首开必须立即渲染 loading 状态');
            await flushMicrotasks(10);

            // Route navigates away (token changes) before MVU finishes initializing
            getPhoneCoreState().routeRenderToken = 43;
            env.window.Mvu = { getMvuData: () => ({ stat_data: { stale: 1 } }) };
            pendingMvu.resolve();
            await flushMicrotasks(20);
            assert.ok(!content.innerHTML.includes('stale'), '过期 routeRenderToken 不得回写旧页面');

            // Disconnected container also blocks stale load
            getPhoneCoreState().routeRenderToken = 50;
            const pendingMvu2 = createDeferred();
            globalThis.waitGlobalInitialized = () => pendingMvu2.promise;
            delete env.window.Mvu;
            const { host: host2, content: content2 } = makeVmHost();
            env.document.body.appendChild(host2);
            renderVariableManager(host2, { renderToken: 50 });
            await flushMicrotasks(10);
            host2.remove();
            env.window.Mvu = { getMvuData: () => ({ stat_data: { detachedLeak: 1 } }) };
            pendingMvu2.resolve();
            await flushMicrotasks(20);
            assert.ok(!content2.innerHTML.includes('detachedLeak'), 'DOM 断开后不得回写旧页面');
        });
        clearTavernHelperCache();

        // 2. Async save/delete completing after lifecycle becomes inactive must NOT toast or call refreshView
        const saveGate = createDeferred();
        env.window.Mvu = {
            getMvuData: () => ({ stat_data: { hero: { hp: 10 } } }),
            setMvuVariable: async () => saveGate.promise,
            replaceMvuData: async () => true,
        };
        let active = true;
        let staleRefreshes = 0;
        const page = env.document.createElement('div');
        env.document.body.appendChild(page);
        const editCard = env.document.createElement('div');
        editCard.className = 'vm-card vm-editing';
        editCard.setAttribute('data-var-path', 'hero.hp');
        editCard.setAttribute('data-var-type', 'number');
        const input = env.document.createElement('input');
        input.className = 'vm-edit-input';
        input.value = '99';
        const saveBtn = env.document.createElement('button');
        saveBtn.setAttribute('data-vm-action', 'save-edit');
        editCard.append(input, saveBtn);
        page.appendChild(editCard);

        const rt = createRuntimeScope('vm-stale-save');
        bindVariableManagerInteractions(page, {
            runtime: rt,
            lifecycle: { isActive: () => active },
            getMessageId: () => 0,
            refreshView: () => { staleRefreshes += 1; },
        });
        saveBtn.click();
        await flushMicrotasks(6);
        active = false;
        saveGate.resolve();
        await new Promise(setImmediate);
        assert.equal(staleRefreshes, 0, '保存 await 后页面失活不得触发 refreshView');
        assert.equal(page.querySelector('.vm-toast'), null, '保存 await 后页面失活不得弹出 toast');
        rt.dispose();
        resetPhoneCoreState();
    } finally {
        env.restore();
    }
}

runSuite('variable-manager-behavior', [
    ['MVU fallback delete across stat/display/delta layers', testMvuFallbackDeleteAcrossLayers],
    ['__misc__ virtual group expansion, dedup, empty & partial failure', testVirtualMiscGroupDelete],
    ['tree view structure, empty-object/array semantics & normalizeDeleteTargets', testTreeAndDeleteSemantics],
    ['MVU readiness wait, non-display_data edit guard & tuple preservation', testMvuReadinessDisplayDataGuardAndTuplePreservation],
    ['DOM disconnect, initial loading, route token & inactive save guard', testLifecycleDomDisconnectLoadingAndStaleGuards],
]);
