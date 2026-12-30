import { t } from '../../i18n/index.js';
import { buildPhoneBackButton, buildPhoneNavBar, buildPhoneNavTitleSwitcher } from '../../phone-core/navigation-ui.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';

const i18nEntry = (glyph, title, description, tone, badge) => ({
    get glyph() { return typeof glyph === 'function' ? glyph() : glyph; },
    get title() { return typeof title === 'function' ? title() : title; },
    get description() { return typeof description === 'function' ? description() : description; },
    tone,
    ...(badge !== undefined ? { get badge() { return typeof badge === 'function' ? badge() : badge; } } : {}),
});

export const SETTINGS_ENTRY_META = {
    comm: i18nEntry(() => t('讯'), () => t('QQ、微信设置'), () => t('QQ、微信及多端通讯设置'), 'is-ai', () => t('通讯')),
    body_dialogue: { glyph: '言', title: '正文对话气泡', description: '正文美化、人物与朗读', tone: 'is-appearance' },
    tts: i18nEntry('TTS', 'TTS', () => t('连接、音色仓库与试听'), 'is-api'),
    input_shortcuts: i18nEntry(() => t('键'), () => t('输入快捷键'), () => t('自定义酒馆输入框快捷键'), 'is-button'),
    logs: i18nEntry(() => t('志'), () => t('日志'), () => t('当前聊天的 QQ 失败记录'), 'is-api'),
    appearance: i18nEntry(() => t('界'), () => t('界面外观'), () => t('背景、图标布局与显示细节'), 'is-appearance', () => t('桌面')),
    beautify: i18nEntry(() => t('模'), () => t('模板工坊'), () => t('管理小剧场与通用表格模板'), 'is-beautify', () => t('模板')),
    button_style: i18nEntry(() => t('控'), () => t('控件与按钮'), () => t('管理悬浮入口显示、位置、尺寸、形态与封面'), 'is-button', () => t('交互')),
    worldbook_reading: i18nEntry(() => t('书'), () => t('读取世界书'), () => t('管理通讯应用读取的世界书和条目'), 'is-worldbook', () => t('上下文')),
    image_generation: i18nEntry(() => t('绘'), () => t('生图设置'), () => t('配置生图接口、角色资料映射与测试生成'), 'is-image-generation', () => t('图片')),
    api_presets: i18nEntry('API', () => t('API 预设'), () => t('管理 QQ 使用的接口、模型与生成参数'), 'is-api', () => t('接口')),
    ai_instruction_presets: i18nEntry(() => t('令'), () => t('AI 指令预设'), () => t('管理 QQ 聊天回复与主动消息的分段提示词'), 'is-ai', () => t('提示词')),
    table_content_replacement: {
        get glyph() { return t("换"); },
        get title() { return t("表格内容词汇替换"); },
        get description() { return t("按全局或单表规则批量替换普通文字"); },
        tone: 'is-table-content-replacement',
        get badge() { return t("表格"); },
    },
    fullscreen_overlay: {
        get glyph() { return t("幕"); },
        get title() { return t("弹幕设置"); },
        get description() { return t("管理表格内容的全屏浮层展示"); },
        tone: 'is-fullscreen-overlay',
        get badge() { return t("浮层"); },
    },
};

function buildToneSpan(baseClass, text, tone) {
    const safeText = String(text || '').trim();
    if (!safeText) return '';
    const resolvedTone = String(tone || '').trim();
    return `<span class="${baseClass}${resolvedTone ? ` is-${escapeHtmlAttr(resolvedTone)}` : ''}">${escapeHtml(safeText)}</span>`;
}

export const buildSettingsChipHtml = (text, tone = 'neutral') => buildToneSpan('phone-settings-chip', text, tone);
export const buildSettingsBadgeHtml = (text, tone = 'soft') => buildToneSpan('phone-settings-badge', text, tone);

export function buildSettingsSectionHtml({ id = '', title = '', desc = '', actionsHtml = '', bodyHtml = '', extraClass = '' }) {
    const resolvedId = String(id || '').trim();
    const resolvedExtraClass = String(extraClass || '').trim();
    return `<section class="phone-settings-section${resolvedExtraClass ? ` ${escapeHtmlAttr(resolvedExtraClass)}` : ''}" ${resolvedId ? `id="${escapeHtmlAttr(resolvedId)}"` : ''}>
        <div class="phone-settings-section-head">
            <div class="phone-settings-section-heading">
                <span class="phone-settings-section-title">${escapeHtml(title)}</span>
                ${desc ? `<p class="phone-settings-section-subtitle">${escapeHtml(desc)}</p>` : ''}
            </div>
            ${actionsHtml ? `<div class="phone-settings-section-side">${actionsHtml}</div>` : ''}
        </div>
        <div class="phone-settings-section-body">${bodyHtml || ''}</div>
    </section>`;
}

export function buildSettingsPageFrame({
    title,
    bodyClass = 'phone-app-body phone-settings-scroll',
    bodyHtml = '',
    rightActionHtml = '',
    heroHtml = '',
}) {
    const resolvedBodyClass = String(bodyClass || 'phone-app-body phone-settings-scroll').trim() || 'phone-app-body phone-settings-scroll';
    const navigationHtml = buildPhoneNavBar({
        leadingHtml: buildPhoneBackButton(),
        centerHtml: buildPhoneNavTitleSwitcher({ title }),
        trailingHtml: rightActionHtml ? `<div class="phone-settings-nav-side">${rightActionHtml}</div>` : '',
    });
    return `<div class="phone-app-page phone-settings-page">
        ${navigationHtml}
        <div class="${resolvedBodyClass}">
            <div class="phone-settings-page-stack">${heroHtml || ''}${bodyHtml || ''}</div>
        </div>
    </div>`;
}

export function buildSettingsHomeItemHtml({ entry, title, description = '', quickHtml = '', badge = '', tags = [], toneClass = '', variant = 'rich' }) {
    if (variant === 'profile-action') {
        return `<div class="phone-settings-profile-action-item">
            <button type="button" class="phone-settings-home-trigger phone-settings-profile-action-trigger" data-entry="${escapeHtmlAttr(entry || '')}">
                <span class="phone-settings-profile-action-title">${escapeHtml(title || '')}</span>
                <span class="phone-settings-profile-action-chevron" aria-hidden="true">›</span>
            </button>
        </div>`;
    }
    const entryMeta = SETTINGS_ENTRY_META[entry] || {};
    const resolvedToneClass = String(toneClass || entryMeta.tone || '').trim();
    const resolvedGlyph = String(entryMeta.glyph || title || t('设')).trim();
    const tagsHtml = Array.isArray(tags)
        ? tags.filter(Boolean).map(tag => (typeof tag === 'string' ? buildSettingsChipHtml(tag, 'soft') : buildSettingsChipHtml(tag.text, tag.tone || 'soft'))).join('')
        : '';
    return `<article class="phone-settings-home-item${resolvedToneClass ? ` ${escapeHtmlAttr(resolvedToneClass)}` : ''}">
        <button type="button" class="phone-settings-home-trigger" data-entry="${escapeHtmlAttr(entry || '')}">
            <span class="phone-settings-home-icon"><span class="phone-settings-home-glyph">${escapeHtml(resolvedGlyph)}</span></span>
            <span class="phone-settings-home-main">
                <span class="phone-settings-home-heading">
                    <span class="phone-settings-home-title">${escapeHtml(title || '')}</span>
                    ${badge ? buildSettingsBadgeHtml(badge, 'soft') : ''}
                </span>
                ${description ? `<span class="phone-settings-home-desc">${escapeHtml(description)}</span>` : ''}
                ${tagsHtml ? `<span class="phone-settings-home-meta">${tagsHtml}</span>` : ''}
            </span>
            <span class="phone-settings-home-side"><span class="phone-settings-home-arrow">›</span></span>
        </button>
        ${quickHtml ? `<div class="phone-settings-home-extra">${quickHtml}</div>` : ''}
    </article>`;
}
