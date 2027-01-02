const {
    assert,
    importModule,
    readSource,
    runSuite,
} = require('./helpers/test-env.cjs');

const collapseWs = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const hasNorm = (content, snippet) => collapseWs(content).includes(collapseWs(snippet));

function assertIncludesAll(source, snippets, context) {
    for (const snippet of snippets) {
        assert.ok(source.includes(snippet), `${context} 缺少契约片段: ${snippet}`);
    }
}

function assertExcludesAll(source, snippets, context) {
    for (const snippet of snippets) {
        assert.equal(source.includes(snippet), false, `${context} 不应包含: ${snippet}`);
    }
}

function extractCallBlock(source, callee) {
    const start = source.indexOf(`${callee}(`);
    if (start < 0) return '';
    let depth = 0;
    for (let i = start + callee.length; i < source.length; i += 1) {
        if (source[i] === '(') depth += 1;
        else if (source[i] === ')') {
            depth -= 1;
            if (depth === 0) return collapseWs(source.slice(start, i + 1));
        }
    }
    return '';
}

function testMediaUploadModuleContracts() {
    assertIncludesAll(readSource('modules/settings-app/services/media-upload.js'), [
        'export { pickImageFile } from',
        'export { pickImageFiles } from',
        'estimateBase64Bytes,',
        'estimateIconsStorageBytes,',
        'export { downloadTextFile } from',
    ], 'media-upload facade');

    assertIncludesAll(readSource('modules/settings-app/services/media-upload/core.js'), [
        'export function clampNumber(',
        'export function fileToDataUrl(',
        'export function estimateBase64Bytes(',
        'export function estimateIconsStorageBytes(',
    ], 'media-upload/core');

    const crop = readSource('modules/settings-app/services/media-upload/crop.js');
    assertIncludesAll(crop, [
        'export async function compressDataUrl(',
        'export async function openImageCropDialog(',
        "from '../../../phone-core/shell-temporary-layer-host.js';",
        'export function mountPhoneImageCropOverlay(',
        'options.showCropFullImageButton !== false',
        'options.cropFullImageButtonText',
        't("全图")',
        'phone-image-crop-full',
        'normalizeCropRect({ x: 0, y: 0, w: 1, h: 1 }, constraints)',
        'isDisposed()',
        'return !!safeRuntime?.isDisposed?.();',
        'if (runtime.isDisposed()) return null;',
        'unmountOverlay = mountPhoneImageCropOverlay(overlay,',
    ], 'media-upload/crop');
    assertExcludesAll(crop, ['document.body.appendChild(overlay);'], 'media-upload/crop');
    assert.ok(hasNorm(crop, 'const isDialogActive = () => !isClosed && !runtime.isDisposed();'));
    assert.ok(hasNorm(crop, 'const syncDisplayRect = () => { if (!isDialogActive()) return;'));
    assert.ok(hasNorm(crop, 'runtime.requestAnimationFrame(() => { if (!isDialogActive()) return;'));

    const picker = readSource('modules/settings-app/services/media-upload/picker.js');
    assertIncludesAll(picker, [
        'export function pickImageFile(',
        'const compress = options.compress !== false;',
        'const best = compress',
        ': croppedDataUrl;',
        'const skipCrop = options.skipCrop === true;',
        'const croppedDataUrl = skipCrop',
        '? rawDataUrl',
        'callback(best, Object.freeze({',
        "name: String(file.name || '')",
        "type: String(file.type || '')",
        'const isDisposed = () => !!runtime?.isDisposed?.();',
    ], 'media-upload/picker');
    assert.ok(hasNorm(picker, 'const rawDataUrl = await fileToDataUrl(file); if (isDisposed()) return;'));
    assert.ok(hasNorm(picker, ': await openImageCropDialog(rawDataUrl, options); if (isDisposed()) return;'));
    assert.ok(hasNorm(picker, 'if (isDisposed()) return null;'));

    const rawPicker = readSource('modules/settings-app/services/media-upload/raw-picker.js');
    assertIncludesAll(rawPicker, [
        'export function pickImageFiles(',
        'input.multiple = options.multiple !== false;',
        'const files = [...(input.files || [])];',
        'file,',
        'files.map(imageFileRecord)',
        "files.find(file => !String(file.type || '').startsWith('image/'))",
        'files.find(file => Number(file.size) > maxBytes)',
        "createRuntimeScope('image-file-picker')",
        "runtime.addEventListener(input, 'cancel', runtime.dispose",
        "runtime.addEventListener(window, 'focus'",
        'owner?.registerCleanup?.(runtime.dispose)',
        'unregister?.(); input.remove();',
    ], 'media-upload/raw-picker');
    assert.ok(rawPicker.indexOf('const invalidFile =') < rawPicker.indexOf('callback(Object.freeze('));
    assert.ok(rawPicker.indexOf('const oversizedFile =') < rawPicker.indexOf('callback(Object.freeze('));
    assertExcludesAll(rawPicker, ['fileToDataUrl', 'openImageCropDialog', 'compressDataUrl'], 'media-upload/raw-picker');

    const cropCss = readSource('styles/phone-base/08-image-crop.css');
    assertIncludesAll(cropCss, [
        'position: absolute;',
        'min-height: 100%;',
        '.phone-image-crop-actions-secondary',
        'position: sticky;',
        'bottom: 0;',
        'align-items: flex-start;',
        'width: var(--yuzi-phone-crop-handle-compact-size);',
        'height: var(--yuzi-phone-crop-handle-compact-size);',
        'var(--yuzi-settings-layer-scrim)',
        'var(--yuzi-settings-group-card)',
        'var(--yuzi-settings-alert-radius)',
        'var(--yuzi-settings-alert-shadow)',
    ], '08-image-crop.css');
    assertExcludesAll(cropCss, ['min-height: 100dvh;'], '08-image-crop.css');

    assertIncludesAll(readSource('modules/settings-app/services/media-upload/download.js'), ['export function downloadTextFile('], 'media-upload/download');
}

async function testAppearanceAndButtonUploadIntegration() {
    const [appearance, background] = await Promise.all([
        importModule('modules/settings-app/services/appearance-settings.js'),
        importModule('modules/settings-app/services/appearance-settings/background-service.js'),
    ]);

    assertIncludesAll(readSource('modules/settings-app/services/appearance-settings.js'), [
        'createIconUploadService({',
        'getAppearancePack: getAppearancePackImpl,',
    ], 'appearance-settings');
    assert.equal(appearance.setupBgUpload, background.setupBgUpload, '背景上传直接重导出原函数，保留完整 options');

    let runtimeRead = false;
    const list = { innerHTML: '' };
    const disposeIcons = appearance.renderIconUploadList(list, {
        items: [],
        get runtime() { runtimeRead = true; return {}; },
    });
    assert.equal(runtimeRead, true);
    assert.ok(list.innerHTML.includes('无数据'));
    assert.equal(typeof disposeIcons, 'function');
    disposeIcons();

    const bgSrc = readSource('modules/settings-app/services/appearance-settings/background-service.js');
    const bgPickCall = extractCallBlock(bgSrc, 'pickImageFile');
    assertIncludesAll(bgSrc, [
        "from '../media-upload.js';",
        'export function setupBgUpload(container, options = {})',
        "const saved = savePhoneSetting('backgroundImage', dataUrl);",
        'if (saved !== true)',
    ], 'background-service');
    assertExcludesAll(bgSrc, ['quality: 0.8'], 'background-service');
    assert.match(bgPickCall, /\bruntime\b/);
    assert.match(bgPickCall, /\bmaxSizeMB:\s*12\b/);
    assert.match(bgPickCall, /\bcompress:\s*false\b/);
    assertIncludesAll(readSource('modules/settings-app/constants.js'), ['backgroundImageBytes: 12 * 1024 * 1024'], 'settings-app/constants');

    const iconSrc = readSource('modules/settings-app/services/appearance-settings/icon-upload-service.js');
    const iconPickCall = extractCallBlock(iconSrc, 'pickImageFile');
    assertIncludesAll(iconSrc, [
        "from '../media-upload.js';",
        'const renderIconUploadList = (listEl, options = {}) =>',
        'pickImageFile((dataUrl) => {',
    ], 'icon-upload-service');
    assert.match(iconPickCall, /\bruntime\b/);
    assert.match(iconPickCall, /\bmaxSizeMB:\s*6\b/);

    const buttonSrc = readSource('modules/settings-app/pages/button-style.js');
    const buttonPickCall = extractCallBlock(buttonSrc, 'pickImageFile');
    assertIncludesAll(buttonSrc, [
        "from '../services/media-upload.js';",
        'const isPageDisposed = () => {',
    ], 'pages/button-style');
    assert.match(buttonPickCall, /\bruntime\b/);
    assert.match(buttonPickCall, /\bcompress:\s*false\b/);
    assert.match(buttonPickCall, /\bmaxSizeMB:\s*8\b/);
    assert.ok(hasNorm(buttonPickCall, 'pickImageFile((dataUrl) => { if (!isPageActive()) return;'));
    assert.ok(hasNorm(buttonPickCall, 'onError: (msg) => { if (!isPageActive()) return; showToast(container, msg || t("按钮封面上传失败"), true); }'));

    assertIncludesAll(readSource('modules/settings-app/pages/appearance.js'), [
        'setupBgUpload(container, { runtime })',
        '{ runtime, items: iconSlots },',
    ], 'pages/appearance');
}

runSuite('media-upload-contract', [
    ['media-upload façade / core / crop / picker / raw-picker / CSS 契约', testMediaUploadModuleContracts],
    ['外观背景、图标与按钮封面上传 runtime 接线与压缩策略契约', testAppearanceAndButtonUploadIntegration],
]);
