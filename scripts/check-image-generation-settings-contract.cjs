const {
    assert,
    importFresh,
    flushMicrotasks,
    createFakeClock,
    runSuite,
} = require('./helpers/test-env.cjs');
const { FakeElement, FakeEvent } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

// --- 1. Settings Schema & Service Contract ---

const EXPECTED_DEFAULTS = {
    enabled: false,
    provider: 'chatu8',
    qqEnabled: true,
    theaterEnabled: { square: false, forum: false, live: false },
    timeoutMs: 300_000,
    roleMappings: [],
    tableDisplayEnabledBySheetKey: {},
    promptTranslationEnabled: false,
    promptTranslationApiPresetId: '',
    promptTranslationPresetId: '',
    promptTranslationExtractTag: '',
    promptTranslationExcludeTags: [],
};

async function testSchemaDefaultsLimitsAndFacadeExports() {
    const [
        { IMAGE_GENERATION_DEFAULTS, IMAGE_GENERATION_LIMITS, defaultSettings, normalizeImageGenerationSettings, validateSetting, validateSettings },
        settings,
    ] = await Promise.all([
        importFresh('modules/settings/schema.js'),
        importFresh('modules/settings.js'),
    ]);

    assert.deepEqual(IMAGE_GENERATION_DEFAULTS, EXPECTED_DEFAULTS);
    assert.deepEqual(validateSettings({}).imageGeneration, IMAGE_GENERATION_DEFAULTS);

    const normalized = normalizeImageGenerationSettings({
        enabled: 'true',
        timeoutMs: '999999999',
        roleMappings: [],
        unknownRootKey: 'drop',
    });
    assert.deepEqual(normalized, { ...EXPECTED_DEFAULTS, enabled: true, timeoutMs: 1_800_000 });
    assert.deepEqual(validateSetting('imageGeneration', normalized), { valid: true, value: normalized });
    assert.equal(normalizeImageGenerationSettings({ enabled: true, provider: 'baibai' }).provider, 'baibai');
    assert.equal(normalizeImageGenerationSettings({ enabled: true }).provider, 'chatu8', '旧开关沿用智慧姬');

    // Bounded limits & default reference isolation
    const manyMappings = Array.from({ length: IMAGE_GENERATION_LIMITS.roleMappings + 5 }, (_, idx) => ({
        mappingId: `mapping-${idx}`,
        sheetKey: `sheet_${idx}`,
        tableNameSnapshot: '表'.repeat(IMAGE_GENERATION_LIMITS.tableNameLength + 5),
        nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
        promptColumns: Array.from({ length: IMAGE_GENERATION_LIMITS.promptColumns + 5 }, (_, col) => ({
            columnIndex: col,
            headerSnapshot: `字段${col}`,
        })),
    }));
    const bounded = normalizeImageGenerationSettings({ roleMappings: manyMappings });
    assert.equal(bounded.roleMappings.length, IMAGE_GENERATION_LIMITS.roleMappings);
    assert.equal(bounded.roleMappings[0].promptColumns.length, IMAGE_GENERATION_LIMITS.promptColumns);
    assert.equal(bounded.roleMappings[0].tableNameSnapshot.length, IMAGE_GENERATION_LIMITS.tableNameLength);

    const defaultResult = validateSetting('imageGeneration', null);
    defaultResult.value.roleMappings.push({
        mappingId: 'must-not-leak',
        sheetKey: '',
        tableNameSnapshot: '',
        nameColumn: { columnIndex: -1, headerSnapshot: '' },
        promptColumns: [],
    });
    assert.deepEqual(defaultSettings.imageGeneration.roleMappings, []);

    assert.equal(typeof settings.normalizeImageGenerationSettings, 'function');
    assert.deepEqual(settings.IMAGE_GENERATION_DEFAULTS, EXPECTED_DEFAULTS);
    assert.equal(settings.IMAGE_GENERATION_LIMITS.timeoutMs.min, 10_000);
    assert.equal(settings.IMAGE_GENERATION_LIMITS.timeoutMs.max, 1_800_000);
}

async function testRoleMappingsAreNormalizedAndDeepCloned() {
    const {
        IMAGE_GENERATION_LIMITS,
        normalizeImageGenerationSettings,
        validateSettings,
    } = await importFresh('modules/settings/schema.js');

    const raw = {
        enabled: false,
        timeoutMs: 300_000,
        roleMappings: [
            {
                mappingId: '  mapping-1  ',
                sheetKey: '  sheet_people  ',
                tableNameSnapshot: '  重要角色表  ',
                nameColumn: { columnIndex: '0', headerSnapshot: '  姓名  ', unknownColumnKey: 'drop' },
                promptColumns: [
                    { columnIndex: '2', headerSnapshot: '  外貌  ' },
                    { columnIndex: 1, headerSnapshot: '穿着' },
                    { columnIndex: 2, headerSnapshot: '重复外貌列' },
                    { columnIndex: -1, headerSnapshot: '非法列' },
                ],
                unknownMappingKey: 'drop',
            },
            {
                mappingId: 'mapping-2',
                sheetKey: 'sheet_missing',
                tableNameSnapshot: '已经删除的表',
                nameColumn: { columnIndex: 4, headerSnapshot: '已经删除的姓名字段' },
                promptColumns: [{ columnIndex: 8, headerSnapshot: '已经删除的提示词字段' }],
            },
            {
                mappingId: 'mapping-1',
                sheetKey: 'sheet_duplicate',
                nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
                promptColumns: [],
            },
            { mappingId: '', sheetKey: 'sheet_without_id' },
            null,
        ],
    };
    const normalized = normalizeImageGenerationSettings(raw);

    assert.deepEqual(normalized.roleMappings, [
        {
            mappingId: 'mapping-1',
            sheetKey: 'sheet_people',
            tableNameSnapshot: '重要角色表',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [
                { columnIndex: 2, headerSnapshot: '外貌' },
                { columnIndex: 1, headerSnapshot: '穿着' },
            ],
        },
        {
            mappingId: 'mapping-2',
            sheetKey: 'sheet_missing',
            tableNameSnapshot: '已经删除的表',
            nameColumn: { columnIndex: 4, headerSnapshot: '已经删除的姓名字段' },
            promptColumns: [{ columnIndex: 8, headerSnapshot: '已经删除的提示词字段' }],
        },
    ]);
    assert.equal(normalized.roleMappings.length <= IMAGE_GENERATION_LIMITS.roleMappings, true);

    raw.roleMappings[0].nameColumn.headerSnapshot = '被调用方修改';
    raw.roleMappings[0].promptColumns[0].headerSnapshot = '被调用方修改';
    assert.equal(normalized.roleMappings[0].nameColumn.headerSnapshot, '姓名');
    assert.equal(normalized.roleMappings[0].promptColumns[0].headerSnapshot, '外貌');

    const validated = validateSettings({ imageGeneration: normalized });
    validated.imageGeneration.roleMappings[0].promptColumns[0].headerSnapshot = '修改返回值';
    assert.equal(validateSettings({ imageGeneration: normalized }).imageGeneration.roleMappings[0].promptColumns[0].headerSnapshot, '外貌');
}

async function testSettingsServiceViewModelPreviewSaveAndTestGenerate() {
    const { createImageGenerationSettingsService } = await importFresh(
        'modules/image-generation/settings-service.js',
    );
    const rawData = {
        sheet_people: {
            name: '重要角色表',
            content: [
                ['姓名', '外貌'],
                ['星野铃', '银色长发'],
            ],
        },
    };
    const mappingCalls = [];
    const viewService = createImageGenerationSettingsService({
        getPhoneSettings: () => ({
            imageGeneration: {
                enabled: 'true',
                timeoutMs: '120000',
                roleMappings: [{
                    mappingId: ' mapping-1 ',
                    sheetKey: ' sheet_people ',
                    tableNameSnapshot: ' 重要角色表 ',
                    nameColumn: { columnIndex: '0', headerSnapshot: ' 姓名 ' },
                    promptColumns: [{ columnIndex: '1', headerSnapshot: ' 外貌 ' }],
                }],
            },
        }),
        tableReader: async () => rawData,
        characterMapping: {
            buildCharacterMappingModel(receivedRawData, mappings) {
                mappingCalls.push([receivedRawData, mappings]);
                return {
                    tables: [{ sheetKey: 'sheet_people', tableName: '重要角色表' }],
                    resolvedMappings: [{ mappingId: 'mapping-1', status: 'available' }],
                };
            },
        },
        savePhoneSetting: () => true,
        imageGenerationService: {},
    });

    const viewModel = await viewService.loadViewModel();
    assert.deepEqual(viewModel, {
        config: {
            ...EXPECTED_DEFAULTS,
            enabled: true,
            timeoutMs: 120_000,
            roleMappings: [{
                mappingId: 'mapping-1',
                sheetKey: 'sheet_people',
                tableNameSnapshot: '重要角色表',
                nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
                promptColumns: [{ columnIndex: 1, headerSnapshot: '外貌' }],
            }],
        },
        tables: [{ sheetKey: 'sheet_people', tableName: '重要角色表' }],
        resolvedMappings: [{ mappingId: 'mapping-1', status: 'available' }],
        tableDisplaySources: [],
    });
    assert.deepEqual(mappingCalls, [[rawData, viewModel.config.roleMappings]]);
    viewModel.config.roleMappings[0].nameColumn.headerSnapshot = '调用方修改';
    assert.equal((await viewService.loadViewModel()).config.roleMappings[0].nameColumn.headerSnapshot, '姓名');

    // Draft config + preview
    const draftRawData = { sheet_draft: { name: '主角表', content: [['名字', '设定'], ['小玉', '黑色长发']] } };
    const draftConfig = {
        ...EXPECTED_DEFAULTS,
        enabled: true,
        timeoutMs: 90_000,
        roleMappings: [{
            mappingId: 'draft-mapping',
            sheetKey: 'sheet_draft',
            tableNameSnapshot: '主角表',
            nameColumn: { columnIndex: 0, headerSnapshot: '名字' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '设定' }],
        }],
    };
    const draftComposeCalls = [];
    const draftService = createImageGenerationSettingsService({
        getPhoneSettings: () => ({ imageGeneration: { enabled: false, timeoutMs: 300_000, roleMappings: [] } }),
        tableReader: async () => draftRawData,
        characterMapping: {
            buildCharacterMappingModel: (_raw, mappings) => ({ tables: [{ sheetKey: 'sheet_draft', tableName: '主角表' }], resolvedMappings: mappings }),
            composeCharacterImagePrompt(input) {
                draftComposeCalls.push(input);
                return { prompt: '小玉，黑色长发，站在雨中', characters: [{ name: '小玉', matched: true }], unmatchedNames: [], mappingDiagnostics: [] };
            },
        },
        savePhoneSetting: () => true,
        imageGenerationService: {},
    });
    const draftVm = await draftService.loadViewModel({ config: draftConfig, testInput: { names: '小玉', description: '站在雨中' } });
    assert.deepEqual(draftVm.config, draftConfig);
    assert.deepEqual(draftVm.testInput, { names: '小玉', description: '站在雨中', finalPrompt: '小玉，黑色长发，站在雨中' });
    assert.deepEqual(draftComposeCalls, [{
        rawData: draftRawData,
        mappings: draftConfig.roleMappings,
        explicitNames: '小玉',
        description: '站在雨中',
        scanDescription: true,
    }]);

    // Save one normalized config object & isolate caller mutations
    const saveCalls = [];
    const nextConfig = {
        enabled: 1,
        timeoutMs: 1,
        roleMappings: [{
            mappingId: ' mapping-1 ',
            sheetKey: ' sheet_people ',
            tableNameSnapshot: ' 重要角色表 ',
            nameColumn: { columnIndex: '0', headerSnapshot: ' 姓名 ' },
            promptColumns: [{ columnIndex: '2', headerSnapshot: ' 外貌 ' }],
        }],
    };
    const saveService = createImageGenerationSettingsService({
        getPhoneSettings: () => ({ imageGeneration: {} }),
        tableReader: async () => ({}),
        characterMapping: {},
        imageGenerationService: {},
        savePhoneSetting(key, value) {
            saveCalls.push([key, value]);
            return true;
        },
    });
    const saved = await saveService.saveConfig(nextConfig);
    assert.deepEqual(saved, {
        ok: true,
        status: 'saved',
        config: {
            ...EXPECTED_DEFAULTS,
            enabled: true,
            timeoutMs: 10_000,
            roleMappings: [{
                mappingId: 'mapping-1',
                sheetKey: 'sheet_people',
                tableNameSnapshot: '重要角色表',
                nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
                promptColumns: [{ columnIndex: 2, headerSnapshot: '外貌' }],
            }],
        },
    });
    assert.deepEqual(saveCalls, [['imageGeneration', saved.config]]);
    nextConfig.roleMappings[0].nameColumn.headerSnapshot = '调用方修改';
    assert.equal(saveCalls[0][1].roleMappings[0].nameColumn.headerSnapshot, '姓名');

    // Composes & stores test image with provider pass-through
    const storedConfig = {
        enabled: true,
        provider: 'baibai',
        timeoutMs: 300_000,
        roleMappings: [{
            mappingId: 'mapping-1',
            sheetKey: 'sheet_people',
            tableNameSnapshot: '重要角色表',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '外貌' }],
        }],
    };
    const testComposeCalls = [];
    const testGenCalls = [];
    const testService = createImageGenerationSettingsService({
        getPhoneSettings: () => ({ imageGeneration: storedConfig }),
        tableReader: async () => rawData,
        characterMapping: {
            buildCharacterMappingModel: () => ({ tables: [], resolvedMappings: [] }),
            composeCharacterImagePrompt(input) {
                testComposeCalls.push(input);
                return {
                    prompt: '星野铃，银色长发，木下，两个人坐在咖啡店',
                    characters: [{ name: '星野铃', matched: true }, { name: '木下', matched: false }],
                    unmatchedNames: ['木下'],
                    mappingDiagnostics: [],
                };
            },
        },
        savePhoneSetting: () => true,
        imageGenerationService: {
            async generateAndStore(input) {
                testGenCalls.push(input);
                return {
                    ok: true,
                    status: 'stored',
                    requestId: 'request-001',
                    path: 'user/images/yuzi-phone-generated/settings-test.png',
                    format: 'png',
                    prompt: input.prompt,
                    change: '',
                    generatedAt: 123,
                };
            },
        },
    });
    const testResult = await testService.testGenerate({
        names: '星野铃;木下',
        description: '两个人坐在咖啡店',
        timeoutMs: 90_000,
        filename: 'settings-test',
    });
    assert.deepEqual(testComposeCalls, [{
        rawData,
        mappings: storedConfig.roleMappings,
        explicitNames: '星野铃;木下',
        description: '两个人坐在咖啡店',
        scanDescription: true,
    }]);
    assert.deepEqual(testGenCalls, [{
        prompt: '星野铃，银色长发，木下，两个人坐在咖啡店',
        provider: 'baibai',
        width: null,
        height: null,
        negativePrompt: '',
        change: '',
        timeoutMs: 90_000,
        folder: 'yuzi-phone-generated',
        filename: 'settings-test',
    }]);
    assert.deepEqual(testResult, {
        ok: true,
        status: 'stored',
        requestId: 'request-001',
        path: 'user/images/yuzi-phone-generated/settings-test.png',
        format: 'png',
        prompt: '星野铃，银色长发，木下，两个人坐在咖啡店',
        change: '',
        generatedAt: 123,
        characters: [{ name: '星野铃', matched: true }, { name: '木下', matched: false }],
        unmatchedNames: ['木下'],
        mappingDiagnostics: [],
    });
}

// --- 2. Settings Translation Contract (deterministic clock) ---

const TRANSLATION_BASE_CONFIG = {
    enabled: true,
    timeoutMs: 300_000,
    roleMappings: [],
    promptTranslationEnabled: true,
    promptTranslationApiPresetId: 'api-1',
    promptTranslationPresetId: 'image-1',
    promptTranslationExtractTag: 'content',
    promptTranslationExcludeTags: ['analysis'],
};

async function createTranslationHarness(overrides = {}) {
    const { createImageGenerationSettingsService } = await importFresh(
        'modules/image-generation/settings-service.js',
    );
    const calls = { sharedResources: 0, translations: [], generations: [] };
    const resources = {
        ok: true,
        status: 'ready',
        apiPresets: [{ presetId: 'api-1', name: '转换 API' }],
        imageGenerationPresets: [{
            presetId: 'image-1',
            name: 'Tag 规则',
            entries: [{ role: 'system', content: '只输出 tag' }],
        }],
    };
    const service = createImageGenerationSettingsService({
        getPhoneSettings: () => ({ imageGeneration: TRANSLATION_BASE_CONFIG }),
        savePhoneSetting: () => true,
        tableReader: async () => ({}),
        characterMapping: {
            composeCharacterImagePrompt: () => ({
                prompt: '星野铃，银色长发，坐在窗边',
                characters: [],
                unmatchedNames: [],
                mappingDiagnostics: [],
            }),
        },
        qqV2PresetService: {
            async readSharedResources() {
                calls.sharedResources += 1;
                return resources;
            },
            async translateImagePrompt(input) {
                calls.translations.push(input);
                return {
                    ok: true,
                    status: 'translated',
                    content: '<content>1girl, silver hair, by the window\n<analysis>internal</analysis></content>',
                };
            },
        },
        imageGenerationService: {
            async generateAndStore(input) {
                calls.generations.push(input);
                return { ok: true, status: 'stored', path: 'user/images/yuzi-phone-generated/test.png' };
            },
        },
        ...overrides,
    });
    return { service, calls };
}

async function testSettingsTranslationIntegrationAndDeterministicTimeout() {
    const clock = createFakeClock(50_000);
    const restoreClock = clock.install({ patchDateNow: true });
    try {
        // Shared resources viewModel
        const vmHarness = await createTranslationHarness();
        const vm = await vmHarness.service.loadViewModel();
        assert.deepEqual(vm.sharedResources, {
            status: 'ready',
            apiPresets: [{ presetId: 'api-1', name: '转换 API' }],
            imageGenerationPresets: [{
                presetId: 'image-1',
                name: 'Tag 规则',
                entries: [{ role: 'system', content: '只输出 tag' }],
            }],
        });
        assert.equal(vmHarness.calls.sharedResources, 1);

        // Translates & deducts deterministic elapsed time from remaining total timeout
        const translateHarness = await createTranslationHarness({
            qqV2PresetService: {
                async readSharedResources() {
                    return { ok: true, status: 'ready', apiPresets: [], imageGenerationPresets: [] };
                },
                async translateImagePrompt(input) {
                    translateHarness.calls.translations.push(input);
                    clock.advance(2_500);
                    return {
                        ok: true,
                        status: 'translated',
                        content: '<content>1girl, silver hair, by the window\n<analysis>internal</analysis></content>',
                    };
                },
            },
        });
        const result = await translateHarness.service.testGenerate({
            names: '星野铃',
            description: '坐在窗边',
            timeoutMs: 90_000,
            filename: 'test',
        });
        assert.equal(result.ok, true);
        assert.equal(result.prompt, '星野铃，银色长发，坐在窗边');
        assert.equal(result.aiOutput, '1girl, silver hair, by the window');
        assert.deepEqual(translateHarness.calls.translations, [{
            prompt: '星野铃，银色长发，坐在窗边',
            apiPresetId: 'api-1',
            imageGenerationPresetId: 'image-1',
            timeoutMs: 90_000,
        }]);
        assert.equal(translateHarness.calls.generations.length, 1);
        assert.deepEqual(translateHarness.calls.generations[0], {
            prompt: '1girl, silver hair, by the window',
            provider: 'chatu8',
            width: null,
            height: null,
            negativePrompt: '',
            change: '',
            timeoutMs: 87_500,
            folder: 'yuzi-phone-generated',
            filename: 'test',
        });

        // Translation failure falls back to natural prompt
        const failHarness = await createTranslationHarness({
            qqV2PresetService: {
                async readSharedResources() {
                    return { ok: true, status: 'ready', apiPresets: [], imageGenerationPresets: [] };
                },
                async translateImagePrompt() {
                    return { ok: false, status: 'failed', error: { code: 'translation-failed' } };
                },
            },
        });
        const failResult = await failHarness.service.testGenerate();
        assert.equal(failResult.ok, true);
        assert.equal(failResult.prompt, '星野铃，银色长发，坐在窗边');
        assert.equal('aiOutput' in failResult, false);
        assert.equal(failHarness.calls.generations[0].prompt, '星野铃，银色长发，坐在窗边');

        // Missing selection skips middle model
        let skipCalls = 0;
        const skipHarness = await createTranslationHarness({
            getPhoneSettings: () => ({
                imageGeneration: {
                    ...TRANSLATION_BASE_CONFIG,
                    promptTranslationApiPresetId: '',
                    promptTranslationPresetId: '',
                },
            }),
            qqV2PresetService: {
                async translateImagePrompt() {
                    skipCalls += 1;
                    return { ok: true, status: 'translated', content: '不应调用' };
                },
            },
        });
        const skipResult = await skipHarness.service.testGenerate();
        assert.equal(skipResult.ok, true);
        assert.equal(skipResult.prompt, '星野铃，银色长发，坐在窗边');
        assert.equal(skipCalls, 0);

        // Translation timeout blocks image generation
        const timeoutHarness = await createTranslationHarness({
            qqV2PresetService: {
                async translateImagePrompt() {
                    return { ok: false, status: 'timeout', error: { code: 'translation-timeout', message: '超时' } };
                },
            },
        });
        const timeoutResult = await timeoutHarness.service.testGenerate();
        assert.equal(timeoutResult.ok, false);
        assert.equal(timeoutResult.status, 'timeout');
        assert.equal(timeoutHarness.calls.generations.length, 0);
    } finally {
        restoreClock();
    }
}

// --- 3. Settings Page Resilience Contract ---

function makeControl({ value = '', checked = false, disabled = false, dataset = {} } = {}) {
    const el = new FakeElement('input');
    el.value = value;
    el.checked = checked;
    el.disabled = disabled;
    Object.assign(el.dataset, dataset);
    return el;
}

function createFakeSettingsContainer() {
    let html = '';
    let elements = new Map();
    let collections = new Map();
    return {
        get innerHTML() {
            return html;
        },
        set innerHTML(value) {
            html = String(value ?? '');
            elements = new Map([
                ['.phone-nav-back', makeControl()],
                ['#phone-image-generation-test-names', makeControl({
                    value: html.match(/id="phone-image-generation-test-names"[^>]*value="([^"]*)"/u)?.[1] ?? '',
                })],
                ['#phone-image-generation-test-description', makeControl({
                    value: html.match(/<textarea id="phone-image-generation-test-description"[^>]*>([\s\S]*?)<\/textarea>/u)?.[1] ?? '',
                })],
                ['#phone-image-generation-prompt-preview', makeControl()],
                ['#phone-image-generation-test-generate', makeControl()],
                ['#phone-image-generation-test-status', makeControl()],
                ['#phone-image-generation-test-preview', makeControl()],
                ['#phone-image-generation-add-mapping', makeControl()],
                ['#phone-image-generation-clear-mappings', makeControl()],
                ['#phone-image-generation-timeout', makeControl({
                    value: html.match(/id="phone-image-generation-timeout"[^>]*value="([^"]*)"/u)?.[1] ?? '300',
                })],
            ]);
            const toggle = html.match(/<input\b[^>]*\bid="phone-image-generation-enabled"[^>]*>/u);
            if (toggle) elements.set('#phone-image-generation-enabled', makeControl({ checked: /\schecked\b/u.test(toggle[0]) }));

            const cards = [];
            const tableSelects = [];
            const nameSelects = [];
            const promptInputs = [];
            const cardPattern = /<article [^>]*data-image-generation-mapping-id="([^"]*)" data-mapping-index="(\d+)">([\s\S]*?)<\/article>/gu;
            for (const match of html.matchAll(cardPattern)) {
                const [, mappingId, mappingIndex, cardHtml] = match;
                const selectedTable = cardHtml.match(/phone-image-generation-table[\s\S]*?<option value="([^"]*)" selected/iu)?.[1] ?? '';
                const selectedName = cardHtml.match(/phone-image-generation-name-column[\s\S]*?<option value="([^"]*)" selected/iu)?.[1] ?? '';
                const tableSelect = makeControl({ value: selectedTable, dataset: { mappingIndex } });
                const nameSelect = makeControl({ value: selectedName, dataset: { mappingIndex } });
                const prompts = [];
                const promptPattern = /<input\b([^>]*\bclass="[^"]*\bphone-image-generation-prompt-column\b[^"]*"[^>]*)>/gu;
                for (const promptMatch of cardHtml.matchAll(promptPattern)) {
                    const attrs = promptMatch[1];
                    prompts.push(makeControl({
                        value: attrs.match(/value="([^"]*)"/u)?.[1] ?? '',
                        checked: /\schecked(?:\s|$)/u.test(attrs),
                        disabled: /\sdisabled(?:\s|$)/u.test(attrs),
                        dataset: {
                            mappingIndex,
                            columnState: attrs.match(/data-column-state="([^"]*)"/u)?.[1] ?? '',
                            headerSnapshot: attrs.match(/data-header-snapshot="([^"]*)"/u)?.[1] ?? '',
                        },
                    }));
                }
                cards.push({
                    dataset: { mappingIndex, imageGenerationMappingId: mappingId },
                    querySelector(sel) {
                        if (sel === '.phone-image-generation-table') return tableSelect;
                        if (sel === '.phone-image-generation-name-column') return nameSelect;
                        return null;
                    },
                    querySelectorAll(sel) {
                        return sel === '.phone-image-generation-prompt-column' ? prompts : [];
                    },
                });
                tableSelects.push(tableSelect);
                nameSelects.push(nameSelect);
                promptInputs.push(...prompts);
            }
            collections = new Map([
                ['.phone-image-generation-mapping-card', cards],
                ['.phone-image-generation-table', tableSelects],
                ['.phone-image-generation-name-column', nameSelects],
                ['.phone-image-generation-prompt-column', promptInputs],
            ]);
        },
        querySelector(sel) {
            return elements.get(sel) ?? null;
        },
        querySelectorAll(sel) {
            return sel.split(',').flatMap((part) => {
                const key = part.trim();
                return elements.has(key) ? [elements.get(key)] : (collections.get(key) ?? []);
            });
        },
    };
}

async function mountImageGenerationPage(serviceOverrides = {}, { rerenderOnKeepScroll = false } = {}) {
    const { createImageGenerationPage, buildImageGenerationPageHtml } = await importFresh(
        'modules/settings-app/pages/image-generation.js',
    );
    const container = createFakeSettingsContainer();
    const toasts = [];
    const listenerRecords = new Set();
    let page;
    page = createImageGenerationPage({
        container,
        state: { mode: 'image_generation' },
        render() {},
        pageRuntime: {
            addEventListener(target, type, listener) {
                target?.addEventListener(type, listener);
                const record = { target, type, listener };
                listenerRecords.add(record);
                return () => {
                    if (listenerRecords.delete(record)) target?.removeEventListener(type, listener);
                };
            },
            isDisposed: () => false,
        },
        rerenderImageGenerationKeepScroll() {
            if (rerenderOnKeepScroll) page.update();
        },
        showToast(_host, message, isError) {
            toasts.push({ message, isError });
        },
        imageGenerationSettingsService: {
            async loadViewModel() {
                return { config: { enabled: false, timeoutMs: 300000, roleMappings: [] }, tables: [], resolvedMappings: [] };
            },
            async saveConfig(config) {
                return { ok: true, status: 'saved', config };
            },
            async testGenerate() {
                return { ok: false, status: 'unavailable' };
            },
            ...serviceOverrides,
        },
    });
    return { page, container, toasts, buildImageGenerationPageHtml };
}

async function testPageResilienceRaceConditionsAndRollback() {
    // 1. Late initial load cannot overwrite newer saved config
    const initialLoad = createDeferred();
    const saveCalls = [];
    const lateInit = await mountImageGenerationPage({
        loadViewModel: () => initialLoad.promise,
        async saveConfig(config) {
            saveCalls.push(config);
            return { ok: true, status: 'saved', config };
        },
    });
    try {
        lateInit.page.mount();
        lateInit.page.update();
        const enabled = lateInit.container.querySelector('#phone-image-generation-enabled');
        enabled.checked = true;
        enabled.dispatchEvent(new FakeEvent('change'));
        await flushMicrotasks();
        assert.equal(saveCalls.at(-1)?.enabled, true);

        initialLoad.resolve({ config: { enabled: false, timeoutMs: 300000, roleMappings: [] }, tables: [], resolvedMappings: [] });
        await flushMicrotasks();
        assert.equal(lateInit.container.querySelector('#phone-image-generation-enabled')?.checked, true, '迟到的初始读取不能把已经保存的新总开关覆盖回旧值');
    } finally {
        lateInit.page.dispose();
    }

    // 2. Concurrent auto-saves use latest config
    const concurrentSaves = [];
    const concurrent = await mountImageGenerationPage({
        saveConfig(config) {
            const pending = createDeferred();
            concurrentSaves.push({ config, pending });
            return pending.promise;
        },
    });
    try {
        concurrent.page.mount();
        await flushMicrotasks();
        const enabled = concurrent.container.querySelector('#phone-image-generation-enabled');
        enabled.checked = true;
        enabled.dispatchEvent(new FakeEvent('change'));
        enabled.checked = false;
        enabled.dispatchEvent(new FakeEvent('change'));
        await flushMicrotasks();
        assert.equal(concurrentSaves.length, 2, '两次自动保存都应进入设置服务');

        concurrentSaves[1].pending.resolve({ ok: true, status: 'saved', config: concurrentSaves[1].config });
        await flushMicrotasks();
        concurrentSaves[0].pending.resolve({ ok: true, status: 'saved', config: concurrentSaves[0].config });
        await flushMicrotasks();
        concurrent.page.update();
        assert.equal(concurrent.container.querySelector('#phone-image-generation-enabled')?.checked, false, '较早保存即使更晚返回，也不能覆盖最后一次用户设置');
    } finally {
        concurrent.page.dispose();
    }

    // 3. Latest failed save rolls back to newest successful save
    const rollbackSaves = [];
    const rollback = await mountImageGenerationPage({
        saveConfig(config) {
            const pending = createDeferred();
            rollbackSaves.push({ config, pending });
            return pending.promise;
        },
    }, { rerenderOnKeepScroll: true });
    try {
        rollback.page.mount();
        await flushMicrotasks();
        const enabled = rollback.container.querySelector('#phone-image-generation-enabled');
        enabled.checked = true;
        enabled.dispatchEvent(new FakeEvent('change'));
        enabled.checked = false;
        enabled.dispatchEvent(new FakeEvent('change'));
        await flushMicrotasks();

        rollbackSaves[0].pending.resolve({ ok: true, status: 'saved', config: rollbackSaves[0].config });
        await flushMicrotasks();
        rollbackSaves[1].pending.resolve({ ok: false, status: 'failed', config: rollbackSaves[1].config });
        await flushMicrotasks();
        assert.equal(rollback.container.querySelector('#phone-image-generation-enabled')?.checked, true, '最后一次保存失败时应回退到最近一次真正保存成功的配置');
    } finally {
        rollback.page.dispose();
    }

    // 4. Failed save restores committed UI and shows short error toast
    const failSave = await mountImageGenerationPage({
        async saveConfig(config) {
            return { ok: false, status: 'failed', config };
        },
    }, { rerenderOnKeepScroll: true });
    try {
        failSave.page.mount();
        await flushMicrotasks();
        const enabled = failSave.container.querySelector('#phone-image-generation-enabled');
        enabled.checked = true;
        enabled.dispatchEvent(new FakeEvent('change'));
        await flushMicrotasks();
        assert.equal(failSave.container.querySelector('#phone-image-generation-enabled')?.checked, false, '持久化失败后必须恢复最后一次成功提交的界面状态');
        assert.deepEqual(failSave.toasts, [{ message: '生图设置保存失败', isError: true }]);
    } finally {
        failSave.page.dispose();
    }
}

async function testPageResilienceRenamedColumnsEmptyRefreshAndExplicitReselection() {
    const { buildImageGenerationPageHtml } = await importFresh('modules/settings-app/pages/image-generation.js');
    const renamedMappingConfig = {
        enabled: false,
        timeoutMs: 300000,
        roleMappings: [{
            mappingId: 'mapping-1',
            sheetKey: 'sheet_people',
            tableNameSnapshot: '角色资料',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '外貌' }],
        }],
    };
    const renamedViewModel = {
        config: renamedMappingConfig,
        tables: [{
            sheetKey: 'sheet_people',
            tableName: '角色资料',
            status: 'available',
            headers: [
                { columnIndex: 0, rawName: '代号', displayName: '代号' },
                { columnIndex: 1, rawName: '备注', displayName: '备注' },
            ],
        }],
        resolvedMappings: [{
            mappingId: 'mapping-1',
            sheetKey: 'sheet_people',
            status: 'missing_name_column',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名', currentHeader: '', status: 'missing' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '外貌', currentHeader: '', status: 'missing' }],
            missingFields: [
                { kind: 'name_column', columnIndex: 0, headerSnapshot: '姓名' },
                { kind: 'prompt_column', columnIndex: 1, headerSnapshot: '外貌' },
            ],
        }],
    };

    // 5. Resolved mappings keep renamed columns unavailable
    const html = buildImageGenerationPageHtml(renamedViewModel);
    assert.match(html, /映射 1 · 当前不可用/u);
    assert.match(html, /姓名（当前不可用）/u);
    assert.match(html, /外貌（当前不可用）/u);
    const parsedContainer = createFakeSettingsContainer();
    parsedContainer.innerHTML = html;
    assert.equal(parsedContainer.querySelectorAll('.phone-image-generation-name-column')[0].value, 'missing:0', '同索引的新名字字段不能冒充原来的失效字段');
    assert.equal(
        parsedContainer.querySelectorAll('.phone-image-generation-prompt-column').find((input) => input.dataset.headerSnapshot === '备注')?.checked,
        false,
        '同索引的新提示词字段不能冒充原来的失效字段',
    );

    // 6. Empty table refresh replaces previously loaded tables
    const singleColConfig = {
        enabled: false,
        timeoutMs: 300000,
        roleMappings: [{
            mappingId: 'mapping-1',
            sheetKey: 'sheet_people',
            tableNameSnapshot: '角色资料',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [],
        }],
    };
    let refreshCount = 0;
    const emptyRefresh = await mountImageGenerationPage({
        async loadViewModel(request = {}) {
            refreshCount += 1;
            if (refreshCount === 1) {
                return {
                    config: singleColConfig,
                    tables: [{ sheetKey: 'sheet_people', tableName: '角色资料', status: 'available', headers: [{ columnIndex: 0, rawName: '姓名', displayName: '姓名' }] }],
                    resolvedMappings: [{
                        mappingId: 'mapping-1',
                        sheetKey: 'sheet_people',
                        status: 'available',
                        nameColumn: { columnIndex: 0, headerSnapshot: '姓名', currentHeader: '姓名', status: 'available' },
                        promptColumns: [],
                        missingFields: [],
                    }],
                };
            }
            return {
                config: request.config || singleColConfig,
                tables: [],
                resolvedMappings: [{
                    mappingId: 'mapping-1',
                    sheetKey: 'sheet_people',
                    status: 'missing_sheet',
                    nameColumn: { columnIndex: 0, headerSnapshot: '姓名', currentHeader: '', status: 'missing' },
                    promptColumns: [],
                    missingFields: [{ kind: 'sheet', sheetKey: 'sheet_people' }],
                }],
                testInput: { names: request.testInput?.names || '', description: '', finalPrompt: request.testInput?.names || '' },
            };
        },
    });
    try {
        emptyRefresh.page.mount();
        await flushMicrotasks();
        const names = emptyRefresh.container.querySelector('#phone-image-generation-test-names');
        names.value = '星野铃';
        names.dispatchEvent(new FakeEvent('input'));
        await flushMicrotasks();
        emptyRefresh.page.update();
        assert.match(emptyRefresh.container.innerHTML, /角色资料（当前不可用）/u, '数据库刷新为空时必须立即把原映射显示为失效，不能继续使用旧 tables');
    } finally {
        emptyRefresh.page.dispose();
    }

    // 7. Invalid column snapshots change only after explicit reselection
    const reselectSaves = [];
    const reselect = await mountImageGenerationPage({
        loadViewModel: async () => renamedViewModel,
        async saveConfig(nextConfig) {
            reselectSaves.push(nextConfig);
            return { ok: true, status: 'saved', config: nextConfig };
        },
    }, { rerenderOnKeepScroll: true });
    try {
        reselect.page.mount();
        await flushMicrotasks();
        const timeout = reselect.container.querySelector('#phone-image-generation-timeout');
        timeout.value = '600';
        timeout.dispatchEvent(new FakeEvent('change'));
        await flushMicrotasks();
        assert.equal(reselectSaves.at(-1).roleMappings[0].nameColumn.headerSnapshot, '姓名');
        assert.equal(reselectSaves.at(-1).roleMappings[0].promptColumns[0].headerSnapshot, '外貌');

        const nameSelect = reselect.container.querySelectorAll('.phone-image-generation-name-column')[0];
        nameSelect.value = 'column:0';
        nameSelect.dispatchEvent(new FakeEvent('change'));
        await flushMicrotasks();
        assert.equal(reselectSaves.at(-1).roleMappings[0].nameColumn.headerSnapshot, '代号', '只有用户明确重新选择当前字段时才更新名字字段快照');
        assert.doesNotMatch(reselect.container.innerHTML, /代号（当前不可用）/u, '明确重选并保存后不能继续套用旧 resolvedMappings 的失效状态');
    } finally {
        reselect.page.dispose();
    }
}

async function testPageResiliencePreviewSecurityLatePreviewAndDispose() {
    const { buildImageGenerationPageHtml } = await importFresh('modules/settings-app/pages/image-generation.js');

    // 8. Test preview accepts only generated image directory paths
    assert.doesNotMatch(
        buildImageGenerationPageHtml({ config: { enabled: false, timeoutMs: 300000, roleMappings: [] }, testInput: { imagePath: 'https://attacker.example/pixel.png' } }),
        /attacker\.example/u,
    );
    assert.doesNotMatch(
        buildImageGenerationPageHtml({ config: { enabled: false, timeoutMs: 300000, roleMappings: [] }, testInput: { imagePath: 'user/images/yuzi-phone-generated/../outside.png' } }),
        /\.\.\/outside/u,
    );
    assert.match(
        buildImageGenerationPageHtml({ config: { enabled: false, timeoutMs: 300000, roleMappings: [] }, testInput: { imagePath: 'user/images/yuzi-phone-generated/test.png' } }),
        /user\/images\/yuzi-phone-generated\/test\.png/u,
    );

    const unsafePreview = await mountImageGenerationPage({
        async testGenerate() {
            return { ok: true, path: 'https://attacker.example/pixel.png', imageData: 'AAAA' };
        },
    });
    try {
        unsafePreview.page.mount();
        await flushMicrotasks();
        unsafePreview.container.querySelector('#phone-image-generation-test-description').value = '测试场景';
        unsafePreview.container.querySelector('#phone-image-generation-test-generate').dispatchEvent(new FakeEvent('click'));
        await flushMicrotasks();
        assert.equal(unsafePreview.container.querySelector('#phone-image-generation-test-preview').innerHTML, '');
        assert.deepEqual(unsafePreview.toasts, [{ message: '生图接口没有返回可显示的图片', isError: true }]);
    } finally {
        unsafePreview.page.dispose();
    }

    // 9. Late preview cannot overwrite newer saved config
    const previewWait = createDeferred();
    let previewLoadCount = 0;
    const latePreview = await mountImageGenerationPage({
        loadViewModel(request = {}) {
            previewLoadCount += 1;
            if (previewLoadCount === 1) {
                return Promise.resolve({ config: { enabled: false, timeoutMs: 300000, roleMappings: [] }, tables: [], resolvedMappings: [] });
            }
            return previewWait.promise.then(() => ({
                config: request.config,
                tables: [],
                resolvedMappings: [],
                testInput: { names: request.testInput?.names || '', description: '', finalPrompt: request.testInput?.names || '' },
            }));
        },
    });
    try {
        latePreview.page.mount();
        await flushMicrotasks();
        const names = latePreview.container.querySelector('#phone-image-generation-test-names');
        names.value = '星野铃';
        names.dispatchEvent(new FakeEvent('input'));
        const enabled = latePreview.container.querySelector('#phone-image-generation-enabled');
        enabled.checked = true;
        enabled.dispatchEvent(new FakeEvent('change'));
        await flushMicrotasks();
        previewWait.resolve();
        await flushMicrotasks();
        latePreview.page.update();
        assert.equal(latePreview.container.querySelector('#phone-image-generation-enabled')?.checked, true, '保存后的新配置不能被更早发出的提示词预览结果覆盖');
    } finally {
        latePreview.page.dispose();
    }

    // 10. Disposed page ignores late test generation result
    const generationWait = createDeferred();
    const disposedPage = await mountImageGenerationPage({
        testGenerate: () => generationWait.promise,
    });
    disposedPage.page.mount();
    await flushMicrotasks();
    disposedPage.container.querySelector('#phone-image-generation-test-description').value = '测试场景';
    disposedPage.container.querySelector('#phone-image-generation-test-generate').dispatchEvent(new FakeEvent('click'));
    disposedPage.page.dispose();
    generationWait.resolve({ ok: true, path: 'user/images/yuzi-phone-generated/late.png' });
    await flushMicrotasks();
    assert.equal(disposedPage.container.querySelector('#phone-image-generation-test-preview')?.innerHTML, '');
    assert.deepEqual(disposedPage.toasts, []);
}

runSuite('image-generation-settings-contract', [
    ['schema defaults, limits, and facade exports', testSchemaDefaultsLimitsAndFacadeExports],
    ['roleMappings are bounded, normalized, and deep-cloned', testRoleMappingsAreNormalizedAndDeepCloned],
    ['settings service loads viewModel, builds preview, saves, and test-generates', testSettingsServiceViewModelPreviewSaveAndTestGenerate],
    ['settings translation integration and deterministic timeout budget', testSettingsTranslationIntegrationAndDeterministicTimeout],
    ['page resilience: late init, concurrent auto-save, and rollback on failure', testPageResilienceRaceConditionsAndRollback],
    ['page resilience: renamed columns, empty refresh, and explicit reselection', testPageResilienceRenamedColumnsEmptyRefreshAndExplicitReselection],
    ['page resilience: preview path security, late preview, and dispose safety', testPageResiliencePreviewSecurityLatePreviewAndDispose],
]);
