import { t } from '../../../i18n/index.js';
import {
    APPEARANCE_FONT_LIBRARY_DEFAULTS,
    APPEARANCE_FONT_LIBRARY_LIMITS,
    computeAppearanceFontHash,
    getPhoneSettings,
    normalizeAppearanceFontFamilyName,
    normalizeAppearanceFontLibrarySettings,
    savePhoneSetting,
} from '../../../settings.js';
import { estimateBase64Bytes, fileToDataUrl } from '../media-upload.js';
import { cloneJson, resolvePhoneContainer } from '../../ui/page-helpers.js';

const FONT_STYLE_ELEMENT_ID = 'yuzi-phone-font-library-style';
const FONT_CONTAINER_ID = 'yuzi-phone-standalone';
const DEFAULT_FONT_ID = APPEARANCE_FONT_LIBRARY_DEFAULTS.activeFontId;

const BUILTIN_FONTS = Object.freeze([
    Object.freeze({
        id: 'builtin.system-ui',
        get name() { return t("系统清晰"); },
        family: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", "HarmonyOS Sans", "Noto Sans CJK SC", sans-serif',
        get previewText() { return t('玉子手机 · 清晰耐看的系统界面字体'); },
    }),
    Object.freeze({
        id: 'builtin.modern-sans',
        get name() { return t("现代黑体"); },
        family: '"Helvetica Neue", "HarmonyOS Sans", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
        get previewText() { return t('玉子手机 · 干净利落的现代黑体观感'); },
    }),
    Object.freeze({
        id: 'builtin.chill-round',
        get name() { return t("寒蝉圆体"); },
        family: '"YuziPhoneChillRoundF", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
        get previewText() { return t('玉子手机 · 柔和圆润的内置中文圆体'); },
        fontFaces: Object.freeze([
            Object.freeze({ family: 'YuziPhoneChillRoundF', file: 'assets/fonts/chill-round-f/ChillRoundFRegular.otf', format: 'opentype', weight: '400', style: 'normal' }),
            Object.freeze({ family: 'YuziPhoneChillRoundF', file: 'assets/fonts/chill-round-f/ChillRoundFBold.otf', format: 'opentype', weight: '700', style: 'normal' }),
        ]),
    }),
    Object.freeze({
        id: 'builtin.basic-sans',
        get name() { return t("基础无衬线"); },
        family: 'sans-serif',
        get previewText() { return t('玉子手机 · 使用浏览器基础无衬线字体'); },
    }),
]);

const FONT_FORMATS = Object.freeze({
    woff2: Object.freeze({ mime: 'font/woff2', cssFormat: 'woff2' }),
    woff: Object.freeze({ mime: 'font/woff', cssFormat: 'woff' }),
    ttf: Object.freeze({ mime: 'font/ttf', cssFormat: 'truetype' }),
    otf: Object.freeze({ mime: 'font/otf', cssFormat: 'opentype' }),
});

const FONT_MIME_ALIASES = Object.freeze({
    'font/woff2': 'woff2', 'application/font-woff2': 'woff2', 'application/x-font-woff2': 'woff2',
    'font/woff': 'woff', 'application/font-woff': 'woff', 'application/x-font-woff': 'woff',
    'font/ttf': 'ttf', 'font/truetype': 'ttf', 'application/x-font-ttf': 'ttf', 'application/x-font-truetype': 'ttf',
    'font/otf': 'otf', 'font/opentype': 'otf', 'application/x-font-otf': 'otf',
});

const normalizeString = (value, fallback = '') => (value === null || value === undefined ? fallback : String(value).trim());
const getBuiltinFontById = id => BUILTIN_FONTS.find(font => font.id === id) || BUILTIN_FONTS[0];
const cssString = value => String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n|\r|\f/g, ' ');
const cssUrl = value => String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n|\r|\f/g, '');
const createResult = (success, message, extra = {}) => ({ success, message, ...extra });
const getNormalizedFontLibrary = () => getPhoneSettings().appearanceFontLibrary;
const resolveExtensionAssetUrl = (assetPath) => {
    const moduleUrl = String(import.meta.url || '');
    return new URL(assetPath, moduleUrl.includes('/dist/') ? new URL('../', moduleUrl) : new URL('../../../../', moduleUrl)).href;
};

function detectFontFormat(file, dataUrl = '') {
    const ext = normalizeString(file?.name).toLowerCase().match(/\.([a-z0-9]+)$/i)?.[1] || '';
    if (FONT_FORMATS[ext]) return ext;
    const mime = normalizeString(file?.type || normalizeString(dataUrl).match(/^data:([^;,]+)[;,]/i)?.[1]).toLowerCase();
    return FONT_MIME_ALIASES[mime] || '';
}

function normalizeFontDataUrl(dataUrl, format) {
    if (!FONT_FORMATS[format]) return '';
    const source = normalizeString(dataUrl);
    return source.startsWith('data:') ? source.replace(/^data:([^;,]+)([;,])/i, `data:${FONT_FORMATS[format].mime}$2`) : '';
}

function normalizeCssFontUrlInput(value) {
    const source = normalizeString(value);
    if (!source) return '';
    try {
        const url = new URL(source);
        return url.protocol === 'https:' ? url.href : '';
    } catch {
        return '';
    }
}

function saveFontLibrary(library) {
    const normalized = normalizeAppearanceFontLibrarySettings(library);
    const saved = savePhoneSetting('appearanceFontLibrary', normalized);
    if (saved) applyAppearanceFontLibrary();
    return saved;
}

function buildFontImportCss(font) {
    if (font?.sourceType !== 'css-url') return '';
    const url = normalizeCssFontUrlInput(font.cssUrl);
    if (!url || !font.family) return '';
    return `@import url("${cssUrl(url)}");`;
}

function buildFontFaceCss(font) {
    if (font?.sourceType === 'css-url') return '';
    const formatConfig = FONT_FORMATS[font.format];
    if (!formatConfig || !font.family || !font.dataUrl) return '';
    return `@font-face { font-family: "${cssString(font.family)}"; src: url("${cssUrl(font.dataUrl)}") format("${formatConfig.cssFormat}"); font-display: swap; }`;
}

function buildUserFontCssFamily(font) {
    return `"${cssString(font?.family)}", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`;
}

function buildBuiltinFontFaceCss(font) {
    if (!font || !Array.isArray(font.fontFaces)) return '';
    return font.fontFaces.map((face) => {
        const family = cssString(face?.family), file = normalizeString(face?.file);
        if (!family || !file) return '';
        return `@font-face { font-family: "${family}"; src: url("${cssUrl(resolveExtensionAssetUrl(file))}") format("${cssString(face?.format || 'opentype')}"); font-weight: ${cssString(face?.weight || '400')}; font-style: ${cssString(face?.style || 'normal')}; font-display: swap; }`;
    }).filter(Boolean).join('\n');
}

function buildScopedFontOverrideCss(activeFont) {
    const cssFamily = activeFont?.cssFamily ? String(activeFont.cssFamily) : getBuiltinFontById(DEFAULT_FONT_ID).family;
    const scopedRoots = `:is(#${FONT_CONTAINER_ID}[data-yuzi-phone-font-id], .yuzi-bottom-root, .yuzi-bottom-dock, .yuzi-bottom-dialog, .yuzi-bottom-options, .yuzi-phone-fullscreen-overlay-layer)`;
    const preserveFont = ':not(:is(svg, .fa, .fas, .far, .fal, .fab, .fa-solid, .fa-regular, .fa-brands, .monospace, .monospace *, .phone-monospace, .phone-monospace *, code, code *, pre, pre *, kbd, kbd *, samp, samp *, .phone-content-preset-root, .phone-content-preset-root *))';
    return `${scopedRoots},\n${scopedRoots} *${preserveFont} { font-family: ${cssFamily} !important; }`;
}

function resolveActiveFont(library = getNormalizedFontLibrary()) {
    const userFont = library.userFonts.find(font => font.id === library.activeFontId);
    if (userFont) return { ...userFont, builtin: false, cssFamily: buildUserFontCssFamily(userFont), previewText: t`玉子手机 · ${userFont.name}` };
    const builtin = getBuiltinFontById(library.activeFontId);
    return { ...builtin, builtin: true, cssFamily: builtin.family };
}

function commitNewUserFont(library, font) {
    const nextLibrary = normalizeAppearanceFontLibrarySettings({ activeFontId: font.id, userFonts: [...library.userFonts, font] });
    return saveFontLibrary(nextLibrary)
        ? createResult(true, t`已导入并应用字体：${font.name}`, { font: nextLibrary.userFonts.find(item => item.id === font.id) || font })
        : createResult(false, t("导入失败：设置保存失败"));
}

export const getAppearanceBuiltinFonts = () => BUILTIN_FONTS.map(font => ({ ...font, builtin: true }));
export const getAppearanceFontFamily = () => resolveActiveFont().cssFamily;

export function getAppearanceFontLibraryViewModel() {
    const library = getNormalizedFontLibrary();
    const totalBytes = library.userFonts.reduce((sum, f) => sum + Math.max(0, Number(f.bytes) || 0), 0);
    return {
        activeFontId: library.activeFontId,
        activeFont: resolveActiveFont(library),
        options: [...getAppearanceBuiltinFonts(), ...library.userFonts.map(f => ({ ...f, builtin: false }))],
        userFonts: cloneJson(library.userFonts),
        limits: {
            maxFonts: APPEARANCE_FONT_LIBRARY_LIMITS.userFonts,
            singleFontBytes: APPEARANCE_FONT_LIBRARY_LIMITS.singleFontBytes,
            totalFontBytes: APPEARANCE_FONT_LIBRARY_LIMITS.totalFontBytes,
        },
        stats: { userFontCount: library.userFonts.length, totalBytes },
    };
}

export function importAppearanceFontCssUrl({ name, cssUrl, family } = {}) {
    const normalizedUrl = normalizeCssFontUrlInput(cssUrl);
    if (!normalizedUrl) return createResult(false, t("导入失败：字体 CSS URL 必须是 https:// 完整地址"));
    const normalizedFamily = normalizeAppearanceFontFamilyName(family);
    if (!normalizedFamily) return createResult(false, t("导入失败：字体族名不能为空"));
    const library = getNormalizedFontLibrary();
    if (library.userFonts.length >= APPEARANCE_FONT_LIBRARY_LIMITS.userFonts) {
        return createResult(false, t`导入失败：最多只能保存 ${APPEARANCE_FONT_LIBRARY_LIMITS.userFonts} 个用户字体`);
    }
    const hash = computeAppearanceFontHash(`${normalizedUrl}#${normalizedFamily}`);
    const duplicate = library.userFonts.find(f => f.hash === hash);
    if (duplicate) return createResult(false, t`字体已存在：${duplicate.name}`, { duplicateId: duplicate.id });

    return commitNewUserFont(library, {
        id: `user_font_css_url_${hash.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, APPEARANCE_FONT_LIBRARY_LIMITS.idLength),
        name: normalizeString(name, normalizedFamily).slice(0, APPEARANCE_FONT_LIBRARY_LIMITS.nameLength) || normalizedFamily,
        family: normalizedFamily,
        format: 'css',
        cssUrl: normalizedUrl,
        hash,
        bytes: 0,
        source: 'user',
        sourceType: 'css-url',
        createdAt: Date.now(),
    });
}

export async function importAppearanceFontFile(file) {
    if (!file) return createResult(false, t("导入失败：没有选择字体文件"));
    const size = Number(file.size) || 0;
    if (size <= 0) return createResult(false, t("导入失败：字体文件为空"));
    const maxSingleMb = Math.round(APPEARANCE_FONT_LIBRARY_LIMITS.singleFontBytes / 1024 / 1024);
    if (size > APPEARANCE_FONT_LIBRARY_LIMITS.singleFontBytes) return createResult(false, t`导入失败：单个字体不能超过 ${maxSingleMb}MB`);

    let rawDataUrl = '';
    try { rawDataUrl = await fileToDataUrl(file); } catch { return createResult(false, t("导入失败：无法读取字体文件")); }
    const format = detectFontFormat(file, rawDataUrl);
    if (!format || !FONT_FORMATS[format]) return createResult(false, t("导入失败：仅支持 woff2、woff、ttf、otf 字体"));
    const dataUrl = normalizeFontDataUrl(rawDataUrl, format);
    const bytes = estimateBase64Bytes(dataUrl);
    if (!dataUrl || bytes <= 0) return createResult(false, t("导入失败：字体数据无效"));
    if (bytes > APPEARANCE_FONT_LIBRARY_LIMITS.singleFontBytes) return createResult(false, t`导入失败：字体编码后超过 ${maxSingleMb}MB`);

    const library = getNormalizedFontLibrary();
    if (library.userFonts.length >= APPEARANCE_FONT_LIBRARY_LIMITS.userFonts) {
        return createResult(false, t`导入失败：最多只能保存 ${APPEARANCE_FONT_LIBRARY_LIMITS.userFonts} 个用户字体`);
    }
    const totalBytes = library.userFonts.reduce((sum, f) => sum + Math.max(0, Number(f.bytes) || 0), 0);
    if (totalBytes + bytes > APPEARANCE_FONT_LIBRARY_LIMITS.totalFontBytes) {
        return createResult(false, t`导入失败：字体库总容量不能超过 ${Math.round(APPEARANCE_FONT_LIBRARY_LIMITS.totalFontBytes / 1024 / 1024)}MB`);
    }
    const hash = computeAppearanceFontHash(dataUrl);
    const duplicate = library.userFonts.find(f => f.hash === hash);
    if (duplicate) return createResult(false, t`字体已存在：${duplicate.name}`, { duplicateId: duplicate.id });

    const safeHash = normalizeString(hash).replace(/[^a-zA-Z0-9_-]/g, '_');
    const rawName = normalizeString(file.name).replace(/\.[a-z0-9]+$/i, '') || t`用户字体 ${library.userFonts.length + 1}`;
    return commitNewUserFont(library, {
        id: `user_font_${safeHash}`.slice(0, APPEARANCE_FONT_LIBRARY_LIMITS.idLength),
        name: rawName.slice(0, APPEARANCE_FONT_LIBRARY_LIMITS.nameLength),
        family: normalizeAppearanceFontFamilyName(`YuziPhoneUserFont_${safeHash}`),
        mime: FONT_FORMATS[format].mime,
        format,
        dataUrl,
        hash,
        sourceType: 'data-url',
        bytes,
        source: 'user',
        createdAt: Date.now(),
    });
}

export function selectAppearanceFont(fontId) {
    const nextLibrary = normalizeAppearanceFontLibrarySettings({ ...getNormalizedFontLibrary(), activeFontId: fontId });
    const activeFont = resolveActiveFont(nextLibrary);
    return saveFontLibrary(nextLibrary)
        ? createResult(true, t`已应用字体：${activeFont.name}`, { activeFont })
        : createResult(false, t("字体应用失败：设置保存失败"));
}

export function deleteAppearanceFont(fontId) {
    const targetId = normalizeString(fontId);
    if (!targetId || targetId.startsWith('builtin.')) return createResult(false, t("内置字体不能删除"));
    const library = getNormalizedFontLibrary();
    const target = library.userFonts.find(f => f.id === targetId);
    if (!target) return createResult(false, t("删除失败：字体不存在"));
    const saved = saveFontLibrary({
        activeFontId: library.activeFontId === targetId ? DEFAULT_FONT_ID : library.activeFontId,
        userFonts: library.userFonts.filter(f => f.id !== targetId),
    });
    return saved ? createResult(true, t`已删除字体：${target.name}`) : createResult(false, t("删除失败：设置保存失败"));
}

export function applyAppearanceFontLibrary(root = null, fontLibrary = null) {
    if (typeof document === 'undefined') return false;
    const library = fontLibrary ?? getNormalizedFontLibrary();
    const activeFont = resolveActiveFont(library);
    let style = document.getElementById(FONT_STYLE_ELEMENT_ID);
    if (!style) {
        style = document.createElement('style');
        style.id = FONT_STYLE_ELEMENT_ID;
        style.setAttribute('data-yuzi-phone-font-library', 'true');
        document.head.appendChild(style);
    }
    const userFontImports = library.userFonts.map(buildFontImportCss).filter(Boolean);
    const userFontFaces = library.userFonts.map(buildFontFaceCss).filter(Boolean);
    const css = [
        ...userFontImports,
        buildBuiltinFontFaceCss(activeFont),
        ...userFontFaces,
        buildScopedFontOverrideCss(activeFont),
    ].filter(Boolean).join('\n');
    if (style.textContent !== css) style.textContent = css;

    const container = resolvePhoneContainer(root, FONT_CONTAINER_ID);
    if (container instanceof HTMLElement) {
        container.style.setProperty('--yuzi-phone-font-family', activeFont.cssFamily);
        container.setAttribute('data-yuzi-phone-font-id', activeFont.id);
        return true;
    }
    return false;
}
