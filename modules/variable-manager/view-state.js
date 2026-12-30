import { captureStableScrollAnchor, restoreStableScrollAnchor } from '../phone-core/stable-scroll-anchor.js';

const ITEM_SELECTOR = '.vm-group-header, .vm-object-title, .vm-card';
const getVisibleItems = (root) => [...root.querySelectorAll(ITEM_SELECTOR)]
    .filter((item) => !item.closest('.vm-group-collapsed .vm-group-body, .vm-object-collapsed > .vm-object-children'));
const getItemKey = (item) => item.dataset.varPath ?? item.dataset.deletePath;

export function captureVariableViewState(container) {
    const root = container.querySelector('.vm-body');
    if (!root) return null;
    const items = getVisibleItems(root);
    const editing = items.find((item) => item.classList.contains('vm-card-editing'));
    return {
        scrollTop: root.scrollTop,
        anchor: captureStableScrollAnchor(root, {
            getItems: () => (editing ? [editing, ...items] : items),
            getKey: getItemKey,
            stickToBottom: false,
        }),
        collapsedGroups: new Set([...root.querySelectorAll('.vm-group-collapsed')].map((g) => g.dataset.groupPath)),
        collapsedObjects: new Set([...root.querySelectorAll('.vm-object-collapsed > .vm-object-title')].map((el) => el.dataset.deletePath)),
    };
}

export function restoreVariableViewState(container, snapshot) {
    const root = container.querySelector('.vm-body');
    if (!root || !snapshot) return;
    root.querySelectorAll('.vm-group').forEach((g) => g.classList.toggle('vm-group-collapsed', snapshot.collapsedGroups.has(g.dataset.groupPath)));
    root.querySelectorAll('.vm-object-title').forEach((el) => el.parentElement.classList.toggle('vm-object-collapsed', snapshot.collapsedObjects.has(el.dataset.deletePath)));
    if (!restoreStableScrollAnchor(root, snapshot.anchor, { getItems: getVisibleItems, getKey: getItemKey })) {
        root.scrollTop = snapshot.scrollTop;
    }
}

export function revealAddedVariable(container, path) {
    const root = container.querySelector('.vm-body');
    const item = [...(root?.querySelectorAll(ITEM_SELECTOR) || [])].find((node) => getItemKey(node) === path);
    if (!item) return;
    for (let section = item.parentElement; section && section !== root; section = section.parentElement) {
        section.classList.remove('vm-group-collapsed', 'vm-object-collapsed');
    }
    item.classList.add('vm-just-added');
    restoreStableScrollAnchor(root, { mode: 'anchor', key: path, viewportOffset: 12 }, {
        getItems: () => [item],
        getKey: getItemKey,
    });
}
