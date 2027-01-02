const {
    assert,
    importFresh,
    readSource,
    flushMicrotasks,
    runSuite,
} = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

// --- Character Mapping ---

function testBuildModelUsesCanonicalSheetOrderingSource() {
    const source = readSource('modules/image-generation/character-mapping.js');

    assert.match(
        source,
        /import\s*\{\s*getSheetKeys\s*\}\s*from\s*['"]\.\.\/phone-core\/data-api\.js['"]/u,
        '人物映射必须复用 phone-core/data-api.js 导出的唯一 getSheetKeys()',
    );
    assert.doesNotMatch(
        source,
        /function\s+getOrderedSheetKeys\s*\(/u,
        '人物映射不得复制自己的 sheet_* 排序实现',
    );
    assert.match(
        source,
        /getSheetKeys\(safeRawData\)/u,
        '人物映射表目录必须由 getSheetKeys(safeRawData) 构建',
    );
}

async function testBuildModelKeepsSheetIdentityAndTableOrder() {
    const { buildCharacterMappingModel } = await importFresh(
        'modules/image-generation/character-mapping.js',
    );
    const rawData = {
        metadata: { ignored: true },
        sheet_later: {
            name: '人物表',
            orderNo: 20,
            content: [
                ['姓名', '', '姓名'],
                ['木下', '黑色短发', '备用名'],
            ],
        },
        sheet_first: {
            name: '人物表',
            orderNo: 10,
            content: [
                ['角色名', '外貌'],
                ['星野铃', '银色长发'],
            ],
        },
    };

    const model = buildCharacterMappingModel(rawData, []);
    assert.deepEqual(
        model.tables.map((table) => ({
            sheetKey: table.sheetKey,
            tableName: table.tableName,
            headers: table.headers,
            rowCount: table.rowCount,
            status: table.status,
        })),
        [
            {
                sheetKey: 'sheet_first',
                tableName: '人物表',
                headers: [
                    { columnIndex: 0, rawName: '角色名', displayName: '角色名' },
                    { columnIndex: 1, rawName: '外貌', displayName: '外貌' },
                ],
                rowCount: 1,
                status: 'available',
            },
            {
                sheetKey: 'sheet_later',
                tableName: '人物表',
                headers: [
                    { columnIndex: 0, rawName: '姓名', displayName: '姓名' },
                    { columnIndex: 1, rawName: '', displayName: '列2' },
                    { columnIndex: 2, rawName: '姓名', displayName: '姓名' },
                ],
                rowCount: 1,
                status: 'available',
            },
        ],
    );
}

async function testBuildModelRetainsUnavailableMappingsWithoutSilentlyRemappingColumns() {
    const { buildCharacterMappingModel } = await importFresh(
        'modules/image-generation/character-mapping.js',
    );
    const rawData = {
        sheet_people: {
            name: '重要角色表',
            content: [
                ['姓名', '年龄', '外貌'],
                ['星野铃', 18, '银色长发'],
            ],
        },
    };
    const savedMappings = [
        {
            mappingId: 'mapping-1',
            sheetKey: 'sheet_people',
            tableNameSnapshot: '旧角色表',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [
                { columnIndex: 1, headerSnapshot: '外貌' },
                { columnIndex: 3, headerSnapshot: '穿着' },
            ],
        },
        {
            mappingId: 'mapping-2',
            sheetKey: 'sheet_missing',
            tableNameSnapshot: '已删除的人物表',
            nameColumn: { columnIndex: 0, headerSnapshot: '名字' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '设定' }],
        },
    ];
    const savedSnapshot = structuredClone(savedMappings);

    const model = buildCharacterMappingModel(rawData, savedMappings);

    assert.deepEqual(model.resolvedMappings, [
        {
            mappingId: 'mapping-1',
            sheetKey: 'sheet_people',
            tableName: '重要角色表',
            tableNameSnapshot: '旧角色表',
            nameColumn: {
                columnIndex: 0,
                headerSnapshot: '姓名',
                currentHeader: '姓名',
                status: 'available',
            },
            promptColumns: [
                { columnIndex: 1, headerSnapshot: '外貌', currentHeader: '', status: 'missing' },
                { columnIndex: 3, headerSnapshot: '穿着', currentHeader: '', status: 'missing' },
            ],
            status: 'partially_missing_prompt_columns',
            missingFields: [
                { kind: 'prompt_column', columnIndex: 1, headerSnapshot: '外貌' },
                { kind: 'prompt_column', columnIndex: 3, headerSnapshot: '穿着' },
            ],
        },
        {
            mappingId: 'mapping-2',
            sheetKey: 'sheet_missing',
            tableName: '已删除的人物表',
            tableNameSnapshot: '已删除的人物表',
            nameColumn: { columnIndex: 0, headerSnapshot: '名字', currentHeader: '', status: 'missing' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '设定', currentHeader: '', status: 'missing' }],
            status: 'missing_sheet',
            missingFields: [{ kind: 'sheet', sheetKey: 'sheet_missing' }],
        },
    ]);
    assert.deepEqual(savedMappings, savedSnapshot, '构建视图模型不得修改已保存映射');
}

async function testComposePromptUsesExplicitNameOrderAndFirstMatchingMapping() {
    const { composeCharacterImagePrompt } = await importFresh(
        'modules/image-generation/character-mapping.js',
    );
    const rawData = {
        sheet_primary: {
            name: '主要人物',
            orderNo: 1,
            content: [
                ['row_id', '姓名', '外貌', '穿着'],
                [1, '星野铃', '银色长发', '白色衬衫'],
            ],
        },
        sheet_secondary: {
            name: '其他人物',
            orderNo: 2,
            content: [
                ['角色名', '设定'],
                ['星野铃', '这一条不应被采用'],
                ['木下', '黑色短发'],
            ],
        },
    };
    const mappings = [
        {
            mappingId: 'primary',
            sheetKey: 'sheet_primary',
            nameColumn: { columnIndex: 1, headerSnapshot: '姓名' },
            promptColumns: [
                { columnIndex: 3, headerSnapshot: '穿着' },
                { columnIndex: 2, headerSnapshot: '外貌' },
            ],
        },
        {
            mappingId: 'secondary',
            sheetKey: 'sheet_secondary',
            nameColumn: { columnIndex: 0, headerSnapshot: '角色名' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '设定' }],
        },
    ];

    const result = composeCharacterImagePrompt({
        rawData,
        mappings,
        explicitNames: '星野铃；木下; 未知角色；星野铃',
        description: '三个人站在海边',
        scanDescription: false,
    });

    assert.equal(
        result.prompt,
        '星野铃，银色长发，白色衬衫，木下，黑色短发，未知角色，三个人站在海边',
    );
    assert.deepEqual(result.characters, [
        {
            name: '星野铃',
            source: 'explicit',
            matched: true,
            mappingId: 'primary',
            sheetKey: 'sheet_primary',
            rowIndex: 0,
            promptParts: ['银色长发', '白色衬衫'],
        },
        {
            name: '木下',
            source: 'explicit',
            matched: true,
            mappingId: 'secondary',
            sheetKey: 'sheet_secondary',
            rowIndex: 1,
            promptParts: ['黑色短发'],
        },
        {
            name: '未知角色',
            source: 'explicit',
            matched: false,
            mappingId: '',
            sheetKey: '',
            rowIndex: -1,
            promptParts: [],
        },
    ]);
    assert.deepEqual(result.unmatchedNames, ['未知角色']);
    assert.deepEqual(result.mappingDiagnostics, []);
}

async function testComposePromptScansDescriptionWithLongestNamePriority() {
    const { composeCharacterImagePrompt } = await importFresh(
        'modules/image-generation/character-mapping.js',
    );
    const rawData = {
        sheet_people: {
            name: '角色表',
            content: [
                ['姓名', '设定'],
                ['发送者', '金色短发'],
                ['星野', '短名不应误命中'],
                ['星野铃', '银色长发'],
                ['木下', '黑色短发'],
            ],
        },
    };
    const mappings = [{
        mappingId: 'people',
        sheetKey: 'sheet_people',
        nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
        promptColumns: [{ columnIndex: 1, headerSnapshot: '设定' }],
    }];

    const result = composeCharacterImagePrompt({
        rawData,
        mappings,
        explicitNames: '发送者',
        description: '星野铃和木下在咖啡店聊天，星野铃正在微笑。',
        scanDescription: true,
    });

    assert.equal(
        result.prompt,
        '发送者，金色短发，星野铃，银色长发，木下，黑色短发，星野铃和木下在咖啡店聊天，星野铃正在微笑。',
    );
    assert.deepEqual(
        result.characters.map((character) => ({ name: character.name, source: character.source })),
        [
            { name: '发送者', source: 'explicit' },
            { name: '星野铃', source: 'description' },
            { name: '木下', source: 'description' },
        ],
    );
}

async function testComposePromptKeepsFirstEmptyMatchAndDeduplicatesColumns() {
    const { composeCharacterImagePrompt } = await importFresh(
        'modules/image-generation/character-mapping.js',
    );
    const rawData = {
        sheet_first: {
            name: '优先人物表',
            content: [
                ['姓名', '提示词'],
                ['星野铃', ''],
            ],
        },
        sheet_second: {
            name: '备用人物表',
            content: [
                ['姓名', '提示词'],
                ['星野铃', '不应越过第一条命中读取这里'],
            ],
        },
    };
    const mappings = [
        {
            mappingId: 'missing',
            sheetKey: 'sheet_deleted',
            tableNameSnapshot: '已删除的人物表',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '提示词' }],
        },
        {
            mappingId: 'first',
            sheetKey: 'sheet_first',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '提示词' }],
        },
        {
            mappingId: 'second',
            sheetKey: 'sheet_second',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [{ columnIndex: 1, headerSnapshot: '提示词' }],
        },
    ];

    const result = composeCharacterImagePrompt({
        rawData,
        mappings,
        explicitNames: '星野铃；未收录人物',
        description: '站在窗边',
        scanDescription: false,
    });

    assert.equal(result.prompt, '星野铃，未收录人物，站在窗边');
    assert.equal(result.characters[0].mappingId, 'first');
    assert.deepEqual(result.characters[0].promptParts, []);
    assert.deepEqual(result.unmatchedNames, ['未收录人物']);
    assert.deepEqual(result.mappingDiagnostics, [
        {
            mappingId: 'missing',
            sheetKey: 'sheet_deleted',
            status: 'missing_sheet',
            missingFields: [{ kind: 'sheet', sheetKey: 'sheet_deleted' }],
        },
    ]);

    const dedupResult = composeCharacterImagePrompt({
        rawData: {
            sheet_people: {
                name: '角色表',
                content: [
                    ['姓名', '外貌'],
                    ['木下', '黑色短发'],
                ],
            },
        },
        mappings: [{
            mappingId: 'people',
            sheetKey: 'sheet_people',
            nameColumn: { columnIndex: 0, headerSnapshot: '姓名' },
            promptColumns: [
                { columnIndex: 1, headerSnapshot: '外貌' },
                { columnIndex: 1, headerSnapshot: '外貌' },
            ],
        }],
        explicitNames: '木下',
        description: '站在窗边',
        scanDescription: false,
    });

    assert.equal(dedupResult.prompt, '木下，黑色短发，站在窗边');
    assert.deepEqual(dedupResult.characters[0].promptParts, ['黑色短发']);
}

// --- Table Display Contract ---

function createPersistentMemoryStore() {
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
        },
        async remove(key) {
            calls.push(['remove', key]);
            records.delete(key);
        },
    };
}

function makeCanvas(overrides = {}) {
    return {
        id: 'post-cover',
        tableName: 'sheet_square',
        stableIdentityFields: ['帖子 ID'],
        promptFields: ['标题', '描述'],
        ...overrides,
    };
}

function makeTableRequest(overrides = {}) {
    return {
        canvas: makeCanvas(),
        chatScope: 'chat:alpha',
        rowValues: {
            '帖子 ID': 'post-42',
            标题: '深夜咖啡店',
            描述: '窗边的热咖啡和雨夜',
            不应交给提示词拼接器: 'secret',
        },
        candidateRows: [
            { '帖子 ID': 'post-42', 标题: '深夜咖啡店', 描述: '窗边的热咖啡和雨夜' },
            { '帖子 ID': 'post-43', 标题: '另一条', 描述: '晴天' },
        ],
        ...overrides,
    };
}

async function createTableFixture(overrides = {}) {
    const store = overrides.store || createPersistentMemoryStore();
    const [repositoryModule, ownershipModule, tableServiceModule] = await Promise.all([
        importFresh('modules/image-generation/stable-image-ownership-repository.js'),
        importFresh('modules/image-generation/stable-image-ownership.js'),
        importFresh('modules/image-generation/table-display-image-generation-service.js'),
    ]);
    const repository = repositoryModule.createStableImageOwnershipRepository({ store });
    const ownership = ownershipModule.createStableImageOwnershipService({
        store: repository,
        now: () => 1_800_000_000_000,
    });
    const calls = { enabled: [], generated: [], rechecks: [], composed: [] };
    const orchestrator = overrides.orchestrator || {
        async generate(input) {
            calls.generated.push(input);
            return {
                ok: true,
                status: 'generated',
                path: 'user/images/yuzi-phone-generated/post-42.png',
            };
        },
    };
    const service = tableServiceModule.createTableDisplayImageGenerationService({
        ownershipService: ownership,
        orchestrator,
        async isTableEnabled(input) {
            calls.enabled.push(input);
            return overrides.enabled ?? true;
        },
        async isCurrentTarget(input) {
            calls.rechecks.push(input);
            return overrides.current ?? true;
        },
        composePrompt: overrides.composePrompt || (async (input) => {
            calls.composed.push(input);
            return `${input.promptValues.标题}；${input.promptValues.描述}`;
        }),
    });
    return { store, repository, ownership, service, calls, ...ownershipModule };
}

async function testTableRepositoryPersistsOwnershipAcrossFreshInstances() {
    const store = createPersistentMemoryStore();
    const first = await createTableFixture({ store });
    const result = await first.service.generate(makeTableRequest());
    assert.equal(result.ok, true);

    const [repositoryModule, ownershipModule] = await Promise.all([
        importFresh('modules/image-generation/stable-image-ownership-repository.js'),
        importFresh('modules/image-generation/stable-image-ownership.js'),
    ]);
    const reloadedRepository = repositoryModule.createStableImageOwnershipRepository({ store });
    const reloadedOwnership = ownershipModule.createStableImageOwnershipService({ store: reloadedRepository });
    const record = await reloadedOwnership.read(result.target);

    assert.equal(record.imagePath, 'user/images/yuzi-phone-generated/post-42.png');
    record.identityValues[0] = 'tampered';
    assert.equal((await reloadedOwnership.read(result.target)).identityValues[0], 'post-42', '仓储回读必须不泄露可变持久记录');
    assert.equal(store.calls.some(([operation]) => operation === 'remove'), false, 'repository 默认不得删除已生成文件归属');
}

async function testTablePersistsExactPathWithoutCanonicalizing() {
    const pathWithFullWidthPunctuation = 'user/images/yuzi-phone-generated/帖子；42.png';
    const fixture = await createTableFixture({
        orchestrator: {
            async generate() {
                return { ok: true, status: 'generated', path: pathWithFullWidthPunctuation };
            },
        },
    });
    const result = await fixture.service.generate(makeTableRequest());

    assert.equal(result.imagePath, pathWithFullWidthPunctuation);
    assert.equal((await fixture.service.read(makeTableRequest())).imagePath, pathWithFullWidthPunctuation);
}

async function testTableGeneratesOnlyFromDeclaredCanvasFieldsAndFixedFolder() {
    const fixture = await createTableFixture();
    const result = await fixture.service.generate(makeTableRequest({
        generation: {
            timeoutMs: 90_000,
            folder: 'not-allowed',
            filename: 'author-cover',
        },
    }));

    assert.equal(result.ok, true);
    assert.equal(result.status, 'generated');
    assert.equal(result.imagePath, 'user/images/yuzi-phone-generated/post-42.png');
    assert.deepEqual(fixture.calls.composed, [{
        canvas: makeCanvas(),
        chatScope: 'chat:alpha',
        promptValues: {
            标题: '深夜咖啡店',
            描述: '窗边的热咖啡和雨夜',
        },
    }]);
    assert.deepEqual(fixture.calls.generated, [{
        timeoutMs: 90_000,
        folder: 'yuzi-phone-generated',
        filename: 'author-cover',
        naturalPrompt: '深夜咖啡店；窗边的热咖啡和雨夜',
    }]);
    assert.deepEqual(fixture.calls.enabled, [{
        chatScope: 'chat:alpha',
        tableName: 'sheet_square',
        canvas: makeCanvas(),
    }]);
    assert.equal(fixture.calls.rechecks.length, 1);
    assert.equal(fixture.calls.rechecks[0].target.physicalTable, 'sheet_square');
    assert.equal(fixture.calls.rechecks[0].target.identityValues[0], 'post-42');
}

async function testTableDisabledAndDuplicateIdentityNeverCallOrchestrator() {
    const disabled = await createTableFixture({ enabled: false });
    const disabledResult = await disabled.service.generate(makeTableRequest());
    assert.deepEqual(disabledResult, { ok: false, status: 'disabled', reason: 'table-disabled' });
    assert.equal(disabled.calls.generated.length, 0);
    assert.equal(disabled.store.calls.some(([operation]) => operation === 'write'), false);

    const duplicate = await createTableFixture();
    const duplicateResult = await duplicate.service.generate(makeTableRequest({
        candidateRows: [
            { '帖子 ID': 'post-42', 标题: '第一条', 描述: 'A' },
            { '帖子 ID': ' post-42 ', 标题: '第二条', 描述: 'B' },
        ],
    }));
    assert.deepEqual(duplicateResult, { ok: false, status: 'invalid-target', reason: 'identity-duplicate' });
    assert.equal(duplicate.calls.generated.length, 0);
}

async function testTableFailureRetainsOldImageAndRegenerationReplacesIt() {
    const store = createPersistentMemoryStore();
    const first = await createTableFixture({ store });
    const initial = await first.service.generate(makeTableRequest());
    assert.equal(initial.ok, true);

    const failing = await createTableFixture({
        store,
        orchestrator: {
            async generate() {
                return { ok: false, status: 'failed', error: { code: 'provider-offline' } };
            },
        },
    });
    const failed = await failing.service.generate(makeTableRequest());
    assert.deepEqual(failed, {
        ok: false,
        status: 'failed',
        reason: 'image-generation-failed',
        previousImagePath: 'user/images/yuzi-phone-generated/post-42.png',
        generation: { ok: false, status: 'failed', error: { code: 'provider-offline' } },
    });
    assert.equal((await failing.service.read(makeTableRequest())).imagePath, 'user/images/yuzi-phone-generated/post-42.png');

    const regenerated = await createTableFixture({
        store,
        orchestrator: {
            async generate() {
                return {
                    ok: true,
                    status: 'generated',
                    path: 'user/images/yuzi-phone-generated/post-42-regenerated.png',
                };
            },
        },
    });
    const replacement = await regenerated.service.generate(makeTableRequest());
    assert.equal(replacement.ok, true);
    assert.equal(replacement.previousImagePath, 'user/images/yuzi-phone-generated/post-42.png');
    assert.equal((await regenerated.service.read(makeTableRequest())).imagePath, 'user/images/yuzi-phone-generated/post-42-regenerated.png');
    assert.equal(store.calls.some(([operation]) => operation === 'remove'), false);
}

async function testTableDirectNaturalPromptRejectsChangedOwnershipBeforeWriting() {
    const fixture = await createTableFixture({
        current: false,
        composePrompt: async () => {
            throw new Error('提供 naturalPrompt 时不应再调用拼接器');
        },
    });
    const result = await fixture.service.generate(makeTableRequest({
        naturalPrompt: '保留这条作者已准备好的自然提示词；不做身份字段规范化。',
    }));

    assert.deepEqual(fixture.calls.generated, [{
        naturalPrompt: '保留这条作者已准备好的自然提示词；不做身份字段规范化。',
        folder: 'yuzi-phone-generated',
    }]);
    assert.deepEqual(result, {
        ok: false,
        status: 'stale',
        reason: 'ownership-changed',
        previousImagePath: '',
    });
    assert.equal(await fixture.service.read(makeTableRequest()), null, '归属复核失败不得把晚到图片写进旧内容');
}

async function testTablePreventsDuplicatesAndIsolatesInvalidatedChats() {
    const alphaWait = createDeferred();
    const betaWait = createDeferred();
    const generated = [];
    const fixture = await createTableFixture({
        orchestrator: {
            async generate(input) {
                generated.push(input);
                return input.naturalPrompt.includes('beta') ? betaWait.promise : alphaWait.promise;
            },
        },
        composePrompt: async (input) => (input.chatScope === 'chat:beta' ? 'beta prompt' : 'alpha prompt'),
    });

    const alphaRequest = makeTableRequest();
    const alphaPending = fixture.service.generate(alphaRequest);
    const duplicate = await fixture.service.generate(alphaRequest);
    assert.deepEqual(duplicate, { ok: false, status: 'busy', reason: 'generation-in-progress' });
    await flushMicrotasks();
    assert.equal(generated.length, 1, '同一稳定归属生成中必须防重复');

    const betaPending = fixture.service.generate(makeTableRequest({ chatScope: 'chat:beta' }));
    fixture.service.invalidateChatScope('chat:alpha');
    alphaWait.resolve({ ok: true, status: 'generated', path: 'user/images/yuzi-phone-generated/alpha-late.png' });
    betaWait.resolve({ ok: true, status: 'generated', path: 'user/images/yuzi-phone-generated/beta.png' });

    const [alpha, beta] = await Promise.all([alphaPending, betaPending]);
    assert.deepEqual(alpha, {
        ok: false,
        status: 'stale',
        reason: 'ticket-invalid',
        previousImagePath: '',
    });
    assert.equal(beta.ok, true, '一个聊天切换/撤销后，其他聊天的合法请求必须仍可提交');
    assert.equal(await fixture.service.read(alphaRequest), null);
    assert.equal((await fixture.service.read(makeTableRequest({ chatScope: 'chat:beta' }))).imagePath, 'user/images/yuzi-phone-generated/beta.png');
}

runSuite('image-generation-table-and-mapping', [
    ['character mapping uses canonical getSheetKeys source', testBuildModelUsesCanonicalSheetOrderingSource],
    ['character mapping preserves sheet identity and table order', testBuildModelKeepsSheetIdentityAndTableOrder],
    ['character mapping retains unavailable mappings without silent remap', testBuildModelRetainsUnavailableMappingsWithoutSilentlyRemappingColumns],
    ['compose prompt uses explicit name order and first matching mapping', testComposePromptUsesExplicitNameOrderAndFirstMatchingMapping],
    ['compose prompt scans description with longest-name priority', testComposePromptScansDescriptionWithLongestNamePriority],
    ['compose prompt keeps first empty match and deduplicates columns', testComposePromptKeepsFirstEmptyMatchAndDeduplicatesColumns],
    ['table repository persists ownership across fresh instances', testTableRepositoryPersistsOwnershipAcrossFreshInstances],
    ['table persists exact path without canonicalizing', testTablePersistsExactPathWithoutCanonicalizing],
    ['table generates only from declared canvas fields and fixed folder', testTableGeneratesOnlyFromDeclaredCanvasFieldsAndFixedFolder],
    ['table disabled and duplicate identity never call orchestrator', testTableDisabledAndDuplicateIdentityNeverCallOrchestrator],
    ['table failure retains old image and regeneration replaces it', testTableFailureRetainsOldImageAndRegenerationReplacesIt],
    ['table direct natural prompt rejects changed ownership before writing', testTableDirectNaturalPromptRejectsChangedOwnershipBeforeWriting],
    ['table prevents duplicate requests and isolates invalidated chats', testTablePreventsDuplicatesAndIsolatesInvalidatedChats],
]);
