import { t } from '../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';
import { isMvuTupleLeaf, isVariableGroup } from './variable-path.js';

const KNOWN_VALUE_TYPES = new Set(['number', 'string', 'boolean', 'null', 'array', 'object']);
export const VIRTUAL_MISC_GROUP_PATH = '__misc__';

export function flattenToGroups(data, options = {}) {
    if (!data || typeof data !== 'object') return [];
    const normalizeOptions = { isMvu: options?.isMvu === true };
    const groups = [];
    let miscGroup = null;

    for (const [topKey, topValue] of Object.entries(data)) {
        if (isVariableGroup(topValue)) {
            const nodes = buildChildNodes(topValue, topKey, 0, normalizeOptions);
            groups.push({ groupPath: topKey, groupName: topKey, leafCount: countLeafNodes(nodes), nodes });
            continue;
        }
        if (!miscGroup) {
            miscGroup = { groupPath: VIRTUAL_MISC_GROUP_PATH, groupName: t("其他"), leafCount: 0, nodes: [], isVirtualGroup: true };
            groups.push(miscGroup);
        }
        miscGroup.nodes.push(createLeafNode({ path: topKey, key: topKey, value: topValue, parentPath: '', depth: 0 }, normalizeOptions));
        miscGroup.leafCount += 1;
    }
    return groups;
}

function buildChildNodes(obj, parentPath, depth, options) {
    return Object.entries(obj).map(([key, value]) => {
        const path = `${parentPath}.${key}`;
        if (isVariableGroup(value) && Object.keys(value).length > 0) {
            return createObjectNode({ path, key, depth, children: buildChildNodes(value, path, depth + 1, options) });
        }
        return createLeafNode({ path, key, value, parentPath, depth }, options);
    });
}

function createObjectNode(input) {
    const children = Array.isArray(input.children) ? input.children : [];
    return {
        kind: 'object',
        path: input.path,
        key: input.key,
        depth: Number.isFinite(Number(input.depth)) ? Number(input.depth) : 0,
        children,
        childCount: children.length,
        leafCount: countLeafNodes(children),
        isEmptyObject: children.length === 0,
    };
}

function createLeafNode(input, options) {
    const normalized = normalizeVariableItemValue(input.value, options);
    return {
        kind: 'leaf',
        path: input.path,
        key: input.key,
        value: normalized.value,
        valueType: input.valueType || normalized.valueType,
        sourceValue: normalized.sourceValue,
        parentPath: input.parentPath,
        depth: Number.isFinite(Number(input.depth)) ? Number(input.depth) : 0,
        deleteKind: normalized.valueType === 'object' ? 'object' : 'leaf',
        leafCount: normalized.valueType === 'object' ? 0 : 1,
        mvu: normalized.mvu,
    };
}

function countLeafNodes(nodes) {
    if (!Array.isArray(nodes) || nodes.length === 0) return 0;
    return nodes.reduce((total, node) => {
        if (!node || typeof node !== 'object') return total;
        return total + (node.kind === 'object' ? node.leafCount : 1);
    }, 0);
}

function normalizeVariableItemValue(value, options) {
    if (options?.isMvu && isMvuTupleLeaf(value)) {
        const tupleValue = value[0];
        const description = typeof value[1] === 'string' ? value[1] : '';
        return {
            value: tupleValue,
            valueType: getValueType(tupleValue),
            sourceValue: value,
            mvu: { isTupleLeaf: true, description, rawTuple: value },
        };
    }
    return {
        value,
        valueType: getValueType(value),
        sourceValue: value,
        mvu: { isTupleLeaf: false, description: '', rawTuple: null },
    };
}

function getValueType(value) {
    if (value === null || value === undefined) return 'null';
    if (Array.isArray(value)) return 'array';
    const type = typeof value;
    return KNOWN_VALUE_TYPES.has(type) ? type : 'unknown';
}

export function formatDisplayValue(value, valueType) {
    if (valueType === 'null') return 'null';
    if (valueType === 'boolean') return value ? 'true' : 'false';
    if (valueType === 'array' || valueType === 'object') {
        try { return JSON.stringify(value); } catch { return valueType === 'object' ? '[object]' : String(value); }
    }
    return String(value);
}

export function parseInputValue(inputStr, originalType) {
    const trimmed = String(inputStr).trim();
    if (trimmed === 'null') return null;
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    if (originalType === 'number' && trimmed !== '' && !isNaN(Number(trimmed))) return Number(trimmed);
    if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
        try { return JSON.parse(trimmed); } catch { /* fall through */ }
    }
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
    return trimmed;
}

export function getValueTypeClass(valueType) {
    return `vm-value-${KNOWN_VALUE_TYPES.has(valueType) ? valueType : 'unknown'}`;
}

function buildDeleteTargetAttrs(target) {
    const path = String(target?.path || '').trim();
    if (!path) return '';
    const kind = String(target?.deleteKind || target?.kind || 'leaf').trim() || 'leaf';
    const label = String(target?.key || path).trim() || path;
    const leafCount = Number.isFinite(Number(target?.leafCount)) ? Number(target.leafCount) : 0;
    return `data-delete-path="${escapeHtmlAttr(path)}" data-delete-kind="${escapeHtmlAttr(kind)}" data-delete-label="${escapeHtmlAttr(label)}" data-delete-leaf-count="${escapeHtmlAttr(String(leafCount))}"`;
}

function buildTreeNodeAttrs(node) {
    const depth = Number.isFinite(Number(node?.depth)) ? Math.max(0, Number(node.depth)) : 0;
    return `data-node-depth="${escapeHtmlAttr(String(depth))}" style="--yuzi-variable-manager-node-indent: ${escapeHtmlAttr(String(depth * 12))}px;"`;
}

function renderDeleteCheckboxHtml(deleteMode, isSelected, extraClass = '') {
    if (!deleteMode) return '';
    const wrapperClass = extraClass ? `vm-card-checkbox ${extraClass}` : 'vm-card-checkbox';
    return `<div class="${wrapperClass}"><div class="vm-checkbox ${isSelected ? 'vm-checkbox-checked' : ''}"></div></div>`;
}

function renderCardHtml(item, deleteMode, selectedPaths) {
    const isSelected = selectedPaths.has(item.path);
    const description = String(item?.mvu?.description || '').trim();
    const descriptionHtml = description
        ? `<span class="vm-card-description-label">${t`说明`}</span><span class="vm-card-description">${escapeHtml(description)}</span>`
        : '';
    return `
        <div class="vm-tree-node vm-tree-leaf" data-node-kind="leaf" ${buildTreeNodeAttrs(item)}>
            <div class="vm-card ${isSelected ? 'vm-card-selected' : ''} ${deleteMode ? 'vm-card-delete-mode' : ''}"
                 data-var-path="${escapeHtmlAttr(item.path)}"
                 data-var-type="${escapeHtmlAttr(item.valueType)}"
                 ${buildDeleteTargetAttrs(item)}>
                ${renderDeleteCheckboxHtml(deleteMode, isSelected)}
                <div class="vm-card-content">
                    <span class="vm-card-key">${escapeHtml(item.key)}</span>
                    <span class="vm-card-value ${getValueTypeClass(item.valueType)}">${escapeHtml(formatDisplayValue(item.value, item.valueType))}</span>
                    ${descriptionHtml}
                </div>
            </div>
        </div>
    `;
}

function renderObjectNodeHtml(node, deleteMode, selectedPaths) {
    const isSelected = selectedPaths.has(node.path);
    const metaText = node.leafCount > 0 ? t`${node.leafCount} 项字段` : t("空对象");
    return `
        <div class="vm-tree-node" data-node-kind="object" ${buildTreeNodeAttrs(node)}>
            <div class="vm-object-title ${deleteMode ? 'vm-object-title-delete-mode vm-delete-selectable' : ''} ${isSelected ? 'vm-delete-selected' : ''}" ${buildDeleteTargetAttrs({ ...node, deleteKind: 'object' })}>
                ${renderDeleteCheckboxHtml(deleteMode, isSelected, 'vm-object-checkbox')}
                <span class="vm-object-chevron" aria-hidden="true">▼</span>
                <span class="vm-object-name">${escapeHtml(node.key)}</span>
                <span class="vm-object-meta">${escapeHtml(metaText)}</span>
            </div>
            <div class="vm-object-children">${renderTreeNodesHtml(node.children, deleteMode, selectedPaths)}</div>
        </div>
    `;
}

function renderTreeNodesHtml(nodes, deleteMode, selectedPaths) {
    if (!Array.isArray(nodes) || nodes.length === 0) return `<div class="vm-object-empty">${t("空对象")}</div>`;
    return nodes.map((node) => {
        if (!node || typeof node !== 'object') return '';
        return node.kind === 'object'
            ? renderObjectNodeHtml(node, deleteMode, selectedPaths)
            : renderCardHtml(node, deleteMode, selectedPaths);
    }).join('');
}

export function renderGroupsHtml(groups, options = {}) {
    const { deleteMode = false, selectedPaths = new Set() } = options;
    if (!groups || groups.length === 0) return `<div class="vm-empty-state">${t("当前楼层没有变量数据")}</div>`;

    return groups.map((group) => {
        const groupSelected = selectedPaths.has(group.groupPath);
        const deleteAttrs = buildDeleteTargetAttrs({
            path: group.groupPath,
            key: group.groupName,
            deleteKind: 'group',
            leafCount: group.leafCount,
        });
        const virtualAttr = group.isVirtualGroup ? ' data-virtual-group="true"' : '';
        return `
            <div class="vm-group" data-group-path="${escapeHtmlAttr(group.groupPath)}"${virtualAttr}>
                <div class="vm-group-header ${deleteMode ? 'vm-group-header-delete-mode' : ''} ${groupSelected ? 'vm-delete-selected' : ''}" ${deleteAttrs}${virtualAttr}>
                    ${renderDeleteCheckboxHtml(deleteMode, groupSelected, 'vm-group-checkbox')}
                    <span class="vm-group-chevron" aria-hidden="true">▼</span>
                    <span class="vm-group-name">${escapeHtml(group.groupName)}</span>
                    <span class="vm-group-count">${group.leafCount}</span>
                </div>
                <div class="vm-group-body">${renderTreeNodesHtml(group.nodes, deleteMode, selectedPaths)}</div>
            </div>
        `;
    }).join('');
}
