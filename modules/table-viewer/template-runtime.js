import { stripAnnotationStructure, unwrapAnnotatedValue } from '../phone-beautify-templates/core.js';
import { sanitizeCSS } from '../utils/sanitize.js';
import { EventManager } from '../utils/event-manager.js';

export const isPlainObjectForViewer = value => !!value && typeof value === 'object' && !Array.isArray(value);

export function resolveTemplateWithDraftForViewer(template) {
    const next = stripAnnotationStructure(template);
    if (!next || typeof next !== 'object') return next;
    const advanced = stripAnnotationStructure(next.render?.advanced);
    const hasLegacyCss = typeof next.render?.customCss === 'string' && next.render.customCss.trim();
    const enabled = typeof advanced?.customCssEnabled === 'boolean' ? advanced.customCssEnabled : !!hasLegacyCss;
    const candidateCss = String(unwrapAnnotatedValue(advanced?.customCss ?? next.render?.customCss) || '').trim();
    next.render = isPlainObjectForViewer(next.render) ? next.render : {};
    next.render.advanced = { customCssEnabled: enabled, customCss: candidateCss };
    next.render.customCss = enabled ? candidateCss : '';
    return next;
}

const toKebabCase = value => String(value || '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase();

function migrateLegacyGenericTemplateVariables(css) {
    return String(css || '')
        .replace(/--_gt-([a-z0-9-]+)/gi, '--yuzi-generic-template-resolved-$1')
        .replace(/--gt-(typo|motion)-([a-z0-9-]+)/gi, '--yuzi-generic-template-$1-$2')
        .replace(/--gt([A-Z][A-Za-z0-9]*)/g, (_m, suffix) => `--yuzi-generic-template-${toKebabCase(suffix)}`);
}

function findMatchingBrace(text, openIdx) {
    if (openIdx < 0 || openIdx >= text.length || text[openIdx] !== '{') return -1;
    let depth = 0;
    let quote = '';
    let inComment = false;
    for (let i = openIdx; i < text.length; i += 1) {
        const ch = text[i];
        const next = text[i + 1];
        if (inComment) {
            if (ch === '*' && next === '/') { inComment = false; i += 1; }
            continue;
        }
        if (quote) {
            if (ch === '\\') i += 1;
            else if (ch === quote) quote = '';
            continue;
        }
        if (ch === '/' && next === '*') { inComment = true; i += 1; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '{') depth += 1;
        else if (ch === '}' && --depth === 0) return i;
    }
    return -1;
}

function splitSelectorList(selectorText) {
    const selectors = [];
    let current = '';
    let paren = 0;
    let bracket = 0;
    let quote = '';
    for (let i = 0; i < selectorText.length; i += 1) {
        const ch = selectorText[i];
        if (quote) {
            current += ch;
            if (ch === '\\' && selectorText[i + 1]) current += selectorText[++i];
            else if (ch === quote) quote = '';
            continue;
        }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '(') paren += 1;
        else if (ch === ')') paren = Math.max(0, paren - 1);
        else if (ch === '[') bracket += 1;
        else if (ch === ']') bracket = Math.max(0, bracket - 1);
        else if (ch === ',' && paren === 0 && bracket === 0) {
            if (current.trim()) selectors.push(current.trim());
            current = '';
            continue;
        }
        current += ch;
    }
    if (current.trim()) selectors.push(current.trim());
    return selectors;
}

export function buildScopedCustomCss(customCssText, scopeSelector) {
    const css = sanitizeCSS(migrateLegacyGenericTemplateVariables(String(customCssText || '').trim()));
    const scope = String(scopeSelector || '').trim();
    if (!css || !scope) return '';

    const scopeSelectorList = selectorText => splitSelectorList(selectorText)
        .map(sel => (sel.startsWith(scope) ? sel : (sel.startsWith(':root') ? sel.replace(/^:root\b/, scope) : `${scope} ${sel}`)))
        .join(', ');

    const transformRules = (source) => {
        let result = '';
        let cursor = 0;
        while (cursor < source.length) {
            while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
            if (cursor >= source.length) break;
            const braceIdx = source.indexOf('{', cursor);
            if (braceIdx < 0) {
                result += source.slice(cursor).trim();
                break;
            }
            const prelude = source.slice(cursor, braceIdx).trim();
            const closeIdx = findMatchingBrace(source, braceIdx);
            if (closeIdx < 0) break;
            const body = source.slice(braceIdx + 1, closeIdx);
            cursor = closeIdx + 1;
            if (!prelude) continue;
            if (prelude.startsWith('@')) {
                const content = /^@(media|container|supports|document|layer)\b/i.test(prelude) ? transformRules(body) : body;
                result += `${prelude} { ${content} }\n`;
            } else {
                const scoped = scopeSelectorList(prelude);
                if (scoped) result += `${scoped} { ${body} }\n`;
            }
        }
        return result.trim();
    };

    return transformRules(css);
}

export function bindTemplateDraftPreviewForViewer(container, sheetKey, renderTableViewer, viewerRuntime = null) {
    if (!(container instanceof HTMLElement)) return;
    const host = /** @type {any} */ (container);
    if (typeof host.__yuziDraftPreviewCleanup === 'function') {
        try { host.__yuziDraftPreviewCleanup(); } catch {}
    }

    const runtime = viewerRuntime && typeof viewerRuntime === 'object' ? viewerRuntime : null;
    const manager = runtime?.addEventListener ? null : new EventManager(`table-viewer-draft-preview:${sheetKey || 'unknown'}`);
    let disposed = false;

    const cleanupDraftPreview = () => {
        if (disposed) return;
        disposed = true;
        manager?.dispose?.();
        if (host.__yuziDraftPreviewCleanup === cleanupDraftPreview) delete host.__yuziDraftPreviewCleanup;
    };

    const rerender = () => {
        if (container.isConnected) renderTableViewer(container, sheetKey);
    };
    const bindListener = runtime?.addEventListener ? (...a) => runtime.addEventListener(...a) : (...a) => manager.add(...a);
    const observeDisconnection = runtime?.observeDisconnection ? (...a) => runtime.observeDisconnection(...a) : (...a) => manager.observeDisconnection(...a);

    bindListener(window, 'yuzi-phone-style-draft-updated', rerender);
    bindListener(window, 'yuzi-phone-style-draft-cleared', rerender);
    observeDisconnection(container, cleanupDraftPreview, { observerRoot: document.body, childList: true, subtree: true });
    host.__yuziDraftPreviewCleanup = cleanupDraftPreview;
}
