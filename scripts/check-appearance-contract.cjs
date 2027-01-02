const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const {
    ROOT,
    assert,
    createFakeClock,
    importFresh,
    importModule,
    readSource,
    runSuite,
    withGlobals,
} = require('./helpers/test-env.cjs');
const { createMemoryIndexedDB } = require('./helpers/memory-indexeddb.cjs');

const dataUrl = (text, mime = 'image/png') => `data:${mime};base64,${Buffer.from(text).toString('base64')}`;
const collapseWs = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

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

function section(content, startMarker, endMarker) {
    const start = content.indexOf(startMarker);
    if (start < 0) return '';
    const end = content.indexOf(endMarker, start + startMarker.length);
    return end < 0 ? content.slice(start) : content.slice(start, end);
}

function createStandardMemoryIndexedDB() {
    const base = createMemoryIndexedDB();
    const wrapReq = (req) => Object.assign(req, { onsuccess: null, onerror: null, result: undefined });
    const wrapStore = (store) => ({
        ...store,
        get: (key) => wrapReq(store.get(key)),
        getAll: () => wrapReq(store.getAll()),
        put: (value) => wrapReq(store.put(value)),
        delete: (key) => wrapReq(store.delete(key)),
        clear: () => wrapReq(store.clear()),
    });
    const wrapDb = (db) => {
        if (!db || db.__wrapped) return db;
        const origTx = db.transaction.bind(db);
        db.transaction = (names, mode) => {
            const tx = origTx(names, mode);
            const origObjectStore = tx.objectStore.bind(tx);
            tx.objectStore = (key) => wrapStore(origObjectStore(key));
            return tx;
        };
        db.__wrapped = true;
        return db;
    };
    return {
        open(name, version) {
            const req = base.open(name, version);
            let onSuccessCb = null;
            Object.defineProperty(req, 'onsuccess', {
                configurable: true,
                get: () => (ev) => { wrapDb(req.result); onSuccessCb?.(ev); },
                set: (fn) => { onSuccessCb = fn; },
            });
            return req;
        },
    };
}

async function testAppearanceAssetStorageBehavior() {
    const FakeFileReader = class {
        readAsDataURL(blob) {
            blob.arrayBuffer().then((bytes) => {
                this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`;
                this.onload?.();
            }).catch((error) => { this.error = error; this.onerror?.(); });
        }
    };

    await withGlobals({
        crypto: globalThis.crypto ?? webcrypto,
        FileReader: FakeFileReader,
        window: { setTimeout, clearTimeout },
    }, async () => {
        const [
            { createAppearanceAssetCodec },
            { createAppearanceSettingsContext },
            { createSettingsPersistenceTools },
            { createSettingsRepository },
            { validateSettings, validateSetting, defaultSettings },
        ] = await Promise.all([
            importModule('modules/settings/appearance-asset-repository.js'),
            importModule('modules/settings/appearance-context.js'),
            importModule('modules/settings/persistence.js'),
            importModule('modules/settings/repository.js'),
            importModule('modules/settings/schema.js'),
        ]);

        const entries = new Map();
        let fail = false;
        let pause = null;
        let writes = 0;
        const codec = () => createAppearanceAssetCodec({
            read: async (id) => entries.get(id),
            write: async (rows) => {
                if (!rows.length) return;
                if (pause) await pause;
                if (fail) throw new Error('QuotaExceededError');
                writes += rows.length;
                rows.forEach(([key, value]) => entries.set(key, structuredClone(value)));
            },
        });

        const original = {
            enabled: true,
            backgroundImage: dataUrl('wallpaper'),
            appIcons: { a: dataUrl('icon'), b: dataUrl('icon') },
            phoneToggleCoverImage: dataUrl('wallpaper'),
            appearanceFontLibrary: { userFonts: [{ dataUrl: dataUrl('font', 'font/woff2') }] },
            appearanceResourcePool: { icons: [{ dataUrl: dataUrl('icon') }] },
            other: { untouched: '外观以外的设置保持原样' },
        };
        const errors = [];
        let saves = 0;
        const host = { extensionSettings: { YuziPhone: structuredClone(original) }, saveSettingsDebounced: () => { saves += 1; } };
        const bridge = createAppearanceSettingsContext({
            getHostContext: () => host,
            extensionName: 'YuziPhone',
            codec: codec(),
            onError: (e) => errors.push(e),
        });

        let resume;
        pause = new Promise((resolve) => { resume = resolve; });
        const initPromise = bridge.initialize();
        await nextTurn();
        assert.deepEqual(host.extensionSettings.YuziPhone, original, '迁移事务完成前不能动宿主原设置');
        resume();
        pause = null;
        await initPromise;

        assert.equal(writes, 3, '壁纸、图标和字体按内容复用，重复图标只写一份');
        assert.equal(saves, 1);
        assert.doesNotMatch(JSON.stringify(host.extensionSettings.YuziPhone), /data:|base64/);
        assert.deepEqual(bridge.getContext().extensionSettings.YuziPhone, original, '运行时和导出仍得到完整 Data URL');
        assert.deepEqual(host.extensionSettings.YuziPhone.other, original.other);
        for (const asset of entries.values()) {
            assert.ok(asset.blob instanceof Blob);
            assert.ok(asset.blob.size > 0);
            assert.equal(Object.hasOwn(asset, 'dataUrl'), false, 'IndexedDB 存 Blob 而非 Base64 字符串');
        }

        const refs = structuredClone(host.extensionSettings.YuziPhone);
        await bridge.getContext().saveSettingsDebounced();
        assert.equal(writes, 3, '普通设置保存不重新写图片');
        assert.deepEqual(host.extensionSettings.YuziPhone, refs, '不变资源保持相同引用');

        const reload = createAppearanceSettingsContext({ getHostContext: () => host, extensionName: 'YuziPhone', codec: codec() });
        await reload.initialize();
        assert.deepEqual(reload.getContext().extensionSettings.YuziPhone, original, '刷新后无损恢复壁纸、封面、图标、字体和旧资源池');
        assert.equal(writes, 3, '刷新也不会重复存储资源');

        const runtime = reload.getContext().extensionSettings.YuziPhone;
        runtime.backgroundImage = dataUrl('replacement');
        assert.deepEqual(host.extensionSettings.YuziPhone, refs, '即使别的扩展保存整份设置，也读不到运行时 Base64');
        await reload.getContext().saveSettingsDebounced();
        assert.equal(writes, 4);
        assert.notEqual(host.extensionSettings.YuziPhone.backgroundImage, refs.backgroundImage);

        runtime.backgroundImage = original.backgroundImage;
        await reload.getContext().saveSettingsDebounced();
        assert.equal(writes, 4, '切换回来复用磁盘资源，不因反复应用皮肤而膨胀');
        assert.equal(host.extensionSettings.YuziPhone.backgroundImage, refs.backgroundImage);

        // 失败保留旧版 Base64，重试成功才剥离；队列失败不会毒化后续保存
        const failedOriginal = { ...structuredClone(original), backgroundImage: dataUrl('quota-test') };
        const failureHost = { extensionSettings: { YuziPhone: structuredClone(failedOriginal) }, saveSettingsDebounced: () => {} };
        const retry = createAppearanceSettingsContext({
            getHostContext: () => failureHost,
            extensionName: 'YuziPhone',
            codec: codec(),
            onError: (e) => errors.push(e),
        });
        fail = true;
        await retry.initialize();
        assert.deepEqual(failureHost.extensionSettings.YuziPhone, failedOriginal);
        assert.equal(await retry.whenSaved(), false);
        assert.equal(errors.length, 1);
        fail = false;
        assert.equal(await retry.getContext().saveSettingsDebounced(), true);
        assert.doesNotMatch(JSON.stringify(failureHost.extensionSettings.YuziPhone), /base64/);

        // 连续应用 / 清除按请求顺序提交，旧异步写入不能覆盖新状态
        const ctx = retry.getContext();
        ctx.extensionSettings.YuziPhone.backgroundImage = dataUrl('slow');
        pause = new Promise((resolve) => { resume = resolve; });
        const first = ctx.saveSettingsDebounced();
        ctx.extensionSettings.YuziPhone.backgroundImage = null;
        const second = ctx.saveSettingsDebounced();
        resume();
        pause = null;
        await Promise.all([first, second]);
        assert.equal(failureHost.extensionSettings.YuziPhone.backgroundImage, null);

        // 资源缺失时 UI 回退，保存其他设置不破坏另一台设备的引用
        const missingHost = { extensionSettings: { YuziPhone: structuredClone(refs) }, saveSettingsDebounced: () => {} };
        let warnings = 0;
        const missing = createAppearanceSettingsContext({
            getHostContext: () => missingHost,
            extensionName: 'YuziPhone',
            codec: createAppearanceAssetCodec({ read: async () => undefined, write: async () => {} }),
            onMissing: () => { warnings += 1; },
        });
        await missing.initialize();
        assert.equal(warnings, 1);
        assert.equal(missing.getContext().extensionSettings.YuziPhone.backgroundImage, '');
        assert.deepEqual(missingHost.extensionSettings.YuziPhone, refs);

        const repo = createSettingsRepository({ getContext: missing.getContext, extensionName: 'YuziPhone', defaultSettings, clone: structuredClone, validateSettings });
        const tools = createSettingsPersistenceTools({
            getContext: missing.getContext,
            ensureNamespace: repo.ensureNamespace,
            defaultSettings,
            extensionName: 'YuziPhone',
            clone: structuredClone,
            validateSetting,
            onSettingChanged: missing.markChanged,
        });
        tools.savePhoneSetting('enabled', false);
        tools.flushPhoneSettingsSave();
        await missing.whenSaved();
        assert.equal(missingHost.extensionSettings.YuziPhone.enabled, false);
        assert.equal(missingHost.extensionSettings.YuziPhone.backgroundImage, refs.backgroundImage);
        assert.deepEqual(missingHost.extensionSettings.YuziPhone.appearanceFontLibrary, refs.appearanceFontLibrary, 'schema 归一化不得丢失缺失字体的引用');

        tools.savePhoneSetting('backgroundImage', null);
        tools.flushPhoneSettingsSave();
        await missing.whenSaved();
        assert.equal(missingHost.extensionSettings.YuziPhone.backgroundImage, null, '明确清除背景才删除引用');

        tools.resetPhoneSettingsToDefault();
        tools.flushPhoneSettingsSave();
        await missing.whenSaved();
        assert.equal(missingHost.extensionSettings.YuziPhone.backgroundImage, null);
        assert.deepEqual(missingHost.extensionSettings.YuziPhone.appIcons, {});

        // 原生仓库边界：事务中止不能返回假成功且不能污染内存去重索引
        let abort = true;
        const disk = new Map();
        await withGlobals({
            indexedDB: {
                open() {
                    const request = {};
                    queueMicrotask(() => {
                        request.result = {
                            createObjectStore() {},
                            close() {},
                            transaction() {
                                const tx = { error: new Error('transaction aborted'), abort() { tx.onabort?.(); } };
                                const staged = new Map();
                                tx.objectStore = () => ({
                                    add(asset, id) { staged.set(id, structuredClone(asset)); },
                                    get(id) {
                                        const readReq = {};
                                        queueMicrotask(() => { readReq.result = disk.get(id); readReq.onsuccess?.(); });
                                        return readReq;
                                    },
                                });
                                setImmediate(() => {
                                    if (abort && staged.size) { tx.onabort?.(); return; }
                                    staged.forEach((v, k) => disk.set(k, v));
                                    tx.oncomplete?.();
                                });
                                return tx;
                            },
                        };
                        request.onupgradeneeded?.();
                        request.onsuccess?.();
                    });
                    return request;
                },
            },
        }, async () => {
            const { createAppearanceAssetCodec: createNativeCodec } = await importFresh('modules/settings/appearance-asset-repository.js', 'native-abort');
            const native = createNativeCodec();
            await assert.rejects(native.serialize({ backgroundImage: dataUrl('native') }), /transaction aborted/);
            assert.equal(disk.size, 0);
            abort = false;
            const nativeRefs = await native.serialize({ backgroundImage: dataUrl('native') });
            assert.equal(disk.size, 1, '失败事务不能污染内存去重索引，重试必须实际写库');
            assert.equal((await native.hydrate(nativeRefs)).settings.backgroundImage, dataUrl('native'));
        });

        const index = readSource('index.js');
        assert.ok(
            index.indexOf('await initializePhoneSettings();') < index.indexOf('await initializeQQV2Runtime();'),
            '启动时先恢复资源，再启动任何 UI / QQ',
        );
    });
}

async function testDebounceFlushBehaviorAndContracts() {
    const clock = createFakeClock();
    await withGlobals({ window: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout } }, async () => {
        const { createDebouncedTask } = await importModule('modules/runtime-manager.js');
        const calls = [];
        const debounced = createDebouncedTask((...args) => calls.push(args), 200);

        debounced('stale');
        debounced.cancel();
        assert.equal(clock.pendingCount(), 0);
        debounced.flush();
        assert.equal(calls.length, 0, 'cancel() 会清空定时器与待保存参数，后续 flush 不补发');

        debounced('first');
        debounced('latest');
        assert.equal(clock.pendingCount(), 1);
        debounced.flush();
        assert.equal(clock.pendingCount(), 0);
        debounced.flush();
        assert.deepEqual(calls, [['latest']], 'flush() 仅以最新待保存参数立即执行一次');
    });

    const layout = collapseWs(readSource('modules/settings-app/services/appearance-settings/layout-settings.js'));
    assert.match(layout, /addCleanup\(\s*\(\)\s*=>\s*\{?\s*debouncedSave\.flush\?\.\(\)/);
    assert.doesNotMatch(layout, /addCleanup\(\s*\(\)\s*=>\s*\{?\s*debouncedSave\.cancel\?\.\(\)/);
    assert.match(layout, /addListener\(\s*input\s*,\s*'change'\s*,\s*\(\)\s*=>\s*\{[^}]*debouncedSave\.cancel\?\.\(\);[^}]*clampLayoutValue\([^)]*\)[^}]*savePhoneSetting\(\s*item\.key\s*,\s*value\s*\)/);

    const buttonStyle = collapseWs(readSource('modules/settings-app/pages/button-style.js'));
    assert.match(buttonStyle, /addCleanup\(\s*\(\)\s*=>\s*\{?\s*saveToggleSizeDebounced\.flush\?\.\(\)/);
    assert.doesNotMatch(buttonStyle, /addCleanup\(\s*\(\)\s*=>\s*\{?\s*saveToggleSizeDebounced\.cancel\?\.\(\)/);
    assert.match(buttonStyle, /if\s*\(\s*immediate\s*\)\s*\{\s*saveToggleSizeDebounced\.cancel\?\.\(\);\s*savePhoneSetting\(\s*'phoneToggleStyleSize'\s*,\s*next\s*\);\s*emitToggleStyleUpdated\(\);/);
    assert.match(buttonStyle, /addListener\(\s*sizeRange\s*,\s*'input'\s*,\s*\(\)\s*=>\s*\{?\s*setSizeValue\(\s*sizeRange\.value\s*,\s*false\s*,\s*false\s*\)/);
}

async function testAppearancePackRepositoryBehavior() {
    await withGlobals({ indexedDB: createStandardMemoryIndexedDB() }, async () => {
        const repo = await importFresh('modules/settings-app/services/appearance-settings/appearance-pack-repository.js', 'pack-repo-idb');
        const pack = {
            format: 'yuzi-phone-appearance-pack',
            schemaVersion: 1,
            name: '测试皮肤包',
            wallpapers: [{ id: 'w1', name: 'Wall', mime: 'image/png', dataUrl: dataUrl('wall-bytes') }],
            icons: [{ id: 'i1', name: '设置', slotKey: 'dock_settings', mime: 'image/png', dataUrl: dataUrl('icon-bytes') }],
            iconPool: [],
        };

        const saved = await repo.saveAppearancePack(pack, { id: 'pack-1', sourceFileName: 'test.json' });
        assert.equal(saved.success, true, saved.message);
        assert.match(saved.message, /未自动应用/);
        assert.equal(Object.hasOwn(saved, 'pack'), false, 'saveAppearancePack 不返回完整 pack 大对象');
        assert.equal(saved.meta.id, 'pack-1');

        const listed = await repo.listAppearancePacks();
        assert.equal(listed.success, true);
        assert.equal(listed.packs.length, 1);
        assert.equal(Object.hasOwn(listed.packs[0], 'pack'), false, 'listAppearancePacks 只返回 metadata');
        assert.equal(listed.stats.count, 1);

        const loaded = await repo.getAppearancePack('pack-1');
        assert.equal(loaded.success, true);
        assert.equal(loaded.pack.wallpapers.length, 1);

        const deleted = await repo.deleteAppearancePack('pack-1');
        assert.equal(deleted.success, true);
        const afterDelete = await repo.listAppearancePacks();
        assert.equal(afterDelete.packs.length, 0);
    });
}

async function testAppearanceSettingsAndRepositoryContracts() {
    const facadeExports = await importModule('modules/settings-app/services/appearance-settings.js');
    const requiredExports = [
        'setupBgUpload', 'renderIconUploadList', 'setupAppearanceToggles', 'renderHiddenTableAppsList',
        'setupIconLayoutSettings', 'getLayoutValue', 'importAppearanceResourcePackFromData', 'exportAppearanceResourcePack',
        'listAppearancePacks', 'getAppearancePack', 'saveAppearancePack', 'deleteAppearancePack',
        'getAppearancePackRepositoryStats', 'importAppearancePackToRepository', 'applyAppearancePackFromRepository',
        'deleteAppearancePackFromRepository', 'clearAppearanceResourcePoolIcons', 'getAppearanceFontLibraryViewModel',
        'importAppearanceFontFile', 'importAppearanceFontCssUrl', 'selectAppearanceFont', 'deleteAppearanceFont',
        'applyAppearanceFontLibrary', 'getHomeAppLabelColorModeValue', 'setupHomeAppLabelColorSettings',
    ];
    for (const name of requiredExports) {
        assert.equal(typeof facadeExports[name], 'function', `appearance-settings facade 必须暴露 ${name}()`);
    }

    // Pack repository source contracts
    const repoSrc = readSource('modules/settings-app/services/appearance-settings/appearance-pack-repository.js');
    const listSec = section(repoSrc, 'export async function listAppearancePacks()', 'export async function getAppearancePack(id)');
    const saveSec = section(repoSrc, 'export async function saveAppearancePack(packInput, options = {})', 'export async function deleteAppearancePack(id)');
    assertIncludesAll(repoSrc, [
        "export const DB_NAME = 'yuzi-phone-appearance-packs';",
        "export const STORE_PACKS = 'appearancePacks';",
        'export const DB_VERSION = 1;',
        'indexedDB.open(DB_NAME, DB_VERSION)',
        "db.createObjectStore(STORE_PACKS, { keyPath: 'id' })",
        'export const MAX_PACK_COUNT = 20;',
        'export const MAX_SINGLE_PACK_BYTES = 20 * 1024 * 1024;',
        'export const MAX_TOTAL_PACK_BYTES = 100 * 1024 * 1024;',
        'function createEntryMeta(entry)',
        'let saveQueue = Promise.resolve();',
        'function enqueueRepositoryWrite(operation)',
        'function classifyIdbError(error)',
        "return 'quota';",
        "return 'access';",
        "return 'unknown';",
        'errorType: classifyIdbError(error)',
    ], 'appearance-pack-repository');
    assertExcludesAll(repoSrc, ['importTableAsJson', 'dangerouslyImportFullSnapshotViaApi', 'savePhoneSetting(', 'savePhoneSettingsPatch('], 'appearance-pack-repository');
    assertIncludesAll(listSec, ['.map(createEntryMeta)', 'packs,'], 'listAppearancePacks');
    assertExcludesAll(listSec, ['pack:', 'entry.pack'], 'listAppearancePacks');
    assertIncludesAll(saveSec, [
        'validateAppearanceResourcePack(packInput)',
        'stats.count >= MAX_PACK_COUNT',
        'entry.totalBytes > MAX_SINGLE_PACK_BYTES',
        'stats.totalBytes - replacedBytes + entry.totalBytes > MAX_TOTAL_PACK_BYTES',
        'return enqueueRepositoryWrite(async () => {',
        '美化包已保存到仓库，当前外观未自动应用',
    ], 'saveAppearancePack');
    assertExcludesAll(saveSec, ['pack: entry.pack', 'pack: null'], 'saveAppearancePack');

    // Facade atomic delete & apply contracts
    const facadeSrc = readSource('modules/settings-app/services/appearance-settings.js');
    const facadeDeleteSec = section(facadeSrc, 'export async function deleteAppearancePackFromRepository(id)', 'export function exportAppearanceResourcePack(options = {})');
    assertIncludesAll(facadeSrc, ['applyAppearanceResourcePackImpl(entryResult.pack, { activePackId: entryResult.meta?.id || id })'], 'appearance-settings facade');
    assertExcludesAll(facadeSrc, ["backgroundImage: ''"], 'appearance-settings facade');
    assertIncludesAll(facadeDeleteSec, [
        'buildPackIconOriginCleanup(settings, targetPackId)',
        'const settingsBackup = {',
        'appIcons: iconCleanup.appIcons',
        'appIconOrigins: iconCleanup.appIconOrigins',
        "if (activeCleared) patch.appearanceActivePackId = '';",
        'if (!saved || !flushPhoneSettingsSave() || !await waitForPhoneSettingsSave())',
        '仓库包未删除',
        'savePhoneSettingsPatch(settingsBackup)',
    ], 'deleteAppearancePackFromRepository');
    assert.ok(
        facadeDeleteSec.indexOf('const saved = savePhoneSettingsPatch(patch);') < facadeDeleteSec.indexOf('const deleteResult = await deleteAppearancePackImpl(targetPackId);'),
        '删除仓库包必须先原子保存设置再删仓库包',
    );
    assertExcludesAll(facadeDeleteSec, ['backgroundImage', 'appIcons: {}'], 'deleteAppearancePackFromRepository');

    // Icon upload / slots / QQ app definition / visibility / layout / home label color
    assertIncludesAll(readSource('modules/settings-app/services/appearance-settings/background-service.js'), ['export function setupBgUpload('], 'background-service');
    const iconUploadSrc = readSource('modules/settings-app/services/appearance-settings/icon-upload-service.js');
    assertIncludesAll(iconUploadSrc, [
        'export function createIconUploadService(',
        "import { collectAppearanceIconSlots } from './icon-slots.js';",
        'const iconSlots = Array.isArray(safeOptions.items)',
        ': collectAppearanceIconSlots();',
        'const currentIcons = phoneSettings.appIcons || {};',
        'const currentIconsBytes = estimateIconsStorageBytes(currentIcons);',
        'const allCurrentIconEntries = Object.entries(currentIcons);',
        '图标清理 ·', 'phone-icon-cleanup-row', 'phone-icon-delete-current-btn', '隐藏旧图标 / 无当前图标位',
        'buildAppIconRemoval(getPhoneSettings(), key)', 'savePhoneSettingsPatch(nextState)',
    ], 'icon-upload-service');
    assertExcludesAll(iconUploadSrc, [
        "import { getTableData } from '../../../phone-core/data-api.js';",
        'const icons = getPhoneSettings().appIcons || {};\n                    delete icons[key];',
    ], 'icon-upload-service');

    const iconSlotsSrc = readSource('modules/settings-app/services/appearance-settings/icon-slots.js');
    assertIncludesAll(iconSlotsSrc, [
        'export function collectAppearanceIconSlots(',
        'export function buildAppearanceAppCatalog(',
        'const navigationContext = buildTableNavigationContext(rawData);',
        'collectAppearanceIconSlots(rawData, { navigationContext })',
        "from '../../../qq-v2/app-definition.js'",
        "{ key: QQ_APP.id, name: QQ_APP.name, type: 'system' }",
    ], 'icon-slots');
    assertIncludesAll(readSource('modules/qq-v2/app-definition.js'), [
        'export const QQ_APP = Object.freeze({', "id: '__qq__'", "name: 'QQ'",
    ], 'qq-v2/app-definition');

    // Resource pack service contracts
    const rpSrc = readSource('modules/settings-app/services/appearance-settings/resource-pack-service.js');
    const exactIdx = rpSrc.indexOf("'name-exact'");
    const scoreIdx = rpSrc.indexOf("'name-score'");
    const seqIdx = rpSrc.indexOf("'sequential-fill'");
    assert.ok(exactIdx >= 0 && scoreIdx > exactIdx && seqIdx > scoreIdx, '导入图标匹配顺序必须为 exact → score → sequential-fill');
    assertIncludesAll(rpSrc, [
        "APPEARANCE_PACK_FORMAT = 'yuzi-phone-appearance-pack'",
        'export function importAppearanceResourcePackFromData(',
        'export function exportAppearanceResourcePack(',
        'export function clearAppearanceResourcePoolIcons()',
        'removedPoolIcons', 'createEmptyAppearanceResourcePool()',
        'slotKey: safeString(raw.slotKey, 160)',
        'slotKey: key', 'iconPool: []', "iconAssignStrategy: 'slot-key-overwrite'",
        'discardExtraIcons: true', 'clearMissingIconSlots: true',
        'function dedupeResourcesByContent(', 'function dedupeIconSlotResources(', 'function normalizeIconSlotResourceList(',
        'const slotKey = safeString(resource.slotKey, 160);',
        '? `slot:${slotKey}`', ': `legacy:${resource.id || resource.hash || resource.dataUrl || index}`',
        'wallpapers: dedupeResourcesByContent(wallpapers)', 'icons: dedupeIconSlotResources(icons)',
        'function buildReplacingIconAssignment(', 'appIcons: assignment.nextIcons',
        'appearanceResourcePool: createEmptyAppearanceResourcePool()', 'discardedIcons: assignment.discarded.length', 'poolIcons: 0',
        'function normalizeIconMatchName(', 'function normalizeIconScoreName(', 'function tokenizeIconName(',
        'function countCommonCharacters(', 'function scoreIconNameMatch(', 'function buildSlotNameIndex(',
        'const slotNameIndex = buildSlotNameIndex(slots);', 'usedIconIndexes', 'scoreMatchedIcons', 'sequentialFilledIcons',
        'const iconName = normalizeIconMatchName(icon?.name);',
        "assignIconToSlot(icon, iconIndex, nameSlot, 'name-exact', 100)",
        "assignIconToSlot(candidate.icon, candidate.iconIndex, candidate.slot, 'name-score', candidate.score)",
        "assignIconToSlot(icon, iconIndex, slot, 'sequential-fill', 0)", 'unmatchedNameIcons',
        "icons: normalizeIconSlotResourceList(pack.icons, 'icon')", "iconPool: normalizeResourceList(pack.iconPool, 'icon')",
        'const packIcons = [', '...pack.icons,', '...dedupeResourcesByContent(pack.iconPool),',
        'unmatchedIcons: assignment.discarded.length',
        '有 ${assignment.scoreMatchedIcons.length} 个图标通过名称相似度匹配',
        '有 ${assignment.sequentialFilledIcons.length} 个图标未找到名称相似项，已按剩余图标位顺序补位',
        "import { getTableData } from '../../../phone-core/data-api.js';",
        'function collectActiveIconKeys()', 'collectAppearanceIconSlots(rawData)',
        'function splitAppIconsByActiveSlots(appIcons, activeKeys)', 'orphanIcons', 'patch.appIcons = activeIcons', 'removedOrphanAppIcons',
        'savePhoneSettingsPatch(backup)',
    ], 'resource-pack-service');
    assertExcludesAll(rpSrc, [
        'wallpapers.push(...pool.wallpapers)', 'icons.push(...pool.icons)', 'icons: dedupeResourcesByContent(icons)',
        'shuffleStable', 'buildIconAssignment', 'mergeResourcePool',
        "assignIconToSlot(icon, slotMap.get(slotKey), 'slotKey')", 'unmatchedSlotKeyIcons.length',
        'slotKey 不存在，已按顺序分配或丢弃',
        'const packIcons = dedupeResources([...pack.icons, ...pack.iconPool]);',
        'const packIcons = dedupeResourcesByContent([...pack.icons, ...pack.iconPool]);',
    ], 'resource-pack-service');

    // Font library & schema & bundled font assets
    const fontSrc = readSource('modules/settings-app/services/appearance-settings/font-library-service.js');
    const schemaSrc = readSource('modules/settings/schema.js');
    const importArrIdx = fontSrc.indexOf('const userFontImports = library.userFonts.map(buildFontImportCss).filter(Boolean);');
    const builtinArrIdx = fontSrc.indexOf('buildBuiltinFontFaceCss(activeFont),');
    const fontFaceArrIdx = fontSrc.indexOf('const userFontFaces = library.userFonts.map(buildFontFaceCss).filter(Boolean);');
    assert.ok(importArrIdx >= 0 && builtinArrIdx >= 0 && fontFaceArrIdx > importArrIdx, '字体 CSS URL @import 必须位于 @font-face 之前');
    const newBuiltinIds = ["'builtin.system-ui'", "'builtin.modern-sans'", "'builtin.chill-round'", "'builtin.basic-sans'"];
    const oldBuiltinIds = ["'builtin.system'", "'builtin.rounded'", "'builtin.serif'", "'builtin.handwriting'", "'builtin.pixel'", "'builtin.mono'"];
    assertIncludesAll(fontSrc, [
        'export async function importAppearanceFontFile(', 'export function importAppearanceFontCssUrl(',
        'export function selectAppearanceFont(', 'export function deleteAppearanceFont(', 'export function applyAppearanceFontLibrary(',
        'function normalizeCssFontUrlInput(', 'function buildFontImportCss(', 'function buildUserFontCssFamily(',
        "font?.sourceType === 'css-url'", 'cssUrl, family', "format: 'css'", "sourceType: 'css-url'", 'bytes: 0',
        ...newBuiltinIds.map((id) => `id: ${id}`),
        'get name() { return t("系统清晰"); }', 'get name() { return t("现代黑体"); }',
        'get name() { return t("寒蝉圆体"); }', 'get name() { return t("基础无衬线"); }',
        'FONT_STYLE_ELEMENT_ID', '@font-face', '--yuzi-phone-font-family', "savePhoneSetting('appearanceFontLibrary', normalized)",
        'function buildScopedFontOverrideCss(', '[data-yuzi-phone-font-id]', '!important', '.fa-solid', '.fa-brands', 'code', '.phone-content-preset-root',
        'const url = new URL(source);', "return url.protocol === 'https:' ? url.href : '';", 'return `@import url("${cssUrl(url)}");`;',
        "if (font?.sourceType === 'css-url') return '';", "if (font?.sourceType !== 'css-url') return '';",
        '...userFontImports,', '...userFontFaces,',
        'YuziPhoneChillRoundF', 'buildBuiltinFontFaceCss(activeFont)',
        'assets/fonts/chill-round-f/ChillRoundFRegular.otf', 'assets/fonts/chill-round-f/ChillRoundFBold.otf',
    ], 'font-library-service');
    assertExcludesAll(fontSrc, [
        ...oldBuiltinIds.map((id) => `id: ${id}`),
        "name: '宋体阅读'", "name: '手写便签'", "name: '像素复古'", "name: '等宽终端'",
        'body { font-family', 'style.textContent = cssUrl', 'style.textContent += cssUrl',
    ], 'font-library-service');
    assertIncludesAll(schemaSrc, [
        ...newBuiltinIds,
        "homeAppLabelColorMode: 'white'",
        "homeAppLabelColorMode: { type: 'string', enum: ['white', 'black'] }",
    ], 'settings/schema');
    assertExcludesAll(schemaSrc, oldBuiltinIds, 'settings/schema');
    for (const fontAsset of [
        'assets/fonts/chill-round-f/ChillRoundFRegular.otf',
        'assets/fonts/chill-round-f/ChillRoundFBold.otf',
        'assets/fonts/chill-round-f/LICENSE.txt',
    ]) {
        assert.ok(fs.existsSync(path.join(ROOT, fontAsset)), `缺少内置字体资源文件: ${fontAsset}`);
    }

    assertIncludesAll(readSource('modules/settings-app/services/appearance-settings/visibility-settings.js'), [
        'export function setupAppearanceToggles(', 'export function renderHiddenTableAppsList(',
        "import { collectAppearanceIconSlots } from './icon-slots.js';",
        'Array.isArray(options.items)', ".filter(item => item.type !== 'dock')",
    ], 'visibility-settings');
    assertIncludesAll(readSource('modules/settings-app/services/appearance-settings/layout-settings.js'), [
        'export function setupIconLayoutSettings(', 'export function getLayoutValue(',
    ], 'layout-settings');
    assertIncludesAll(readSource('modules/settings-app/services/appearance-settings/home-label-color-settings.js'), [
        'export function getHomeAppLabelColorModeValue()', 'export function setupHomeAppLabelColorSettings(container)',
        "const HOME_APP_LABEL_COLOR_SETTING_KEY = 'homeAppLabelColorMode';", "new Set(['white', 'black'])",
    ], 'home-label-color-settings');
    assertIncludesAll(readSource('modules/phone-home/render.js'), [
        'function resolveHomeAppLabelColorTokens(mode)', 'phoneSettings.homeAppLabelColorMode',
    ], 'phone-home/render');

    // Settings app DI wiring, HTML builders, appearance page, and types
    const diKeys = [
        'setupBgUpload', 'renderIconUploadList', 'importAppearanceResourcePackFromData', 'exportAppearanceResourcePack',
        'clearAppearanceResourcePoolIcons', 'listAppearancePacks', 'importAppearancePackToRepository',
        'applyAppearancePackFromRepository', 'deleteAppearancePackFromRepository', 'getAppearancePackRepositoryStats',
        'getAppearanceFontLibraryViewModel', 'importAppearanceFontFile', 'importAppearanceFontCssUrl',
        'selectAppearanceFont', 'deleteAppearanceFont', 'applyAppearanceFontLibrary',
        'getReadableTextScalePercentValue', 'applyReadableTextScale', 'setupReadableTextScaleSettings',
        'getHomeAppLabelColorModeValue', 'setupHomeAppLabelColorSettings',
    ];
    const settingsRenderSrc = readSource('modules/settings-app/render.js');
    assertIncludesAll(settingsRenderSrc, [
        "from './services/appearance-settings.js';", 'appearance: {', 'buildAppearanceAppCatalog,',
        'setupIconLayoutSettings,', 'setupAppearanceToggles,', 'renderHiddenTableAppsList,',
        "createRerenderWithScroll('appearanceScrollTop', render)", 'rerenderAppearanceKeepScroll,',
        ...diKeys.map((k) => `${k},`),
    ], 'settings-app/render');
    assertIncludesAll(readSource('modules/settings-app/page-renderers.js'), [
        "'rerenderAppearanceKeepScroll',", "assertFunctionDeps('appearance', deps.appearance,",
        ...diKeys.map((k) => `'${k}',`),
    ], 'settings-app/page-renderers');
    assertIncludesAll(readSource('modules/settings-app/page-renderers/page-context-builders.js'), [
        'function buildAppearancePageService(services)', 'appearancePageService,',
        'rerenderAppearanceKeepScroll: services.scroll.rerenderAppearanceKeepScroll', 'showToast: services.feedback.showToast',
        ...diKeys.filter((k) => k !== 'renderIconUploadList').map((k) => `${k}: services.appearance.${k}`),
    ], 'page-context-builders');

    const builderSrc = readSource('modules/settings-app/layout/page-builders/appearance-builders.js');
    assertIncludesAll(builderSrc, [
        '外观资源包', 'id="phone-import-appearance-pack"', 'id="phone-export-appearance-pack"', 'id="phone-appearance-pack-file"',
        '导入到仓库', 'id="phone-appearance-pack-repository"', 'id="phone-appearance-pack-repository-list"', '导入官方美化包。',
        '自定义图标', '字体库', 'id="phone-font-select"', 'id="phone-import-font-btn"', 'id="phone-delete-font-btn"', 'id="phone-font-file"', 'id="phone-font-preview"',
        'id="phone-font-url-name"', 'id="phone-font-css-url"', 'id="phone-font-url-family"', 'id="phone-import-font-url-btn"',
        '保存网络字体', 'HTTPS 字体 CSS 地址', '需联网加载。',
        '首页名称颜色', 'id="phone-home-app-label-color-mode"', '>${t`白色`}</option>', '>${t`黑色`}</option>',
    ], 'appearance-builders');
    assertExcludesAll(builderSrc, [
        '导入会先保存到美化包仓库', '带 slotKey 的图标优先回到对应 App',
        'id="phone-clear-icon-resource-pool"', '清空资源池图标', '多余图标进入资源池', '备用资源池',
    ], 'appearance-builders');

    const pageSrc = readSource('modules/settings-app/pages/appearance.js');
    assertIncludesAll(pageSrc, [
        'const setupBgUpload = appearancePageService.setupBgUpload;',
        'const renderIconUploadList = appearancePageService.renderIconUploadList;',
        'const appearanceAppCatalog = buildAppearanceAppCatalog();',
        'const iconSlots = appearanceAppCatalog.iconSlots;', 'const visibilityItems = iconSlots.filter(',
        'runtime.registerCleanup(setupBgUpload(container, { runtime }));', '{ runtime, items: iconSlots },',
        'registerCleanup(setupBgUpload(container));', '{ items: iconSlots },',
        "container.querySelector('#phone-hidden-table-apps'),", '{ items: visibilityItems },', 'setupIconLayoutSettings(container)',
        'function bindAppearanceResourcePackActions(', "container.querySelector('#phone-import-appearance-pack')", "container.querySelector('#phone-export-appearance-pack')",
        'renderAppearancePackRepositoryList', 'appearancePageService.listAppearancePacks()',
        'appearancePageService.importAppearancePackToRepository', 'appearancePageService.applyAppearancePackFromRepository',
        'appearancePageService.deleteAppearancePackFromRepository', "sourceFileName: file.name || ''",
        'escapeHtml(', 'escapeHtmlAttr(', 'settings?.appearanceActivePackId',
        'data-action="apply-appearance-pack"', 'data-action="delete-appearance-pack"', 'showConfirmDialog',
        'phone-appearance-pack-select', 'phone-settings-select', 'cachedRepositoryListResult', 'phone-appearance-pack-repository-summary',
        'getRepositoryPackMetaText(selectedPack)', 'formatRepositoryTime(selectedPack?.updatedAt)',
        "event.target?.closest?.('#phone-appearance-pack-select')", 'selectEl.value,',
        'data-pack-id="${escapeHtmlAttr(selectedPackIdValue)}"', "${selectedIsActive ? 'disabled' : ''}",
        'const label = `${title}${activeSuffix}`;',
        'if (cachedRepositoryListResult) {', 'cachedRepositoryListResult = result;', 'cachedRepositoryListResult = failureResult;',
        'const result = await appearancePageService.listAppearancePacks();', 'cachedRepositoryListResult = null;',
        'Repository structure changes must invalidate it before refreshRepositoryList()', 'await refreshRepositoryList();',
        'appearancePageService.exportAppearanceResourcePack({', 'downloadTextFile(',
        'runtime.registerCleanup(bindAppearanceResourcePackActions(ctx, runtime));',
        'ctx.rerenderAppearanceKeepScroll', 'rerenderKeepScroll();', 'runtime.isDisposed', 'if (isDisposed()) return;',
        'function bindAppearanceFontLibraryActions(', "container.querySelector('#phone-font-select')",
        "container.querySelector('#phone-import-font-btn')", "container.querySelector('#phone-delete-font-btn')",
        'appearancePageService.selectAppearanceFont(selectEl.value)', 'appearancePageService.importAppearanceFontFile(file)',
        'appearancePageService.importAppearanceFontCssUrl({ name, cssUrl, family })', 'appearancePageService.deleteAppearanceFont(fontId)',
        'runtime.registerCleanup(bindAppearanceFontLibraryActions(ctx, runtime));',
        "container.querySelector('#phone-import-font-url-btn')", "container.querySelector('#phone-font-url-name')",
        "container.querySelector('#phone-font-css-url')", "container.querySelector('#phone-font-url-family')",
        '请填写显示名称、字体 CSS URL 和字体族名', 'URL 字体已保存', 'appearancePageService.applyAppearanceFontLibrary();',
        "urlNameInput.value = '';", "cssUrlInput.value = '';", "urlFamilyInput.value = '';",
        'const getHomeAppLabelColorModeValue = appearancePageService.getHomeAppLabelColorModeValue;',
        'const setupHomeAppLabelColorSettings = appearancePageService.setupHomeAppLabelColorSettings;',
        'homeAppLabelColorMode: getHomeAppLabelColorModeValue(),',
        'runtime.registerCleanup(setupHomeAppLabelColorSettings(container));', 'registerCleanup(setupHomeAppLabelColorSettings(container));',
    ], 'pages/appearance.js');
    assertExcludesAll(pageSrc, [
        'appearancePageService.importAppearanceResourcePackFromData(content)', 'window.confirm', 'indexedDB',
        'const label = `${title}｜${getRepositoryPackMetaText(pack)}${activeSuffix}`;',
        "container.querySelector('#phone-clear-icon-resource-pool')", 'appearancePageService.clearAppearanceResourcePoolIcons()',
        'if (result.success) {\n                    render();\n                }',
        'render();\n        }));\n    }\n\n    if (importBtn && fileInput)',
    ], 'pages/appearance.js');

    const typesSrc = readSource('types.d.ts');
    assertIncludesAll(typesSrc, [
        'interface AppearanceResourcePoolSettings', 'appearanceResourcePool: AppearanceResourcePoolSettings;',
        'interface AppearanceResourcePoolOperationResult', 'removedPoolIcons?: number;', 'removedOrphanAppIcons?: number;', 'skippedOrphanCleanup?: boolean;',
        'importAppearanceResourcePackFromData: (input: string | object', 'exportAppearanceResourcePack: (options?: Record<string, any>)',
        'clearAppearanceResourcePoolIcons: () => AppearanceResourcePoolOperationResult', 'slotKey?: string;',
        'appearanceActivePackId: string;', 'interface AppearancePackMeta', 'interface AppearancePackRepositoryStats',
        'interface AppearancePackListResult',
        'listAppearancePacks: () => Promise<AppearancePackListResult>;',
        'importAppearancePackToRepository: (fileText: string, meta?: Record<string, any>) => Promise<AppearanceResourcePackResult>;',
        'applyAppearancePackFromRepository: (id: string) => Promise<AppearanceResourcePackResult | AppearancePackGetResult>;',
        'deleteAppearancePackFromRepository: (id: string) => Promise<AppearancePackDeleteResult>;',
        'discardedIcons?: number;', 'unmatchedIcons?: number;',
        'interface AppearanceFontLibrarySettings', 'appearanceFontLibrary: AppearanceFontLibrarySettings;',
        'getAppearanceFontLibraryViewModel: () => AppearanceFontLibraryViewModel',
        'importAppearanceFontFile: (file: File) => Promise<AppearanceFontOperationResult>',
        'importAppearanceFontCssUrl: (input: { name?: string; cssUrl?: string; family?: string }) => AppearanceFontOperationResult;',
        'selectAppearanceFont: (fontId: string) => AppearanceFontOperationResult',
        'deleteAppearanceFont: (fontId: string) => AppearanceFontOperationResult',
        'applyAppearanceFontLibrary: (root?: Element | null) => boolean',
        'rerenderAppearanceKeepScroll: () => void;', 'interface SettingsAppearancePageContext',
        "homeAppLabelColorMode: 'white' | 'black';", "getHomeAppLabelColorModeValue: () => 'white' | 'black';",
        'setupHomeAppLabelColorSettings: (container: HTMLElement) => (() => void) | void;',
        'getReadableTextScalePercentValue: () => number;',
        'applyReadableTextScale: (root?: Element | null, percent?: number) => void;',
        'setupReadableTextScaleSettings: (container: HTMLElement) => (() => void) | void;',
        'savePhoneSettingsPatch(patch: Partial<PhoneSettings>): boolean;', 'flushPhoneSettingsSave(): boolean;',
    ], 'types.d.ts');
}

runSuite('appearance-contract', [
    ['外观资源 IndexedDB 迁移、Blob 去重、重试、串行保存、缺失回退与事务中止边界', testAppearanceAssetStorageBehavior],
    ['防抖任务 flush/cancel 行为与布局/按钮尺寸清理契约', testDebounceFlushBehaviorAndContracts],
    ['外观包仓库 IndexedDB 存取、元数据隔离与删除行为', testAppearancePackRepositoryBehavior],
    ['外观设置服务、外观包仓库、字体库与页面依赖注入契约', testAppearanceSettingsAndRepositoryContracts],
]);
