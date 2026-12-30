import { getInlineMessageTarget, subscribeInlineMessageInvalidation } from '../integration/inline-message-bridge.js';
import { createContentPresetInlineInteractions } from '../content-presets/inline-interactions.js';
import { isManagedTauriTavernChatSurface } from '../integration/tauritavern-chat-surface.js';
import { createRuntimeScope } from '../runtime-manager.js';
import { getOptionTexts } from './view.js';
import { t } from '../i18n/index.js';

export function createBottomOptions(scope, root) {
    const interactions = createContentPresetInlineInteractions();
    let node = null, target = null, blocked = null, watcher = null;
    const sameMessage = (a, b) => a && b && a.chat === b.chat && a.message === b.message && a.swipeId === b.swipeId;
    function clear() { watcher?.dispose(); watcher = null; node?.remove(); node = null; }
    function invalidate() {
        // 只记住已展示过的消息；没插入选项的新消息不能被拉黑。
        blocked = target; clear();
    }
    scope.registerCleanup(clear);
    return {
        update(raw, enabled, sheetKeys) {
            if (scope.isDisposed()) return;
            if (!enabled || isManagedTauriTavernChatSurface()) { clear(); return; }
            const latest = getInlineMessageTarget();
            if (!latest || sameMessage(latest, blocked)) { clear(); return; }
            const texts = getOptionTexts(raw, sheetKeys);
            if (!texts.length) { clear(); return; }
            if (!node) {
                node = document.createElement('section'); node.className = 'yuzi-bottom-options';
                const runtime = watcher = createRuntimeScope('bottom-options');
                void subscribeInlineMessageInvalidation(() => { if (!runtime.isDisposed()) invalidate(); })
                    .then(dispose => runtime.registerCleanup(dispose));
                runtime.observeMutation(document.querySelector('#chat'), () => {
                    if (!node) return;
                    const latest = getInlineMessageTarget();
                    if (!sameMessage(latest, target) || latest?.element !== target?.element || latest?.text !== target?.text || !node.isConnected || latest.element.textContent !== target.domText) invalidate();
                }, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'style', 'class', 'mesid'] });
                node.addEventListener('click', event => {
                    const button = event.target.closest('button');
                    if (!button || !node?.contains(button)) return;
                    const composer = document.querySelector('#send_textarea');
                    interactions.appendToComposer((composer?.value ? '\n' : '') + button.textContent);
                });
            }
            // 选项插在酒馆正文里；只在创建或外观改变时补上面板的字号和语言。
            if (node.style.fontSize !== root.style.fontSize) node.style.fontSize = root.style.fontSize;
            if (node.lang !== root.lang) {
                node.lang = root.lang;
                node.setAttribute('aria-label', t('选项面板'));
            }
            if (node.children.length !== texts.length || texts.some((text, index) => node.children[index].textContent !== text)) {
                node.replaceChildren(...texts.map(text => { const button = document.createElement('button'); button.type = 'button'; button.textContent = text; return button; }));
            }
            target = { ...latest, domText: latest.element.textContent };
            if (latest.element.nextSibling !== node) latest.element.after(node);
        },
    };
}
