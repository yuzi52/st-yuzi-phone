import { getInlineMessageTarget, subscribeInlineMessageInvalidation } from '../integration/inline-message-bridge.js';
import { createContentPresetInlineInteractions } from '../content-presets/inline-interactions.js';
import { isManagedTauriTavernChatSurface } from '../integration/tauritavern-chat-surface.js';
import { createRuntimeScope } from '../runtime-manager.js';
import { getOptionTexts } from './view.js';
import { t } from '../i18n/index.js';

function hasBodyDialogueClass(element) {
    const className = typeof element?.className === 'string' ? element.className : '';
    return className ? className.split(/\s+/).some(token => token.startsWith('yuzi-body-')) : false;
}

function isBodyDialogueElement(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.hasAttribute?.('data-yuzi-body-dialogue') || node.hasAttribute?.('data-yuzi-body-module')) return true;
    if (node.dataset && ('yuziBodyDialogue' in node.dataset || 'yuziBodyModule' in node.dataset)) return true;
    return hasBodyDialogueClass(node);
}

function isBodyDialogueMarker(node) {
    return isBodyDialogueElement(node) || (node?.nodeType === 8 && node.data === 'yuzi-body-prose');
}

function isInsideBodyDialogue(node, boundary) {
    let current = node?.nodeType === 1 ? node : (node?.parentElement || node?.parentNode);
    while (current && current !== boundary) {
        if (isBodyDialogueElement(current)) return true;
        current = current.parentElement || current.parentNode;
    }
    return false;
}

function isNodeInside(node, root) {
    if (!node || !root) return false;
    if (typeof root.contains === 'function') return root.contains(node);
    for (let current = node; current; current = current.parentElement || current.parentNode) {
        if (current === root) return true;
    }
    return false;
}

function isBodyDialogueOnlyMutations(records, root) {
    if (!Array.isArray(records) || !records.length) return false;
    const relevant = records.filter(record => isNodeInside(record?.target, root));
    if (!relevant.length) return false;

    let allInsideBodyDialogue = true;
    let addedBodyDialogue = false;
    let removedBodyDialogue = false;
    let restoredProse = false;

    for (const record of relevant) {
        if (isInsideBodyDialogue(record.target, root)) continue;
        allInsideBodyDialogue = false;
        if (record.type === 'attributes') {
            if (record.attributeName !== 'hidden' || record.target === root) return false;
            continue;
        }
        if (record.type === 'characterData') {
            if (record.target?.nodeType !== 3) return false;
            restoredProse = true;
            continue;
        }
        if (record.type !== 'childList') return false;
        for (const added of [...(record.addedNodes || [])]) {
            if (isBodyDialogueMarker(added)) addedBodyDialogue = true;
            else if (added?.nodeType === 3 || (added?.nodeType === 1 && added.tagName === 'BR')) restoredProse = true;
            else return false;
        }
        for (const removed of [...(record.removedNodes || [])]) {
            if (isBodyDialogueMarker(removed)) removedBodyDialogue = true;
            else if (removed?.nodeType === 3 || (removed?.nodeType === 1 && removed.tagName === 'BR')) {
                // Extracted prose slice during bubble mount or empty text coalescing during restore.
            } else return false;
        }
    }

    return allInsideBodyDialogue || addedBodyDialogue || (removedBodyDialogue && restoredProse);
}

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
                runtime.observeMutation(document.querySelector('#chat'), (records) => {
                    if (!node) return;
                    const latest = getInlineMessageTarget();
                    if (!sameMessage(latest, target) || latest?.element !== target?.element || latest?.text !== target?.text || !node.isConnected) {
                        invalidate();
                        return;
                    }
                    if (latest.element.textContent !== target.domText) {
                        if (isBodyDialogueOnlyMutations(records, latest.element)) {
                            target.domText = latest.element.textContent;
                            return;
                        }
                        invalidate();
                    }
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
