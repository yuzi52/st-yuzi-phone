const {
    assert,
    importFresh,
    flushMicrotasks,
    createFakeClock,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

async function testImagePromptOutputFilterReusesQQTagSemantics() {
    const {
        filterImagePromptOutput,
        normalizeImagePromptOutputFilterSettings,
    } = await importFresh('modules/image-generation/prompt-output-filter.js');

    assert.deepEqual(
        normalizeImagePromptOutputFilterSettings({
            promptTranslationExtractTag: '<content>',
            promptTranslationExcludeTags: 'analysis、meta',
        }),
        {
            extractTag: 'content',
            excludeTags: ['analysis', 'meta'],
        },
    );

    assert.equal(
        filterImagePromptOutput(
            '<content>1girl, silver hair\n<analysis>internal</analysis></content>\n<meta>ignore</meta>',
            {
                extractTag: 'content',
                excludeTags: ['meta', 'analysis'],
            },
        ),
        '1girl, silver hair',
    );

    assert.equal(
        filterImagePromptOutput('1girl, silver hair', {
            extractTag: 'content',
            excludeTags: [],
        }),
        '1girl, silver hair',
        'missing extraction tag must preserve the full AI output',
    );
}

async function testTranslationMessageAdapterFiltersDisabledAndBlankEntries() {
    const { buildImagePromptTranslationMessages } = await importFresh(
        'modules/image-generation/prompt-translation-service.js',
    );

    assert.deepEqual(
        buildImagePromptTranslationMessages([
            {
                id: 'entry-1',
                name: '规则',
                role: 'system',
                content: '保留',
                enabled: true,
                triggerMode: 'always',
                triggerWords: '不会进入消息',
                andTriggerWords: '也不会进入消息',
            },
            {
                id: 'entry-2',
                name: '禁用',
                role: 'assistant',
                content: '丢弃',
                enabled: false,
            },
        ]),
        [{ role: 'system', content: '保留' }],
    );

    assert.deepEqual(
        buildImagePromptTranslationMessages([
            { role: 'system', content: '   ', enabled: true },
            { role: 'assistant', content: '', enabled: true },
            { role: 'user', content: '有效规则', enabled: true },
        ]),
        [{ role: 'user', content: '有效规则' }],
    );
}

async function testTranslationAppendsPromptWithoutInterpretingOutput() {
    const { createImagePromptTranslationService } = await importFresh(
        'modules/image-generation/prompt-translation-service.js',
    );
    const calls = [];
    const service = createImagePromptTranslationService({
        apiPresetResolver: async (id) => ({ id, apiKey: 'secret', model: 'translator' }),
        backend: {
            async generate(input) {
                calls.push(input);
                return {
                    content: '模型想返回什么都原样保留\n<not-a-tag>',
                    model: 'translator',
                };
            },
        },
    });

    const result = await service.translate({
        prompt: '小玉穿着白色连衣裙站在窗边',
        apiPresetId: 'api-1',
        messages: [{ role: 'system', content: '请转换' }],
        timeoutMs: 10_000,
    });

    assert.equal(calls.length, 1);
    assert.deepEqual(
        { preset: calls[0].preset, messages: calls[0].messages },
        {
            preset: { id: 'api-1', apiKey: 'secret', model: 'translator' },
            messages: [
                { role: 'system', content: '请转换' },
                { role: 'user', content: '小玉穿着白色连衣裙站在窗边' },
            ],
        },
    );
    assert.equal(typeof calls[0].signal?.aborted, 'boolean');
    assert.deepEqual(result, {
        ok: true,
        status: 'translated',
        content: '模型想返回什么都原样保留\n<not-a-tag>',
    });
}

async function testTranslationSkipsWhenApiOrEffectivePresetIsMissing() {
    const { createImagePromptTranslationService } = await importFresh(
        'modules/image-generation/prompt-translation-service.js',
    );
    let calls = 0;
    const service = createImagePromptTranslationService({
        apiPresetResolver: async () => null,
        backend: {
            async generate() {
                calls += 1;
                return { content: 'never' };
            },
        },
    });

    assert.deepEqual(
        await service.translate({
            prompt: '中文',
            apiPresetId: '',
            messages: [{ role: 'system', content: '规则' }],
        }),
        { ok: false, status: 'skipped', reason: 'api-preset-missing' },
    );
    assert.deepEqual(
        await service.translate({
            prompt: '中文',
            apiPresetId: 'api-1',
            messages: [],
        }),
        { ok: false, status: 'skipped', reason: 'image-preset-empty' },
    );
    assert.equal(calls, 0);
}

async function testTranslationFailureIsStructuredForCallerFallback() {
    const { createImagePromptTranslationService } = await importFresh(
        'modules/image-generation/prompt-translation-service.js',
    );
    const service = createImagePromptTranslationService({
        apiPresetResolver: async () => ({ id: 'api-1' }),
        backend: {
            async generate() {
                throw Object.assign(new Error('network down'), { code: 'network_failed' });
            },
        },
    });

    const result = await service.translate({
        prompt: '中文',
        apiPresetId: 'api-1',
        messages: [{ role: 'system', content: '规则' }],
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'failed');
    assert.equal(result.error.code, 'network_failed');
}

async function testTranslationTimeoutAbortsBackendAndIgnoresLateOutput() {
    const { createImagePromptTranslationService } = await importFresh(
        'modules/image-generation/prompt-translation-service.js',
    );
    const clock = createFakeClock();
    const backendResult = createDeferred();
    let requestSignal = null;
    const service = createImagePromptTranslationService({
        apiPresetResolver: async () => ({
            id: 'api-timeout',
            apiKey: 'secret',
            model: 'translator',
        }),
        backend: {
            async generate(input) {
                requestSignal = input.signal;
                return backendResult.promise;
            },
        },
        setTimeoutImpl: clock.setTimeout,
        clearTimeoutImpl: clock.clearTimeout,
    });

    const resultPromise = service.translate({
        prompt: '中文描述',
        apiPresetId: 'api-timeout',
        messages: [{ role: 'system', content: '只转换' }],
        timeoutMs: 1234,
    });
    await flushMicrotasks();

    assert.equal(clock.pendingCount(), 1);
    assert.equal(requestSignal?.aborted, false);

    clock.advance(1233);
    assert.equal(requestSignal.aborted, false);

    clock.advance(1);
    assert.equal(requestSignal.aborted, true);
    backendResult.resolve({ content: '迟到的任意输出' });

    assert.deepEqual(await resultPromise, {
        ok: false,
        status: 'timeout',
        error: {
            code: 'image-prompt-translation-timeout',
            message: '生图提示词转换超时',
        },
    });
}

async function testTranslationCancellationUsesCallerSignal() {
    const { createImagePromptTranslationService } = await importFresh(
        'modules/image-generation/prompt-translation-service.js',
    );
    const clock = createFakeClock();
    const controller = new AbortController();
    let requestSignal = null;
    const service = createImagePromptTranslationService({
        apiPresetResolver: async () => ({
            id: 'api-cancel',
            apiKey: 'secret',
            model: 'translator',
        }),
        backend: {
            async generate(input) {
                requestSignal = input.signal;
                return new Promise((_resolve, reject) => {
                    input.signal.addEventListener('abort', () => {
                        const error = new Error('请求已取消');
                        error.name = 'AbortError';
                        reject(error);
                    }, { once: true });
                });
            },
        },
        setTimeoutImpl: clock.setTimeout,
        clearTimeoutImpl: clock.clearTimeout,
    });

    const resultPromise = service.translate({
        prompt: '中文描述',
        apiPresetId: 'api-cancel',
        messages: [{ role: 'system', content: '只转换' }],
        signal: controller.signal,
    });
    await flushMicrotasks();

    controller.abort('scope-changed');
    assert.equal(requestSignal.aborted, true);

    assert.deepEqual(await resultPromise, {
        ok: false,
        status: 'cancelled',
        error: {
            code: 'image-prompt-translation-cancelled',
            message: '生图提示词转换已取消',
        },
    });
}

runSuite('image-prompt-contract', [
    ['output filter reuses QQ tag semantics', testImagePromptOutputFilterReusesQQTagSemantics],
    ['translation message adapter filters disabled and blank entries', testTranslationMessageAdapterFiltersDisabledAndBlankEntries],
    ['translation appends prompt without interpreting output', testTranslationAppendsPromptWithoutInterpretingOutput],
    ['translation skips when API or effective preset is missing', testTranslationSkipsWhenApiOrEffectivePresetIsMissing],
    ['translation failure is structured for caller fallback', testTranslationFailureIsStructuredForCallerFallback],
    ['translation timeout aborts backend and ignores late output', testTranslationTimeoutAbortsBackendAndIgnoresLateOutput],
    ['translation cancellation uses caller signal', testTranslationCancellationUsesCallerSignal],
]);
