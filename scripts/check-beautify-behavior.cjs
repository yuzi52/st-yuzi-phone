const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
    assert,
    ROOT,
    importModule,
    readSource,
    installGlobals,
    runSuite,
} = require('./helpers/test-env.cjs');
const { FakeEvent, installFakeDom } = require('./helpers/fake-dom.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');
const { extractFunctionBody } = require('./helpers/source-functions.cjs');

const immediateTurn = () => new Promise((resolve) => setImmediate(resolve));
const collapseWs = (value) => String(value || '').replace(/\s+/g, ' ').trim();

function createLegacySpecialTemplate(name = '旧消息记录表模板') {
    return {
        id: 'user.legacy.special',
        name,
        templateType: 'special_app_template',
        source: 'user',
        readOnly: false,
        exportable: true,
        enabled: true,
        matcher: {},
        render: { rendererKey: 'special_message' },
        meta: {},
    };
}

function createLegacyHostWindow() {
    const timers = new Map();
    let nextTimerId = 1;
    let saveCalls = 0;
    const ctx = {
        extensionSettings: {},
        saveSettingsDebounced() { saveCalls += 1; },
    };
    const windowStub = {
        getContext: () => ctx,
        setTimeout(callback) {
            const id = nextTimerId++;
            timers.set(id, () => {
                timers.delete(id);
                callback();
            });
            return id;
        },
        clearTimeout(id) { timers.delete(id); },
    };
    return {
        ctx,
        timers,
        windowStub,
        get saveCalls() { return saveCalls; },
    };
}

function seedLegacySettings(settings, ctx, payload) {
    ctx.extensionSettings[settings.extensionName] = structuredClone(payload);
    const runtime = settings.getPhoneSettings();
    for (const key of Object.keys(runtime)) delete runtime[key];
    Object.assign(runtime, structuredClone(payload));
}

async function testBeautifyPageBehaviorAndHtml() {
    const dom = installFakeDom();
    try {
        const [{ createBeautifyPageBehavior }, { buildBeautifyTemplatePageHtml }] = await Promise.all([
            importModule('modules/settings-app/pages/beautify-behavior.js'),
            importModule('modules/settings-app/layout/page-builders/editor-builders.js'),
        ]);

        function makeActionButton(action = 'delete') {
            const btn = dom.document.createElement('button');
            Object.assign(btn.dataset, { action, presetId: 'fixture.preset', itemId: 'fixture.item', sheetKey: 'fixture.sheet' });
            dom.document.body.appendChild(btn);
            return btn;
        }

        function createHarness(deleteImpl, refreshImpl = () => undefined) {
            const listeners = new Map();
            let confirmCallback = null;
            let deleteCalls = 0;
            let refreshCalls = 0;
            const toasts = [];
            const button = makeActionButton('delete');
            const runtime = { disposed: false, isDisposed() { return this.disposed; } };
            const container = {
                addEventListener(type, handler) {
                    assert.ok(['click', 'change'].includes(type), `未知的页面事件：${type}`);
                    listeners.set(type, handler);
                },
                removeEventListener(type, handler) {
                    assert.ok(['click', 'change'].includes(type), `未知的页面事件：${type}`);
                    if (listeners.get(type) === handler) listeners.delete(type);
                },
            };
            const behavior = createBeautifyPageBehavior({
                container,
                runtime,
                waitForCommittedRefresh() { refreshCalls += 1; return refreshImpl(refreshCalls); },
            }, {
                contentPresetWorkshopService: {
                    deletePreset(id) { deleteCalls += 1; assert.equal(id, 'fixture.preset'); return deleteImpl(deleteCalls); },
                },
                showConfirmDialog(_container, title, message, callback, confirmText, cancelText, passedRuntime) {
                    assert.equal(title, '删除完整预设？');
                    assert.match(message, /表格和 QQ 将不再使用它/);
                    assert.equal(confirmText, '确认删除');
                    assert.equal(cancelText, '取消');
                    assert.equal(passedRuntime, runtime);
                    confirmCallback = callback;
                },
                showToast(_container, message, isError, passedRuntime) { toasts.push({ message, isError, passedRuntime }); },
            });
            const cleanup = behavior.attachPageInteractions();
            return {
                button, runtime, toasts, cleanup,
                click() { listeners.get('click')?.({ target: button }); },
                confirm() { return confirmCallback?.(); },
                get deleteCalls() { return deleteCalls; },
                get refreshCalls() { return refreshCalls; },
                get hasConfirm() { return typeof confirmCallback === 'function'; },
            };
        }

        // Unconfirmed click does not delete
        {
            const h = createHarness(() => undefined);
            h.click();
            assert.equal(h.hasConfirm, true);
            assert.equal(h.deleteCalls, 0);
            assert.equal(h.toasts.length, 0);
        }
        // Busy lock prevents duplicate confirm while pending
        {
            const pending = createDeferred();
            const h = createHarness(() => pending.promise);
            h.click();
            const first = h.confirm();
            const duplicate = h.confirm();
            assert.equal(h.button.disabled, true);
            assert.equal(h.deleteCalls, 1);
            pending.resolve();
            await Promise.all([first, duplicate]);
            assert.equal(h.button.disabled, false);
            assert.equal(h.refreshCalls, 1);
            assert.deepEqual(h.toasts.at(-1), { message: '预设已删除', isError: false, passedRuntime: h.runtime });
        }
        // Delete failure releases busy lock & allows retry
        {
            const h = createHarness((call) => { if (call === 1) throw new Error('fixture delete failure'); });
            h.click();
            await h.confirm();
            assert.equal(h.button.disabled, false);
            assert.equal(h.refreshCalls, 0);
            assert.equal(h.toasts.at(-1).isError, true);
            assert.match(h.toasts.at(-1).message, /fixture delete failure/);
            h.click();
            await h.confirm();
            assert.equal(h.deleteCalls, 2);
            assert.equal(h.refreshCalls, 1);
        }
        // Busy lock held until committed refresh resolves
        {
            const refresh = createDeferred();
            const h = createHarness(() => undefined, () => refresh.promise);
            h.click();
            const completion = h.confirm();
            await Promise.resolve();
            assert.equal(h.refreshCalls, 1);
            assert.equal(h.button.disabled, true);
            assert.equal(h.toasts.length, 0);
            refresh.resolve();
            await completion;
            assert.equal(h.button.disabled, false);
            assert.deepEqual(h.toasts.at(-1), { message: '预设已删除', isError: false, passedRuntime: h.runtime });
        }
        // Disposed runtime skips refresh & completion toast
        {
            const pending = createDeferred();
            const h = createHarness(() => pending.promise);
            h.click();
            const completion = h.confirm();
            h.runtime.disposed = true;
            pending.resolve();
            await completion;
            assert.equal(h.toasts.length, 0);
            assert.equal(h.refreshCalls, 0);
            assert.equal(h.button.disabled, false);
        }
        // Cleanup removes listeners
        {
            const h = createHarness(() => undefined);
            h.cleanup();
            h.click();
            assert.equal(h.hasConfirm, false);
            assert.equal(h.deleteCalls, 0);
        }
        // Clear-all page & popup actions
        for (const scenario of [
            { action: 'clear-all-page', method: 'clearAllPageActive', args: [], toast: '全部页面已恢复默认展示' },
            { action: 'clear-all-popup', method: 'clearAllPopupActive', args: [], toast: '全部弹窗应用已清空' },
        ]) {
            const listeners = new Map();
            let confirmCallback = null;
            let operationCalls = 0;
            let refreshCalls = 0;
            const toasts = [];
            const button = makeActionButton(scenario.action);
            createBeautifyPageBehavior({
                container: { addEventListener: (t, fn) => listeners.set(t, fn), removeEventListener() {} },
                runtime: { isDisposed: () => false },
                waitForCommittedRefresh() { refreshCalls += 1; },
            }, {
                contentPresetWorkshopService: {
                    [scenario.method](...args) { operationCalls += 1; assert.deepEqual(args, scenario.args); },
                },
                showConfirmDialog(_c, _t, _m, cb) { confirmCallback = cb; },
                showToast(_c, message, isError) { toasts.push({ message, isError }); },
            }).attachPageInteractions();
            listeners.get('click')({ target: button });
            await confirmCallback();
            await immediateTurn();
            assert.equal(operationCalls, 1);
            assert.equal(refreshCalls, 1);
            assert.deepEqual(toasts, [{ message: scenario.toast, isError: false }]);
        }
        // Select change set/clear for page & popup
        for (const scenario of [
            { application: 'page', value: 'page.preset:page.item', method: 'setPageActive', args: ['fixture.sheet', 'page.preset', 'page.item'], toast: '已设为当前页面美化' },
            { application: 'popup', value: 'popup.preset', method: 'setPopupActive', args: ['fixture.sheet', 'popup.preset'], toast: '已设为当前弹窗美化' },
            { application: 'page', value: '', method: 'clearPageActive', args: ['fixture.sheet'], toast: '该表已恢复默认页面' },
            { application: 'popup', value: '', method: 'clearPopupActive', args: ['fixture.sheet'], toast: '该表已恢复内置展示' },
        ]) {
            const listeners = new Map();
            let operationCalls = 0;
            let refreshCalls = 0;
            const toasts = [];
            const select = dom.document.createElement('select');
            Object.assign(select.dataset, { contentPresetApplication: scenario.application, sheetKey: 'fixture.sheet' });
            select.value = scenario.value;
            select.selectedOptions = scenario.value ? [{
                dataset: {
                    presetId: scenario.application === 'page' ? 'page.preset' : 'popup.preset',
                    ...(scenario.application === 'page' ? { itemId: 'page.item' } : {}),
                },
            }] : [];
            createBeautifyPageBehavior({
                container: { addEventListener: (t, fn) => listeners.set(t, fn), removeEventListener() {} },
                runtime: { isDisposed: () => false },
                waitForCommittedRefresh() { refreshCalls += 1; },
            }, {
                contentPresetWorkshopService: {
                    [scenario.method](...args) { operationCalls += 1; assert.deepEqual(args, scenario.args); },
                },
                showToast(_c, message, isError) { toasts.push({ message, isError }); },
            }).attachPageInteractions();
            listeners.get('change')({ target: select });
            await immediateTurn();
            assert.equal(operationCalls, 1);
            assert.equal(refreshCalls, 1);
            assert.deepEqual(toasts, [{ message: scenario.toast, isError: false }]);
        }
        // Committed mutation + failed refresh displays explicit error without retry
        {
            const h = createHarness(() => undefined, () => Promise.reject(new Error('操作已提交，但模板工坊刷新失败：fixture read failed')));
            h.click();
            await h.confirm();
            assert.equal(h.deleteCalls, 1);
            assert.equal(h.refreshCalls, 1);
            assert.equal(h.toasts.length, 1);
            assert.equal(h.toasts[0].isError, true);
            assert.match(h.toasts[0].message, /操作已提交，但模板工坊刷新失败/);
        }
        // Import flow (first import vs overwrite confirm) with file input connected in document.body
        for (const replacesExisting of [false, true]) {
            const listeners = new Map();
            let confirmCallback = null;
            let importCalls = 0;
            let refreshCalls = 0;
            const toasts = [];
            const button = makeActionButton('import');
            const prepared = { record: { id: 'fixture.preset' }, replacesExisting };
            const origCreateElement = dom.document.createElement.bind(dom.document);
            dom.document.createElement = (tag) => {
                assert.equal(tag, 'input');
                const input = origCreateElement(tag);
                input.files = [{ text: async () => '{"fixture":true}' }];
                input.click = () => {
                    assert.equal(input.isConnected, true, '选择文件期间输入框必须挂在文档中');
                    input.dispatchEvent(new FakeEvent('change', { bubbles: false }));
                };
                return input;
            };
            try {
                createBeautifyPageBehavior({
                    container: { addEventListener: (t, fn) => listeners.set(t, fn), removeEventListener() {} },
                    runtime: { isDisposed: () => false },
                    waitForCommittedRefresh() { refreshCalls += 1; },
                }, {
                    contentPresetWorkshopService: {
                        prepareImport: async (text) => { assert.equal(text, '{"fixture":true}'); return prepared; },
                        importPrepared(actual, allowReplace) {
                            importCalls += 1;
                            assert.equal(actual, prepared);
                            assert.equal(allowReplace, replacesExisting);
                        },
                    },
                    showConfirmDialog(_c, title, _m, cb) { assert.equal(title, '覆盖已有预设？'); confirmCallback = cb; },
                    showToast(_c, message, isError) { toasts.push({ message, isError }); },
                }).attachPageInteractions();
                listeners.get('click')({ target: button });
                await immediateTurn();
                if (replacesExisting) {
                    assert.equal(importCalls, 0);
                    await confirmCallback();
                }
                await immediateTurn();
                assert.equal(importCalls, 1);
                assert.equal(refreshCalls, 1);
                assert.deepEqual(toasts, [{
                    message: replacesExisting ? '已覆盖。原来使用它的表格和 QQ 需要重新选择预设。' : '预设已导入',
                    isError: false,
                }]);
            } finally {
                dom.document.createElement = origCreateElement;
            }
        }

        // Beautify template page HTML structure check
        const html = buildBeautifyTemplatePageHtml({
            status: 'ready',
            error: null,
            presets: [{ id: 'fixture.preset', name: 'Fixture', version: '1', author: 'test', items: [{ id: 'fixture.item' }], displays: [{ id: 'fixture.display' }], issues: [] }],
            tables: [{
                sheetKey: 'fixture.sheet', tableName: '角色表', headers: ['姓名'],
                pageActive: { presetId: 'fixture.preset', itemId: 'fixture.item' },
                pageCandidates: [{ presetId: 'fixture.preset', itemId: 'fixture.item', preset: { name: 'Fixture' }, item: { name: 'Fixture item' } }],
                popupActive: { presetId: 'fixture.preset' },
                popupCandidates: [{ presetId: 'fixture.preset', preset: { name: 'Fixture' }, displays: [{ id: 'fixture.display', name: 'Fixture display', kind: 'inline' }] }],
            }, {
                sheetKey: 'fixture.second', tableName: '关系表', headers: ['姓名', '关系'],
                pageActive: null,
                pageCandidates: [{ presetId: 'fixture.preset', itemId: 'fixture.second-item', preset: { name: 'Fixture' }, item: { name: '关系表 item' } }],
                popupActive: null,
                popupCandidates: [],
            }],
        });
        for (const action of ['import', 'export', 'delete', 'clear-all-page', 'clear-all-popup']) {
            assert.match(html, new RegExp(`data-action="${action}"`));
        }
        assert.match(html, /data-content-preset-application="page"/);
        assert.match(html, /data-content-preset-application="popup"/);
        assert.match(html, /表格美化应用/);
        assert.match(html, /弹窗应用/);
        assert.match(html, /data-preset-id="fixture\.preset"/);
        assert.match(html, /data-item-id="fixture\.item"/);
        assert.doesNotMatch(html, /data-item-id="fixture\.display"/);
        assert.match(html, /data-sheet-key="fixture\.sheet"/);
        assert.match(html, /data-item-id="fixture\.second-item"/);
        assert.match(html, /data-sheet-key="fixture\.second"/);
        assert.equal(html.includes('phone-beautify-restore-defaults-btn'), false);
        assert.equal(html.includes('phone-beautify-list'), false);
    } finally {
        dom.restore();
    }
}

async function testLegacyResetExecutionAndFaults() {
    const host = createLegacyHostWindow();
    const restore = installGlobals({ window: host.windowStub });
    try {
        const [settings, repository, matcher, cache, store, reset] = await Promise.all([
            importModule('modules/settings.js'),
            importModule('modules/phone-beautify-templates/repository.js'),
            importModule('modules/phone-beautify-templates/matcher.js'),
            importModule('modules/phone-beautify-templates/cache.js'),
            importModule('modules/phone-beautify-templates/store.js'),
            importModule('modules/phone-beautify-templates/reset.js'),
        ]);

        const genericUser = structuredClone(repository.getBuiltinPhoneBeautifyTemplates().find((i) => i.id === 'builtin.generic.table.v1'));
        Object.assign(genericUser, { id: 'user.legacy.generic', source: 'user', readOnly: false });
        const legacySpecial = createLegacySpecialTemplate();

        seedLegacySettings(settings, host.ctx, {
            ...structuredClone(settings.defaultSettings),
            enabled: false,
            yuziPhoneBeautifyTemplates: {
                schemaVersion: '1.0.0',
                updatedAt: 1,
                templates: [legacySpecial, genericUser],
                bindings: { legacy_special: legacySpecial.id, legacy_generic: genericUser.id },
            },
            beautifyTemplateSourceModeSpecial: 'user',
            beautifyTemplateSourceModeGeneric: 'user',
            beautifyActiveTemplateIdsSpecial: { special_message: legacySpecial.id },
            beautifyActiveTemplateIdGeneric: genericUser.id,
        });
        cache.invalidatePhoneBeautifyTemplateCache();

        const normalizedStore = store.readTemplateStore();
        assert.deepEqual(normalizedStore.templates.map((i) => i.id), [genericUser.id]);
        assert.deepEqual(normalizedStore.bindings, { legacy_generic: genericUser.id });
        assert.equal(cache.getCachedPhoneBeautifyTemplateById(legacySpecial.id), null);
        assert.equal(repository.getPhoneBeautifyTemplatesByType('special_app_template').length, 0);
        assert.equal(repository.getBeautifyTemplateSourceModeRuntime('special_app_template').templates.length, 0);
        assert.equal(matcher.detectGenericTemplateForTable({ sheetKey: 'legacy_generic', tableName: '历史通用表', headers: [] }).template.id, genericUser.id);

        const result = reset.restorePhoneBeautifyTemplatesToBuiltinDefaults();
        assert.equal(result.success, true);
        assert.equal(result.code, reset.BEAUTIFY_RESTORE_DEFAULTS_OK);
        assert.equal(result.verification.ok, true);
        const actual = settings.getPhoneSettings();
        assert.equal(actual.enabled, false, 'reset 不得修改无关设置');
        assert.deepEqual(actual.yuziPhoneBeautifyTemplates.templates, []);
        assert.deepEqual(actual.yuziPhoneBeautifyTemplates.bindings, {});
        assert.equal(actual.beautifyTemplateSourceModeGeneric, 'builtin');
        assert.equal(actual.beautifyActiveTemplateIdGeneric, 'builtin.generic.table.v1');
        assert.equal(Object.hasOwn(actual, 'beautifyTemplateSourceModeSpecial'), false);
        assert.equal(Object.hasOwn(actual, 'beautifyActiveTemplateIdsSpecial'), false);
        assert.equal(repository.getAllPhoneBeautifyTemplates().some((i) => i.id === legacySpecial.id), false);
        assert.equal(matcher.detectGenericTemplateForTable({ sheetKey: 'legacy_generic', tableName: '恢复默认验证表', headers: [] }).template.id, 'builtin.generic.table.v1');

        assert.equal(reset.restorePhoneBeautifyTemplatesToBuiltinDefaults().success, true, '重复 reset 必须幂等');

        const savedNamespace = host.ctx.extensionSettings;
        host.ctx.extensionSettings = null;
        const failed = reset.restorePhoneBeautifyTemplatesToBuiltinDefaults();
        assert.equal(failed.success, false);
        assert.equal(failed.code, reset.BEAUTIFY_RESTORE_DEFAULTS_WRITE_FAILED);
        host.ctx.extensionSettings = savedNamespace;

        assert.equal(host.saveCalls, 0);
        assert.ok(host.timers.size > 0);
        const firstScheduledId = host.timers.keys().next().value;
        host.timers.get(firstScheduledId)();
        await settings.waitForPhoneSettingsSave();
        assert.deepEqual(host.ctx.extensionSettings[settings.extensionName], settings.getPhoneSettings());
        assert.equal(host.saveCalls, 1);
        assert.equal(host.timers.size, 0);

        // Fault injection cases (verify-failed & unexpected-error) isolated in-process via data: URLs
        const baseSource = readSource('modules/phone-beautify-templates/reset.js').replace(
            /from '([^']+)'/g,
            (_match, relative) => `from '${pathToFileURL(path.resolve(ROOT, 'modules/phone-beautify-templates', relative)).href}'`,
        );
        for (const mode of ['verify-failed', 'unexpected-error']) {
            const faultCtx = { extensionSettings: {}, saveSettingsDebounced() {} };
            const restoreFault = installGlobals({ window: { getContext: () => faultCtx, setTimeout: () => 1, clearTimeout() {} } });
            try {
                let source = baseSource;
                if (mode === 'verify-failed') {
                    source = source.replace('getPhoneSettings, savePhoneSettingsPatch', 'getPhoneSettings as getActualPhoneSettings, savePhoneSettingsPatch');
                    source += `\nfunction getPhoneSettings() { return { ...getActualPhoneSettings(), beautifyActiveTemplateIdGeneric: 'stale.generic.template' }; }`;
                } else {
                    source = source.replace('import { readTemplateStore }', 'import { readTemplateStore as _readTemplateStore }');
                    source += `\nfunction readTemplateStore() { throw new Error('fixture template store read failure'); }`;
                }
                const faultReset = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
                const faultResult = faultReset.restorePhoneBeautifyTemplatesToBuiltinDefaults();
                assert.equal(faultResult.success, false);
                if (mode === 'verify-failed') {
                    assert.equal(faultResult.code, faultReset.BEAUTIFY_RESTORE_DEFAULTS_VERIFY_FAILED);
                    assert.equal(faultResult.verification.ok, false);
                    assert.equal(faultResult.verification.checks.genericActiveExact, false);
                } else {
                    assert.equal(faultResult.code, faultReset.BEAUTIFY_RESTORE_DEFAULTS_UNEXPECTED_ERROR);
                }
            } finally {
                restoreFault();
            }
        }
    } finally {
        restore();
    }
}

async function testLegacyReadonlyFallbackAndWriteDisabled() {
    const host = createLegacyHostWindow();
    const restore = installGlobals({ window: host.windowStub });
    try {
        const [settings, policy, repository, importer, matcher, cache, store] = await Promise.all([
            importModule('modules/settings.js'),
            importModule('modules/phone-beautify-templates/policy.js'),
            importModule('modules/phone-beautify-templates/repository.js'),
            importModule('modules/phone-beautify-templates/import-export.js'),
            importModule('modules/phone-beautify-templates/matcher.js'),
            importModule('modules/phone-beautify-templates/cache.js'),
            importModule('modules/phone-beautify-templates/store.js'),
        ]);

        // 1. Readonly fallback & non-destructive repair
        const genericUser = structuredClone(repository.getBuiltinPhoneBeautifyTemplates().find((i) => i.id === 'builtin.generic.table.v1'));
        Object.assign(genericUser, { id: 'user.legacy.generic', source: 'user', readOnly: false });
        const legacySpecial = createLegacySpecialTemplate('旧聊天模板');
        seedLegacySettings(settings, host.ctx, {
            ...structuredClone(settings.defaultSettings),
            yuziPhoneBeautifyTemplates: {
                schemaVersion: '1.0.0',
                updatedAt: 7,
                templates: [legacySpecial, genericUser],
                bindings: { legacy_special: legacySpecial.id, legacy_generic: genericUser.id },
            },
            beautifyTemplateSourceModeSpecial: 'user',
            beautifyTemplateSourceModeGeneric: 'user',
            beautifyActiveTemplateIdsSpecial: { special_message: legacySpecial.id },
            beautifyActiveTemplateIdGeneric: genericUser.id,
        });
        cache.invalidatePhoneBeautifyTemplateCache();

        const normalizedStore = store.readTemplateStore();
        assert.deepEqual(normalizedStore.templates.map((i) => i.id), [genericUser.id]);
        assert.deepEqual(normalizedStore.bindings, { legacy_generic: genericUser.id });
        assert.equal(repository.getBeautifyTemplateSourceModeRuntime('special_app_template').templates.length, 0);
        assert.equal(repository.getBeautifyTemplateSourceModeRuntime('generic_table_template').preferredMode, 'user');
        assert.equal(repository.getActiveBeautifyTemplateIdByType('generic_table_template', { withFallback: false }), genericUser.id);

        const genericMatch = matcher.detectGenericTemplateForTable({ sheetKey: 'legacy_generic', tableName: '历史通用表', headers: [] });
        assert.equal(genericMatch.template.id, genericUser.id);
        assert.equal(genericMatch.reason, 'manual_binding');

        const repair = repository.repairActiveBeautifyTemplateSettings();
        assert.equal(repair.genericUpdated, false);
        assert.equal(host.timers.size, 0);
        assert.equal(host.saveCalls, 0);

        const pageSource = readSource('modules/settings-app/pages/beautify.js');
        const indexSource = readSource('index.js');
        assert.ok(!pageSource.includes('getPhoneBeautifyTemplatesByType'));
        assert.ok(indexSource.includes('repairActiveBeautifyTemplateSettings();'));
        assert.ok(!indexSource.includes('restorePhoneBeautifyTemplatesToBuiltinDefaults'));

        // 2. All legacy user-template write APIs disabled without mutating settings/cache or scheduling save
        const cachedBefore = cache.getCachedPhoneBeautifyTemplateById(genericUser.id);
        assert.equal(cachedBefore.id, genericUser.id);
        const settingsBefore = structuredClone(host.ctx.extensionSettings[settings.extensionName]);
        const cacheVersionBefore = cache.getPhoneBeautifyTemplateCacheVersion();

        for (const invoke of [
            () => repository.setBeautifyTemplateSourceMode('generic_table_template', 'user'),
            () => repository.setActiveBeautifyTemplateIdByType('generic_table_template', 'user.any'),
            () => repository.savePhoneBeautifyUserTemplate({ id: 'user.any' }),
            () => repository.deletePhoneBeautifyUserTemplate('user.any'),
            () => importer.importPhoneBeautifyPackFromData('{}'),
            () => matcher.bindSheetToBeautifyTemplate('sheet', 'user.any'),
            () => matcher.clearSheetBeautifyBinding('sheet'),
        ]) {
            const res = invoke();
            assert.equal(res.success, false);
            assert.equal(res.code, policy.BEAUTIFY_USER_TEMPLATE_WRITE_DISABLED);
            assert.equal(typeof res.message, 'string');
        }
        assert.deepEqual(host.ctx.extensionSettings[settings.extensionName], settingsBefore);
        assert.equal(host.timers.size, 0);
        assert.equal(host.saveCalls, 0);
        assert.equal(cache.getPhoneBeautifyTemplateCacheVersion(), cacheVersionBefore);
        assert.deepEqual(cache.getCachedPhoneBeautifyTemplateById(genericUser.id), cachedBefore);
    } finally {
        restore();
    }
}

async function testTemplateDeleteActiveCleanupSourceBoundaries() {
    const legacyRepository = readSource('modules/phone-beautify-templates/repository.js');
    const contentRepository = readSource('modules/content-presets/repository.js');
    const workshop = collapseWs(readSource('modules/content-presets/workshop-service.js'));
    const behavior = collapseWs(readSource('modules/settings-app/pages/beautify-behavior.js'));

    assert.ok(legacyRepository.includes('export function deletePhoneBeautifyUserTemplate(templateId)'));
    assert.ok(legacyRepository.includes('createBeautifyUserTemplateWriteDisabledResult()'));
    assert.ok(!legacyRepository.includes('cleanupActiveSettingsForDeletedTemplate'));

    const REQUIRED_STORES = ['presets', 'activeByTable', 'popupByTable', 'appBindings', 'bottomByTable'];
    for (const operation of ['replacePresetRecord', 'deletePresetRecord']) {
        const body = collapseWs(extractFunctionBody(
            contentRepository,
            operation,
            new RegExp(`export\\s+async\\s+function\\s+${operation}\\s*\\(`),
        ));
        const txMatch = body.match(/(?:runTransaction\([^,]+,|withTx\()\s*\[([^\]]+)\]/);
        assert.ok(txMatch, `${operation} 必须通过显式 store 列表开启事务`);
        for (const storeName of REQUIRED_STORES) {
            assert.match(txMatch[1], new RegExp(`\\b(?:CONTENT_PRESET_STORES|S)\\.${storeName}\\b`));
        }
        assert.match(body, /\bremoveAllPresetBindings\(\s*tx\s*,/);
    }

    const cleanupBody = collapseWs(extractFunctionBody(
        contentRepository,
        'removeAllPresetBindings',
        /function\s+removeAllPresetBindings\s*\(/,
    ));
    for (const storeName of ['activeByTable', 'popupByTable', 'appBindings', 'bottomByTable']) {
        assert.match(cleanupBody, new RegExp(`removePresetBindings\\(\\s*tx\\s*,\\s*presetId\\s*,\\s*(?:CONTENT_PRESET_STORES|S)\\.${storeName}\\s*\\)`));
    }

    assert.match(workshop, /\bdeletePreset\s*:\s*\(?presetId\)?\s*=>\s*withCommittedMutation\(/);
    assert.match(workshop, /\(\)\s*=>\s*runtimeDeps\.deletePresetRecord\(\s*presetId\s*\)/);
    assert.ok(workshop.includes('metadata.delete(result.presetId)'));
    assert.match(workshop, /pageByTable:\s*withoutPreset\(\s*pageBindings\(\s*current\s*\)\s*,\s*result\.presetId\s*\)/);
    assert.match(workshop, /popupByTable:\s*withoutPreset\(\s*popupBindings\(\s*current\s*\)\s*,\s*result\.presetId\s*\)/);
    assert.match(workshop, /bottomByTable:\s*withoutPreset\(\s*current\.bottomByTable\s*,\s*result\.presetId\s*\)/);
    assert.ok(behavior.includes('service.deletePreset(presetId)'));
    assert.ok(behavior.includes('表格和 QQ 将不再使用它。已导入 QQ 图库的素材会保留。'));
}

runSuite('beautify-behavior', [
    ['beautify page interactions and HTML', testBeautifyPageBehaviorAndHtml],
    ['legacy reset execution and faults', testLegacyResetExecutionAndFaults],
    ['legacy readonly fallback and write disabled', testLegacyReadonlyFallbackAndWriteDisabled],
    ['template delete active cleanup boundaries', testTemplateDeleteActiveCleanupSourceBoundaries],
]);
