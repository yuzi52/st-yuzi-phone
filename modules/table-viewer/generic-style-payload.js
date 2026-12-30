import { escapeHtmlAttr } from '../utils/dom-escape.js';
import { DEFAULT_GENERIC_LAYOUT_OPTIONS as DEFAULT_LAYOUT_OPTIONS } from '../phone-beautify-templates/defaults/generic-field-bindings.js';
import { normalizeGenericStyleTokens } from '../phone-beautify-templates/normalize.js';
import { resolveTemplateWithDraftForViewer, buildScopedCustomCss } from './template-runtime.js';
import { normalizeGenericFieldBindingsForViewer } from './row-view-model.js';

const ALLOWED_LAYOUT_OPTIONS = Object.freeze({
    pageMode: ['framed', 'plain'],
    navMode: ['glass', 'solid', 'transparent'],
    listContainerMode: ['card', 'plain', 'table'],
    listItemMode: ['row', 'card', 'compact'],
    listMetaMode: ['inline', 'stacked', 'hidden'],
    detailContainerMode: ['card', 'plain', 'table'],
    detailFieldLayout: ['stack', 'inline', 'grid-2', 'grid-3'],
    detailGroupMode: ['section', 'flat'],
    actionBarMode: ['inline', 'sticky', 'hidden'],
    buttonShape: ['pill', 'rounded', 'square'],
    buttonSize: ['xs', 'sm', 'md', 'lg'],
    density: ['compact', 'normal', 'loose'],
    shadowLevel: ['none', 'soft', 'mid', 'strong'],
    radiusLevel: ['none', 'sm', 'md', 'lg', 'xl'],
});

const EXTRA_CSS_VARS = [
    ['--yuzi-generic-template-typo-nav-title-size', 'typography', 'navTitleFontSize'],
    ['--yuzi-generic-template-typo-list-title-size', 'typography', 'listTitleFontSize'],
    ['--yuzi-generic-template-typo-list-preview-size', 'typography', 'listPreviewFontSize'],
    ['--yuzi-generic-template-typo-detail-key-size', 'typography', 'detailKeyFontSize'],
    ['--yuzi-generic-template-typo-detail-value-size', 'typography', 'detailValueFontSize'],
    ['--yuzi-generic-template-typo-button-size', 'typography', 'buttonFontSize'],
    ['--yuzi-generic-template-typo-chip-size', 'typography', 'chipFontSize'],
    ['--yuzi-generic-template-motion-fast', 'motion', 'fastDuration'],
    ['--yuzi-generic-template-motion-normal', 'motion', 'normalDuration'],
];

const STRUCTURE_FLAG_ATTRS = [
    ['data-structure-show-search', 'toolbar', 'showSearch'],
    ['data-structure-show-result-count', 'toolbar', 'showResultCount'],
    ['data-structure-show-toolbar-hint', 'toolbar', 'showHint'],
    ['data-structure-show-list-index', 'listItem', 'showIndex'],
    ['data-structure-show-list-status', 'listItem', 'showStatus'],
    ['data-structure-show-list-time', 'listItem', 'showTime'],
    ['data-structure-show-list-arrow', 'listItem', 'showArrow'],
    ['data-structure-show-add', 'bottomBar', 'showAdd'],
    ['data-structure-show-lock', 'bottomBar', 'showLock'],
    ['data-structure-show-delete', 'bottomBar', 'showDelete'],
];

const asObject = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const toKebabCase = value => String(value || '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase();
const toVarName = key => String(key || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').replace(/^([^a-zA-Z_])/, '_$1');

function toCssVarName(key) {
    const varName = toVarName(key);
    const prefix = 'yuziGenericTemplate';
    return varName.startsWith(prefix) && varName.length > prefix.length
        ? `--yuzi-generic-template-${toKebabCase(varName.slice(prefix.length))}`
        : `--${varName}`;
}

function normalizeBool(value, fallback) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    const text = String(value ?? '').trim().toLowerCase();
    if (['1', 'true', 'yes', 'on', 'y'].includes(text)) return true;
    if (['0', 'false', 'no', 'off', 'n'].includes(text)) return false;
    return fallback;
}

function normalizeLayoutOptions(rawLayoutOptions) {
    const src = asObject(rawLayoutOptions);
    const out = {};
    for (const [key, allowed] of Object.entries(ALLOWED_LAYOUT_OPTIONS)) {
        const text = String(src[key] ?? '').trim();
        out[key] = text && allowed.includes(text) ? text : DEFAULT_LAYOUT_OPTIONS[key];
    }
    out.showListDivider = normalizeBool(src.showListDivider, DEFAULT_LAYOUT_OPTIONS.showListDivider);
    out.showDetailDivider = normalizeBool(src.showDetailDivider, DEFAULT_LAYOUT_OPTIONS.showDetailDivider);
    return out;
}

function normalizeCssVarValue(rawValue) {
    const text = rawValue === undefined || rawValue === null ? '' : String(rawValue).trim();
    return !text || /[<>]/.test(text) ? '' : text;
}

export function createGenericTemplateStylePayload(genericMatch, viewMode = 'list') {
    const template = resolveTemplateWithDraftForViewer(genericMatch?.template);
    if (!template || template?.render?.rendererKey !== 'generic_table') {
        return {
            className: '', styleAttr: '', scopedCss: '', templateId: '', dataAttrs: '',
            layoutOptions: { ...DEFAULT_LAYOUT_OPTIONS },
            fieldBindings: normalizeGenericFieldBindingsForViewer({}),
            structureOptions: {}, typographyOptions: {}, motionOptions: {},
        };
    }

    const styleTokens = normalizeGenericStyleTokens(template.render?.styleTokens);
    const fieldBindings = normalizeGenericFieldBindingsForViewer(template.render?.fieldBindings);
    const structureOptions = asObject(template.render?.structureOptions);
    const typographyOptions = asObject(template.render?.typographyOptions);
    const motionOptions = asObject(template.render?.motionOptions);
    const extraSources = { typography: typographyOptions, motion: motionOptions };

    const tokenVars = Object.entries(styleTokens)
        .map(([k, v]) => {
            const name = toVarName(k);
            const value = normalizeCssVarValue(v);
            return name && value ? [toCssVarName(name), value] : null;
        })
        .filter(Boolean);
    const extraVars = EXTRA_CSS_VARS
        .map(([cssVar, group, prop]) => [cssVar, normalizeCssVarValue(extraSources[group][prop])])
        .filter(([, value]) => !!value);
    const styleAttr = [...tokenVars, ...extraVars]
        .map(([name, value]) => `${name}: ${escapeHtmlAttr(value)};`)
        .join(' ');

    const templateId = String(template.id || '').trim() || 'generic';
    const safeId = templateId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const layoutOptions = normalizeLayoutOptions(template.render?.layoutOptions);
    const sections = {
        toolbar: asObject(structureOptions.toolbar),
        listItem: asObject(structureOptions.listItem),
        bottomBar: asObject(structureOptions.bottomBar),
    };

    const dataAttrEntries = [
        ['data-generic-view-mode', String(viewMode || 'list').trim() || 'list'],
        ...Object.keys(ALLOWED_LAYOUT_OPTIONS).map(k => [`data-layout-${toKebabCase(k)}`, layoutOptions[k]]),
        ['data-layout-show-list-divider', layoutOptions.showListDivider ? '1' : '0'],
        ['data-layout-show-detail-divider', layoutOptions.showDetailDivider ? '1' : '0'],
        ...STRUCTURE_FLAG_ATTRS.map(([attr, group, prop]) => [attr, sections[group][prop] === false ? '0' : '1']),
    ];

    const customCss = String(template.render?.customCss || '').trim();
    return {
        className: `phone-generic-template-scope phone-generic-template-${safeId}`,
        styleAttr,
        scopedCss: customCss ? buildScopedCustomCss(customCss, `.phone-generic-template-${safeId}`) : '',
        templateId,
        dataAttrs: dataAttrEntries.map(([n, v]) => `${n}="${escapeHtmlAttr(String(v || ''))}"`).join(' '),
        layoutOptions,
        fieldBindings,
        structureOptions,
        typographyOptions,
        motionOptions,
    };
}
