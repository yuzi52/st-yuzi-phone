const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDeferred } = require('./helpers/deferred.cjs');

async function checkReplacedImage(createCoordinator) {
    const first = createDeferred();
    const released = [];
    const newer = { leaseId: 'new', url: 'blob:new' };
    let attempt = 0;
    const coordinator = createCoordinator({
        acquire: () => ++attempt === 1 ? first.promise : newer,
        release: render => released.push(render.leaseId),
    });
    const oldView = coordinator.begin();
    const pending = oldView.load('same-id');
    await coordinator.invalidate('same-id');
    const next = coordinator.begin();
    assert.equal(await next.load('same-id'), newer);
    await next.commit();
    first.reject(new Error('旧图读取失败'));
    await assert.rejects(pending, /旧图读取失败/);
    await oldView.abort();
    assert.equal(next.peek('same-id'), newer, '旧请求迟到的失败不能清掉同编号新图');
    await coordinator.dispose();
    assert.deepEqual(released, ['new']);
}

async function main() {
    const { createRenderLeaseCoordinator } = await import('../modules/qq-v2/ui/render-lease-coordinator.js');
    await checkReplacedImage(createRenderLeaseCoordinator);
    let acquireCount = 0;
    const released = [];
    const coordinator = createRenderLeaseCoordinator({
        async acquire(key) {
            acquireCount += 1;
            return { leaseId: `lease-${acquireCount}`, url: `blob:${key}:${acquireCount}` };
        },
        async release(render) {
            released.push(render.leaseId);
        },
    });

    const first = coordinator.begin();
    const firstAvatar = await first.load('avatar-a');
    await first.commit();
    assert.equal(acquireCount, 1);
    assert.deepEqual(released, [], 'the mounted render retains its visible object URL');

    const second = coordinator.begin();
    assert.equal(second.peek('avatar-a'), firstAvatar, 'the next render reuses the mounted avatar synchronously');
    assert.deepEqual(released, [], 'the former DOM lease survives until the successor commits');
    await second.commit();
    assert.equal(acquireCount, 1, 'an unchanged asset does not acquire a second Blob URL');

    const stale = coordinator.begin();
    await stale.load('unused-background');
    await stale.abort();
    assert.deepEqual(released, ['lease-2'], 'an aborted render releases only its unmounted resources');

    const empty = coordinator.begin();
    await empty.commit();
    assert.deepEqual(released, ['lease-2', 'lease-1'], 'the old visible lease releases after a successor stops using it');

    await coordinator.dispose();

    let delayedAcquireCount = 0;
    const delayedReleased = [];
    const delayedCoordinator = createRenderLeaseCoordinator({
        async acquire(key) {
            delayedAcquireCount += 1;
            return { leaseId: `delayed-${key}`, url: `blob:${key}` };
        },
        async release(render) {
            delayedReleased.push(render.leaseId);
        },
    });
    const delayed = delayedCoordinator.begin();
    assert.equal(delayed.peek('lazy-image'), null, 'lazy images reserve their key without acquiring a Blob URL');
    await delayed.commit();
    const delayedRender = await delayed.load('lazy-image');
    assert.equal(delayedRender.url, 'blob:lazy-image', 'a committed visible render may load its reserved key later');
    assert.equal(delayedAcquireCount, 1);
    assert.deepEqual(delayedReleased, [], 'the delayed visible lease remains mounted');
    const delayedEmpty = delayedCoordinator.begin();
    await delayedEmpty.commit();
    assert.deepEqual(delayedReleased, ['delayed-lazy-image'], 'the next render releases a delayed lease it no longer uses');
    const abortedDelayed = delayedCoordinator.begin();
    abortedDelayed.peek('never-load');
    await abortedDelayed.abort();
    assert.equal(await abortedDelayed.load('never-load'), null, 'an aborted render can never acquire delayed media');
    assert.equal(delayedAcquireCount, 1);
    await delayedCoordinator.dispose();

    acquireCount = 0;
    released.length = 0;
    const cachedCoordinator = createRenderLeaseCoordinator({
        cacheLimit: 2,
        async acquire(key) {
            acquireCount += 1;
            return { leaseId: `cached-${key}-${acquireCount}`, url: `blob:${key}:${acquireCount}` };
        },
        async release(render) {
            released.push(render.leaseId);
        },
    });
    const cachedFirst = cachedCoordinator.begin();
    const avatarA = await cachedFirst.load('avatar-a');
    await cachedFirst.commit();
    const cachedEmpty = cachedCoordinator.begin();
    await cachedEmpty.commit();
    const cachedReturn = cachedCoordinator.begin();
    assert.equal(cachedReturn.peek('avatar-a'), avatarA,
        'a bounded cache keeps a recently hidden avatar available for a synchronous return render');
    await cachedReturn.commit();
    const cachedNext = cachedCoordinator.begin();
    await cachedNext.load('avatar-b');
    await cachedNext.load('avatar-c');
    await cachedNext.commit();
    const cachedNextEmpty = cachedCoordinator.begin();
    await cachedNextEmpty.commit();
    assert.equal(released.includes(avatarA.leaseId), true, 'the least-recent idle avatar is released at the cache limit');
    await cachedCoordinator.invalidate(['avatar-b']);
    assert.equal(released.some((leaseId) => leaseId.startsWith('cached-avatar-b-')), true,
        'invalidating a deleted avatar releases its cached object URL immediately');
    await cachedCoordinator.dispose();

    const appSource = fs.readFileSync(path.resolve('modules/qq-v2/ui/app.js'), 'utf8');
    assert.match(appSource, /const backgroundRenderLeases = createMediaRenderLeaseCoordinator\(facade, \{ cacheLimit: 8, decodeImage: true \}\)/,
        'chat and profile backgrounds keep a small independent render cache');
    assert.match(appSource, /background:\s*backgroundRenderLeases\.begin\(\)/,
        'every QQ render session receives the background cache lease');
    assert.match(appSource, /leaseSessionFor\(token\)\?\.background/g,
        'chat and profile background surfaces consume the dedicated lease session');
    assert.match(appSource, /const bubbleRenderLeases = createMediaRenderLeaseCoordinator\(facade, \{ cacheLimit: 24 \}\)/,
        'chat bubbles keep a small independent render cache');
    assert.match(appSource, /bubbles:\s*bubbleRenderLeases\.begin\(\)/,
        'every QQ render session receives the bubble cache lease');
    const visuals = fs.readFileSync(path.resolve('modules/qq-v2/ui/chat-visuals.js'), 'utf8');
    assert.match(visuals, /leaseSessionFor\(token\)\?\.bubbles/g,
        'message bubbles consume the dedicated bubble lease session');
    assert.match(appSource, /const profileLibraryRenderLeases = createMediaRenderLeaseCoordinator\(facade, \{ cacheLimit: 24 \}\)/,
        'profile library pickers use an independent bounded render cache');
    const pickerSource = fs.readFileSync(path.resolve('modules/qq-v2/ui/profile-images.js'), 'utf8');
    assert.match(pickerSource, /profileLibraryRenderLeases\.begin\(\)/,
        'profile library pickers must reserve their own render session');
    assert.doesNotMatch(pickerSource, /leaseSessionFor\(renderEpoch\)\?\.media/,
        'profile library pickers must not use a committed page media session');
    console.log('[qq-render-lease-coordinator] passed');
}

main().catch((error) => {
    console.error('[qq-render-lease-coordinator] failed');
    console.error(error);
    process.exitCode = 1;
});
