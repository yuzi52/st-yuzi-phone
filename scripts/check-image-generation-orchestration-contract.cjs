const {
    assert,
    importFresh,
    readSource,
    runSuite,
} = require('./helpers/test-env.cjs');

function createSequenceClock(...moments) {
    const values = [...moments];
    return () => (values.length > 1 ? values.shift() : values[0]);
}

// --- Orchestration ---

async function createOrchestrator(overrides = {}) {
    const { createImageGenerationOrchestrator } = await importFresh(
        'modules/image-generation/orchestration.js',
    );
    const calls = { translations: [], generations: [] };
    const orchestrator = createImageGenerationOrchestrator({
        now: createSequenceClock(1_000),
        async translateImagePrompt(input) {
            calls.translations.push(input);
            return { ok: true, status: 'translated', content: 'translated prompt' };
        },
        async generateAndStore(input) {
            calls.generations.push(input);
            return {
                ok: true,
                status: 'generated',
                path: 'user/images/yuzi-phone-generated/test.png',
            };
        },
        ...overrides,
    });
    return { orchestrator, calls };
}

async function testGeneratesNaturalPromptWhenTranslationNotRequested() {
    const { orchestrator, calls } = await createOrchestrator();
    const result = await orchestrator.generate({
        naturalPrompt: '星野铃，坐在窗边',
        timeoutMs: 90_000,
        folder: 'yuzi-phone-generated',
        filename: 'qq-message-1',
    });

    assert.deepEqual(calls.translations, []);
    assert.deepEqual(calls.generations, [{
        prompt: '星野铃，坐在窗边',
        width: null,
        height: null,
        negativePrompt: '',
        change: '',
        timeoutMs: 90_000,
        folder: 'yuzi-phone-generated',
        filename: 'qq-message-1',
    }]);
    assert.equal(result.ok, true);
    assert.equal(result.naturalPrompt, '星野铃，坐在窗边');
    assert.equal(result.prompt, '星野铃，坐在窗边');
    assert.equal('aiOutput' in result, false);
}

async function testFiltersTranslatedPromptAndPassesRemainingTimeout() {
    const { orchestrator, calls } = await createOrchestrator({
        now: createSequenceClock(1_000, 1_000, 1_400, 1_400),
        async translateImagePrompt(input) {
            calls.translations.push(input);
            return {
                ok: true,
                status: 'translated',
                content: '<content>1girl, silver hair</content><analysis>ignore</analysis>',
            };
        },
    });

    const result = await orchestrator.generate({
        naturalPrompt: '星野铃，银色长发，坐在窗边',
        timeoutMs: 1_000,
        translation: { apiPresetId: 'api-1', imageGenerationPresetId: 'prompt-1' },
        filterSettings: {
            promptTranslationExtractTag: 'content',
            promptTranslationExcludeTags: 'analysis',
        },
    });

    assert.deepEqual(calls.translations, [{
        prompt: '星野铃，银色长发，坐在窗边',
        apiPresetId: 'api-1',
        imageGenerationPresetId: 'prompt-1',
        timeoutMs: 1_000,
    }]);
    assert.equal(calls.generations.length, 1);
    assert.equal(calls.generations[0].prompt, '1girl, silver hair');
    assert.equal(calls.generations[0].timeoutMs, 600);
    assert.equal(result.ok, true);
    assert.equal(result.naturalPrompt, '星野铃，银色长发，坐在窗边');
    assert.equal(result.prompt, '1girl, silver hair');
    assert.equal(result.aiOutput, '1girl, silver hair');
}

async function testFallsBackToNaturalPromptOnNormalTranslationFailure() {
    const { orchestrator, calls } = await createOrchestrator({
        async translateImagePrompt(input) {
            calls.translations.push(input);
            return { ok: false, status: 'failed', error: { code: 'translation-failed' } };
        },
    });

    const result = await orchestrator.generate({
        naturalPrompt: '星野铃，坐在窗边',
        timeoutMs: 90_000,
        translation: { apiPresetId: 'api-1', imageGenerationPresetId: 'prompt-1' },
    });

    assert.equal(result.ok, true);
    assert.equal(result.prompt, '星野铃，坐在窗边');
    assert.equal('aiOutput' in result, false);
    assert.equal(calls.generations.length, 1);
    assert.equal(calls.generations[0].prompt, '星野铃，坐在窗边');
}

async function testStopsBeforeGenerationOnTimeoutCancelOrBudgetExhaustion() {
    for (const status of ['timeout', 'cancelled']) {
        const { orchestrator, calls } = await createOrchestrator({
            async translateImagePrompt(input) {
                calls.translations.push(input);
                return { ok: false, status, error: { code: `translation-${status}` } };
            },
        });
        const result = await orchestrator.generate({
            naturalPrompt: '星野铃，坐在窗边',
            timeoutMs: 90_000,
            translation: { apiPresetId: 'api-1', imageGenerationPresetId: 'prompt-1' },
        });
        assert.equal(result.ok, false);
        assert.equal(result.status, status);
        assert.equal(result.error.code, `translation-${status}`);
        assert.equal(calls.generations.length, 0);
    }

    const exhausted = await createOrchestrator({ now: createSequenceClock(1_000, 1_000, 2_000) });
    const exhaustedResult = await exhausted.orchestrator.generate({
        naturalPrompt: '星野铃，坐在窗边',
        timeoutMs: 1_000,
        translation: { apiPresetId: 'api-1', imageGenerationPresetId: 'prompt-1' },
    });
    assert.equal(exhaustedResult.ok, false);
    assert.equal(exhaustedResult.status, 'timeout');
    assert.deepEqual(exhaustedResult.error, {
        code: 'image-generation-timeout',
        message: '图片生成总超时',
    });
    assert.equal(exhausted.calls.generations.length, 0);
}

async function testNormalizesGeneratorFailureAndRejectsEmptyFilteredPrompt() {
    const failing = await createOrchestrator({
        async generateAndStore() {
            throw new Error('provider offline');
        },
    });
    assert.deepEqual(
        await failing.orchestrator.generate({ naturalPrompt: '星野铃，坐在窗边', timeoutMs: 90_000 }),
        {
            ok: false,
            status: 'failed',
            error: { code: 'image-generation-failed' },
            naturalPrompt: '星野铃，坐在窗边',
            prompt: '星野铃，坐在窗边',
        },
    );

    const emptyFiltered = await createOrchestrator({
        async translateImagePrompt(input) {
            emptyFiltered.calls.translations.push(input);
            return {
                ok: true,
                status: 'translated',
                content: '<think>只有思考过程，没有正式提示词</think>',
            };
        },
    });
    const emptyResult = await emptyFiltered.orchestrator.generate({
        naturalPrompt: '星野铃，坐在窗边',
        timeoutMs: 90_000,
        translation: { apiPresetId: 'api-1', imageGenerationPresetId: 'prompt-1' },
        filterSettings: { promptTranslationExcludeTags: 'think' },
    });
    assert.equal(emptyFiltered.calls.translations.length, 1);
    assert.equal(emptyFiltered.calls.generations.length, 0, '过滤后提示词为空时不得调用付费生图接口');
    assert.equal(emptyResult.ok, false);
    assert.equal(emptyResult.status, 'failed');
    assert.equal(emptyResult.reason, 'empty-image-prompt');
    assert.equal(emptyResult.error?.code, 'empty-image-prompt');
    assert.equal(emptyResult.naturalPrompt, '星野铃，坐在窗边');
    assert.equal(emptyResult.prompt, '');
    assert.equal(emptyResult.aiOutput, '');
}

// --- Runtime Wiring ---

async function testPhoneRuntimeReadsMappingsBlocksDisabledAndWiresQQ() {
    const { createPhoneImageGenerationRuntime } = await importFresh('modules/image-generation/runtime.js');
    const rawData = {
        sheet_people: {
            name: '角色资料',
            orderNo: 1,
            content: [
                ['姓名', '外貌'],
                ['星野铃', '银色长发'],
            ],
        },
    };
    const roleMappings = [{
        mappingId: 'mapping-1',
        sheetKey: 'sheet_people',
        tableNameSnapshot: '角色资料',
        nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
        promptColumns: [{ columnIndex: 1, headerSnapshot: '外貌' }],
    }];
    const generationCalls = [];
    const deletionCalls = [];
    const runtime = createPhoneImageGenerationRuntime({
        getPhoneSettings: () => ({
            imageGeneration: { enabled: true, timeoutMs: 135_000, roleMappings },
        }),
        tableReader: async () => rawData,
        imageGenerationService: {
            async generateAndStore(input) {
                generationCalls.push(input);
                return { ok: true, status: 'stored', path: 'user/images/yuzi-phone-generated/qq-test.png' };
            },
            async deleteStoredImage(input) {
                deletionCalls.push(input);
                return { ok: true, status: 'deleted', path: input.path };
            },
        },
    });

    const composition = await runtime.composeCharacterImagePrompt({
        explicitNames: ['星野铃'],
        description: '坐在窗边',
        scanDescription: true,
    });
    assert.equal(composition.prompt, '星野铃，银色长发，坐在窗边');

    const generated = await runtime.generateAndStore({
        prompt: composition.prompt,
        timeoutMs: 1,
        width: null,
        height: null,
    });
    assert.equal(generated.ok, true);
    assert.deepEqual(generationCalls, [{
        prompt: '星野铃，银色长发，坐在窗边',
        provider: 'chatu8',
        timeoutMs: 1,
        width: null,
        height: null,
    }]);

    await runtime.deleteStoredImage({ path: 'user/images/yuzi-phone-generated/qq-test.png' });
    assert.deepEqual(deletionCalls, [{ path: 'user/images/yuzi-phone-generated/qq-test.png' }]);

    let disabledCalls = 0;
    const disabledRuntime = createPhoneImageGenerationRuntime({
        getPhoneSettings: () => ({
            imageGeneration: { enabled: false, timeoutMs: 300_000, roleMappings: [] },
        }),
        tableReader: async () => ({}),
        imageGenerationService: {
            async generateAndStore() {
                disabledCalls += 1;
                return { ok: true };
            },
            async deleteStoredImage() {
                return { ok: true };
            },
        },
    });
    assert.deepEqual(await disabledRuntime.generateAndStore({ prompt: '测试' }), {
        ok: false,
        status: 'disabled',
        error: { code: 'image-generation-disabled' },
    });
    assert.equal(disabledCalls, 0);

    const { createQQV2DefaultProductionRuntime } = await importFresh('modules/qq-v2/runtime/default-runtime.js');
    const adapter = {
        composeCharacterImagePrompt() {},
        generateAndStore() {},
        deleteStoredImage() {},
    };
    let capturedOptions = null;
    const expectedRuntime = { marker: 'runtime' };
    const qqRuntime = createQQV2DefaultProductionRuntime({
        host: { marker: 'host' },
        logger: { marker: 'logger' },
        stateStore: { marker: 'state-store' },
        imageGenerationRuntime: adapter,
        createProductionRuntime(options) {
            capturedOptions = options;
            return expectedRuntime;
        },
    });
    assert.equal(qqRuntime, expectedRuntime);
    assert.equal(capturedOptions.imageGenerationService, adapter);
    assert.equal(await capturedOptions.composeCharacterImagePrompt({ description: '测试' }), undefined);
    assert.equal(capturedOptions.host.marker, 'host');
    assert.equal(capturedOptions.logger.marker, 'logger');
    assert.equal(capturedOptions.stateStore.marker, 'state-store');

    const settingsRender = readSource('modules/settings-app/render.js');
    assert.match(settingsRender, /sharedImageGenerationService/u, '设置测试生图必须复用统一的底层智慧姬生图服务');
    assert.doesNotMatch(
        settingsRender,
        /const sharedImageGenerationService = createImageGenerationService\(\)/u,
        '设置页不能再私自创建第二套所谓 shared 服务',
    );
}

// --- Stable Ownership ---

function createOwnershipMemoryStore() {
    const records = new Map();
    const calls = [];
    return {
        calls,
        async read(key) {
            calls.push(['read', key]);
            const record = records.get(key);
            return record ? structuredClone(record) : null;
        },
        async write(record) {
            calls.push(['write', record.key]);
            records.set(record.key, structuredClone(record));
            return structuredClone(record);
        },
        async remove(key) {
            calls.push(['remove', key]);
            records.delete(key);
        },
    };
}

function makeOwnershipTargetInput(overrides = {}) {
    return {
        chatScope: 'chat:alpha',
        physicalTable: 'sheet_square',
        identityFields: ['帖子 ID', '作者'],
        identityValues: ['  post-42 ', ' Alice '],
        canvas: 'cover',
        ...overrides,
    };
}

async function createOwnershipService(store) {
    const mod = await importFresh('modules/image-generation/stable-image-ownership.js');
    return {
        ...mod,
        service: mod.createStableImageOwnershipService({ store, now: () => 1_800_000_000_000 }),
    };
}

async function testStableOwnershipCreateCommitAndReplace() {
    const store = createOwnershipMemoryStore();
    const { createStableImageOwnershipTarget, service } = await createOwnershipService(store);
    const target = createStableImageOwnershipTarget(makeOwnershipTargetInput());

    assert.deepEqual(target, {
        chatScope: 'chat:alpha',
        physicalTable: 'sheet_square',
        identityRule: ['帖子 ID', '作者'],
        identityValues: ['post-42', 'Alice'],
        canvas: 'cover',
        key: '["yuzi-stable-image-ownership/v1","chat:alpha","sheet_square",["帖子 ID","作者"],["post-42","Alice"],"cover"]',
    });

    const begun = await service.beginReplacement({
        target,
        identityCandidates: [
            ['post-42', 'Alice'],
            ['post-42', 'Bob'],
            ['duplicated-elsewhere', 'Same'],
            ['duplicated-elsewhere', 'Same'],
        ],
    });
    assert.equal(begun.ok, true);
    assert.equal(begun.previousImagePath, '');

    const saved = await service.commitReplacement({
        ticket: begun.ticket,
        imagePath: 'user/images/yuzi-phone-generated/post-42-cover.png',
        async recheckOwnership(rechecked) {
            assert.deepEqual(rechecked, target);
            return true;
        },
    });
    assert.deepEqual(saved, {
        ok: true,
        status: 'replaced',
        previousImagePath: '',
        record: {
            ...target,
            imagePath: 'user/images/yuzi-phone-generated/post-42-cover.png',
            savedAt: 1_800_000_000_000,
        },
    });
    assert.deepEqual(await service.read(makeOwnershipTargetInput({ identityValues: ['post-42', 'Alice'] })), saved.record);
    assert.equal(store.calls.some(([op]) => op === 'remove'), false, '成功保存默认不删除文件或旧归属');

    // Retains old image on failure, replaces on retry
    const next = await service.beginReplacement({ target, identityCandidates: [target.identityValues] });
    assert.equal(next.previousImagePath, 'user/images/yuzi-phone-generated/post-42-cover.png');
    assert.equal((await service.read(target)).imagePath, 'user/images/yuzi-phone-generated/post-42-cover.png', '开始新请求不能提前丢弃旧图');

    const failed = await service.commitReplacement({
        ticket: next.ticket,
        imagePath: '',
        recheckOwnership: async () => true,
    });
    assert.equal(failed.ok, false);
    assert.equal((await service.read(target)).imagePath, 'user/images/yuzi-phone-generated/post-42-cover.png', '失败不能覆盖旧图');

    const retry = await service.beginReplacement({ target, identityCandidates: [target.identityValues] });
    const replaced = await service.commitReplacement({
        ticket: retry.ticket,
        imagePath: 'user/images/yuzi-phone-generated/new.png',
        recheckOwnership: async () => true,
    });
    assert.equal(replaced.previousImagePath, 'user/images/yuzi-phone-generated/post-42-cover.png');
    assert.equal((await service.read(target)).imagePath, 'user/images/yuzi-phone-generated/new.png');
    assert.equal(store.calls.some(([op]) => op === 'remove'), false, '替换成功默认也不删除原文件');
}

async function testStableOwnershipValidationCanvasAndScopeInvalidation() {
    const store = createOwnershipMemoryStore();
    const {
        createStableImageOwnershipTarget,
        validateStableImageOwnershipTarget,
        service,
    } = await createOwnershipService(store);

    const normalTarget = createStableImageOwnershipTarget(makeOwnershipTargetInput());
    assert.deepEqual(
        validateStableImageOwnershipTarget({
            target: normalTarget,
            identityCandidates: [normalTarget.identityValues, ['other', 'same'], ['other', 'same']],
        }),
        { ok: true, target: normalTarget },
        '作者设置期可先独立验证当前内容，而不受其他内容重复影响',
    );
    const unrelatedDuplicate = await service.beginReplacement({
        target: normalTarget,
        identityCandidates: [normalTarget.identityValues, ['other', 'same'], ['other', 'same']],
    });
    assert.equal(unrelatedDuplicate.ok, true, '其他内容的重复标识不应禁用当前目标');

    assert.deepEqual(
        await service.beginReplacement({
            target: makeOwnershipTargetInput({ identityValues: ['post-43', '   '] }),
            identityCandidates: [['post-43', '']],
        }),
        { ok: false, status: 'invalid-target', reason: 'identity-empty' },
    );
    assert.deepEqual(
        await service.beginReplacement({
            target: makeOwnershipTargetInput({ identityValues: ['post-44', 'Alice'] }),
            identityCandidates: [['post-44', 'Alice'], [' post-44 ', ' Alice '], ['post-42', 'Alice']],
        }),
        { ok: false, status: 'invalid-target', reason: 'identity-duplicate' },
    );
    assert.equal(store.calls.some(([op]) => op === 'write'), false, '无效目标不能写入或干扰其他归属');

    // Separate canvases + ticket invalidation + recheck rejection
    const cover = createStableImageOwnershipTarget(makeOwnershipTargetInput({ canvas: 'cover' }));
    const gallery = createStableImageOwnershipTarget(makeOwnershipTargetInput({ canvas: 'gallery' }));
    assert.notEqual(cover.key, gallery.key, '同一内容的不同画布必须拥有独立归属');

    const first = await service.beginReplacement({ target: cover, identityCandidates: [cover.identityValues] });
    const later = await service.beginReplacement({ target: cover, identityCandidates: [cover.identityValues] });
    assert.deepEqual(
        await service.commitReplacement({
            ticket: first.ticket,
            imagePath: 'user/images/yuzi-phone-generated/late.png',
            recheckOwnership: async () => true,
        }),
        { ok: false, status: 'stale', reason: 'ticket-invalid' },
    );

    service.invalidate(cover);
    assert.deepEqual(
        await service.commitReplacement({
            ticket: later.ticket,
            imagePath: 'user/images/yuzi-phone-generated/invalidated.png',
            recheckOwnership: async () => true,
        }),
        { ok: false, status: 'stale', reason: 'ticket-invalid' },
    );

    const galleryTicket = await service.beginReplacement({ target: gallery, identityCandidates: [gallery.identityValues] });
    assert.deepEqual(
        await service.commitReplacement({
            ticket: galleryTicket.ticket,
            imagePath: 'user/images/yuzi-phone-generated/gallery.png',
            recheckOwnership: async () => false,
        }),
        { ok: false, status: 'stale', reason: 'ownership-changed' },
    );
    assert.equal(await service.read(cover), null);
    assert.equal(await service.read(gallery), null);

    // Chat scope invalidation isolates other chats
    const alpha = createStableImageOwnershipTarget(makeOwnershipTargetInput());
    const beta = createStableImageOwnershipTarget(makeOwnershipTargetInput({ chatScope: 'chat:beta' }));
    const alphaTicket = await service.beginReplacement({ target: alpha, identityCandidates: [alpha.identityValues] });
    const betaTicket = await service.beginReplacement({ target: beta, identityCandidates: [beta.identityValues] });

    service.invalidateChatScope('chat:alpha');
    assert.deepEqual(
        await service.commitReplacement({
            ticket: alphaTicket.ticket,
            imagePath: 'user/images/yuzi-phone-generated/alpha.png',
            recheckOwnership: async () => true,
        }),
        { ok: false, status: 'stale', reason: 'ticket-invalid' },
    );
    const betaResult = await service.commitReplacement({
        ticket: betaTicket.ticket,
        imagePath: 'user/images/yuzi-phone-generated/beta.png',
        recheckOwnership: async () => true,
    });
    assert.equal(betaResult.ok, true, '切换/销毁一个聊天不得误伤其他聊天的进行中请求');
}

// --- Presets Resource Contract ---

const VALID_PRESET_SOURCE = {
    衣装转换: {
        entries: [
            {
                id: 'entry-1',
                name: '规则',
                role: 'system',
                content: '只输出目标格式',
                enabled: true,
                triggerMode: 'always',
                triggerWords: '',
                andTriggerWords: '',
            },
            {
                id: 'entry-2',
                name: '暂时关闭',
                role: 'assistant',
                content: '这条仍然需要被导出保留',
                enabled: false,
                triggerMode: 'always',
                triggerWords: '',
                andTriggerWords: '',
            },
        ],
    },
};

async function createPresetResourceHarness(existingStateStore = null) {
    const [{ createQQV2SharedResourceStorage, createMemoryQQV2StateStore }, { createQQV2ResourceService }] = await Promise.all([
        importFresh('modules/qq-v2/storage/state-store.js'),
        importFresh('modules/qq-v2/resources/service.js'),
    ]);
    let serial = 0;
    const stateStore = existingStateStore || createMemoryQQV2StateStore();
    const storage = createQQV2SharedResourceStorage({ stateStore });
    const service = createQQV2ResourceService({
        storage,
        cryptoApi: {
            randomUUID() {
                serial += 1;
                return `preset-${serial}`;
            },
        },
    });
    return { service, stateStore };
}

async function testImageGenerationPresetImportExportAndDelete() {
    const { service } = await createPresetResourceHarness();
    assert.deepEqual(await service.listImageGenerationPresets(), []);

    const imported = await service.importImageGenerationPresets(VALID_PRESET_SOURCE);
    assert.equal(imported.length, 1);
    assert.equal(imported[0].name, '衣装转换');
    assert.equal(imported[0].id, 'preset-1');
    assert.deepEqual(imported[0].entries, VALID_PRESET_SOURCE['衣装转换'].entries);

    const selected = await service.getImageGenerationPreset(imported[0].id);
    assert.deepEqual(selected, imported[0]);
    assert.notEqual(selected.entries, imported[0].entries);
    assert.deepEqual(await service.exportImageGenerationPreset(imported[0].id), VALID_PRESET_SOURCE);

    const secondImport = await service.importImageGenerationPresets({
        ...VALID_PRESET_SOURCE,
        空预设: { entries: [] },
    });
    assert.deepEqual(secondImport.map((item) => item.name), ['衣装转换 (copy)', '空预设']);
    assert.deepEqual(
        (await service.listImageGenerationPresets()).map((item) => item.name),
        ['衣装转换', '衣装转换 (copy)', '空预设'],
    );

    assert.equal(await service.deleteImageGenerationPreset(imported[0].id), true);
    assert.equal(await service.getImageGenerationPreset(imported[0].id), null);
    assert.equal(await service.deleteImageGenerationPreset(imported[0].id), false);
}

async function testImageGenerationPresetDefaultsSharedCopiesAndAtomicValidation() {
    // Defaults optional fields
    const minimal = await createPresetResourceHarness();
    const [defaulted] = await minimal.service.importImageGenerationPresets({
        最小预设: { entries: [{ role: 'user', content: '把最后追加的中文内容转换为目标格式' }] },
    });
    assert.deepEqual(defaulted, {
        id: 'preset-1',
        name: '最小预设',
        entries: [{
            id: '',
            name: '',
            role: 'user',
            content: '把最后追加的中文内容转换为目标格式',
            enabled: true,
            triggerMode: 'always',
            triggerWords: '',
            andTriggerWords: '',
        }],
    });

    // Shared storage & immutable export copies
    const first = await createPresetResourceHarness();
    const [imported] = await first.service.importImageGenerationPresets(VALID_PRESET_SOURCE);
    const second = await createPresetResourceHarness(first.stateStore);
    const listed = await second.service.listImageGenerationPresets();
    assert.deepEqual(listed, [imported]);
    assert.notEqual(listed[0].entries, imported.entries);
    assert.notEqual(listed[0].entries[0], imported.entries[0]);

    const exported = await second.service.exportImageGenerationPreset(imported.id);
    exported['衣装转换'].entries[0].content = '外部修改不得回写资源';
    assert.equal((await second.service.getImageGenerationPreset(imported.id)).entries[0].content, '只输出目标格式');

    // Atomic rejection of invalid imports (bad role, non-st-chatu8 doc, unknown keys, wrong types)
    const atomic = await createPresetResourceHarness();
    await atomic.service.importImageGenerationPresets(VALID_PRESET_SOURCE);
    await assert.rejects(
        () => atomic.service.importImageGenerationPresets({
            合法: { entries: [] },
            非法: { entries: [{ id: 'bad', name: '坏角色', role: 'tool', content: '拒绝' }] },
        }),
        (error) => error?.code === 'invalid_image_generation_preset_import',
    );
    await assert.rejects(
        () => atomic.service.importImageGenerationPresets({
            presets: [{ name: 'QQ 风格不支持', messages: [{ role: 'system', content: '不要导入' }] }],
        }),
        (error) => error?.code === 'invalid_image_generation_preset_import',
    );
    assert.deepEqual((await atomic.service.listImageGenerationPresets()).map((item) => item.name), ['衣装转换']);

    const strictCheck = await createPresetResourceHarness();
    for (const invalidSource of [
        { 未知字段: { entries: [], extra: true } },
        { 错误消息块: { entries: [{ role: 'system', content: '内容', enabled: 'true' }] } },
        { 错误消息块字段: { entries: [{ role: 'system', content: '内容', unexpected: '必须拒绝' }] } },
    ]) {
        await assert.rejects(
            () => strictCheck.service.importImageGenerationPresets(invalidSource),
            (error) => error?.code === 'invalid_image_generation_preset_import',
        );
    }
    assert.deepEqual(await strictCheck.service.listImageGenerationPresets(), []);
}

runSuite('image-generation-orchestration-contract', [
    ['orchestration generates natural prompt without translation', testGeneratesNaturalPromptWhenTranslationNotRequested],
    ['orchestration filters translated prompt and passes remaining timeout', testFiltersTranslatedPromptAndPassesRemainingTimeout],
    ['orchestration falls back to natural prompt on normal translation failure', testFallsBackToNaturalPromptOnNormalTranslationFailure],
    ['orchestration stops on translation timeout, cancel, or budget exhaustion', testStopsBeforeGenerationOnTimeoutCancelOrBudgetExhaustion],
    ['orchestration normalizes failure and blocks empty filtered prompt', testNormalizesGeneratorFailureAndRejectsEmptyFilteredPrompt],
    ['runtime wiring reads mappings, blocks disabled master switch, and wires QQ', testPhoneRuntimeReadsMappingsBlocksDisabledAndWiresQQ],
    ['stable ownership creates, commits, retains on failure, and replaces', testStableOwnershipCreateCommitAndReplace],
    ['stable ownership validates targets, separates canvases, and isolates scopes', testStableOwnershipValidationCanvasAndScopeInvalidation],
    ['preset resource round-trips st-chatu8 shape, copy names, and delete', testImageGenerationPresetImportExportAndDelete],
    ['preset resource defaults fields, clones exports, and rejects invalid atomically', testImageGenerationPresetDefaultsSharedCopiesAndAtomicValidation],
]);
