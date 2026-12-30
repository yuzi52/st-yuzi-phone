const fs = require('fs');
const path = require('path');
const { extractFunctionBody } = require('./helpers/source-functions.cjs');

const root = path.resolve(__dirname, '..');
const files = {
    routeRenderer: 'modules/phone-core/route-renderer.js',
    render: 'modules/phone-theater/render.js',
    interactions: 'modules/phone-theater/interactions.js',
};

function read(relativePath) {
    return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function assert(condition, message) {
    if (!condition) {
        throw new Error(message);
    }
}

function assertOrdered(haystack, tokens, label) {
    let cursor = -1;
    tokens.forEach((token) => {
        const next = haystack.indexOf(token, cursor + 1);
        assert(next !== -1, `${label} 缺少片段：${token}`);
        assert(next > cursor, `${label} 片段顺序错误：${token}`);
        cursor = next;
    });
}

const sources = Object.fromEntries(Object.entries(files).map(([key, relativePath]) => [key, read(relativePath)]));
const routeRenderer = sources.routeRenderer;
const render = sources.render;
const interactions = sources.interactions;

assert(
    /async function loadRouteRenderer\s*\(\s*route\s*,\s*renderToken(?:\s*,[^)]*)?\)/.test(routeRenderer)
        && /const routeRenderer\s*=\s*await loadRouteRenderer\(\s*route\s*,\s*renderToken(?:\s*,[^)]*)?\);/.test(routeRenderer),
    'route-renderer 必须把 renderToken 传入 loadRouteRenderer，不能让 theater 自己猜 route token',
);
assert(
    routeRenderer.includes('renderTheaterScene(page, sceneId, { renderToken });'),
    'theater route 必须把 renderToken 显式传给 renderTheaterScene',
);

const lifecycleBody = extractFunctionBody(
    render,
    'createTheaterLifecycleContext',
    /function\s+createTheaterLifecycleContext\s*\([^)]*\)\s*{/
);
assert(lifecycleBody.includes('const renderToken = normalizeRenderToken(options.renderToken);'), 'theater lifecycle 必须读取 options.renderToken');
assert(lifecycleBody.includes('phoneRuntime.isDisposed()'), 'theater lifecycle 必须检查 phoneRuntime.isDisposed()');
assert(lifecycleBody.includes('!container.isConnected'), 'theater lifecycle 必须检查 container.isConnected');
assert(lifecycleBody.includes('container.__phoneTheaterSceneState?.sceneId !== expectedSceneId'), 'theater lifecycle 必须检查 sceneId 未漂移');
assert(lifecycleBody.includes('getPhoneCoreState().routeRenderToken !== renderToken'), 'theater lifecycle 必须检查 routeRenderToken 未过期');

const renderSceneBody = extractFunctionBody(
    render,
    'renderTheaterScene',
    /export\s+function\s+renderTheaterScene\s*\([^)]*\)\s*{/
);
assert(renderSceneBody.includes('export function renderTheaterScene(container, sceneId, options = {})'), 'renderTheaterScene 必须接收 options');
assertOrdered(renderSceneBody, [
    'const lifecycle = options.lifecycle || createTheaterLifecycleContext(container, state.sceneId, options);',
    'if (!lifecycle.isActive()) return;',
    'container.innerHTML = buildTheaterScenePageHtml(viewModel, uiState);',
    'lifecycle,',
], 'renderTheaterScene');
assert(renderSceneBody.includes('if (!lifecycle.isActive()) return;\n        renderTheaterScene(container, state.sceneId, nextRenderOptions);'), 'renderCurrentScene 必须在重渲染前检查 lifecycle');

assert(interactions.includes('function isTheaterInteractionActive(container, options = {})'), 'interactions 必须定义 active guard');
assert(interactions.includes('function requestRenderIfActive(container, options)'), 'interactions 必须定义 render active helper');
assert(interactions.includes('function showToastIfActive(container, options, message, isError = false)'), 'interactions 必须定义 toast active helper');
assert(interactions.includes('lifecycle: options.lifecycle,'), 'scene bindInteractions context 必须传递 lifecycle');

const executeBody = extractFunctionBody(
    interactions,
    'executeConfirmedDelete',
    /async\s+function\s+executeConfirmedDelete\s*\([^)]*\)\s*{/
);
assertOrdered(executeBody, [
    'if (!isTheaterInteractionActive(container, options)) return;',
    'state.deleting = true;',
    'requestRenderIfActive(container, options);',
    'if (!isTheaterInteractionActive(container, options)) return;',
    'state.deleting = false;',
], 'executeConfirmedDelete success/failure lifecycle');
assert(!executeBody.includes('requestRender(options);'), 'executeConfirmedDelete await 链路不能裸 requestRender');
assert(!executeBody.includes('showToast(container,'), 'executeConfirmedDelete await 链路不能裸 showToast');
assertOrdered(executeBody, [
    "console.error('[YuziPhone] Theater delete failed:', error);",
    'if (!isTheaterInteractionActive(container, options)) return;',
    'state.deleting = false;',
    'requestRenderIfActive(container, options);',
    "showToastIfActive(container, options, t(\"删除失败：执行过程中发生异常\"), true);",
], 'executeConfirmedDelete catch lifecycle');

const confirmBody = extractFunctionBody(
    interactions,
    'confirmDelete',
    /function\s+confirmDelete\s*\([^)]*\)\s*{/
);
assert(confirmBody.includes('if (!isTheaterInteractionActive(container, options)) return;'), 'confirmDelete 必须在打开确认弹窗前检查 active');
assert(confirmBody.includes("showToastIfActive(container, options, t(\"请先选择要删除的内容\"), true);"), 'confirmDelete 空选择 toast 必须 active-only');
assert(confirmBody.includes('() => executeConfirmedDelete(container, options)'), '确认弹窗回调必须进入 executeConfirmedDelete，让延迟确认再次检查 active');

['setDeleteMode', 'selectAllCurrent', 'clearSelection', 'toggleSelection'].forEach((name) => {
    const body = extractFunctionBody(interactions, name, new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*{`));
    assert(body.includes('if (!isTheaterInteractionActive(container, options)) return;'), `${name} 必须在写 state 前检查 active`);
    assert(body.includes('requestRenderIfActive(container, options);'), `${name} 必须 active-only render`);
});

const switchTableBody = extractFunctionBody(
    interactions,
    'switchTheaterTable',
    /function\s+switchTheaterTable\s*\([^)]*\)\s*{/
);
assert(switchTableBody.includes('if (!isTheaterInteractionActive(container, options)) return;'), 'Theater 表切换必须在读取状态前检查 active');
assert(switchTableBody.includes('blocked: state.deleteManageMode || state.deleting'), 'Theater 表切换必须在删除管理态和删除中阻断');
assert(switchTableBody.includes('isActive: () => isTheaterInteractionActive(container, options)'), 'Theater 表切换发布 replace 前必须再次检查 lifecycle');

async function checkDeleteAfterNavigation() {
    const { FakeElement, installFakeDom } = require('./helpers/qq-ui-fixture.cjs');
    const { createDeferred } = require('./helpers/deferred.cjs');
    const { bindTheaterSceneInteractions } = await import('../modules/phone-theater/interactions.js');
    const document = installFakeDom();
    global.Element = global.HTMLElement = FakeElement;
    global.CustomEvent ??= class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
    // 模拟 DOM 不解析 innerHTML，只补上确认框里实际可点的按钮。
    class DialogElement extends FakeElement {
        set innerHTML(html) {
            for (const [, className] of html.matchAll(/<button[^>]* class="([^"]+)"/g)) {
                const button = new FakeElement('button');
                button.className = className;
                this.append(button);
            }
        }
    }
    document.createElement = tag => new DialogElement(tag);
    const pending = createDeferred();
    let reads = 0;
    let writes = 0;
    let updates = 0;
    Object.assign(window, {
        setTimeout, clearTimeout,
        dispatchEvent() { updates++; },
        AutoCardUpdaterAPI: {
            exportTableAsJson() {
                reads++;
                return { sheet_posts: { name: '广场表', content: [['帖子ID'], ['A']] } };
            },
            deleteRow() { writes++; return pending.promise; },
        },
    });
    const container = new FakeElement();
    container._rootConnected = true;
    const target = new FakeElement('button');
    target.dataset.action = 'theater-confirm-delete';
    container.append(target);
    let active = true;
    let renders = 0;
    const state = { deleteManageMode: true, selectedKeys: new Set(['post:0:A']) };
    bindTheaterSceneInteractions(container, {
        sceneId: 'square', state, lifecycle: { isActive: () => active }, render() { renders++; },
    });
    const confirm = async () => {
        await container.dispatch('click', { target });
        return container.querySelector('.phone-confirm-dialog-confirm');
    };
    const oldConfirm = await confirm();
    active = false;
    await oldConfirm.click();
    assert(reads === 0 && renders === 0, '已离页的确认框不能提交删除');
    active = true;
    await (await confirm()).click();
    await new Promise(setImmediate);
    assert(reads === 1 && writes === 1, `确认一次应读取一次最新表并提交一次，实际读取 ${reads} 次，提交 ${writes} 次`);
    const beforeLeaving = renders;
    active = false;
    pending.resolve(true);
    await new Promise(setImmediate);
    assert(updates === 1, '离页后已提交的删除仍要通知表更新');
    assert(renders === beforeLeaving && state.selectedKeys.has('post:0:A') && !container.querySelector('.phone-toast'),
        '离页后禁止更新旧页面、修改选择或弹出提示');
}

checkDeleteAfterNavigation().then(() => console.log('[theater-lifecycle-check] 检查通过')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
console.log('- OK | route token 显式传入 theater render');
console.log('- OK | theater render 组合检查 route token、runtime、container 与 sceneId');
console.log('- OK | 删除确认入口与 await 后 UI 回写受 lifecycle guard 保护');
console.log('- OK | 同步删除管理交互不在 inactive 旧容器上写 state/render');
console.log('- OK | Theater 表切换受管理态与 lifecycle 双重保护');
