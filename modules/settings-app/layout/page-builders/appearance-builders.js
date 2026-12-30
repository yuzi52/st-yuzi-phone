import { t, getPhoneLanguage } from '../../../i18n/index.js';
import { buildSettingsPageFrame } from '../primitives.js';
import { PHONE_ICONS } from '../../../phone-home/icons.js';
import { escapeHtml, escapeHtmlAttr } from '../../../utils/dom-escape.js';
import {
    CHEVRON_HTML,
    iosActionRow,
    iosGroup,
    iosSegRow,
    iosSelectRow,
    iosSliderRow,
    iosStepperRow,
    iosSwitchRow,
} from '../../ui/ios-builders.js';
import { asArray, formatBytes } from '../../ui/page-helpers.js';

function buildFontLibraryOptionsHtml(fontLibrary) {
    const activeFontId = String(fontLibrary?.activeFontId || 'builtin.system-ui');
    const options = asArray(fontLibrary?.options);
    const buildOption = (font) => {
        const id = String(font?.id || '').trim();
        if (!id) return '';
        const name = String(font?.name || id);
        const short = `${font?.builtin ? t("内置") : t("用户")} · ${name}`;
        return `<option value="${escapeHtmlAttr(id)}" data-short="${escapeHtmlAttr(short)}" ${id === activeFontId ? 'selected' : ''}>${escapeHtml(name)}</option>`;
    };
    const builtinHtml = options.filter(f => f?.builtin).map(buildOption).join('');
    const userHtml = options.filter(f => !f?.builtin).map(buildOption).join('');
    return `${builtinHtml ? `<optgroup label="${escapeHtmlAttr(t("内置"))}">${builtinHtml}</optgroup>` : ''}${userHtml ? `<optgroup label="${escapeHtmlAttr(t("我导入的"))}">${userHtml}</optgroup>` : ''}`;
}

function buildThemeSectionHtml({ phoneThemeMode, homeAppLabelColorMode }) {
    const language = getPhoneLanguage();
    return iosGroup({
        header: t("主题与背景"),
        body: [
            iosSegRow({ selectId: 'phone-theme-mode-select', label: t`主题模式`, value: phoneThemeMode, options: [{ value: 'light', label: t`白天` }, { value: 'dark', label: t`夜间` }], hiddenSelect: false }),
            iosSegRow({ selectId: 'phone-home-app-label-color-mode', label: t`首页名称颜色`, value: homeAppLabelColorMode, options: [{ value: 'white', label: t`白色` }, { value: 'black', label: t`黑色` }], hiddenSelect: false }),
            iosSelectRow({ selectId: 'phone-language-select', label: '语言 / Language', valueText: language === 'en' ? 'English' : '简体中文', hiddenSelect: false }),
            `<select id="phone-theme-mode-select" class="phone-settings-select" hidden><option value="light" ${phoneThemeMode === 'light' ? 'selected' : ''}>${t`白天`}</option><option value="dark" ${phoneThemeMode === 'dark' ? 'selected' : ''}>${t`夜间`}</option></select>`,
            `<select id="phone-home-app-label-color-mode" class="phone-settings-select" hidden><option value="white" ${homeAppLabelColorMode === 'white' ? 'selected' : ''}>${t`白色`}</option><option value="black" ${homeAppLabelColorMode === 'black' ? 'selected' : ''}>${t`黑色`}</option></select>`,
            `<select id="phone-language-select" class="phone-settings-select" hidden><option value="zh-CN" data-sub="Simplified Chinese" ${language === 'zh-CN' ? 'selected' : ''}>简体中文</option><option value="en" data-sub="英语" ${language === 'en' ? 'selected' : ''}>English</option></select>`,
        ].join(''),
    }) + iosGroup({
        body: iosActionRow({ id: 'phone-upload-bg', label: t`更换首页壁纸` })
            + iosActionRow({ id: 'phone-clear-bg', label: t`清除壁纸`, danger: true, attrs: 'aria-haspopup="dialog"' }),
    });
}

function buildFontSectionHtml(fontLibrary) {
    const activeFont = fontLibrary?.activeFont || {};
    const stats = fontLibrary?.stats || {};
    const limits = fontLibrary?.limits || {};
    const canDelete = Boolean(activeFont?.id && !activeFont?.builtin);
    const activeShort = `${activeFont?.builtin === false ? t("用户") : t("内置")} · ${String(activeFont?.name || t("系统默认"))}`;
    const quotaText = t`${escapeHtml(String(Number(stats.userFontCount) || 0))}/${escapeHtml(String(Number(limits.maxFonts) || 0))} 个 · ${escapeHtml(formatBytes(stats.totalBytes))}/${escapeHtml(formatBytes(limits.totalFontBytes))} · 单文件 ≤${escapeHtml(formatBytes(limits.singleFontBytes))}`;
    return iosGroup({
        header: t("字体库"),
        rawFooter: `${quotaText}${t("内置字体不可删除。")}`,
        body: [
            `<div class="phone-ios-font-preview" id="phone-font-preview" style="font-family: var(--yuzi-phone-font-family);"><span class="phone-ios-font-preview-title">${escapeHtml(activeFont.name || t("系统默认"))}</span><span class="phone-ios-font-preview-sample">${escapeHtml(activeFont.previewText || t("玉子手机 · 字体预览 Aa 123"))}</span></div>`,
            iosSelectRow({ selectId: 'phone-font-select', label: t`当前字体`, valueText: activeShort, hiddenSelect: false }),
            `<select id="phone-font-select" class="phone-settings-select" hidden>${buildFontLibraryOptionsHtml(fontLibrary)}</select>`,
            `<button type="button" class="phone-ios-row is-action" id="phone-import-font-btn">${t`导入本地字体`}</button>`,
            `<button type="button" class="phone-ios-row is-action is-danger" id="phone-delete-font-btn" aria-haspopup="dialog"${canDelete ? '' : ' disabled'}>${t`删除当前字体`}</button>`,
            '<input type="file" id="phone-font-file" accept=".woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf,application/x-font-ttf,application/x-font-otf" hidden>',
        ].join(''),
    }) + iosGroup({
        body: `<details class="phone-ios-details">
            <summary class="phone-ios-row is-tappable"><span class="phone-ios-row-label">${t`添加网络字体`}</span><span class="phone-ios-row-value">${CHEVRON_HTML}</span></summary>
            <label class="phone-ios-row"><span class="phone-ios-row-field-label">${t`显示名称`}</span><input type="text" id="phone-font-url-name" class="phone-ios-inline-input" placeholder="${t`例如：寒蝉全圆体`}"></label>
            <label class="phone-ios-row"><span class="phone-ios-row-field-label">${t`字体 CSS URL`}</span><input type="url" id="phone-font-css-url" class="phone-ios-inline-input" placeholder="https://fontsapi.zeoseven.com/3/main/result.css" inputmode="url" spellcheck="false" autocapitalize="off" autocomplete="off"></label>
            <label class="phone-ios-row"><span class="phone-ios-row-field-label">${t`字体族名`}</span><input type="text" id="phone-font-url-family" class="phone-ios-inline-input" placeholder="${t`例如：寒蝉全圆体`}"></label>
            <button type="button" class="phone-ios-row is-action" id="phone-import-font-url-btn">${t`保存网络字体`}</button>
            <p class="phone-ios-group-footer">${t`仅支持 HTTPS 字体 CSS 地址，需联网加载。`}</p>
        </details>`,
    });
}

export function buildAppearancePageHtml({
    layoutValues,
    hideTableCountBadge,
    homeAppLabelColorMode = 'white',
    phoneThemeMode = 'light',
    fontLibrary = {},
    readableTextScalePercent = 100,
}) {
    const scaleVal = Math.max(80, Math.min(160, Math.round(Number(readableTextScalePercent) || 100)));
    const layoutRows = [
        { inputId: 'phone-app-grid-columns', label: t`每行图标`, value: layoutValues.appGridColumns, min: 3, max: 6, unit: '' },
        { inputId: 'phone-app-icon-size', label: t`图标大小`, value: layoutValues.appIconSize, min: 40, max: 88, step: 2, unit: 'px' },
        { inputId: 'phone-app-icon-radius', label: t`圆角`, value: layoutValues.appIconRadius, min: 6, max: 26, unit: 'px' },
        { inputId: 'phone-app-grid-gap', label: t`图标间距`, value: layoutValues.appGridGap, min: 8, max: 24, inputStep: '0.001', unit: 'px' },
        { inputId: 'phone-dock-icon-size', label: t`Dock 图标大小`, value: layoutValues.dockIconSize, min: 32, max: 72, step: 2, unit: 'px' },
    ];
    const bodyHtml = [
        buildThemeSectionHtml({ phoneThemeMode, homeAppLabelColorMode }),
        `<h2 class="phone-ios-group-header">${t("外观资源包")}</h2>
        <div id="phone-appearance-pack-repository" class="phone-appearance-pack-repository"><div id="phone-appearance-pack-repository-list" class="phone-appearance-pack-repository-list" aria-live="polite"></div></div>`
            + iosGroup({
                body: `<button type="button" class="phone-ios-row is-action" id="phone-import-appearance-pack">${t`导入到仓库`}</button>`
                    + `<button type="button" class="phone-ios-row is-action" id="phone-export-appearance-pack">${t`导出当前外观`}</button>`
                    + '<input type="file" id="phone-appearance-pack-file" accept="application/json,.json" hidden>',
                rawFooter: `${t("导入官方美化包。")}${t("导出只打包当前背景与自定义图标。")}`,
            }),
        buildFontSectionHtml(fontLibrary),
        iosGroup({
            header: t("主要内容字体大小"),
            footer: t("调整首页名称与通用表格文字，不影响按钮和标题栏。"),
            body: iosSliderRow({
                id: 'phone-readable-text-scale-range', min: 80, max: 160, step: 1, value: scaleVal,
                ariaLabel: t`主要内容字体大小`, leftGlyph: 'A', rightGlyph: 'A', rightGlyphLarge: true,
                outputId: 'phone-readable-text-scale-value', outputText: `${scaleVal}%`, outputTag: 'span', outputClass: 'phone-ios-stepper-value',
            }),
        }),
        iosGroup({ header: t("图标布局"), body: layoutRows.map(r => iosStepperRow(r)).join('') }),
        iosGroup({
            header: t("显示控制"),
            body: iosSwitchRow({ id: 'phone-hide-table-count-badge', label: t`隐藏数量徽标`, role: 'switch', checked: Boolean(hideTableCountBadge) }),
        }),
        iosGroup({ header: t("在首页显示的表格 App"), id: 'phone-hidden-table-apps', footer: t("关闭后该 App 不在首页显示，数据不受影响。") }),
        `<h2 class="phone-ios-group-header">${t("自定义图标")}</h2><div id="phone-icon-upload-list"></div>`,
    ].join('');

    return buildSettingsPageFrame({
        title: t("界面外观"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page',
        bodyHtml,
    });
}

export function buildToggleCoverPreviewHtml(shape, coverDataUrl, sizePx = 40) {
    const safeShape = String(shape || 'circle') === 'rounded' ? 'rounded' : 'circle';
    const safeCover = String(coverDataUrl || '').trim();
    const safeSize = Number.isFinite(Number(sizePx)) ? Math.max(32, Math.min(72, Math.round(Number(sizePx)))) : 40;
    const coverStyle = safeCover ? `background-image:url('${escapeHtmlAttr(safeCover)}');` : '';
    const textHtml = safeShape === 'circle' || safeCover ? '' : `<span class="phone-toggle-preview-text">${t("玉子")}</span>`;
    return `<div class="phone-toggle-preview-shell"><div class="phone-toggle-preview-button ${safeShape === 'circle' ? 'is-circle' : 'is-rounded'} ${safeCover ? 'has-cover' : 'no-cover'}" style="${coverStyle}--yuzi-phone-toggle-preview-size:${escapeHtmlAttr(safeSize)}px;" role="img" aria-label="${safeCover ? t("按钮封面预览") : t("毛玻璃按钮预览")}"><span class="phone-toggle-preview-icon">${PHONE_ICONS.phone || ''}</span>${textHtml}</div></div>`;
}

export function buildButtonStylePageHtml({
    currentSize,
    currentShape,
    currentCover,
    floatingToggleEnabled = true,
    floatingToggleUnreadBadgeEnabled = false,
    phoneInteractionFeelEnabled = false,
}) {
    const bodyHtml = [
        iosGroup({ header: t("预览"), body: `<div class="phone-ios-row"><div id="phone-toggle-cover-preview" class="phone-toggle-cover-preview">${buildToggleCoverPreviewHtml(currentShape, currentCover, currentSize)}</div></div>` }),
        iosGroup({
            header: t("悬浮入口"),
            footer: t("隐藏按钮不影响已打开的手机。"),
            body: iosSwitchRow({ id: 'phone-floating-toggle-enabled', label: t`显示悬浮按钮`, checked: floatingToggleEnabled })
                + iosSwitchRow({ id: 'phone-floating-toggle-unread-badge-enabled', label: t`未读红点与消息弹跳`, role: 'switch', checked: floatingToggleUnreadBadgeEnabled })
                + iosActionRow({ id: 'phone-toggle-position-reset-btn', label: t`重置位置` }),
        }),
        iosGroup({ body: iosSwitchRow({ id: 'phone-interaction-feel-enabled', label: t`交互手感`, role: 'switch', checked: phoneInteractionFeelEnabled }) }),
        iosGroup({
            header: t("按钮大小"),
            footer: t("32–72 px，默认 40。"),
            body: iosSliderRow({
                id: 'phone-toggle-style-size-range', min: 32, max: 72, step: 1, value: currentSize,
                ariaLabel: t`按钮大小`, leftGlyph: '○', rightGlyph: '○', rightGlyphLarge: true,
                outputId: 'phone-toggle-style-size-value', outputText: `${currentSize}px`,
            }),
        }),
        iosGroup({
            header: t("按钮形状"),
            footer: t("圆形按钮不显示文字。"),
            body: iosSegRow({ selectId: 'phone-toggle-style-shape', label: t`形状`, value: currentShape, options: [{ value: 'rounded', label: t`长方形` }, { value: 'circle', label: t`圆形` }], selectClass: '' }),
        }),
        iosGroup({
            header: t("按钮封面"),
            footer: t("按按钮形状裁剪。"),
            body: iosActionRow({ id: 'phone-toggle-cover-upload-btn', label: t`上传封面`, attrs: 'aria-haspopup="dialog"' })
                + iosActionRow({ id: 'phone-toggle-cover-clear-btn', label: t`清除封面`, danger: true, disabled: !currentCover, attrs: 'aria-haspopup="dialog"' }),
        }),
    ].join('');

    return buildSettingsPageFrame({
        title: t("控件与按钮"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page',
        bodyHtml,
    });
}
