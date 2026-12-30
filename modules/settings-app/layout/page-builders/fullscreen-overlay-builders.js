import { t } from '../../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../../utils/dom-escape.js';
import { buildSettingsPageFrame } from '../primitives.js';
import {
    iosActionRow,
    iosEmptyRow,
    iosGroup,
    iosMiniBtn,
    iosOptionsHtml,
    iosSegRow,
    iosStepperRow,
    iosSwitchControl,
    iosSwitchRow,
} from '../../ui/ios-builders.js';
import { asArray, asObject } from '../../ui/page-helpers.js';
import {
    MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE,
    buildFullscreenOverlayColorRowsHtml,
    buildFullscreenOverlaySingleColorHtml,
} from '../../ui/color-control.js';
import {
    INLINE_TABLE_POPUP_MODEL_ID,
    SCROLLING_BARRAGE_MODEL_ID,
    TABLE_POPUP_MODEL_ID,
} from '../../../fullscreen-overlay/settings.js';

const MODEL_LABELS = Object.freeze({
    [SCROLLING_BARRAGE_MODEL_ID]: '横向滚动弹幕',
    [TABLE_POPUP_MODEL_ID]: '普通表格浮窗',
    [INLINE_TABLE_POPUP_MODEL_ID]: '插入正文',
});

const modelLabel = (modelId, labels = {}) => labels?.[modelId] || t(MODEL_LABELS[modelId]) || modelId || t("未知模型");
const areaOptions = () => [
    { value: '25', label: t("上方 25%") },
    { value: '50', label: t("上方 50%") },
    { value: '75', label: t("上方 75%") },
    { value: '100', label: t("全屏") },
];

function buildSourceRowHtml(table, index, tableCount) {
    const isAvailable = table?.availability === 'available';
    const sheetKey = String(table?.sheetKey || '').trim();
    const tableName = String(table?.tableName || sheetKey || t("未命名表格"));
    const statusLabel = String(table?.statusLabel || (table?.availability === 'format_mismatch' ? t("格式不匹配") : t("暂未适配")));
    const modelIds = asArray(table?.modelIds);
    const selectedModelId = String(table?.modelId || modelIds[0] || '');
    const selectId = `phone-fullscreen-overlay-source-model-${sheetKey}`;
    const singleModel = modelIds.length <= 1;
    const modelControl = isAvailable && modelIds.length > 0
        ? `<button type="button" class="phone-fullscreen-overlay-source-model" data-settings-select="${escapeHtmlAttr(selectId)}" data-sheet-title="${escapeHtmlAttr(t`播放模型`)}" data-sheet-subtitle="${escapeHtmlAttr(tableName)}" aria-haspopup="dialog"${singleModel ? ' disabled' : ''}>
                <span class="phone-ios-row-value-text phone-fullscreen-overlay-source-model-label">${escapeHtml(modelLabel(selectedModelId, table?.modelLabels))}</span>${singleModel ? '' : '<span aria-hidden="true">›</span>'}
            </button>
            <select id="${escapeHtmlAttr(selectId)}" class="phone-settings-select phone-fullscreen-overlay-source-model-select" data-fullscreen-overlay-source-model="${escapeHtmlAttr(sheetKey)}" aria-label="${escapeHtmlAttr(t`${tableName}播放模型`)}"${singleModel ? ' disabled' : ''} hidden>
                ${iosOptionsHtml(modelIds.map(id => ({ value: id, label: modelLabel(id, table?.modelLabels) })), selectedModelId)}
            </select>`
        : `<span class="phone-fullscreen-overlay-source-status is-${escapeHtmlAttr(table?.availability || 'unsupported')}">${escapeHtml(statusLabel)}</span>`;
    return `<article class="phone-ios-row phone-fullscreen-overlay-source-row${isAvailable ? ' is-available' : ' is-disabled'}" data-fullscreen-overlay-source-row="${escapeHtmlAttr(sheetKey)}">
        <div class="phone-fullscreen-overlay-source-toggle">
            <label class="phone-ios-switch">${iosSwitchControl({ className: 'phone-settings-switch', checked: table?.enabled === true, disabled: !isAvailable, attrs: `data-fullscreen-overlay-source="${escapeHtmlAttr(sheetKey)}"` }).replace(/^<span class="phone-ios-switch">|<\/span>$/gu, '')}</label>
            <span class="phone-fullscreen-overlay-source-copy">
                <span class="phone-fullscreen-overlay-source-name">${escapeHtml(tableName)}</span>
                <span class="phone-fullscreen-overlay-source-meta">${modelControl}</span>
            </span>
        </div>
        <div class="phone-fullscreen-overlay-source-side"><span class="phone-fullscreen-overlay-order-actions">
            ${iosMiniBtn({ label: '↑', className: 'phone-fullscreen-overlay-icon-btn', disabled: index <= 0, attrs: `data-fullscreen-overlay-move="up" data-sheet-key="${escapeHtmlAttr(sheetKey)}" aria-label="${escapeHtmlAttr(t`上移 ${tableName}`)}"` })}
            ${iosMiniBtn({ label: '↓', className: 'phone-fullscreen-overlay-icon-btn', disabled: index >= tableCount - 1, attrs: `data-fullscreen-overlay-move="down" data-sheet-key="${escapeHtmlAttr(sheetKey)}" aria-label="${escapeHtmlAttr(t`下移 ${tableName}`)}"` })}
        </span></div>
    </article>`;
}

function buildParameterField({ id, label, value, min, max, step, suffix = '', description = '', isDisabled = false }) {
    const precision = String(step).includes('.') ? String(step).split('.')[1].length : 0;
    const displayValue = Number.isFinite(Number(value)) ? Number(value).toFixed(precision) : value;
    return iosStepperRow({
        inputId: id,
        label,
        value,
        min,
        max,
        step,
        inputStep: step,
        unit: '',
        suffix,
        disabled: isDisabled,
        editable: true,
        editableAttrs: `data-fullscreen-overlay-precise="${escapeHtmlAttr(id)}" aria-label="${escapeHtmlAttr(t`${label}，点按输入精确值`)}" aria-haspopup="dialog"`,
        rowClass: 'phone-fullscreen-overlay-parameter-row',
        rowTitle: description,
        inputClass: 'phone-fullscreen-overlay-parameter-input',
        hiddenInput: false,
        valueDisplay: displayValue,
    });
}

function buildBarrageModelHtml(barrage) {
    const areaPercent = [25, 50, 75, 100].includes(Number(barrage.areaPercent)) ? Number(barrage.areaPercent) : 75;
    const params = [
        { id: 'phone-fullscreen-overlay-density', label: t("密度"), value: barrage.maxConcurrent, min: 1, max: 6, step: 1, suffix: t("条"), description: t("控制垂直轨道数量与视觉密度（1–6）。") },
        { id: 'phone-fullscreen-overlay-interval', label: t("间隔"), value: Number(barrage.intervalMs) / 1000, min: 0.5, max: 10, step: 0.1, suffix: t("秒"), description: t("相邻两条弹幕发射的最短时间（0.5–10 秒）。") },
        { id: 'phone-fullscreen-overlay-duration', label: t("速度"), value: Number(barrage.durationMs) / 1000, min: 4, max: 20, step: 0.5, suffix: t("秒"), description: t("数字越小移动越快（4–20 秒穿屏）。") },
        { id: 'phone-fullscreen-overlay-font-size', label: t("字号"), value: barrage.fontSizePx, min: 12, max: 28, step: 1, suffix: 'px', description: t("弹幕文字大小（12–28px）。") },
        { id: 'phone-fullscreen-overlay-opacity', label: t("透明度"), value: barrage.opacity, min: 0.3, max: 1, step: 0.01, suffix: '', description: t("只改变弹幕文字透明度，不增加全屏滤镜。") },
    ];
    return [
        iosSegRow({ selectId: 'phone-fullscreen-overlay-area', label: t("弹幕区域"), value: areaPercent, options: areaOptions(), block: true, rowClass: 'phone-fullscreen-overlay-segment-row' }),
        iosSwitchRow({
            id: 'phone-fullscreen-overlay-eternal',
            strong: t`永恒弹幕`,
            small: t`循环播放，新内容到达后替换。`,
            checked: barrage.eternalEnabled === true,
            rowClass: 'phone-fullscreen-overlay-master-switch',
            inputClass: 'phone-settings-switch',
        }),
        `<div class="phone-fullscreen-overlay-parameter-list">${params.map(buildParameterField).join('')}</div>`,
    ].join('');
}

function buildPopupModelHtml(popup, inline = false) {
    const areaPercent = [25, 50, 75, 100].includes(Number(popup.areaPercent)) ? Number(popup.areaPercent) : 75;
    const placementMode = popup.placementMode === 'center' ? 'center' : 'random';
    const centered = placementMode === 'center';
    const topSegments = inline ? '' : [
        iosSegRow({
            selectId: 'phone-fullscreen-overlay-popup-placement',
            label: t("弹窗位置"),
            value: placementMode,
            options: [{ value: 'random', label: t("随机") }, { value: 'center', label: t("居中") }],
            rowClass: 'phone-fullscreen-overlay-inline-segment-row',
        }),
        iosSegRow({ selectId: 'phone-fullscreen-overlay-popup-area', label: t("弹窗区域"), value: areaPercent, options: areaOptions(), block: true, rowClass: 'phone-fullscreen-overlay-segment-row' }),
    ].join('');
    const timingParams = inline ? '' : [
        {
            id: 'phone-fullscreen-overlay-popup-max-concurrent', label: t("同时显示"), value: centered ? 1 : popup.maxConcurrent,
            min: 1, max: 6, step: 1, suffix: t("张"), isDisabled: centered,
            description: centered ? t("居中模式固定一次显示 1 张，后续弹窗仍会依次出现。") : t("最多同时显示的普通表格弹窗数量（1–6）。"),
        },
        { id: 'phone-fullscreen-overlay-popup-interval', label: t("交接间隔"), value: Number(popup.intervalMs) / 1000, min: 0, max: 2, step: 0.1, suffix: t("秒"), description: t("同一来源相邻弹窗的发射间隔（0–2 秒）。") },
        { id: 'phone-fullscreen-overlay-popup-duration', label: t("停留时长"), value: Number(popup.durationMs) / 1000, min: 1, max: 15, step: 0.5, suffix: t("秒"), description: t("每张弹窗从淡入到淡出的显示时长（1–15 秒）。") },
    ].map(buildParameterField).join('');

    return `${topSegments}<div class="phone-fullscreen-overlay-parameter-list">${timingParams}
        ${iosSegRow({
            selectId: 'phone-fullscreen-overlay-popup-column-count',
            label: t("网格列数"),
            value: String(popup.columnCount),
            options: [{ value: '1', label: t("1 列") }, { value: '2', label: t("2 列") }, { value: '3', label: t("3 列") }],
            rowClass: 'phone-fullscreen-overlay-inline-segment-row',
            title: t("固定使用用户选择的 1、2 或 3 列，不自动降列。"),
        })}
        ${iosSegRow({
            selectId: 'phone-fullscreen-overlay-popup-size',
            label: t("弹窗大小"),
            value: String(popup.sizePreset),
            options: [{ value: 'compact', label: t("紧凑") }, { value: 'normal', label: t("正常") }, { value: 'large', label: t("放大") }],
            rowClass: 'phone-fullscreen-overlay-inline-segment-row',
            title: t("同步调整卡片、字号、间距和圆角。"),
        })}
        ${buildParameterField({ id: 'phone-fullscreen-overlay-popup-radius', label: t("圆角"), value: popup.borderRadiusPx, min: 8, max: 32, step: 1, suffix: 'px', description: t("普通表格弹窗圆角（8–32px）。") })}
        ${buildParameterField({ id: 'phone-fullscreen-overlay-popup-opacity', label: t("背景透明度"), value: popup.opacity, min: 0.72, max: 1, step: 0.01, suffix: '', description: t("只调整弹窗背景透明度，文字保持清晰。") })}
    </div>`;
}

export function buildFullscreenOverlayPageHtml(viewModel = {}) {
    const config = asObject(viewModel?.config);
    const barrage = asObject(config?.models?.[SCROLLING_BARRAGE_MODEL_ID]);
    const tables = asArray(viewModel.tables);
    const eyeDropperSupported = viewModel.eyeDropperSupported === true;
    const palette = asArray(barrage.palette);
    const selectedModelId = [TABLE_POPUP_MODEL_ID, INLINE_TABLE_POPUP_MODEL_ID].includes(viewModel.selectedModelId)
        ? viewModel.selectedModelId : SCROLLING_BARRAGE_MODEL_ID;
    const editingPopup = selectedModelId !== SCROLLING_BARRAGE_MODEL_ID;
    const popup = asObject(config.models?.[selectedModelId]);
    const eyeHint = eyeDropperSupported ? '' : ` ${t("不支持吸管，可用选色器或 HEX。")}`;

    let bodyHtml;
    if (viewModel.status === 'loading') {
        bodyHtml = iosGroup({ header: t("正在读取表格"), body: iosEmptyRow(t("请稍候……")), footer: t("正在通过共享表格目录识别可用内容源。") });
    } else if (viewModel.status === 'error') {
        bodyHtml = iosGroup({
            header: t("暂时无法读取表格"),
            body: iosEmptyRow(t("弹幕设置没有修改任何现有配置。"), { danger: true }),
            footer: String(viewModel?.error?.message || t("当前表格目录不可用，请稍后重试。")),
        });
    } else {
        const sourceRows = tables.length > 0
            ? tables.map((table, index) => buildSourceRowHtml(table, index, tables.length)).join('')
            : iosEmptyRow(t("当前数据库没有可显示的物理表格。"));
        bodyHtml = [
            iosGroup({
                header: t("播放开关"),
                footer: t("关闭后停止播放与测试；关闭手机不会停止播放。"),
                body: iosSwitchRow({
                    id: 'phone-fullscreen-overlay-enabled',
                    strong: t`启用弹幕与卡片`,
                    small: t`自动播放已勾选来源的更新内容。`,
                    checked: config.enabled === true,
                    rowClass: 'phone-fullscreen-overlay-master-switch',
                    inputClass: 'phone-settings-switch',
                }),
            }),
            iosGroup({ header: t("播放来源"), body: sourceRows, footer: t("选择播放方式，按列表顺序播放。") }),
            iosGroup({
                header: t("播放参数"),
                footer: t("仅切换参数编辑，来源的播放方式在上方选择。"),
                body: iosSegRow({
                    selectId: 'phone-fullscreen-overlay-playback-model',
                    label: t("编辑类型"),
                    value: selectedModelId,
                    options: [
                        { value: SCROLLING_BARRAGE_MODEL_ID, label: t("弹幕") },
                        { value: TABLE_POPUP_MODEL_ID, label: t("浮窗") },
                        { value: INLINE_TABLE_POPUP_MODEL_ID, label: t("正文") },
                    ],
                    rowClass: 'phone-fullscreen-overlay-inline-segment-row',
                    title: t("仅切换参数编辑，来源的播放方式在上方选择。"),
                }) + (editingPopup
                    ? buildPopupModelHtml(popup, selectedModelId === INLINE_TABLE_POPUP_MODEL_ID)
                    : buildBarrageModelHtml(barrage)),
            }),
            editingPopup
                ? iosGroup({
                    header: t("弹窗背景色"),
                    body: `<div class="phone-fullscreen-overlay-color-list">${buildFullscreenOverlaySingleColorHtml(popup.backgroundColor, { eyeDropperSupported })}</div>`,
                    footer: `${t("文字颜色自动适配。")}${eyeHint}`,
                })
                : iosGroup({
                    header: t("弹幕调色板"),
                    body: `<div class="phone-fullscreen-overlay-color-list">${buildFullscreenOverlayColorRowsHtml(palette, { eyeDropperSupported })}</div>
                        <div class="phone-fullscreen-overlay-palette-actions">
                            ${iosActionRow({ id: 'phone-fullscreen-overlay-add-color', label: t`添加颜色`, disabled: palette.length >= MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE })}
                            ${iosActionRow({ id: 'phone-fullscreen-overlay-reset-palette', label: t`恢复默认` })}
                        </div>`,
                    footer: `${t`随机取色，最多 ${MAX_FULLSCREEN_OVERLAY_PALETTE_SIZE} 种。`}${eyeHint}`,
                }),
            iosGroup({
                header: t("测试与清空"),
                body: iosActionRow({ id: 'phone-fullscreen-overlay-test', label: t`测试已勾选来源`, disabled: config.enabled !== true })
                    + iosActionRow({ id: 'phone-fullscreen-overlay-clear', label: t`清空当前内容`, danger: true }),
                footer: t("测试已勾选来源：弹幕播放完整内容，弹窗每表取首条。需先开启播放。"),
            }),
        ].join('');
    }

    return buildSettingsPageFrame({
        title: t("弹幕设置"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page phone-fullscreen-overlay-settings-page',
        bodyHtml,
    });
}
