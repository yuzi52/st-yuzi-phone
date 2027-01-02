import { t } from '../i18n/index.js';
import { escapeHtml } from '../utils/dom-escape.js';
import { Logger } from '../error-handler.js';
import { setFloorVariable, deleteFloorVariable } from './variable-api.js';
import { parseInputValue, VIRTUAL_MISC_GROUP_PATH } from './flat-view.js';
import { buildEditCardHtml, buildConfirmDialogHtml } from './templates.js';
import { showAddVariableDialog } from './add-variable-dialog.js';

const logger = Logger.withScope ? Logger.withScope({ scope: 'variable-manager/interactions' }) : Logger;
const LONG_PRESS_MS = 500;
const SELECTABLE_DELETE_SELECTOR = '.vm-card[data-delete-path], .vm-group-header[data-delete-path], .vm-object-title[data-delete-path]';
const COLLAPSIBLE_TRIGGER_SELECTOR = '.vm-group-header, .vm-object-title';
const DELETE_TARGET_DECORATORS = [
    ['.vm-card', 'vm-card-delete-mode'],
    ['.vm-group-header', 'vm-group-header-delete-mode'],
    ['.vm-object-title', 'vm-object-title-delete-mode'],
];

const getMountRoot = (page) => page.querySelector('.vm-page') || page;
const parseHtmlElement = (html) => {
    const box = document.createElement('div');
    box.innerHTML = html;
    return box.firstElementChild instanceof HTMLElement ? box.firstElementChild : null;
};

function isVariableManagerPageAlive(page, deps, expectedMessageId, runtime) {
    if (!(page instanceof HTMLElement) || !page.isConnected || runtime.isDisposed()) return false;
    const lifecycle = deps.lifecycle;
    if (typeof lifecycle?.isActive === 'function') return lifecycle.isActive(expectedMessageId);
    if (expectedMessageId !== null && typeof deps.getMessageId === 'function') return deps.getMessageId() === expectedMessageId;
    return true;
}

function showToastIfAlive(page, deps, expectedMessageId, message, isError, runtime) {
    if (!isVariableManagerPageAlive(page, deps, expectedMessageId, runtime)) return false;
    showToast(page, message, isError, runtime);
    return true;
}

function refreshViewIfAlive(page, deps, expectedMessageId, runtime) {
    if (!isVariableManagerPageAlive(page, deps, expectedMessageId, runtime)) return false;
    deps.refreshView?.();
    return true;
}

function closeDialogIfAlive(overlay, page, deps, expectedMessageId, runtime) {
    if (!isVariableManagerPageAlive(page, deps, expectedMessageId, runtime)) return false;
    closeDialog(overlay, runtime);
    return true;
}

export function bindVariableManagerInteractions(page, deps) {
    if (!(page instanceof HTMLElement)) return;
    const runtime = deps.runtime;
    const state = { longPressTimer: null, pressTarget: null, startX: 0, startY: 0 };
    const clearPress = () => {
        if (state.longPressTimer !== null) runtime.clearTimeout(state.longPressTimer);
        state.longPressTimer = null;
        state.pressTarget = null;
    };

    runtime.addEventListener(page, 'click', (event) => { handlePageClick(event, page, deps, runtime); });
    runtime.addEventListener(page, 'keydown', (event) => { handlePageKeydown(event, page, deps, runtime); });
    runtime.addEventListener(page, 'input', (event) => {
        if (event.target instanceof HTMLTextAreaElement && event.target.classList.contains('vm-edit-input')) {
            autoResizeTextarea(event.target);
        }
    });
    bindLongPressDelete(page, deps, runtime, state, clearPress);
    runtime.registerCleanup(clearPress);
}

function handlePageClick(event, page, deps, runtime) {
    if (!isVariableManagerPageAlive(page, deps, null, runtime)) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const dialogOverlay = target.closest('.vm-dialog-overlay');
    if (dialogOverlay instanceof HTMLElement) {
        if (dialogOverlay.dataset.vmDialogType === 'confirm') handleDialogClick(event, dialogOverlay, page, deps, runtime);
        return;
    }

    const actionEl = target.closest('[data-vm-action]');
    if (actionEl instanceof HTMLElement && page.contains(actionEl)) {
        const action = String(actionEl.dataset.vmAction || '').trim();
        if (handlePageAction(action, actionEl, page, deps, runtime)) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
    }

    const content = page.querySelector('.vm-content');
    if (!(content instanceof HTMLElement) || !content.contains(target)) return;

    if (page.classList.contains('vm-delete-mode')) {
        handleDeleteModeClick(target, page);
        return;
    }
    if (target.closest('.vm-edit-actions') || target.closest('.vm-card-checkbox')) return;

    const collapseTrigger = target.closest(COLLAPSIBLE_TRIGGER_SELECTOR);
    if (collapseTrigger instanceof HTMLElement) {
        toggleVariableSectionCollapse(collapseTrigger);
        return;
    }

    const card = target.closest('.vm-card');
    if (card instanceof HTMLElement && !card.classList.contains('vm-card-editing')) {
        enterEditMode(card, page, deps);
    }
}

const PAGE_ACTIONS = {
    'nav-back': (_el, _page, deps) => deps.navigateBack?.(),
    refresh: (_el, _page, deps) => deps.refreshView?.(),
    'add-variable': (_el, page, deps, runtime) => {
        const target = deps.getAddTarget?.();
        if (!target?.isCurrent()) {
            showToast(page, t("聊天或楼层已变化，请刷新变量列表。"), true, runtime);
            return;
        }
        showAddVariableDialog(page, {
            target,
            runtime,
            onAdded(added) {
                if (!target.isCurrent()) return;
                deps.refreshView?.(added);
                showToastIfAlive(page, deps, target.messageId, t("变量已添加"), false, runtime);
            },
        });
    },
    'exit-delete-mode': (_el, page) => exitDeleteMode(page),
    'confirm-delete': (_el, page, deps, runtime) => {
        const targets = collectSelectedDeleteTargets(page);
        if (targets.length > 0) showDeleteConfirmDialog(page, targets, deps, runtime);
    },
    'cancel-edit': (actionEl) => restoreOriginalCard(actionEl.closest('.vm-card-editing')),
    'save-edit': (actionEl, page, deps, runtime) => {
        const editCard = actionEl.closest('.vm-card-editing');
        if (editCard instanceof HTMLElement) void handleSaveEdit(editCard, page, deps, runtime);
    },
};

function handlePageAction(action, actionEl, page, deps, runtime) {
    if (!isVariableManagerPageAlive(page, deps, null, runtime)) return false;
    const handler = PAGE_ACTIONS[action];
    if (!handler) return false;
    handler(actionEl, page, deps, runtime);
    return true;
}

function handlePageKeydown(event, page, deps, runtime) {
    if (!isVariableManagerPageAlive(page, deps, null, runtime)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target?.classList.contains('vm-edit-input')) return;
    const editCard = target.closest('.vm-card-editing');
    if (!(editCard instanceof HTMLElement)) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        void handleSaveEdit(editCard, page, deps, runtime);
    } else if (event.key === 'Escape') {
        event.preventDefault();
        restoreOriginalCard(editCard);
    }
}

function handleDialogClick(event, overlay, page, deps, runtime) {
    if (!isVariableManagerPageAlive(page, deps, null, runtime)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target) return;
    if (event.target === overlay) return closeDialog(overlay, runtime);

    const actionEl = target.closest('[data-vm-dialog-action]');
    if (!(actionEl instanceof HTMLElement) || !overlay.contains(actionEl)) return;
    const action = String(actionEl.dataset.vmDialogAction || '').trim();
    if (action === 'cancel') return closeDialog(overlay, runtime);
    if (action !== 'confirm') return;

    const messageId = typeof deps.getMessageId === 'function' ? deps.getMessageId() : null;
    if (!closeDialogIfAlive(overlay, page, deps, messageId, runtime)) return;
    const onConfirm = overlay.__yuziVmConfirm;
    if (typeof onConfirm === 'function' && isVariableManagerPageAlive(page, deps, messageId, runtime)) onConfirm();
}

function toggleVariableSectionCollapse(trigger) {
    if (!(trigger instanceof HTMLElement)) return false;
    let containerSelector = '';
    let collapsedClass = '';
    if (trigger.classList.contains('vm-group-header')) {
        containerSelector = '.vm-group';
        collapsedClass = 'vm-group-collapsed';
    } else if (trigger.classList.contains('vm-object-title')) {
        containerSelector = '.vm-tree-node[data-node-kind="object"]';
        collapsedClass = 'vm-object-collapsed';
    } else {
        return false;
    }
    const section = trigger.closest(containerSelector);
    if (!(section instanceof HTMLElement)) return false;
    section.classList.toggle(collapsedClass);
    return true;
}

function enterEditMode(card, page, deps) {
    const existingEditingCard = page.querySelector('.vm-card-editing');
    if (existingEditingCard && existingEditingCard !== card) {
        deps.refreshView?.();
        return;
    }
    const path = card.dataset.varPath || '';
    const valueType = card.dataset.varType || 'string';
    const keyEl = card.querySelector('.vm-card-key');
    const valueEl = card.querySelector('.vm-card-value');
    if (!keyEl || !valueEl || !path) return;

    const originalCard = card.cloneNode(true);
    const editCard = parseHtmlElement(buildEditCardHtml(path, keyEl.textContent || '', valueEl.textContent || '', valueType));
    if (!editCard) return;

    editCard.__yuziOriginalCard = originalCard;
    card.replaceWith(editCard);
    const input = editCard.querySelector('.vm-edit-input');
    if (input instanceof HTMLTextAreaElement) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        autoResizeTextarea(input);
    }
}

function restoreOriginalCard(editCard) {
    if (editCard instanceof HTMLElement && editCard.__yuziOriginalCard instanceof HTMLElement) {
        editCard.replaceWith(editCard.__yuziOriginalCard);
    }
}

function autoResizeTextarea(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(72, textarea.scrollHeight)}px`;
}

async function handleSaveEdit(editCard, page, deps, runtime) {
    const path = editCard.dataset.varPath || '';
    const input = editCard.querySelector('.vm-edit-input');
    if (!(input instanceof HTMLTextAreaElement) || !path) return;
    const newValue = parseInputValue(input.value, editCard.dataset.varType || 'string');
    const messageId = typeof deps.getMessageId === 'function' ? deps.getMessageId() : -1;
    if (messageId < 0) return showToast(page, t("无法获取楼层号"), true, runtime);

    const bodyHtml = `<div class="vm-confirm-detail"><div class="vm-confirm-row vm-confirm-row-block"><span class="vm-confirm-label">${t`路径`}</span><span class="vm-confirm-value vm-confirm-edit-path">${escapeHtml(path)}</span></div></div>`;
    showDialog(page, t("确认修改变量？"), bodyHtml, t("确认"), '', () => {
        void doSaveEdit(messageId, path, newValue, page, deps, runtime);
    }, runtime);
}

async function doSaveEdit(messageId, path, newValue, page, deps, runtime) {
    if (!isVariableManagerPageAlive(page, deps, messageId, runtime)) return;
    try {
        const success = await setFloorVariable(messageId, path, newValue);
        if (!isVariableManagerPageAlive(page, deps, messageId, runtime)) return;
        if (success) {
            showToastIfAlive(page, deps, messageId, t("变量已更新"), false, runtime);
            refreshViewIfAlive(page, deps, messageId, runtime);
        } else {
            showToastIfAlive(page, deps, messageId, t("更新失败"), true, runtime);
        }
    } catch (error) {
        logger.error?.({ action: 'doSaveEdit', message: '保存变量失败', error });
        showToastIfAlive(page, deps, messageId, t`保存失败: ${error?.message || t("未知错误")}`, true, runtime);
    }
}

function bindLongPressDelete(page, deps, runtime, state, clearPress) {
    runtime.addEventListener(page, 'pointerdown', (event) => {
        const content = page.querySelector('.vm-content');
        if (!(content instanceof HTMLElement) || page.classList.contains('vm-delete-mode')) return;
        const target = event.target instanceof Element ? event.target.closest(SELECTABLE_DELETE_SELECTOR) : null;
        if (!(target instanceof HTMLElement) || !content.contains(target) || target.classList.contains('vm-card-editing')) return;
        state.pressTarget = target;
        state.startX = event.clientX;
        state.startY = event.clientY;
        state.longPressTimer = runtime.setTimeout(() => {
            if (!isVariableManagerPageAlive(page, deps, null, runtime)) return;
            enterDeleteMode(page, target);
            state.pressTarget = null;
            state.longPressTimer = null;
        }, LONG_PRESS_MS);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) runtime.addEventListener(page, type, clearPress);
    runtime.addEventListener(page, 'pointermove', (event) => {
        if (!state.pressTarget || state.longPressTimer === null) return;
        if (Math.abs(event.clientX - state.startX) > 8 || Math.abs(event.clientY - state.startY) > 8) clearPress();
    });
}

function enterDeleteMode(page, initialTarget) {
    page.classList.add('vm-delete-mode');
    page.querySelector('.vm-delete-bar')?.classList.remove('vm-delete-bar-hidden');
    for (const [selector, modeClass] of DELETE_TARGET_DECORATORS) {
        page.querySelectorAll(selector).forEach((el) => {
            el.classList.add('vm-delete-selectable', modeClass);
            if (!el.querySelector(':scope > .vm-card-checkbox')) {
                const checkbox = document.createElement('div');
                checkbox.className = 'vm-card-checkbox';
                checkbox.innerHTML = '<div class="vm-checkbox"></div>';
                el.insertBefore(checkbox, el.firstChild);
            }
        });
    }
    if (initialTarget instanceof HTMLElement) setDeleteSelected(initialTarget, true);
    updateDeleteCount(page);
    try { navigator.vibrate?.(50); } catch { /* ignore */ }
}

function exitDeleteMode(page) {
    page.classList.remove('vm-delete-mode');
    page.querySelector('.vm-delete-bar')?.classList.add('vm-delete-bar-hidden');
    page.querySelectorAll('.vm-delete-selectable').forEach((el) => {
        el.classList.remove('vm-delete-selectable', 'vm-delete-selected', 'vm-card-delete-mode', 'vm-card-selected', 'vm-group-header-delete-mode', 'vm-object-title-delete-mode');
        el.querySelector(':scope > .vm-card-checkbox')?.remove();
    });
    updateDeleteCount(page);
}

function handleDeleteModeClick(target, page) {
    const selectable = target.closest(SELECTABLE_DELETE_SELECTOR);
    if (!(selectable instanceof HTMLElement) || !page.contains(selectable)) return;
    setDeleteSelected(selectable, !selectable.classList.contains('vm-delete-selected'));
    updateDeleteCount(page);
}

function setDeleteSelected(element, selected) {
    element.classList.toggle('vm-delete-selected', selected);
    if (element.classList.contains('vm-card')) element.classList.toggle('vm-card-selected', selected);
    element.querySelector(':scope > .vm-card-checkbox .vm-checkbox')?.classList.toggle('vm-checkbox-checked', selected);
}

function getDeleteTarget(element) {
    if (!(element instanceof HTMLElement)) return null;
    const fallbackKind = element.classList.contains('vm-group-header')
        ? 'group'
        : (element.classList.contains('vm-object-title') ? 'object' : 'leaf');
    return normalizeDeleteTarget({
        path: element.dataset.deletePath,
        kind: String(element.dataset.deleteKind || '').trim() || fallbackKind,
        label: element.dataset.deleteLabel,
        leafCount: element.dataset.deleteLeafCount,
    });
}

function normalizeDeleteTarget(target) {
    if (!target || typeof target !== 'object') return null;
    const path = String(target.path || '').trim();
    if (!path) return null;
    const kind = String(target.kind || 'leaf').trim() || 'leaf';
    const label = String(target.label || path).trim() || path;
    const leafCount = Number.isFinite(Number(target.leafCount)) ? Number(target.leafCount) : 0;
    return { path, kind, label, leafCount };
}

function collectSelectedDeleteTargets(page) {
    return normalizeDeleteTargets(Array.from(page.querySelectorAll('.vm-delete-selected')).map(getDeleteTarget).filter(Boolean));
}

function normalizeDeleteTargets(targets) {
    const uniqueTargets = Array.from(new Map(
        targets.map(normalizeDeleteTarget).filter(Boolean).map((target) => [target.path, target]),
    ).values());
    uniqueTargets.sort((a, b) => a.path.split('.').length - b.path.split('.').length || a.path.length - b.path.length);
    const selectedPaths = new Set(uniqueTargets.map((target) => target.path));
    return uniqueTargets.filter((target) => {
        for (let dotIndex = target.path.indexOf('.'); dotIndex >= 0; dotIndex = target.path.indexOf('.', dotIndex + 1)) {
            if (selectedPaths.has(target.path.slice(0, dotIndex))) return false;
        }
        return true;
    });
}

function updateDeleteCount(page) {
    const count = collectSelectedDeleteTargets(page).length;
    const countEl = page.querySelector('.vm-delete-count');
    if (countEl) countEl.textContent = String(count);
    const confirmBtn = page.querySelector('.vm-delete-confirm-btn');
    if (confirmBtn instanceof HTMLButtonElement) confirmBtn.disabled = count === 0;
}

function showDeleteConfirmDialog(page, normalizedTargets, deps, runtime) {
    const listHtml = normalizedTargets.map((target) => `
        <div class="vm-confirm-delete-item">
            <span class="vm-confirm-delete-kind">${escapeHtml(getDeleteTargetKindLabel(target.kind))}</span>
            <span class="vm-confirm-delete-value">${escapeHtml(target.label)}</span>
            <span class="vm-confirm-delete-path">${escapeHtml(target.path)}</span>
            <span class="vm-confirm-delete-meta">${escapeHtml(target.kind === 'leaf' ? t("仅删除该字段") : (target.leafCount > 0 ? t`将删除 ${target.leafCount} 个子字段` : t("空对象")))}</span>
        </div>
    `).join('');
    const bodyHtml = `<div class="vm-confirm-detail"><div class="vm-confirm-delete-list">${listHtml}</div><div class="vm-confirm-warning">${t`⚠️ 此操作不可撤销`}</div></div>`;
    showDialog(page, buildDeleteConfirmTitle(normalizedTargets), bodyHtml, t("删除"), 'vm-dialog-confirm-danger', () => {
        void doDeleteVariables(page, normalizedTargets, deps, runtime);
    }, runtime);
}

function buildDeleteConfirmTitle(normalizedTargets) {
    if (normalizedTargets.length === 1) {
        const target = normalizedTargets[0];
        return t`确认删除${getDeleteTargetKindLabel(target.kind)}「${target.label}」？`;
    }
    return t`确认删除以下 ${normalizedTargets.length} 个变量目标？`;
}

function getDeleteTargetKindLabel(kind) {
    return kind === 'group' ? t("分组") : (kind === 'object' ? t("对象") : t("字段"));
}

function resolveMiscGroupTargets(page, target) {
    if (!(page instanceof HTMLElement)) return [];
    const groups = Array.from(page.querySelectorAll('.vm-group')).filter((groupEl) => (
        groupEl instanceof HTMLElement
        && (groupEl.dataset.virtualGroup === 'true' || groupEl.dataset.groupPath === VIRTUAL_MISC_GROUP_PATH)
    ));
    const virtualGroup = groups.find(groupEl => groupEl.dataset.virtualGroup === 'true') || null;
    const realGroup = groups.find(groupEl => groupEl.dataset.virtualGroup !== 'true' && groupEl.dataset.groupPath === VIRTUAL_MISC_GROUP_PATH) || null;
    const readChildCards = (groupEl) => {
        const scope = groupEl.querySelector('.vm-group-body') || groupEl;
        return Array.from(scope.querySelectorAll('.vm-card[data-delete-path]'))
            .map(getDeleteTarget)
            .filter((child) => child && child.path !== VIRTUAL_MISC_GROUP_PATH);
    };
    if (virtualGroup) {
        const virtualSelected = virtualGroup.querySelector('.vm-group-header')?.classList.contains('vm-delete-selected') === true;
        const realSelected = realGroup?.querySelector('.vm-group-header')?.classList.contains('vm-delete-selected') === true;
        const resolved = [];
        if (realSelected) resolved.push(target);
        if (virtualSelected || !realSelected) resolved.push(...readChildCards(virtualGroup));
        return resolved;
    }
    if (realGroup) {
        const children = readChildCards(realGroup);
        const hasNestedMiscChild = children.some(child => child.path.startsWith(`${VIRTUAL_MISC_GROUP_PATH}.`));
        return hasNestedMiscChild ? [target] : children;
    }
    return [];
}

function expandVirtualDeleteTargets(page, rawTargets) {
    const expanded = [];
    for (const rawTarget of Array.isArray(rawTargets) ? rawTargets : []) {
        const target = normalizeDeleteTarget(rawTarget);
        if (!target) continue;
        if (target.path === VIRTUAL_MISC_GROUP_PATH && target.kind === 'group') {
            expanded.push(...resolveMiscGroupTargets(page, target));
        } else {
            expanded.push(target);
        }
    }
    return expanded;
}

async function doDeleteVariables(page, targets, deps, runtime) {
    const messageId = typeof deps.getMessageId === 'function' ? deps.getMessageId() : -1;
    if (messageId < 0) return showToastIfAlive(page, deps, null, t("无法获取楼层号"), true, runtime);
    if (!isVariableManagerPageAlive(page, deps, messageId, runtime)) return;

    targets = expandVirtualDeleteTargets(page, targets);
    let successCount = 0;
    let failCount = 0;
    for (const target of normalizeDeleteTargets(targets)) {
        try {
            const ok = await deleteFloorVariable(messageId, target.path);
            if (ok) successCount++;
            else failCount++;
        } catch (error) {
            failCount++;
            logger.error?.({ action: 'doDeleteVariables', message: `删除变量失败: ${target.path}`, error });
        }
    }

    if (!isVariableManagerPageAlive(page, deps, messageId, runtime)) return;
    exitDeleteMode(page);
    if (successCount > 0) {
        const toastMessage = failCount > 0
            ? `${t`已删除 ${successCount} 项`}（${t("删除失败")} ${failCount}）`
            : t`已删除 ${successCount} 项`;
        showToastIfAlive(page, deps, messageId, toastMessage, failCount > 0, runtime);
        refreshViewIfAlive(page, deps, messageId, runtime);
    } else {
        showToastIfAlive(page, deps, messageId, t("删除失败"), true, runtime);
    }
}

function showDialog(page, title, bodyHtml, confirmText, confirmClass, onConfirm, runtime) {
    const overlay = parseHtmlElement(buildConfirmDialogHtml(title, bodyHtml, confirmText, confirmClass));
    if (!overlay) return;
    overlay.dataset.vmDialogType = 'confirm';
    overlay.__yuziVmConfirm = onConfirm;
    getMountRoot(page).appendChild(overlay);
    runtime.registerCleanup(() => overlay.remove());
    runtime.requestAnimationFrame(() => overlay.classList.add('vm-dialog-show'));
}

function closeDialog(overlay, runtime) {
    overlay.classList.remove('vm-dialog-show');
    runtime.setTimeout(() => overlay.remove(), 180);
}

function showToast(page, message, isError, runtime) {
    const mountRoot = getMountRoot(page);
    mountRoot.querySelector('.vm-toast')?.remove();
    const toast = document.createElement('div');
    toast.className = `vm-toast ${isError ? 'vm-toast-error' : 'vm-toast-success'}`;
    toast.textContent = message;
    mountRoot.appendChild(toast);
    runtime.registerCleanup(() => toast.remove());
    runtime.requestAnimationFrame(() => toast.classList.add('vm-toast-show'));
    runtime.setTimeout(() => {
        toast.classList.remove('vm-toast-show');
        runtime.setTimeout(() => toast.remove(), 180);
    }, 1800);
}
