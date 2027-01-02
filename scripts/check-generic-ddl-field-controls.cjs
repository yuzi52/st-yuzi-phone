const { assert, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');

const FILES = {
    ddlFieldMetadata: 'modules/table-viewer/ddl-field-metadata.js',
    genericRuntime: 'modules/table-viewer/generic-runtime.js',
    listPageRenderer: 'modules/table-viewer/list-page-renderer.js',
    addRowModal: 'modules/table-viewer/add-row-modal.js',
    detailPageRenderer: 'modules/table-viewer/detail-page-renderer.js',
    detailRowPayload: 'modules/table-viewer/detail-row-payload.js',
    detailPageTemplate: 'modules/table-viewer/detail-page-template.js',
    detailEditField: 'modules/table-viewer/detail-edit-field.js',
    detailEditController: 'modules/table-viewer/detail-edit-controller.js',
    mergedTemplateSample: 'docs/reference/merged-template-sample.json',
};

async function testExecutableDdlMetadataContract() {
    const {
        createDdlFieldMetadata,
        resolveDdlFieldMetadata,
        findFirstEnumValidationError,
        getDdlFieldMetadataForIndex,
    } = await importModule(FILES.ddlFieldMetadata);

    const sample = JSON.parse(readSource(FILES.mergedTemplateSample));
    const sheet = sample.sheet_inventory;
    assert.ok(sheet?.sourceData?.ddl && Array.isArray(sheet.content?.[0]), '模板样例必须包含 sheet_inventory DDL 与表头');
    const headers = sheet.content[0];

    let reads = 0;
    const fields = {
        sheetKey: 'sheet_inventory',
        headers,
        rawHeaders: headers,
        getTableData() { reads += 1; return { sheet_inventory: sheet }; },
    };
    const metadata = resolveDdlFieldMetadata(fields);
    assert.equal(reads, 1, '缺少字段映射时只补读一次');
    assert.equal(resolveDdlFieldMetadata({ ...fields, ddlFieldMetadata: metadata }), metadata);
    assert.equal(reads, 1, '已有字段映射时直接复用，不再读表');
    assert.equal(metadata.hasDdl, true);
    assert.ok(metadata.enumConstraints.length >= 2);
    assert.equal(typeof createDdlFieldMetadata, 'function');

    const typeMeta = getDdlFieldMetadataForIndex(metadata, 2);
    assert.equal(typeMeta?.type, 'enum');
    assert.equal(typeMeta.header, '类型');
    assert.equal(typeMeta.columnName, 'item_type');
    assert.deepEqual(typeMeta.options, ['消耗品', '材料', '任务物品', '道具']);

    const qualityMeta = getDdlFieldMetadataForIndex(metadata, 4);
    assert.equal(qualityMeta?.type, 'enum');
    assert.equal(qualityMeta.header, '品质');
    assert.equal(qualityMeta.columnName, 'quality');
    assert.deepEqual(qualityMeta.options, ['普通', '优秀', '稀有', '史诗', '传说', '神话']);

    const fieldIndexes = headers.map((_, index) => index);
    const invalidType = findFirstEnumValidationError({
        ddlFieldMetadata: metadata,
        data: { 物品名称: '1', 类型: '1', 数量: '1', 品质: '普通', 描述: '1' },
        fieldIndexes,
    });
    assert.equal(invalidType?.field, '类型');
    assert.ok(invalidType.message.includes('消耗品、材料、任务物品、道具'));

    const invalidQuality = findFirstEnumValidationError({
        ddlFieldMetadata: metadata,
        data: { 物品名称: '1', 类型: '消耗品', 数量: '1', 品质: '1', 描述: '1' },
        fieldIndexes,
    });
    assert.equal(invalidQuality?.field, '品质');
    assert.ok(invalidQuality.message.includes('普通、优秀、稀有、史诗、传说、神话'));

    assert.equal(findFirstEnumValidationError({
        ddlFieldMetadata: metadata,
        data: { 物品名称: '小药瓶', 类型: '消耗品', 数量: '1', 品质: '普通', 描述: '恢复少量体力' },
        fieldIndexes,
    }), null);
    assert.equal(findFirstEnumValidationError({
        ddlFieldMetadata: metadata,
        data: { 物品名称: '空白枚举交给库校验', 类型: '   ', 品质: '' },
        fieldIndexes,
    }), null, '空值不得被枚举前置校验拦截');
}

function testWiringAndGuardrails() {
    const src = Object.fromEntries(
        Object.entries(FILES)
            .filter(([k]) => k !== 'mergedTemplateSample')
            .map(([k, p]) => [k, readSource(p)]),
    );

    const requiredSnippets = [
        [src.ddlFieldMetadata, 'const CHECK_IN_PATTERN ='],
        [src.ddlFieldMetadata, 'function parseSqlValueList(listText) {'],
        [src.ddlFieldMetadata, 'function extractLineComment(line) {'],
        [src.ddlFieldMetadata, "rawValue.trim() === ''"],
        [src.genericRuntime, "import { createDdlFieldMetadata } from './ddl-field-metadata.js';"],
        [src.genericRuntime, 'const ddlFieldMetadata = createDdlFieldMetadata({'],
        [src.genericRuntime, "ddl: sheet?.sourceData?.ddl || ''"],
        [src.genericRuntime, 'ddlFieldMetadata,'],
        [src.listPageRenderer, 'ddlFieldMetadata,'],
        [src.addRowModal, 'resolveDdlFieldMetadata('],
        [src.addRowModal, 'function buildAddRowFieldControlHtml(field) {'],
        [src.addRowModal, '<select class="phone-modal-field-input"'],
        [src.addRowModal, 'fieldMetadata: getDdlFieldMetadataForIndex(effectiveDdlFieldMetadata, idx),'],
        [src.addRowModal, "modalRuntime.addEventListener(input, 'change', syncDraftValue);"],
        [src.addRowModal, 'const enumValidationError = findFirstEnumValidationError({'],
        [src.addRowModal, 'ddlFieldMetadata: effectiveDdlFieldMetadata,'],
        [src.addRowModal, "action: 'add-row.validation-failed'"],
        [src.detailPageRenderer, 'resolveDdlFieldMetadata('],
        [src.detailPageRenderer, 'ddlFieldMetadata: effectiveDdlFieldMetadata,'],
        [src.detailRowPayload, "import { getDdlFieldMetadataForIndex } from './ddl-field-metadata.js';"],
        [src.detailRowPayload, 'fieldMetadata: getDdlFieldMetadataForIndex(ddlFieldMetadata, rawColIndex),'],
        [src.detailPageTemplate, "import { buildDetailEditControlHtml } from './detail-edit-field.js';"],
        [src.detailEditField, 'function buildDetailEditControlHtml(pair) {'],
        [src.detailEditField, '<select class="phone-row-detail-input"'],
        [src.detailEditField, '不在可选项中'],
        [src.detailEditField, "${pair.isLocked ? 'disabled' : ''}"],
        [src.detailEditController, "import { findFirstEnumValidationError } from './ddl-field-metadata.js';"],
        [src.detailEditController, 'event.target instanceof HTMLSelectElement'],
        [src.detailEditController, "controllerRuntime.addEventListener(container, 'change'"],
        [src.detailEditController, 'const enumValidationError = findFirstEnumValidationError({'],
        [src.detailEditController, "action: 'row.save.validation-failed'"],
    ];
    for (const [text, snippet] of requiredSnippets) {
        assert.ok(text.includes(snippet), `缺少关键契约片段: ${snippet}`);
    }

    const forbiddenSnippets = [
        [src.genericRuntime, "action: 'ddl-field-metadata.resolved'"],
        [src.genericRuntime, 'summarizeDdlFieldMetadata'],
        [src.addRowModal, "action: 'add-row.controls.resolved'"],
        [src.addRowModal, 'summarizeAddRowControls'],
        [src.detailPageRenderer, "action: 'detail.controls.resolved'"],
        [src.detailPageRenderer, 'summarizeDetailControls'],
        [src.detailEditController, 'getTableData'],
    ];
    for (const [text, snippet] of forbiddenSnippets) {
        assert.ok(!text.includes(snippet), `不应存在已禁止片段: ${snippet}`);
    }
}

runSuite('generic-ddl-field-controls', [
    ['executable inventory DDL metadata & enum validation', testExecutableDdlMetadataContract],
    ['add/detail DDL control wiring & debug-log/getTableData guardrails', testWiringAndGuardrails],
]);
