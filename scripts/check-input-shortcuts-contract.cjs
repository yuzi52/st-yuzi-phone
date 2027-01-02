const { assert, importModule, runSuite } = require('./helpers/test-env.cjs');

class Composer extends EventTarget {
    constructor(value = '') {
        super();
        this.id = 'send_textarea';
        this.value = value;
        this.selectionStart = this.selectionEnd = value.length;
    }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); }
}

function dispatchKey(document, type, props = {}) {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'target', { value: document.activeElement });
    Object.assign(event, { key: 'l', code: 'KeyL', ctrlKey: true, ...props });
    document.dispatchEvent(event);
    return event;
}

async function testRuntimeAndHostBehavior() {
    const { createInputShortcutsRuntime } = await importModule('modules/input-shortcuts/runtime.js');
    const { createInputShortcutsHost } = await importModule('modules/integration/input-shortcuts.js');
    const document = new EventTarget();
    const composer = new Composer('你好世界');
    document.activeElement = composer;
    document.defaultView = new EventTarget();
    composer.setSelectionRange(2, 4);

    let inputs = 0;
    composer.addEventListener('input', () => { inputs += 1; });
    const runtime = createInputShortcutsRuntime({ document });
    runtime.configure({ enabled: true, rules: [{ id: 'greet', enabled: true, shortcut: { key: 'l', ctrl: true }, action: 'insert', text: '玉子' }] });
    assert.equal(dispatchKey(document, 'keydown').defaultPrevented, true);
    assert.equal(composer.value, '你好玉子');
    assert.deepEqual([composer.selectionStart, composer.selectionEnd, inputs], [4, 4, 1]);

    runtime.configure({ enabled: true, rules: [{ id: 'pair', enabled: true, shortcut: { key: 'l', ctrl: true }, action: 'wrap', left: '「', right: '」' }] });
    composer.value = '说你好呀';
    composer.setSelectionRange(1, 3);
    dispatchKey(document, 'keydown');
    assert.equal(composer.value, '说「你好」呀');
    assert.deepEqual([composer.selectionStart, composer.selectionEnd], [2, 4]);
    dispatchKey(document, 'keyup');

    composer.value = '';
    composer.setSelectionRange(0, 0);
    dispatchKey(document, 'keydown');
    assert.equal(composer.value, '「」');
    assert.deepEqual([composer.selectionStart, composer.selectionEnd], [1, 1]);
    assert.equal(dispatchKey(document, 'keydown', { repeat: true }).defaultPrevented, true, '长按不重复插入，也不穿透原动作');
    assert.equal(composer.value, '「」');
    dispatchKey(document, 'keyup');

    assert.equal(dispatchKey(document, 'keydown', { isComposing: true }).defaultPrevented, false);
    assert.equal(dispatchKey(document, 'keydown', { keyCode: 229 }).defaultPrevented, false);
    document.dispatchEvent(new Event('compositionstart'));
    dispatchKey(document, 'keydown');
    assert.equal(composer.value, '「」');
    document.dispatchEvent(new Event('compositionend'));

    composer.readOnly = true;
    assert.equal(dispatchKey(document, 'keydown').defaultPrevented, false);
    composer.readOnly = false;
    composer.disabled = true;
    assert.equal(dispatchKey(document, 'keydown').defaultPrevented, false);
    composer.disabled = false;

    const other = new Composer('other');
    other.id = 'other';
    document.activeElement = other;
    assert.equal(dispatchKey(document, 'keydown').defaultPrevented, false);
    document.activeElement = composer;

    runtime.configure({ enabled: false, rules: [] });
    assert.equal(dispatchKey(document, 'keydown').defaultPrevented, false);

    runtime.configure({ enabled: true, rules: [{ id: 'single', enabled: true, shortcut: { key: 'enter' }, action: 'insert', text: '/cmd {{user}}\n' }] });
    composer.value = '';
    composer.setSelectionRange(0, 0);
    dispatchKey(document, 'keydown', { key: 'Enter', code: 'Enter', ctrlKey: false });
    assert.equal(composer.value, '/cmd {{user}}\n');
    dispatchKey(document, 'keyup', { key: 'Enter', code: 'Enter', ctrlKey: false });

    runtime.configure({ enabled: true, rules: [] });
    runtime.configure({ enabled: true, rules: [] });
    runtime.dispose();
    assert.equal(dispatchKey(document, 'keydown').defaultPrevented, false);

    const settings = { enabled: true, inputShortcuts: { enabled: true, rules: [{ id: 'one', enabled: true, shortcut: { key: 'Control' }, action: 'insert', text: 'X' }] } };
    const subscribers = new Set();
    const host = createInputShortcutsHost({
        document,
        getPhoneSettings: () => settings,
        subscribePhoneSettingsUpdates(listener) {
            subscribers.add(listener);
            return () => subscribers.delete(listener);
        },
    });
    composer.value = '';
    composer.setSelectionRange(0, 0);
    host.start();
    host.start();
    assert.equal(subscribers.size, 1);
    dispatchKey(document, 'keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    assert.equal(composer.value, 'X', '允许独立修饰键，重复启动不会重复插入');
    dispatchKey(document, 'keyup', { key: 'Control', code: 'ControlLeft' });

    settings.inputShortcuts.enabled = false;
    subscribers.forEach((listener) => listener({ key: 'inputShortcuts' }));
    dispatchKey(document, 'keydown', { key: 'Control', code: 'ControlLeft' });
    assert.equal(composer.value, 'X');

    settings.inputShortcuts.enabled = true;
    settings.enabled = false;
    subscribers.forEach((listener) => listener({ key: 'enabled' }));
    dispatchKey(document, 'keydown', { key: 'Control', code: 'ControlLeft' });
    assert.equal(composer.value, 'X');

    settings.enabled = true;
    subscribers.forEach((listener) => listener({ key: 'enabled' }));
    dispatchKey(document, 'keydown', { key: 'Control', code: 'ControlLeft' });
    assert.equal(composer.value, 'XX');

    host.stop();
    host.stop();
    assert.equal(subscribers.size, 0);
    dispatchKey(document, 'keyup', { key: 'Control', code: 'ControlLeft' });
    dispatchKey(document, 'keydown', { key: 'Control', code: 'ControlLeft' });
    assert.equal(composer.value, 'XX');

    host.start();
    dispatchKey(document, 'keydown', { key: 'Control', code: 'ControlLeft' });
    assert.equal(composer.value, 'XXX');
    host.stop();
}

async function testSettingsServiceAndSchema() {
    const { createInputShortcutsSettingsService } = await importModule('modules/input-shortcuts/settings-service.js');
    const { defaultSettings, validateSetting, validateSettings } = await importModule('modules/settings/schema.js');
    const host = {};
    let fail = false;
    const service = createInputShortcutsSettingsService({
        getPhoneSettings: () => host,
        savePhoneSetting(key, value) {
            if (fail) return false;
            host[key] = structuredClone(value);
            return true;
        },
    });

    assert.deepEqual(service.readConfig(), { enabled: false, rules: [] });
    assert.deepEqual(defaultSettings.inputShortcuts, { enabled: false, rules: [] });
    const draft = { id: 'one', enabled: true, shortcut: { key: 'L', ctrl: true }, action: 'insert', text: '你好\n{{user}}' };
    assert.equal(service.readConfig().rules.length, 0);
    assert.equal(service.saveRule(draft).ok, true);
    draft.text = '未保存编辑';
    assert.equal(service.readConfig().rules[0].text, '你好\n{{user}}');
    assert.equal(service.setEnabled(true).ok, true);
    assert.equal(service.saveRule({ ...draft, id: 'two', shortcut: { key: 'l', ctrl: true } }).ok, false);
    assert.equal(service.readConfig().rules.length, 1);
    assert.equal(service.setRuleEnabled('one', false).ok, true);
    assert.equal(service.readConfig().rules[0].enabled, false);

    const reopened = createInputShortcutsSettingsService({ getPhoneSettings: () => host });
    assert.equal(reopened.readConfig().enabled, true);
    assert.equal(reopened.readConfig().rules[0].text, '你好\n{{user}}');
    const snapshot = service.readConfig();
    snapshot.rules[0].text = '外部污染';
    assert.equal(service.readConfig().rules[0].text, '你好\n{{user}}');

    fail = true;
    assert.equal(service.removeRule('one').ok, false);
    assert.equal(service.readConfig().rules.length, 1);
    fail = false;
    for (const key of ['Enter', ' ', 'Control', 'Shift', 'Escape', 'F1']) {
        assert.equal(service.saveRule({ ...draft, id: key, shortcut: { key } }).ok, true, key);
    }
    assert.equal(service.saveRule({ ...draft, id: 'empty', shortcut: null }).ok, false);
    assert.equal(service.saveRule({ ...draft, id: 'empty', text: '' }).ok, false);
    assert.equal(validateSetting('inputShortcuts', host.inputShortcuts).valid, true);
    assert.deepEqual(validateSettings({ inputShortcuts: host.inputShortcuts }).inputShortcuts, service.readConfig());
    assert.deepEqual(validateSetting('inputShortcuts', null).value, { enabled: false, rules: [] });
    assert.equal(service.removeRule('one').ok, true);
    assert.equal(service.readConfig().rules.some((rule) => rule.id === 'one'), false);
}

async function testSettingsPageUiAndEntry() {
    const { buildInputShortcutsPageHtml } = await importModule('modules/settings-app/pages/input-shortcuts.js');
    const empty = buildInputShortcutsPageHtml({ enabled: false, rules: [] });
    assert.match(empty, /输入快捷键/);
    assert.match(empty, /data-action="add"/);
    assert.doesNotMatch(empty, /data-field="enabled"[^>]*checked/);
    assert.match(empty, /phone-app-body phone-settings-scroll/);

    const html = buildInputShortcutsPageHtml({
        enabled: true,
        rules: [{ id: 'one', enabled: true, shortcut: { key: 'l', ctrl: true }, action: 'wrap', text: '', left: '</textarea><script>bad()</script>', right: '」' }],
    });
    assert.match(html, /phone-settings-select/);
    assert.match(html, /phone-settings-textarea/);
    assert.match(html, /data-action="save"/);
    assert.match(html, /data-action="record"/);
    assert.match(html, /Ctrl \+ L/);
    assert.doesNotMatch(html, /<script>|黑名单|冲突提示|占用/);
    assert.match(html, /&lt;\/textarea&gt;/);

    const { buildSettingsHomePageHtml } = await importModule('modules/settings-app/layout/page-builders/overview-builders.js');
    assert.match(buildSettingsHomePageHtml(), /data-entry="input_shortcuts"/);
    const { createPersonalizationPageRenderers } = await importModule('modules/settings-app/page-renderers/personalization-renderers.js');
    assert.equal(typeof createPersonalizationPageRenderers().pages.input_shortcuts.createPage, 'function');
}

runSuite('input-shortcuts-contract', [
    ['运行时选区替换、包裹、IME/只读保护与宿主启停订阅', testRuntimeAndHostBehavior],
    ['设置服务保存、重复校验、失败回滚与全局 schema 规范化', testSettingsServiceAndSchema],
    ['设置入口、共享表单控件与用户文本转义', testSettingsPageUiAndEntry],
]);
