const { assert, importModule, runSuite } = require('./helpers/test-env.cjs');
const { installFakeDom } = require('./helpers/fake-dom.cjs');

function enhanceBottomDom(env) {
    const patchNode = (node) => {
        if (!node || node.__bottomPatched) return node;
        node.__bottomPatched = true;
        node.after = (next) => {
            if (!node.parentNode) return;
            const list = node.parentNode.childNodes;
            next.remove();
            next.parentNode = node.parentNode;
            const idx = list.indexOf(node);
            list.splice(idx + 1, 0, next);
        };
        node.toggleAttribute = (name, force) => {
            const enable = force === undefined ? !node.hasAttribute(name) : Boolean(force);
            if (enable) node.setAttribute(name, '');
            else node.removeAttribute(name);
            return enable;
        };
        Object.defineProperty(node, 'nextSibling', {
            configurable: true,
            get() {
                if (!this.parentNode) return null;
                const list = this.parentNode.childNodes;
                const idx = list.indexOf(this);
                return idx >= 0 ? (list[idx + 1] || null) : null;
            },
        });
        const origRect = node.getBoundingClientRect?.bind(node);
        if (origRect) {
            node.getBoundingClientRect = () => node._rect || origRect();
            node.getClientRects = () => [{ width: 100, height: 20 }];
        }
        return node;
    };
    const origCreateEl = env.document.createElement.bind(env.document);
    const origCreateText = env.document.createTextNode.bind(env.document);
    env.document.createElement = (tag) => patchNode(origCreateEl(tag));
    env.document.createTextNode = (text) => patchNode(origCreateText(text));
    return patchNode;
}

function createSampleRaw() {
    return {
        sheet_late: { name: '选项二', orderNo: 9, content: [['row_id', '选项'], [1, '不应使用']] },
        sheet_a: { name: '普通<表>', orderNo: 1, content: [['row_id', '姓名', '内容', '空'], [7, '甲', '<script>危险</script>', ''], [9, '乙', '完整正文\n下一行', null]] },
        sheet_choice: { name: '选项表', orderNo: 2, content: [['row_id', '选择一', '选择二'], [1, '问候', '离开']] },
    };
}

async function testSettingsViewAndEventFiltering() {
    const env = installFakeDom();
    const host = { extensionSettings: {}, saveSettingsDebounced() {} };
    env.window.getContext = () => host;
    env.window.setTimeout = setTimeout;
    env.window.clearTimeout = clearTimeout;
    try {
        const settings = await importModule('modules/settings.js');
        const chatSurface = await importModule('modules/integration/tauritavern-chat-surface.js');
        const view = await importModule('modules/bottom-visualization/view.js');
        const bottom = await importModule('modules/bottom-visualization/index.js');

        // 1. TauriTavern virtual chat surface detection
        assert.equal(chatSurface.isManagedTauriTavernChatSurface(), false);
        env.window.__TAURITAVERN__ = { api: { chatSurface: { isManagedOwnershipRequired: () => true } } };
        assert.equal(chatSurface.isManagedTauriTavernChatSurface(), true);
        delete env.window.__TAURITAVERN__;

        // 2. Settings defaults, save round-trip & clamp normalization
        const initial = settings.getPhoneSettings().bottomVisualization;
        assert.equal(initial?.enabled, false);
        assert.equal(initial.layout, 'vertical');
        assert.equal(initial.cardWidth, 260);
        assert.equal(initial.optionsEnabled, false);
        settings.savePhoneSetting('bottomVisualization', { ...initial, enabled: true, position: 'edge', cardWidth: 370 });
        assert.equal(settings.getPhoneSettings().bottomVisualization.cardWidth, 370);
        settings.savePhoneSetting('bottomVisualization', { enabled: 'false', position: 'bad', cardWidth: 900, opacity: 0, height: NaN });
        const normalized = settings.getPhoneSettings().bottomVisualization;
        assert.equal(normalized.enabled, false);
        assert.equal(normalized.position, 'flow');
        assert.equal(normalized.cardWidth, 500);
        assert.equal(normalized.opacity, 20);
        assert.equal(normalized.height, 60);

        // 3. View rendering: nav order, escaping, reverse display, empty-field skip, first options table & immutability
        const raw = createSampleRaw();
        const before = structuredClone(raw);
        const nav = view.buildNavigation(raw, 'sheet_a');
        assert.ok(nav.indexOf('data-sheet="review"') < nav.indexOf('data-sheet="sheet_a"'));
        assert.ok(nav.indexOf('data-sheet="sheet_a"') < nav.indexOf('data-sheet="sheet_choice"'));
        assert.match(nav, /普通&lt;表&gt;/);
        const cards = view.buildTableContent(raw, 'sheet_a', true);
        assert.ok(cards.html.indexOf('乙') < cards.html.indexOf('甲'));
        assert.match(cards.html, /&lt;script&gt;危险&lt;\/script&gt;/);
        assert.match(cards.html, /完整正文\n下一行/);
        assert.doesNotMatch(cards.html, /<dt>空<\/dt>/);
        assert.equal(cards.count, 2);
        assert.deepEqual(view.getOptionTexts(raw), ['问候', '离开']);
        assert.deepEqual(raw, before);

        // 4. Ignores unrelated phone container position events; refreshes on bottomVisualization
        let settingsReads = 0;
        const extSettings = host.extensionSettings;
        Object.defineProperty(host, 'extensionSettings', { get() { settingsReads += 1; return extSettings; } });
        bottom.startBottomVisualization();
        const readsBefore = settingsReads;
        env.window.dispatchEvent(new env.FakeEvent(settings.PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'phoneContainerX' } }));
        env.window.dispatchEvent(new env.FakeEvent(settings.PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'phoneContainerY' } }));
        assert.equal(settingsReads, readsBefore);
        env.window.dispatchEvent(new env.FakeEvent(settings.PHONE_SETTINGS_UPDATED_EVENT, { detail: { key: 'bottomVisualization' } }));
        assert.ok(settingsReads > readsBefore);
        bottom.stopBottomVisualization();
        settings.flushPhoneSettingsSave();
    } finally {
        env.restore();
    }
}

async function testOptionsBodyDialogueIgnoreAndFixedAnchorSpacer() {
    const env = installFakeDom({
        innerWidth: 1280,
        innerHeight: 800,
        globals: {
            innerWidth: 1280,
            innerHeight: 800,
            ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
        },
    });
    enhanceBottomDom(env);
    env.window.requestAnimationFrame = (cb) => { cb(0); return 1; };
    env.window.setTimeout = setTimeout;
    env.window.clearTimeout = clearTimeout;
    env.document.documentElement.clientWidth = 1280;

    const host = { extensionSettings: {}, saveSettingsDebounced() {}, chat: [{ is_user: false, is_system: false, mes: 'Alice：「你好」', swipe_id: 0 }] };
    env.window.getContext = () => host;

    try {
        const { createRuntimeScope } = await importModule('modules/runtime-manager.js');
        const { createBottomOptions } = await importModule('modules/bottom-visualization/options.js');
        const { createBottomLayout } = await importModule('modules/bottom-visualization/layout.js');

        const sheldEl = env.document.createElement('div');
        sheldEl.id = 'sheld';
        sheldEl._rect = { left: 100, right: 900, top: 40, bottom: 760, width: 800, height: 720 };
        const chatEl = env.document.createElement('div');
        chatEl.id = 'chat';
        chatEl._rect = { left: 100, right: 900, top: 40, bottom: 720, width: 800, height: 680 };
        const formEl = env.document.createElement('div');
        formEl.id = 'form_sheld';
        formEl._rect = { left: 100, right: 900, top: 720, bottom: 760, width: 800, height: 40 };
        const mesEl = env.document.createElement('div');
        mesEl.className = 'mes';
        mesEl.setAttribute('mesid', '0');
        const mesText = env.document.createElement('div');
        mesText.className = 'mes_text';
        const proseP = env.document.createElement('p');
        const proseText = env.document.createTextNode('Alice：「你好」');
        proseP.append(proseText);
        mesText.append(proseP);
        mesEl.append(mesText);
        chatEl.append(mesEl);
        sheldEl.append(chatEl, formEl);
        env.document.body.append(sheldEl);

        // Bug #7: options survives body-dialogue mount/avatar-img/voice-state mutations; real prose edit invalidates & blacklists
        const raw = createSampleRaw();
        const optScope = createRuntimeScope('test-bottom-options');
        const fakeRoot = env.document.createElement('div');
        fakeRoot.style.fontSize = '14px';
        fakeRoot.lang = 'zh-CN';
        const optCtrl = createBottomOptions(optScope, fakeRoot);
        optCtrl.update(raw, true);
        const optPanel = mesEl.children.find((c) => c.className === 'yuzi-bottom-options');
        assert.ok(optPanel && optPanel.isConnected);
        const chatObserver = env.FakeMutationObserver.instances.find((o) => o.target === chatEl && !o.disconnected);
        assert.ok(chatObserver);

        // 7a. Body-dialogue mount
        const dlg = env.document.createElement('span');
        dlg.className = 'yuzi-body-dialogue';
        dlg.setAttribute('data-yuzi-body-dialogue', '');
        const avatar = env.document.createElement('span');
        avatar.className = 'yuzi-body-avatar';
        const avatarInit = env.document.createTextNode('A');
        avatar.append(avatarInit);
        const playBtn = env.document.createElement('button');
        playBtn.className = 'yuzi-body-play';
        playBtn.textContent = '▷';
        const textSpan = env.document.createElement('span');
        textSpan.className = 'yuzi-body-text';
        textSpan.textContent = '你好';
        dlg.append(avatar, textSpan, playBtn);
        proseP.replaceChildren(dlg);
        chatObserver.trigger([{ type: 'childList', target: proseP, addedNodes: [dlg], removedNodes: [proseText] }]);
        assert.equal(optPanel.isConnected, true);

        // 7b. Avatar initial swapped to <img>
        const avatarImg = env.document.createElement('img');
        avatarImg.className = 'yuzi-body-avatar-image';
        avatar.replaceChildren(avatarImg);
        chatObserver.trigger([{ type: 'childList', target: avatar, addedNodes: [avatarImg], removedNodes: [avatarInit] }]);
        assert.equal(optPanel.isConnected, true);

        // 7c. Voice play button cycles ▷ -> ◌
        playBtn.textContent = '◌';
        chatObserver.trigger([{ type: 'childList', target: playBtn, addedNodes: [env.document.createTextNode('◌')], removedNodes: [env.document.createTextNode('▷')] }]);
        assert.equal(optPanel.isConnected, true);

        // 7d. Real prose mutation destroys & blacklists the floor
        const editedP = env.document.createElement('p');
        editedP.textContent = '宿主改写了正文';
        mesText.replaceChildren(editedP);
        chatObserver.trigger([{ type: 'childList', target: mesText, addedNodes: [editedP], removedNodes: [proseP] }]);
        assert.equal(optPanel.isConnected, false);
        optCtrl.update(raw, true);
        assert.equal(mesEl.children.some((c) => c.className === 'yuzi-bottom-options'), false);
        optScope.dispose();

        // Bug #24: fixed layout keeps 48px anchor spacer in #chat on normal ST, removes in edge or TauriTavern
        const layoutScope = createRuntimeScope('test-bottom-layout');
        const layoutRoot = env.document.createElement('div');
        layoutRoot._rect = { left: 0, right: 1280, top: 0, bottom: 800, width: 1280, height: 800 };
        env.document.body.append(layoutRoot);
        const edgeBg = env.document.createElement('div'); edgeBg.className = 'yuzi-bottom-edge-background';
        const panel = env.document.createElement('div'); panel.className = 'yuzi-bottom-panel'; panel.hidden = true;
        const content = env.document.createElement('div'); content.className = 'yuzi-bottom-content';
        panel.append(content);
        const dock = env.document.createElement('div'); dock.className = 'yuzi-bottom-dock';
        dock._rect = { left: 100, right: 900, top: 676, bottom: 716, width: 800, height: 40 };
        const nav = env.document.createElement('div'); nav.className = 'yuzi-bottom-nav';
        dock.append(nav);
        layoutRoot.append(edgeBg, panel, dock);

        const layoutCtrl = createBottomLayout(layoutScope, layoutRoot, () => {}, () => {});
        const baseCfg = { region: 'chat', side: 'right', edgeSide: 'right', desktopNav: 'aligned', layout: 'vertical', height: 60 };
        layoutCtrl.update({ ...baseCfg, position: 'fixed' });
        const fixedAnchor = chatEl.lastElementChild;
        assert.equal(fixedAnchor?.className, 'yuzi-bottom-anchor');
        assert.equal(fixedAnchor.style.height, '48px');
        assert.equal(dock.parentElement, layoutRoot);

        layoutCtrl.update({ ...baseCfg, position: 'edge' });
        assert.equal(chatEl.children.some((c) => c.className === 'yuzi-bottom-anchor'), false);

        env.window.__TAURITAVERN__ = { api: { chatSurface: { isManagedOwnershipRequired: () => true } } };
        layoutCtrl.update({ ...baseCfg, position: 'fixed' });
        assert.equal(chatEl.children.some((c) => c.className === 'yuzi-bottom-anchor'), false);
        delete env.window.__TAURITAVERN__;
        layoutScope.dispose();
    } finally {
        env.restore();
    }
}

runSuite('bottom-visualization', [
    ['settings normalization, view rendering & unrelated event filtering', testSettingsViewAndEventFiltering],
    ['Bug #7 body-dialogue mutation ignore & Bug #24 fixed anchor spacer', testOptionsBodyDialogueIgnoreAndFixedAnchorSpacer],
]);
