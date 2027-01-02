const {
    assert,
    importFresh,
    flushMicrotasks,
    createFakeClock,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

const MINIMAL_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function createBridgeFixture(overrides = {}) {
    const { createChatu8ImageBridge } = await importFresh('modules/integration/chatu8-image-bridge.js');
    const clock = createFakeClock(0);
    const emitted = [];
    let responseListener = null;
    let listenerRegistrations = 0;
    let unsubscribeCalls = 0;
    const bridge = createChatu8ImageBridge({
        async onEvent(eventName, listener) {
            listenerRegistrations += 1;
            responseListener = listener;
            return () => {
                unsubscribeCalls += 1;
            };
        },
        async triggerEvent(_eventName, payload) {
            emitted.push(payload);
        },
        setTimeoutImpl: clock.setTimeout,
        clearTimeoutImpl: clock.clearTimeout,
        ...overrides,
    });
    return {
        bridge,
        clock,
        emitted,
        getListener: () => responseListener,
        getRegistrations: () => listenerRegistrations,
        getUnsubscribes: () => unsubscribeCalls,
    };
}

async function createFileBridgeFixture(overrides = {}) {
    const { createImageFileBridge } = await importFresh('modules/integration/image-file-bridge.js');
    const requests = [];
    let contextReads = 0;
    const bridge = createImageFileBridge({
        getContext() {
            contextReads += 1;
            return {
                getRequestHeaders() {
                    return { 'Content-Type': 'application/json', 'X-Test-Context': String(contextReads) };
                },
            };
        },
        async fetchImpl(url, options) {
            requests.push({ url, options });
            return {
                ok: true,
                status: 200,
                async json() {
                    return { path: '/user/images/yuzi-phone-generated/example.png' };
                },
            };
        },
        ...overrides,
    });
    return { bridge, requests, getContextReads: () => contextReads };
}

// --- Chatu8 Bridge ---

async function testChatu8BridgeRegistersBeforeRequestAndUsesNullDimensions() {
    const { createChatu8ImageBridge } = await importFresh('modules/integration/chatu8-image-bridge.js');
    const calls = [];
    let responseListener = null;
    const bridge = createChatu8ImageBridge({
        async onEvent(eventName, listener) {
            calls.push(['listen', eventName]);
            responseListener = listener;
            return () => calls.push(['unlisten', eventName]);
        },
        async triggerEvent(eventName, payload) {
            calls.push(['emit', eventName, payload]);
            responseListener({
                id: payload.id,
                success: true,
                imageData: 'data:image/png;base64,QUJD',
                format: 'png',
            });
        },
        setTimeoutImpl: setTimeout,
        clearTimeoutImpl: clearTimeout,
    });

    const result = await bridge.requestImage({ id: 'request-001', prompt: 'portrait' }, { timeoutMs: 1000 });
    assert.deepEqual(calls.slice(0, 2), [
        ['listen', 'generate-image-response'],
        ['emit', 'generate-image-request', { id: 'request-001', prompt: 'portrait', width: null, height: null }],
    ]);
    assert.deepEqual(result, {
        ok: true,
        status: 'generated',
        requestId: 'request-001',
        imageData: 'data:image/png;base64,QUJD',
        format: 'png',
        prompt: '',
        change: '',
        isVideo: false,
    });
    bridge.dispose();
}

async function testChatu8BridgeTimesOutAndIgnoresLateResponse() {
    const triggered = createDeferred();
    const fixture = await createBridgeFixture({
        async triggerEvent() {
            triggered.resolve();
        },
    });
    const resultPromise = fixture.bridge.requestImage({ id: 'request-timeout', prompt: 'late image' }, { timeoutMs: 250 });

    await triggered.promise;
    assert.equal(fixture.clock.pendingCount(), 1, '请求必须注册独立超时器');

    await fixture.clock.advanceAsync(250);
    assert.deepEqual(await resultPromise, {
        ok: false,
        status: 'timeout',
        requestId: 'request-timeout',
        error: { code: 'generation-timeout' },
    });
    assert.equal(fixture.clock.pendingCount(), 0, '超时完成后不得残留计时器');

    fixture.getListener()({
        id: 'request-timeout',
        success: true,
        imageData: 'data:image/png;base64,TEFURQ==',
    });
    fixture.bridge.dispose();
}

async function testChatu8BridgeSeparatesConcurrentResponses() {
    const bothTriggered = createDeferred();
    const emitted = [];
    const fixture = await createBridgeFixture({
        async triggerEvent(_eventName, payload) {
            emitted.push(payload);
            if (emitted.length === 2) bothTriggered.resolve();
        },
    });

    let firstSettled = false;
    const firstPromise = fixture.bridge.requestImage({ id: 'request-a', prompt: 'first' }, { timeoutMs: 1000 }).then((r) => {
        firstSettled = true;
        return r;
    });
    const secondPromise = fixture.bridge.requestImage({ id: 'request-b', prompt: 'second' }, { timeoutMs: 1000 });

    await bothTriggered.promise;
    assert.equal(fixture.getRegistrations(), 1, '所有并发请求必须共享一个响应监听器');

    fixture.getListener()({
        id: 'request-b',
        success: true,
        imageData: 'data:image/webp;base64,QkJC',
        format: 'webp',
        prompt: 'second-result',
        change: 'variant-b',
    });
    assert.deepEqual(await secondPromise, {
        ok: true,
        status: 'generated',
        requestId: 'request-b',
        imageData: 'data:image/webp;base64,QkJC',
        format: 'webp',
        prompt: 'second-result',
        change: 'variant-b',
        isVideo: false,
    });
    assert.equal(firstSettled, false, 'B 的响应不得提前结束 A');

    fixture.getListener()({ id: 'request-a', success: false, error: 'provider failed' });
    assert.deepEqual(await firstPromise, {
        ok: false,
        status: 'failed',
        requestId: 'request-a',
        error: { code: 'generation-failed', detail: 'provider failed' },
    });
    assert.equal(fixture.clock.pendingCount(), 0, '并发请求全部结束后不得残留超时器');
    fixture.bridge.dispose();
}

async function testChatu8BridgeRejectsEmptyAndDuplicateRequestIds() {
    const emptyFixture = await createBridgeFixture();
    const emptyPromise = emptyFixture.bridge.requestImage({ id: '   ', prompt: 'portrait' }, { timeoutMs: 0 });
    await flushMicrotasks();
    await emptyFixture.clock.advanceAsync(0);
    assert.deepEqual(await emptyPromise, {
        ok: false,
        status: 'invalid-request',
        requestId: '',
        error: { code: 'invalid-request-id' },
    });
    assert.equal(emptyFixture.getRegistrations(), 0, '空 requestId 不得注册响应监听器');
    assert.equal(emptyFixture.emitted.length, 0, '空 requestId 不得发送生图请求');
    assert.equal(emptyFixture.clock.pendingCount(), 0, '空 requestId 不得创建超时器');
    emptyFixture.bridge.dispose();

    const listenerGate = createDeferred();
    let capturedListener = null;
    const dupFixture = await createBridgeFixture({
        async onEvent(_eventName, listener) {
            capturedListener = listener;
            await listenerGate.promise;
            return () => {};
        },
    });
    const firstPromise = dupFixture.bridge.requestImage({ id: 'request-duplicate', prompt: 'first' }, { timeoutMs: 1000 });
    const duplicatePromise = dupFixture.bridge.requestImage({ id: 'request-duplicate', prompt: 'second' }, { timeoutMs: 0 });
    await flushMicrotasks();
    listenerGate.resolve();
    await flushMicrotasks();

    assert.deepEqual(await duplicatePromise, {
        ok: false,
        status: 'duplicate-request',
        requestId: 'request-duplicate',
        error: { code: 'duplicate-request-id' },
    });
    assert.equal(dupFixture.emitted.length, 1, '重复 requestId 不得再次发送事件');
    assert.equal(dupFixture.clock.pendingCount(), 1, '重复 requestId 不得覆盖或新增 pending 超时器');

    capturedListener({ id: 'request-duplicate', success: true, imageData: 'data:image/png;base64,iVBORw0KGgo=' });
    assert.equal((await firstPromise).ok, true, '原请求仍应正常收到响应');
    assert.equal(dupFixture.clock.pendingCount(), 0, '原请求完成后必须清理自己的超时器');
    dupFixture.bridge.dispose();
}

async function testChatu8BridgeSilentNoopValidationAndDispose() {
    const noopFixture = await createBridgeFixture();
    const noopPromise = noopFixture.bridge.requestImage({ id: 'request-silent-noop', prompt: 'portrait' }, { timeoutMs: 250 });
    await flushMicrotasks();
    await noopFixture.clock.advanceAsync(250);
    assert.deepEqual(await noopPromise, {
        ok: false,
        status: 'timeout',
        requestId: 'request-silent-noop',
        error: { code: 'generation-timeout' },
    });
    assert.equal(noopFixture.emitted.length, 1, '生产事件桥静默降级时仍会发出一次请求并等待超时');
    assert.equal(noopFixture.clock.pendingCount(), 0);
    noopFixture.bridge.dispose();

    const fixture = await createBridgeFixture();
    const invalidPromise = fixture.bridge.requestImage({ id: 'request-invalid', prompt: 'invalid' }, { timeoutMs: 1000 });
    await flushMicrotasks();
    fixture.getListener()({ id: 'request-invalid', success: true, imageData: '' });
    assert.deepEqual(await invalidPromise, {
        ok: false,
        status: 'invalid-response',
        requestId: 'request-invalid',
        error: { code: 'missing-image-data' },
    });

    const cancelledPromise = fixture.bridge.requestImage({ id: 'request-cancelled', prompt: 'cancelled' }, { timeoutMs: 1000 });
    await flushMicrotasks();
    fixture.getListener()({ id: 'request-cancelled', success: false, cancelled: true, error: 'cancelled upstream' });
    assert.deepEqual(await cancelledPromise, {
        ok: false,
        status: 'cancelled',
        requestId: 'request-cancelled',
        error: { code: 'generation-cancelled', detail: 'cancelled upstream' },
    });

    const pendingPromise = fixture.bridge.requestImage({ id: 'request-dispose', prompt: 'pending' }, { timeoutMs: 1000 });
    await flushMicrotasks();
    assert.equal(fixture.emitted.length, 3);
    fixture.bridge.dispose();
    fixture.bridge.dispose();

    assert.deepEqual(await pendingPromise, {
        ok: false,
        status: 'disposed',
        requestId: 'request-dispose',
        error: { code: 'bridge-disposed' },
    });
    assert.equal(fixture.getUnsubscribes(), 1, 'dispose 必须只注销一次共享监听器');
    assert.equal(fixture.clock.pendingCount(), 0, 'dispose 必须清除所有 pending 超时器');
    assert.deepEqual(await fixture.bridge.requestImage({ id: 'request-after-dispose', prompt: 'ignored' }), {
        ok: false,
        status: 'disposed',
        requestId: 'request-after-dispose',
        error: { code: 'bridge-disposed' },
    });
    assert.equal(fixture.emitted.length, 3, 'dispose 后不得继续发出请求');
}

// --- Image File Bridge ---

async function testImageFileBridgeUploadBase64AndDelete() {
    // Data URL upload
    const dataUrlFixture = await createFileBridgeFixture();
    const uploaded = await dataUrlFixture.bridge.save({
        imageData: `data:image/png;base64,${MINIMAL_PNG_BASE64}`,
        folder: 'yuzi-phone-generated',
        filename: 'example',
        format: 'image',
    });
    assert.deepEqual(uploaded, {
        ok: true,
        status: 'stored',
        path: 'user/images/yuzi-phone-generated/example.png',
        format: 'png',
    });
    assert.equal(dataUrlFixture.getContextReads(), 1);
    assert.equal(dataUrlFixture.requests.length, 1);
    assert.equal(dataUrlFixture.requests[0].url, '/api/images/upload');
    assert.equal(dataUrlFixture.requests[0].options.method, 'POST');
    assert.deepEqual(dataUrlFixture.requests[0].options.headers, {
        'Content-Type': 'application/json',
        'X-Test-Context': '1',
    });
    assert.deepEqual(JSON.parse(dataUrlFixture.requests[0].options.body), {
        image: MINIMAL_PNG_BASE64,
        format: 'png',
        ch_name: 'yuzi-phone-generated',
        filename: 'example',
    });

    // Plain base64 + delete with fresh context reads
    const requests = [];
    const plainFixture = await createFileBridgeFixture({
        async fetchImpl(url, options) {
            requests.push({ url, options });
            if (url === '/api/images/upload') {
                return { ok: true, status: 200, async json() { return { path: 'user/images/yuzi-phone-generated/plain.png' }; } };
            }
            return { ok: true, status: 200 };
        },
    });
    const stored = await plainFixture.bridge.save({
        imageData: MINIMAL_PNG_BASE64,
        folder: 'yuzi-phone-generated',
        filename: 'plain',
    });
    assert.deepEqual(stored, {
        ok: true,
        status: 'stored',
        path: 'user/images/yuzi-phone-generated/plain.png',
        format: 'png',
    });
    const deleted = await plainFixture.bridge.delete({ path: stored.path });
    assert.deepEqual(deleted, { ok: true, status: 'deleted', path: stored.path });
    assert.equal(plainFixture.getContextReads(), 2, '上传和删除必须分别读取 fresh context');
    assert.equal(requests[1].url, '/api/images/delete');
    assert.equal(requests[1].options.method, 'POST');
    assert.deepEqual(requests[1].options.headers, {
        'Content-Type': 'application/json',
        'X-Test-Context': '2',
    });
    assert.deepEqual(JSON.parse(requests[1].options.body), { path: 'user/images/yuzi-phone-generated/plain.png' });
}

async function testImageFileBridgeRejectsInvalidImagesAndUnownedFolders() {
    let fetchCalls = 0;
    const rejectFixture = await createFileBridgeFixture({
        async fetchImpl() {
            fetchCalls += 1;
            throw new Error('invalid image data must not reach fetch');
        },
    });
    assert.deepEqual(
        await rejectFixture.bridge.save({
            imageData: 'data:text/plain;base64,SGVsbG8=',
            folder: 'yuzi-phone-generated',
            filename: 'invalid',
        }),
        { ok: false, status: 'invalid-image-data', error: { code: 'invalid-image-data' } },
    );
    assert.deepEqual(
        await rejectFixture.bridge.save({
            imageData: 'QUJD',
            format: 'png',
            folder: 'yuzi-phone-generated',
            filename: 'invalid',
        }),
        { ok: false, status: 'invalid-image-data', error: { code: 'invalid-image-data' } },
    );
    assert.equal(fetchCalls, 0, '非法 MIME 或缺少真实图片魔数时不得上传');

    // Owned folder boundary on response path and delete path
    const unownedResp = await createFileBridgeFixture({
        async fetchImpl(url, options) {
            unownedResp.requests.push({ url, options });
            return { ok: true, status: 200, async json() { return { path: 'user/images/other-feature/not-owned.png' }; } };
        },
    });
    assert.deepEqual(
        await unownedResp.bridge.save({ imageData: MINIMAL_PNG_BASE64, folder: 'yuzi-phone-generated', filename: 'owned' }),
        { ok: false, status: 'invalid-response', error: { code: 'invalid-image-path' } },
    );
    const unrelatedPath = 'user/images/other-feature/important.png';
    assert.deepEqual(
        await unownedResp.bridge.delete({ path: unrelatedPath }),
        { ok: false, status: 'invalid-path', path: unrelatedPath, error: { code: 'invalid-image-path' } },
    );
    assert.equal(unownedResp.requests.length, 1, '非小手机生图目录的删除请求不得发往服务器');

    // Default folder & destination restriction
    const defaultFolder = await createFileBridgeFixture({
        async fetchImpl(url, options) {
            defaultFolder.requests.push({ url, options });
            return { ok: true, status: 200, async json() { return { path: 'user/images/yuzi-phone-generated/default-folder.png' }; } };
        },
    });
    assert.equal((await defaultFolder.bridge.save({ imageData: MINIMAL_PNG_BASE64, filename: 'default-folder' })).ok, true);
    assert.equal(JSON.parse(defaultFolder.requests[0].options.body).ch_name, 'yuzi-phone-generated', '未传目录时也必须固定上传到小手机生图目录');
    assert.deepEqual(
        await defaultFolder.bridge.save({ imageData: MINIMAL_PNG_BASE64, folder: 'other-feature', filename: 'wrong-folder' }),
        { ok: false, status: 'invalid-destination', error: { code: 'invalid-image-folder' } },
    );
    assert.equal(defaultFolder.requests.length, 1, '不得向其他用户图片目录发起上传');
}

async function testImageFileBridgeRemoteDownloadHeadersAndFailureNormalization() {
    const sourceUrl = 'https://images.example.test/generated.png';
    const pngBuffer = Buffer.from(MINIMAL_PNG_BASE64, 'base64');
    const remoteRequests = [];
    const remoteFixture = await createFileBridgeFixture({
        async fetchImpl(url, options) {
            remoteRequests.push({ url, options });
            if (url === sourceUrl) {
                return {
                    ok: true,
                    status: 200,
                    url: sourceUrl,
                    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/png' : null) },
                    async arrayBuffer() {
                        return pngBuffer.buffer.slice(pngBuffer.byteOffset, pngBuffer.byteOffset + pngBuffer.byteLength);
                    },
                };
            }
            return { ok: true, status: 200, async json() { return { path: 'user/images/yuzi-phone-generated/remote.png' }; } };
        },
    });
    assert.deepEqual(
        await remoteFixture.bridge.save({ imageData: sourceUrl, folder: 'yuzi-phone-generated', filename: 'remote' }),
        { ok: true, status: 'stored', path: 'user/images/yuzi-phone-generated/remote.png', format: 'png' },
    );
    assert.deepEqual(remoteRequests[0], {
        url: sourceUrl,
        options: { method: 'GET', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' },
    });
    assert.equal(remoteFixture.getContextReads(), 1, '远程下载不得读取或携带 SillyTavern 请求头');
    assert.deepEqual(JSON.parse(remoteRequests[1].options.body), {
        image: MINIMAL_PNG_BASE64,
        format: 'png',
        ch_name: 'yuzi-phone-generated',
        filename: 'remote',
    });

    // Header failure normalization
    let headerFetchCalls = 0;
    const headerFail = await createFileBridgeFixture({
        getContext: () => ({ getRequestHeaders() { throw new Error('headers unavailable'); } }),
        async fetchImpl() {
            headerFetchCalls += 1;
            throw new Error('must not fetch without headers');
        },
    });
    assert.deepEqual(
        await headerFail.bridge.save({ imageData: MINIMAL_PNG_BASE64, folder: 'yuzi-phone-generated', filename: 'headers-failed' }),
        { ok: false, status: 'unavailable', error: { code: 'image-storage-unavailable' } },
    );
    const storedPath = 'user/images/yuzi-phone-generated/headers-failed.png';
    assert.deepEqual(
        await headerFail.bridge.delete({ path: storedPath }),
        { ok: false, status: 'unavailable', path: storedPath, error: { code: 'image-storage-unavailable' } },
    );
    assert.equal(headerFetchCalls, 0, '请求头读取失败后不得发起上传或删除请求');

    // Structured remote failures: CORS, wrong content-type, broken headers, fake magic
    const corsUrl = 'https://cross-origin.example.test/generated.png';
    let corsContextReads = 0;
    const corsFixture = await createFileBridgeFixture({
        getContext() {
            corsContextReads += 1;
            throw new Error('remote download must not read ST context');
        },
        async fetchImpl() {
            throw new TypeError('Failed to fetch');
        },
    });
    assert.deepEqual(
        await corsFixture.bridge.save({ imageData: corsUrl, folder: 'yuzi-phone-generated', filename: 'cors' }),
        { ok: false, status: 'remote-fetch-failed', sourceUrl: corsUrl, error: { code: 'remote-image-fetch-failed', reason: 'cors-or-network' } },
    );
    assert.equal(corsContextReads, 0);

    const wrongCtUrl = 'https://images.example.test/not-an-image';
    const wrongCt = await createFileBridgeFixture({
        fetchImpl: async () => ({ ok: true, status: 200, url: wrongCtUrl, headers: { get: () => 'text/html' } }),
    });
    assert.deepEqual(await wrongCt.bridge.save({ imageData: wrongCtUrl }), {
        ok: false,
        status: 'invalid-remote-image',
        sourceUrl: wrongCtUrl,
        error: { code: 'invalid-image-content-type', contentType: 'text/html' },
    });

    const brokenHdrUrl = 'https://images.example.test/broken-headers.png';
    const brokenHdr = await createFileBridgeFixture({
        fetchImpl: async () => ({ ok: true, status: 200, url: brokenHdrUrl, headers: { get() { throw new Error('broken headers'); } } }),
    });
    assert.deepEqual(await brokenHdr.bridge.save({ imageData: brokenHdrUrl }), {
        ok: false,
        status: 'invalid-remote-image',
        sourceUrl: brokenHdrUrl,
        error: { code: 'invalid-image-content-type', contentType: '' },
    });

    const fakeMagicUrl = 'https://images.example.test/fake.png';
    const fakeBuf = Buffer.from('not a real png', 'utf8');
    const fakeMagic = await createFileBridgeFixture({
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            url: fakeMagicUrl,
            headers: { get: () => 'image/png' },
            arrayBuffer: async () => fakeBuf.buffer.slice(fakeBuf.byteOffset, fakeBuf.byteOffset + fakeBuf.byteLength),
        }),
    });
    assert.deepEqual(await fakeMagic.bridge.save({ imageData: fakeMagicUrl }), {
        ok: false,
        status: 'invalid-remote-image',
        sourceUrl: fakeMagicUrl,
        error: { code: 'invalid-image-data' },
    });
}

// --- Combined Image Generation Service ---

async function testImageGenerationServiceFlowCompensationAndFailure() {
    const { createImageGenerationService } = await importFresh('modules/image-generation/service.js');

    // Happy path
    const generationCalls = [];
    const storageCalls = [];
    const happyService = createImageGenerationService({
        generator: {
            async requestImage(input, options) {
                generationCalls.push({ input, options });
                return {
                    ok: true,
                    status: 'generated',
                    requestId: input.id,
                    imageData: `data:image/png;base64,${MINIMAL_PNG_BASE64}`,
                    format: 'png',
                    prompt: input.prompt,
                    change: input.change,
                    isVideo: false,
                };
            },
            dispose() {},
        },
        imageFiles: {
            async save(input) {
                storageCalls.push(input);
                return { ok: true, status: 'stored', path: 'user/images/yuzi-phone-generated/qq-message-1.png', format: 'png' };
            },
            async delete() {
                throw new Error('not used');
            },
        },
        createRequestId: () => 'request-service-1',
        now: () => 1787517000000,
    });

    assert.deepEqual(
        await happyService.generateAndStore({
            prompt: '星野铃，银色长发，窗边自拍',
            negativePrompt: 'low quality',
            change: 'qq-message-1',
            timeoutMs: 1234,
            folder: 'yuzi-phone-generated',
            filename: 'qq-message-1',
        }),
        {
            ok: true,
            status: 'stored',
            requestId: 'request-service-1',
            path: 'user/images/yuzi-phone-generated/qq-message-1.png',
            format: 'png',
            prompt: '星野铃，银色长发，窗边自拍',
            change: 'qq-message-1',
            generatedAt: 1787517000000,
        },
    );
    assert.deepEqual(generationCalls, [{
        input: {
            id: 'request-service-1',
            prompt: '星野铃，银色长发，窗边自拍',
            width: null,
            height: null,
            negative_prompt: 'low quality',
            change: 'qq-message-1',
        },
        options: { timeoutMs: 1234 },
    }]);
    assert.deepEqual(storageCalls, [{
        imageData: `data:image/png;base64,${MINIMAL_PNG_BASE64}`,
        folder: 'yuzi-phone-generated',
        filename: 'qq-message-1',
        format: 'png',
    }]);
    happyService.dispose();

    // Compensate upload completed after dispose
    const saveGate = createDeferred();
    let compDisposeCalls = 0;
    const compDeleteCalls = [];
    const compService = createImageGenerationService({
        generator: {
            async requestImage(input) {
                return { ok: true, status: 'generated', requestId: input.id, imageData: `data:image/png;base64,${MINIMAL_PNG_BASE64}`, format: 'png' };
            },
            dispose() {
                compDisposeCalls += 1;
            },
        },
        imageFiles: {
            save: () => saveGate.promise,
            async delete(input) {
                compDeleteCalls.push(input);
                return { ok: true, status: 'deleted', path: input.path };
            },
        },
        createRequestId: () => 'request-dispose-upload',
    });
    const compPromise = compService.generateAndStore({
        prompt: 'dispose while uploading',
        folder: 'yuzi-phone-generated',
        filename: 'dispose-upload',
    });
    await flushMicrotasks();
    compService.dispose();
    saveGate.resolve({ ok: true, status: 'stored', path: 'user/images/yuzi-phone-generated/dispose-upload.png', format: 'png' });
    assert.deepEqual(await compPromise, {
        ok: false,
        status: 'disposed',
        requestId: 'request-dispose-upload',
        error: { code: 'service-disposed' },
    });
    assert.deepEqual(compDeleteCalls, [{ path: 'user/images/yuzi-phone-generated/dispose-upload.png' }], 'dispose 后才完成的上传必须立即补偿删除');
    assert.equal(compDisposeCalls, 1);

    // Stops on failure & delegates delete & idempotent dispose
    let failSaveCalls = 0;
    let failDisposeCalls = 0;
    const failDeleteCalls = [];
    const failService = createImageGenerationService({
        generator: {
            async requestImage(input) {
                return { ok: false, status: 'failed', requestId: input.id, error: { code: 'generation-failed' } };
            },
            dispose() {
                failDisposeCalls += 1;
            },
        },
        imageFiles: {
            async save() {
                failSaveCalls += 1;
                return { ok: true, status: 'stored', path: 'must-not-exist.png', format: 'png' };
            },
            async delete(input) {
                failDeleteCalls.push(input);
                return { ok: true, status: 'deleted', path: input.path };
            },
        },
        createRequestId: () => 'request-failed',
    });
    assert.deepEqual(
        await failService.generateAndStore({ prompt: 'failed prompt', folder: 'yuzi-phone-generated', filename: 'failed' }),
        { ok: false, status: 'failed', requestId: 'request-failed', error: { code: 'generation-failed' } },
    );
    assert.equal(failSaveCalls, 0, '生成失败后不得上传图片');
    assert.deepEqual(
        await failService.deleteStoredImage({ path: 'user/images/yuzi-phone-generated/old.png' }),
        { ok: true, status: 'deleted', path: 'user/images/yuzi-phone-generated/old.png' },
    );
    assert.deepEqual(failDeleteCalls, [{ path: 'user/images/yuzi-phone-generated/old.png' }]);
    failService.dispose();
    failService.dispose();
    assert.equal(failDisposeCalls, 1, '组合服务 dispose 必须幂等');
}

runSuite('image-generation-behavior', [
    ['chatu8 bridge registers listener before emitting and uses null dimensions', testChatu8BridgeRegistersBeforeRequestAndUsesNullDimensions],
    ['chatu8 bridge times out and ignores late responses', testChatu8BridgeTimesOutAndIgnoresLateResponse],
    ['chatu8 bridge separates concurrent responses over one shared listener', testChatu8BridgeSeparatesConcurrentResponses],
    ['chatu8 bridge rejects empty and duplicate pending requestIds', testChatu8BridgeRejectsEmptyAndDuplicateRequestIds],
    ['chatu8 bridge handles silent noop timeout, invalid/cancelled responses, and dispose', testChatu8BridgeSilentNoopValidationAndDispose],
    ['image file bridge uploads data URL, plain base64, and deletes with fresh context', testImageFileBridgeUploadBase64AndDelete],
    ['image file bridge rejects invalid images and enforces owned folder boundaries', testImageFileBridgeRejectsInvalidImagesAndUnownedFolders],
    ['image file bridge downloads remote HTTP image and normalizes header/remote errors', testImageFileBridgeRemoteDownloadHeadersAndFailureNormalization],
    ['image generation service generates/stores, compensates late upload on dispose, and stops on failure', testImageGenerationServiceFlowCompensationAndFailure],
]);
