const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = process.cwd();

function read(relativePath) {
    return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

async function importModule(relativePath) {
    const href = pathToFileURL(path.join(ROOT, relativePath)).href;
    return import(`${href}?contract=${Date.now()}-${Math.random()}`);
}

async function checkPresetPage() {
    const { FakeElement, installFakeDom } = require('./helpers/qq-ui-fixture.cjs');
    const { createDeferred } = require('./helpers/deferred.cjs');
    const { createAiInstructionPresetsPage } = await importModule('modules/settings-app/pages/ai-instruction-presets.js');
    installFakeDom();
    global.HTMLElement = FakeElement;
    Object.assign(window, { setTimeout, clearTimeout });
    const container = new FakeElement();
    const select = new FakeElement('select');
    const name = new FakeElement('input');
    name.id = 'phone-ai-instruction-preset-name';
    const badge = new FakeElement('span');
    badge.hidden = true;
    const save = new FakeElement('button');
    save.id = 'phone-ai-instruction-save-btn';
    const nodes = new Map([['#phone-ai-instruction-preset-select', select], ['#' + name.id, name], ['#phone-ai-instruction-dirty-badge', badge]]);
    container.append(select, name, save, badge);
    container.querySelector = selector => nodes.get(selector) || null;
    const messages = [
        { id: 'm1', name: '开头', role: 'system', content: '第一段' },
        { id: 'm2', name: '结尾', role: 'user', content: '第二段' },
    ];
    const presets = [{ presetId: 'one', name: '首项', isBuiltIn: true }, { presetId: 'two', name: '次项', messages }];
    const pending = createDeferred();
    const notifications = [];
    const calls = [];
    const listeners = new Map();
    const ctx = {
        container, state: { mode: 'ai_instruction_presets' },
        pageRuntime: {
            addEventListener(target, type, listener) {
                if (target) listeners.set((target === container ? 'page' : 'select') + type, listener);
            },
        },
        rerenderAiInstructionPresetsKeepScroll() { page.update(); },
        showToast(_container, text) { notifications.push(text); },
        qqV2PresetService: {
            async readSharedResources(input) {
                calls.push(input);
                return { ok: true, promptPresets: presets };
            },
            savePromptPreset({ preset }) { calls.push(preset); return pending.promise; },
        },
    };
    const page = createAiInstructionPresetsPage(ctx);
    page.mount();
    await new Promise(setImmediate);
    assert.match(container.innerHTML, /value="首项"/);
    assert.deepEqual(calls, [{ include: ['promptPresets'] }]);
    name.value = '首项';
    select.value = 'two';
    listeners.get('selectchange')({ currentTarget: select });
    assert.match(container.innerHTML, /value="次项"/);
    name.value = '次项';
    const blocks = messages.map((message, index) => {
        const card = new FakeElement('article');
        card.className = 'phone-ai-preset-segment-card';
        card.dataset.messageIndex = index;
        const button = new FakeElement('button');
        button.dataset.messageIndex = index;
        button.className = 'phone-ios-seg-item';
        card.append(button);
        const fields = {};
        for (const [key, tag] of [['name', 'input'], ['role', 'select'], ['content', 'textarea']]) {
            const field = fields[key] = new FakeElement(tag);
            field.className = 'phone-ai-message-' + key;
            field.value = message[key];
            card.append(field);
        }
        container.append(card);
        return { ...fields, button };
    });
    const edit = (target, value, type = 'input') => {
        target.value = value;
        listeners.get('page' + type)({ target });
    };
    listeners.get('pageclick')({ target: blocks[0].button });
    assert.equal(badge.hidden, true, '点击当前角色没有修改草稿');
    edit(blocks[0].role, 'assistant', 'change');
    assert.equal(badge.hidden, false, '只切换角色也要标记未保存');
    edit(blocks[0].role, 'system', 'change');
    assert.equal(badge.hidden, true, '切回原角色清除提示');
    edit(blocks[1].content, '第二段补充');
    edit(name, '新名字');
    edit(blocks[1].content, '第二段');
    assert.equal(badge.hidden, false, '改回正文不能丢掉名称的修改');
    edit(name, ' 次项 ');
    assert.equal(badge.hidden, true, '名称忽略两端空白');
    edit(blocks[0].name, '前言');
    assert.equal(badge.hidden, false);
    edit(blocks[0].name, '开头');
    assert.equal(badge.hidden, true);
    name.value = '已修改';
    select.value = 'one';
    listeners.get('selectchange')({ currentTarget: select });
    assert.equal(select.value, 'two', '放弃修改前，选择框仍显示正在编辑的预设');
    container.children.find(node => node.classList.contains('phone-confirm-dialog-overlay')).remove();
    blocks[1].content.value = '保存前最后输入';
    const clickSave = () => listeners.get('pageclick')({ target: save });
    clickSave();
    clickSave();
    assert.deepEqual(calls.slice(1), [{
        id: 'two', name: '已修改', messages: [messages[0], { ...messages[1], content: '保存前最后输入' }],
    }], '只保存真实消息卡，完整读取所有输入且不能重复提交');
    page.dispose();
    container.innerHTML = '其他页面';
    pending.resolve({ ok: true, promptPreset: { presetId: 'two' } });
    await new Promise(setImmediate);
    assert.deepEqual(notifications, []);
    assert.equal(calls.length, 2);
    assert.equal(container.innerHTML, '其他页面');
}

async function main() {
    await checkPresetPage();
    const page = read('modules/settings-app/pages/ai-instruction-presets.js');
    const renderers = read('modules/settings-app/page-renderers.js');

    assert.match(page, /rerenderAiInstructionPresetsKeepScroll/, 'AI 预设页重绘必须复用统一滚动保留逻辑');
    assert.match(renderers, /'rerenderAiInstructionPresetsKeepScroll'/, 'renderer 依赖校验必须覆盖 AI 预设滚动函数');
    assert.match(page, /phone-ai-instruction-save-as-btn/, 'AI 预设页必须提供另存为按钮');
    assert.doesNotMatch(page, />请选择 AI 指令预设</, '预设下拉框不得保留请选择占位项');
    assert.match(page, /QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS/, '占位符说明必须读取运行时共享目录');

    const {
        findMisreadControlMessages,
        removeMisreadControlMessages,
    } = await importModule('modules/settings-app/pages/ai-instruction-preset-draft.js');
    const messages = [
        { id: 'real-empty', name: '未命名消息块', role: 'system', content: '' },
        { id: 'real-1', name: '真实消息', role: 'user', content: '保留' },
        { id: 'bad-1', name: '未命名消息块', role: 'system', content: '' },
        { id: 'bad-2', name: '未命名消息块', role: 'system', content: '' },
        { id: 'bad-3', name: '未命名消息块', role: 'system', content: '' },
        { id: 'real-2', name: '结尾', role: 'assistant', content: '保留' },
    ];
    assert.deepEqual(findMisreadControlMessages(messages).indexes, [2, 3, 4]);
    const cleaned = removeMisreadControlMessages(messages);
    assert.equal(cleaned.removedCount, 3);
    assert.deepEqual(cleaned.messages.map(({ id }) => id), ['real-empty', 'real-1', 'real-2']);

    console.log('[ai-instruction-preset-page-behavior] passed');
}

main().catch((error) => {
    console.error('[ai-instruction-preset-page-behavior] failed');
    console.error(error);
    process.exitCode = 1;
});
