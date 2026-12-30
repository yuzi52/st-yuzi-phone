const assert = require('node:assert/strict');
const { FakeElement, installFakeDom, createFakeFacade } = require('./helpers/qq-ui-fixture.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

async function openLibrary({ observe, read }) {
    global.HTMLElement = global.Element = FakeElement;
    installFakeDom();
    if (observe) window.IntersectionObserver = global.IntersectionObserver = observe;
    const { createQQApp } = await import('../modules/qq-v2/ui/app.js');
    const { createQQRouteLifecycle } = await import('../modules/qq-v2/ui/route-lifecycle.js');
    const { facade } = createFakeFacade();
    const released = [];
    facade.query.imageLibrary = async ({ library }) => ({
        ok: true, assets: library === 'avatar' ? ['a', 'b', 'c', 'd', 'e', 'f'].map(assetId => ({ assetId })) : [],
    });
    facade.query.stickers = async () => ({ ok: true, stickers: [{ stickerId: 's' }] });
    facade.query.mediaRender = ({ assetId }) => read(assetId);
    facade.query.stickerRender = ({ stickerId }) => read(stickerId);
    facade.intent.releaseMediaRender = ({ leaseId }) => released.push('media-' + leaseId);
    facade.intent.releaseStickerRender = ({ leaseId }) => released.push('sticker-' + leaseId);
    const page = new FakeElement();
    page._rootConnected = true;
    let visible = true, activity;
    const route = createQQRouteLifecycle({
        page, facade, createApp: options => createQQApp({ ...options, getSettings: () => ({}) }),
        isVisible: () => visible, subscribeActivity(callback) { activity = callback; },
    });
    assert.equal(await route.mount(), true);
    const click = async selector => {
        const target = page.querySelector(selector);
        assert.ok(target, selector);
        await page.dispatch('click', { target });
        await nextTurn();
    };
    await click('[data-qq-tab="settings"]');
    await click('[data-qq-settings="image-library"]');
    return {
        page, released, destroy: route.destroy, back: () => click('[data-qq-back]'),
        async show(value) { visible = value; activity(); await nextTurn(); },
    };
}

const picture = id => ({ ok: true, render: { url: 'blob:' + id, leaseId: id } });

async function checkFallback() {
    const view = await openLibrary({ read: async id => picture(id) });
    const images = view.page.querySelectorAll('img');
    assert.deepEqual(images.map(img => img.src), ['blob:a', 'blob:b', 'blob:c', 'blob:d', 'blob:e', 'blob:f', 'blob:s'],
        '没有可见性观察器时，页面挂载前排队的首批图片与表情也要显示');
    assert.ok(images.every(img => img.decoding === 'async'));
    view.destroy();
    await nextTurn();
    assert.deepEqual(view.released.sort(), ['media-a', 'media-b', 'media-c', 'media-d', 'media-e', 'media-f', 'sticker-s']);
}

class Viewport {
    constructor(notify, options) {
        Viewport.latest = this;
        this.notify = notify;
        this.options = options;
        this.targets = new Set();
    }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); }
    show(targets, isIntersecting = true) {
        this.notify(targets.map(target => ({ target, isIntersecting })));
    }
}

async function checkScrolling() {
    const reads = [];
    const view = await openLibrary({ observe: Viewport, read(id) {
        const task = createDeferred();
        reads.push({ ...task, id });
        return task.promise;
    } });
    const first = Viewport.latest;
    assert.deepEqual(first.options, { root: view.page.querySelector('.yuzi-qq-secondary-scroll'), rootMargin: '180px 0px', threshold: 0.01 });
    first.show([...first.targets], false);
    await nextTurn();
    assert.equal(reads.length, 0, '屏外图片不读取');
    await view.show(false);
    assert.equal(first.targets.size, 0, '隐藏手机时断开观察');
    await view.show(true);
    const visible = Viewport.latest;
    const targets = [...visible.targets];
    assert.equal(targets.length, 7, '重新打开手机后，未加载的图片和表情仍能随滚动显示');
    visible.show(targets);
    visible.show(targets);
    await nextTurn();
    assert.deepEqual(reads.map(r => r.id), ['a', 'b', 'c', 'd'], '最多同时读取四张图');
    reads[0].reject(new Error('模拟损坏图片'));
    await nextTurn();
    assert.equal(reads[4].id, 'e', '一张失败不阻塞后续图片');
    reads[1].resolve(picture('b'));
    await nextTurn();
    assert.equal(targets[1].src, 'blob:b');
    assert.equal(reads[5].id, 'f');
    await view.back();
    assert.equal(visible.targets.size, 0);
    reads.slice(2).forEach(r => r.resolve(picture(r.id)));
    await nextTurn();
    assert.equal(reads.length, 6, '返回后丢弃排队的表情');
    assert.ok(targets.slice(2).every(img => !img.src), '离页后迟到的图片不再显示');
    assert.deepEqual(view.released.sort(), ['media-b', 'media-c', 'media-d', 'media-e', 'media-f']);
    view.destroy();
}

async function checkCancellation() {
    const { createLibraryLoader } = await import('../modules/utils/observers.js');
    const loader = createLibraryLoader({ root: new FakeElement(), rootMargin: '100px', threshold: 0 });
    const nodes = Array.from({ length: 8 }, () => new FakeElement());
    const started = [];
    const gate = createDeferred();
    nodes.forEach(node => loader.loadWhenVisible(node, target => {
        started.push(target);
        return gate.promise;
    }));
    const viewport = Viewport.latest;
    assert.equal(viewport.options.threshold, 0);
    loader.cancel(nodes[0]);
    viewport.show(nodes);
    await nextTurn();
    assert.deepEqual(started, nodes.slice(1, 5));
    loader.cancel(nodes[5]);
    gate.resolve();
    await nextTurn();
    assert.deepEqual(started, [...nodes.slice(1, 5), ...nodes.slice(6)], '排队后取消的缩略图不再读取');
    loader.dispose();
    loader.loadWhenVisible(nodes[0], () => started.push(nodes[0]));
    assert.equal(viewport.targets.size, 0, '离页后不得重新监听旧视图');
}

async function checkProfilePicker() {
    const { createProfileImages } = await import('../modules/qq-v2/ui/profile-images.js');
    const { createProfilePages } = await import('../modules/qq-v2/ui/profile-pages.js');
    const { createRenderLeaseCoordinator } = await import('../modules/qq-v2/ui/render-lease-coordinator.js');
    const { registerPhoneTemporaryLayerHost } = await import('../modules/phone-core/shell-temporary-layer-host.js');
    const host = new FakeElement();
    host._rootConnected = true;
    const unregister = registerPhoneTemporaryLayerHost(host);
    // 模拟设置弹层模板里的容器和按钮。
    class SheetElement extends FakeElement {
        set innerHTML(html) {
            for (const [, name, classes] of html.matchAll(/<(div|button) [^>]*?class="([^"]+)"/g)) {
                this.append(Object.assign(new FakeElement(name), { className: classes }));
            }
        }
    }
    document.createElement = tag => new SheetElement(tag);
    const { facade } = createFakeFacade();
    facade.query.imageLibrary = async () => ({ ok: true, assets: ['a', 'b', 'c'].map(assetId => ({ assetId })) });
    const gate = createDeferred();
    const reads = [], released = [];
    const leases = createRenderLeaseCoordinator({
        acquire(id) { reads.push(id); return gate.promise; },
        release(render) { released.push(render.leaseId); },
    });
    let epoch = 1;
    const picker = createProfileImages({
        facade, profiles: createProfilePages({ facade }), profileLibraryRenderLeases: leases,
        isActive: token => token === epoch, getRenderEpoch: () => epoch, clearOverlay() {}, closeEmojiPanel() {}, report: assert.fail,
    });
    picker.openMenu({ dataset: { qqProfileAssetMenu: 'avatarFrameAssetId', qqProfileFieldOwner: 'current' } });
    await nextTurn();
    assert.deepEqual(reads, [], '打开资料选图弹层不应读取整个分区');
    const viewport = Viewport.latest;
    assert.equal(viewport.options.root, host.querySelector('.phone-ios-sheet-body'));
    const last = host.querySelectorAll('button').at(-1);
    epoch += 1;
    viewport.show([...viewport.targets].slice(-1));
    await nextTurn();
    assert.deepEqual(reads, ['c'], '手机隐藏再显示后，仍打开的选图弹层可以继续滚动加载');
    await host.querySelector('.phone-ios-sheet-done').click();
    gate.resolve(picture('c').render);
    await nextTurn();
    assert.equal(viewport.targets.size, 0);
    assert.ok(!last.querySelector('img').src);
    assert.deepEqual(released, ['c']);
    await leases.dispose();
    unregister();
}

async function main() {
    await checkFallback();
    await checkScrolling();
    await checkCancellation();
    await checkProfilePicker();
    console.log('[qq-image-library-lazy-load-contract] passed');
}

main().catch(error => {
    console.error('[qq-image-library-lazy-load-contract] failed', error);
    process.exitCode = 1;
});
