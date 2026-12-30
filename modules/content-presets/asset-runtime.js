import { t } from '../i18n/index.js';
import { resolvePackageReference, stripReferenceSuffix } from './paths.js';

const WS_PATTERN = /[\t\n\f\r ]/;

export function decodeBase64Bytes(content) {
    const binary = atob(content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

export function decodePresetFileText(record, path, required = false) {
    const file = path ? record?.files?.[path] : null;
    if (!file) {
        if (required) throw new Error(t`展示资源不存在：${path}`);
        return '';
    }
    return file.encoding === 'base64' ? new TextDecoder().decode(decodeBase64Bytes(file.content)) : String(file.content ?? '');
}

function readCssEscape(source, index) {
    if (source[index] !== '\\' || index + 1 >= source.length) return { end: index + 1, value: '\uFFFD' };
    const next = source[index + 1];
    if (next === '\r') return { end: index + (source[index + 2] === '\n' ? 3 : 2), value: '' };
    if (next === '\n' || next === '\f') return { end: index + 2, value: '' };
    const hexMatch = source.slice(index + 1).match(/^[\da-f]{1,6}/i);
    if (!hexMatch) return { end: index + 2, value: next };
    const cp = Number.parseInt(hexMatch[0], 16);
    const value = cp === 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF) ? '\uFFFD' : String.fromCodePoint(cp);
    let end = index + 1 + hexMatch[0].length;
    if (source[end] === '\r' && source[end + 1] === '\n') end += 2;
    else if (WS_PATTERN.test(source[end] || '')) end += 1;
    return { end, value };
}

function decodeCssEscapes(value) {
    const source = String(value ?? '');
    let output = '';
    for (let i = 0; i < source.length;) {
        if (source[i] !== '\\') { output += source[i++]; continue; }
        const esc = readCssEscape(source, i);
        output += esc.value;
        i = esc.end;
    }
    return output;
}

const isValidCssEscape = (source, i) => source[i] === '\\' && Boolean(source[i + 1]) && !/[\n\r\f]/.test(source[i + 1]);
const isCssNameChar = ch => Boolean(ch) && (/[-_a-z\d]/i.test(ch) || ch.codePointAt(0) >= 0x80);

function skipWs(source, i) {
    while (WS_PATTERN.test(source[i] || '')) i += 1;
    return i;
}

function consumeCssName(source, i) {
    while (i < source.length) {
        if (isCssNameChar(source[i])) i += 1;
        else if (isValidCssEscape(source, i)) i = readCssEscape(source, i).end;
        else break;
    }
    return i;
}

function consumeCssString(source, start) {
    const quote = source[start];
    let i = start + 1;
    while (i < source.length) {
        const ch = source[i];
        if (ch === quote) return i + 1;
        if (ch === '\n' || ch === '\f' || ch === '\r') return i;
        i = ch === '\\' ? (i + 1 >= source.length ? source.length : readCssEscape(source, i).end) : i + 1;
    }
    return source.length;
}

function badCssUrl(source, i) {
    while (i < source.length) {
        if (source[i] === ')') return { type: 'bad', end: i + 1 };
        i = isValidCssEscape(source, i) ? readCssEscape(source, i).end : i + 1;
    }
    return { type: 'bad', end: source.length };
}

function consumeCssUrl(source, openParenIndex) {
    let i = skipWs(source, openParenIndex + 1);
    const quote = source[i];
    if (quote === '\'' || quote === '"') {
        const start = ++i;
        while (i < source.length && source[i] !== quote) {
            if (/[\n\r\f]/.test(source[i])) return badCssUrl(source, i);
            if (source[i] === '\\') {
                if (i + 1 >= source.length) return badCssUrl(source, i);
                i = readCssEscape(source, i).end;
            } else i += 1;
        }
        if (source[i] !== quote) return badCssUrl(source, i);
        const rawReference = source.slice(start, i);
        i = skipWs(source, i + 1);
        return source[i] === ')' ? { type: 'valid', end: i + 1, rawReference } : badCssUrl(source, i);
    }
    const start = i;
    while (i < source.length) {
        const ch = source[i];
        if (ch === ')') return { type: 'valid', end: i + 1, rawReference: source.slice(start, i).trimEnd() };
        if (WS_PATTERN.test(ch)) {
            const valueEnd = i;
            i = skipWs(source, i);
            return source[i] === ')' ? { type: 'valid', end: i + 1, rawReference: source.slice(start, valueEnd) } : badCssUrl(source, i);
        }
        if (/['"(\u0000-\u0008\u000B\u000E-\u001F\u007F]/.test(ch)) return badCssUrl(source, i);
        if (ch === '\\') {
            if (!isValidCssEscape(source, i)) return badCssUrl(source, i);
            i = readCssEscape(source, i).end;
        } else i += 1;
    }
    return badCssUrl(source, i);
}

function transformCssUrls(css, transform) {
    const source = String(css || '');
    let output = '';
    for (let i = 0; i < source.length;) {
        if (source[i] === '/' && source[i + 1] === '*') {
            const end = source.indexOf('*/', i + 2);
            const next = end < 0 ? source.length : end + 2;
            output += source.slice(i, next);
            i = next;
        } else if (source[i] === '\'' || source[i] === '"') {
            const end = consumeCssString(source, i);
            output += source.slice(i, end);
            i = end;
        } else if (isCssNameChar(source[i]) || isValidCssEscape(source, i)) {
            const nameEnd = consumeCssName(source, i);
            if (decodeCssEscapes(source.slice(i, nameEnd)).toLowerCase() === 'url' && source[nameEnd] === '(') {
                const parsed = consumeCssUrl(source, nameEnd);
                const slice = source.slice(i, parsed.end);
                output += parsed.type === 'valid' ? transform(slice, parsed.rawReference) : slice;
                i = parsed.end;
            } else {
                output += source.slice(i, nameEnd);
                i = nameEnd;
            }
        } else {
            output += source[i++];
        }
    }
    return output;
}

const quoteCssUrl = value => `url("${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r\n?|\n|\f/g, '\\A ')}")`;

export function createAssetRuntime(record, options = {}) {
    const urls = new Map();
    const createObjectURL = options.createObjectURL || URL.createObjectURL;
    const revokeObjectURL = options.revokeObjectURL || URL.revokeObjectURL;
    const BlobCtor = options.BlobCtor || Blob;

    const resolveAsset = (path) => {
        if (urls.has(path)) return urls.get(path);
        const file = record.files?.[path];
        if (!file) throw new Error(t`资源不存在：${path}`);
        const payload = file.encoding === 'base64' ? decodeBase64Bytes(file.content) : file.content;
        const url = createObjectURL(new BlobCtor([payload], { type: file.mimeType }));
        urls.set(path, url);
        return url;
    };
    const rewriteReference = (basePath, reference) => {
        const raw = String(reference ?? '').trim();
        const packagePath = resolvePackageReference(basePath, raw);
        if (!packagePath) return reference;
        return `${resolveAsset(packagePath)}${raw.slice(stripReferenceSuffix(raw).length)}`;
    };
    const rewriteSrcset = (value, basePath) => String(value || '').replace(/(?:data:[^\s]+|[^\s,]+)(?:\s+[^,]+)?/gi, (candidate) => {
        const trimmed = candidate.trim();
        const sep = trimmed.search(/\s/);
        try { return `${rewriteReference(basePath, sep < 0 ? trimmed : trimmed.slice(0, sep))}${sep < 0 ? '' : trimmed.slice(sep)}`; }
        catch { return trimmed; }
    });

    return Object.freeze({
        resolveAsset,
        rewriteHtml: (html, basePath) => String(html || '')
            .replace(/\b(src|href|poster)\s*=\s*(['"])(.*?)\2/gi, (m, attr, q, val) => {
                try { return `${attr}=${q}${rewriteReference(basePath, val)}${q}`; } catch { return m; }
            })
            .replace(/\bsrcset\s*=\s*(['"])(.*?)\1/gi, (_m, q, val) => `srcset=${q}${rewriteSrcset(val, basePath)}${q}`),
        rewriteCss: (css, basePath) => transformCssUrls(css, (match, rawRef) => {
            const ref = decodeCssEscapes(rawRef);
            try {
                const rewritten = rewriteReference(basePath, ref);
                return rewritten === ref ? match : quoteCssUrl(rewritten);
            } catch { return match; }
        }),
        dispose() {
            for (const url of urls.values()) revokeObjectURL(url);
            urls.clear();
        },
    });
}
