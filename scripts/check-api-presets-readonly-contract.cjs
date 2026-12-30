const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = process.cwd();

function importModule(relativePath) {
    const href = pathToFileURL(path.join(ROOT, relativePath)).href;
    return import(href + '?contract=' + Date.now() + '-' + Math.random());
}

function flush() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

async function main() {
    const { createApiPresetsPage } = await importModule('modules/settings-app/pages/api-presets.js');
    const fields = new Map();
    const container = {
        innerHTML: '',
        querySelectorAll() { return []; },
        addEventListener() {},
        removeEventListener() {},
        querySelector(selector) {
            if (!fields.has(selector)) fields.set(selector, { value: '' });
            return fields.get(selector);
        },
    };
    let page;
    const requests = [];
    const notifications = [];
    const saved = [];
    const ctx = {
        container,
        render() { page.update(); },
        pageRuntime: { addEventListener(target, type, handler) { target[type] = handler; } },
        showToast(_container, msg) { notifications.push(msg); },
        qqV2PresetService: {
            async readSharedResources(input) {
                requests.push(input);
                return {
                    ok: true,
                    apiPresets: [{
                        presetId: 'qq-v2.database-current-api',
                        name: '数据库当前 API',
                        readOnly: true,
                    }, ...saved],
                    promptPresets: [],
                    stickers: [],
                };
            },
            async saveApiPreset({ preset }) {
                const apiPreset = { presetId: 'new', name: preset.name, hasApiKey: true };
                saved.push(apiPreset);
                return { ok: true, apiPreset };
            },
        },
    };

    page = createApiPresetsPage(ctx);
    page.mount();
    await flush();
    await flush();

    assert.match(container.innerHTML, /数据库当前 API（只读）/);
    assert.match(
        container.innerHTML,
        /<option value="qq-v2\.database-current-api"[^>]*disabled[^>]*>/,
    );
    const field = name => container.querySelector('#phone-api-preset-' + name);
    field('name').value = '新接口';
    field('key').value = 'sample-input';
    field('save-btn').click();
    field('save-btn').click();
    await flush();
    assert.deepEqual(requests, [{ include: ['apiPresets'] }, { include: ['apiPresets'] }]);
    assert.deepEqual(notifications, ['API 预设已保存']);
    assert.equal(saved.length, 1);
    assert.match(container.innerHTML, /<option value="new" selected/);
    assert.doesNotMatch(container.innerHTML, /sample-input/);
    page.dispose();
    console.log('[api-presets-readonly-contract] passed');
}

main().catch((error) => {
    console.error('[api-presets-readonly-contract] failed');
    console.error(error);
    process.exitCode = 1;
});
