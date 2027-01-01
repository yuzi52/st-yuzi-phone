# 小手机 UI 变量

主界面与各系统 App 的公共视觉变量、组件类名与主题隔离登记表。实现或修改 UI 前先读本文与 [`00-phone-tokens.css`](../styles/phone-base/00-phone-tokens.css)；业务逻辑与运行时协议见 [`architecture-guide.md`](./architecture-guide.md) 与 [`CONTEXT.md`](../CONTEXT.md)，不在本文堆砌需求验收流水账。

视觉来源：Figma `02_设计画板` 的 `主界面`（`195:3524`），内屏基准为 `402 x 874`。

## 使用规则

1. 颜色、尺寸、间距、圆角、字体、阴影、透明度和动效值优先复用已有 `--yuzi-*` token；组件 CSS 和 HTML 模板不得散写视觉常量。
2. 确实缺少公共 token 时，在 [`00-phone-tokens.css`](../styles/phone-base/00-phone-tokens.css)（尺寸/布局）或 [`00-theme-modes.css`](../styles/phone-base/00-theme-modes.css)（昼夜颜色）新增语义化 token，并同步登记到本文。
3. 应用 ID、名称、图标、角标数字、路由和动作属于运行时数据，不得写成 CSS token 或 Figma 示例数据。
4. 用户设置应解析为运行时 CSS 变量；不得在组件中直接读取持久化对象或写入硬编码颜色。
5. 只使用项目内登记的本地资源；不得提交 Figma 临时资源 URL、截图或生成的 React/Tailwind。
6. 小手机组件不得直接消费 SillyTavern 的 `--SmartTheme*`、`--ui-color-*` 或宿主页面颜色；宿主主题隔离统一回落到本文登记的语义 token。
7. 所有**扩展自有** CSS 自定义属性必须以 `--yuzi-` 开头；按职责使用 `--yuzi-phone-*`、`--yuzi-theme-*`、`--yuzi-settings-*`、`--yuzi-variable-manager-*`、`--yuzi-theater-*`、`--yuzi-table-review-*`、`--yuzi-generic-template-*`、`--yuzi-body-*`、`--yuzi-qq-*`、`--yuzi-chat-*`、`--yuzi-wx-*`、`--yuzi-ln-*`、`--yuzi-wa-*`、`--yuzi-kt-*` 或 `--yuzi-pf-*`，不得新增 `--phone-*`、`--vm-*`、`--tur-*`、`--calendar-*` 等通用前缀。
8. 通用表的正式运行时变量是 `--yuzi-generic-template-*` 与 `--yuzi-generic-template-resolved-*`。旧模板中的 `--gt*`、`--_gt-*` 仅作历史输入兼容迁移，不得在新增样式、内置模板或文档示例中使用。

## 基础与外壳

| 类别 | token | 值 / 说明 |
| --- | --- | --- |
| 外壳与底色 | `--yuzi-phone-bg-shell` / `--yuzi-phone-bg-app` | `#121212` / `#000000` |
| 外壳圆角与阴影 | `--yuzi-phone-shell-radius` / `--yuzi-phone-shadow-shell-drop` | `55px` / `0 20px 50px rgba(0, 0, 0, 0.6)` |
| 基准尺寸 | `--yuzi-phone-frame-reference-width` / `--yuzi-phone-frame-reference-height` / `--yuzi-phone-screen-reference-width` / `--yuzi-phone-screen-reference-height` | `418px` / `890px` / `402px` / `874px` |
| 外壳结构 | `--yuzi-phone-frame-border-width` / `--yuzi-phone-frame-screen-inset` / `--yuzi-phone-screen-radius` | `6px` / `8px` / `47px` |
| 旧版外壳环 | `--yuzi-phone-bg-shell-bezel-inner` / `--yuzi-phone-bg-shell-bezel-outer` / `--yuzi-phone-shell-bezel-inner-width` / `--yuzi-phone-shell-bezel-outer-width` | `#3a3a3a` / `#1a1a1a` / `4px` / `8px` |
| 灵动岛 | `--yuzi-phone-dynamic-island-width` / `--yuzi-phone-dynamic-island-height` / `--yuzi-phone-dynamic-island-radius` / `--yuzi-phone-dynamic-island-compact-width` | `78px` / `24px` / pill；≤`340px` 收紧 |
| 状态栏 | `--yuzi-phone-status-safe-height` / `--yuzi-phone-status-visual-height` / `--yuzi-phone-status-font-size` / `--yuzi-phone-status-line-height` / `--yuzi-phone-status-font-weight` / `--yuzi-phone-status-inline-padding` / `--yuzi-phone-status-level-gap` / `--yuzi-phone-status-island-gap` | `62px` / `54px` / `17px` / `22px` / `590` / `24px` / `7px` / `8px` |
| Home Indicator | `--yuzi-phone-home-indicator-width` / `--yuzi-phone-home-indicator-height` / `--yuzi-phone-home-indicator-hit-height` / `--yuzi-phone-home-indicator-bottom` | `144px` / `5px` / `34px` / `8px` |
| 壳内临时层层级 | `--yuzi-phone-shell-temporary-layer-z-index` / `--yuzi-phone-home-indicator-z-index` | `20` / `21` |
| 共享裁剪层 | `--yuzi-phone-crop-overlay-padding` / `--yuzi-phone-crop-overlay-hidden-opacity` / `--yuzi-phone-crop-overlay-visible-opacity` / `--yuzi-phone-crop-transition-timing` | `14px` / `0` / `1` / `ease`（媒体查询阈值 `@media (max-width: 520px)` 为唯一 CSS 语法字面量例外） |
| 裁剪弹窗尺寸 | `--yuzi-phone-crop-dialog-inline-size` / `--yuzi-phone-crop-dialog-compact-inline-size` / `--yuzi-phone-crop-dialog-max-width` / `--yuzi-phone-crop-dialog-max-height` / `--yuzi-phone-crop-dialog-gutter` | `92%` / `95%` / `380px` / `720px` / `28px` |
| 裁剪画布与选框 | `--yuzi-phone-crop-stage-background` / `--yuzi-phone-crop-stage-min-height` / `--yuzi-phone-crop-stage-compact-min-height` / `--yuzi-phone-crop-image-max-height` / `--yuzi-phone-crop-box-overlay-shadow` | `260px` / `220px` / `320px` / `0 0 0 9999px` 遮罩 |
| 裁剪网格与手柄 | `--yuzi-phone-crop-grid-first-line-position` / `--yuzi-phone-crop-grid-second-line-position` / `--yuzi-phone-crop-handle-size` / `--yuzi-phone-crop-handle-compact-size` / `--yuzi-phone-crop-action-z-index` | `33.333%` / `66.666%` / `14px` / `18px` / `2` |
| QQ 头像框校准 | `--yuzi-qq-frame-calibration-preview-size` / `--yuzi-qq-frame-calibration-stage-size` / `--yuzi-qq-frame-calibration-guide-shadow` | `240px` / `62.5%` / 内阴影参考圈 |
| 设置首页快捷选择 | `--yuzi-phone-settings-home-quick-select-min-width` / `--yuzi-phone-settings-home-quick-select-max-width` | `84px` / `104px` |
| 应用导航安全顶距 | `--yuzi-phone-app-nav-top-padding` | `var(--yuzi-phone-status-safe-height)` |

- **字体与缩放**：统一消费 `--yuzi-phone-font-family` 与 `--yuzi-phone-readable-text-scale`；壳内临时层 `.yuzi-phone-temporary-layer-host`、QQ 公共弹窗 `.yuzi-qq-overlay` 与锚定菜单 `.yuzi-qq-anchored-menu-layer` 统一跟随手机字体，`.phone-content-preset-root` 作者画布按公开桥接变量决定是否跟随。
- **状态栏图标**：使用本地 `assets/phone-status-{signal,wifi,battery}.svg`，通过 `--yuzi-phone-status-icon-filter` 随全局主题（首页随 `homeAppLabelColorMode`）切黑白。
- **路由动效与底栏**：默认同帧直接替换无过渡动画；开启「交互手感」后外壳挂 `data-yuzi-interaction-feel="on"`，启用 `data-yuzi-route-motion` / `--yuzi-phone-launch-origin-x/y` / `data-yuzi-settings-motion` 纯 CSS 动效并遵循 `prefers-reduced-motion`。页面固定底栏声明 `data-phone-bottom-bar`，外壳自动写入 `data-yuzi-phone-bottom-bar="docked"` 并复制底栏背景到 `--yuzi-phone-home-region-background`（底栏须具备可独立绘制的近不透明背景）。

## 全局应用标题栏契约

共享实现位于 [`navigation-ui.js`](../modules/phone-core/navigation-ui.js)（`buildPhoneNavBar()`、`buildPhoneBackButton()`、`buildPhoneSwitchButton()`、`buildPhoneNavTitleSwitcher()`、`createPhoneNavIconElement()`），几何事实集中于 `00-phone-tokens.css` 与 `06-layout-nav-core.css`。

| 角色 | token | 默认值 |
| --- | --- | --- |
| 高度与内边距 | `--yuzi-phone-nav-content-height` / `--yuzi-phone-nav-padding-inline-start` / `--yuzi-phone-nav-padding-inline-end` | `54px` / `10px` / `12px` |
| 热区与图标 | `--yuzi-phone-nav-control-size` / `--yuzi-phone-nav-icon-size` / `--yuzi-phone-nav-control-radius` | `32px` / `24px` / `var(--yuzi-phone-radius-sm)` |
| 左右槽与标题组 | `--yuzi-phone-nav-side-slot-width` / `--yuzi-phone-nav-title-gap` / `--yuzi-phone-nav-title-padding-inline` | `clamp(44px, 15cqi, 60px)` / `4px` / `4px` |
| 标题排版 | `--yuzi-phone-nav-title-font-size` / `--yuzi-phone-nav-title-line-height` / `--yuzi-phone-nav-title-font-weight` | `17px` / `24px` / `500` |
| 颜色与交互角色 | `--yuzi-phone-nav-action-color` / `--yuzi-phone-nav-title-color` / `--yuzi-phone-nav-background` / `--yuzi-phone-nav-border-color` / `--yuzi-phone-nav-control-hover-background` / `--yuzi-phone-nav-focus-ring-color` / `--yuzi-phone-nav-focus-ring-width` / `--yuzi-phone-nav-disabled-opacity` | 语义色 / `2px` / `0.38` |
| 首行/次行操作区 | `--yuzi-phone-nav-inline-actions-side-slot-width` / `--yuzi-phone-nav-inline-actions-gap` / `--yuzi-phone-nav-inline-action-padding-inline` / `--yuzi-phone-nav-secondary-actions-gap` / `--yuzi-phone-nav-secondary-actions-padding-inline` / `--yuzi-phone-nav-secondary-actions-padding-block-end` | `clamp(76px, 27cqi, 108px)` / `6px` / `10px` |

硬约定：
1. `.phone-nav-bar` 固定 `.phone-nav-leading` / `.phone-nav-center` / `.phone-nav-trailing` 三槽结构；短操作组用 `.has-inline-actions`，宽操作组用 `.has-secondary-actions`。
2. 返回、上一项与下一项为 icon-only button，使用共享 SVG 与 `aria-label`，禁止文字/字符箭头；装饰图标设 `pointer-events: none`。
3. 窄屏响应必须基于 `.yuzi-phone-screen` 的 `@container yuzi-phone-screen` / `cqi`，禁止用 `@media` 判手机屏宽；消费者只允许覆写颜色角色，不得重写高度、热区或省略规则。

## 原生表单与宿主主题隔离

| 角色 | token | 用途 |
| --- | --- | --- |
| 表面与正文 | `--yuzi-phone-form-surface` / `--yuzi-phone-form-text` | `input` / `textarea` / `select` / `option` |
| 边框与占位 | `--yuzi-phone-form-border` / `--yuzi-phone-form-placeholder` | 普通边框与 `::placeholder` |
| 禁用与焦点 | `--yuzi-phone-form-disabled-surface` / `--yuzi-phone-form-disabled-text` / `--yuzi-phone-form-disabled-opacity` / `--yuzi-phone-form-focus-ring` / `--yuzi-phone-form-focus-ring-width` / `--yuzi-phone-form-focus-ring-offset` | 禁用态与键盘焦点环 |
| 原生控件配色 | `--yuzi-phone-native-control-color-scheme` | 下拉箭头、滚动条与原生 checkbox 浅深模式 |

- 宿主主题 `!important` 覆盖只能在外壳隔离层取回控制权（同时覆盖 `color`、`-webkit-text-fill-color`、`background-color`、`border-color`、`select option` 与 `::placeholder`），组件页只消费语义 token。
- 原生 `checkbox` 复用外壳恢复规则（`-webkit-appearance: checkbox`、`color-scheme`、`accent-color`）；自绘轨道开关不套用该规则。

## 主屏、玻璃材质、Dock 与灵动岛

| 区域 | token | 值 / 说明 |
| --- | --- | --- |
| 玻璃材质 | `--yuzi-phone-home-glass-border-width` / `--yuzi-phone-home-glass-border-color` / `--yuzi-phone-home-dock-glass-background` / `--yuzi-phone-home-dock-glass-blur` / `--yuzi-phone-shadow-medium` / `--yuzi-phone-home-status-glass-background` / `--yuzi-phone-home-status-glass-blur` / `--yuzi-phone-home-status-glass-saturation` / `--yuzi-phone-home-status-glass-shadow` | Dock 与状态卡共用细边框与 `backdrop-filter`，不增遮罩伪元素 |
| 主屏网格 | `--yuzi-phone-home-grid-columns` / `--yuzi-phone-home-grid-effective-columns` / `--yuzi-phone-home-grid-block-size` / `--yuzi-phone-home-grid-padding-inline` / `--yuzi-phone-home-grid-padding-top` / `--yuzi-phone-home-grid-column-gap` / `--yuzi-phone-home-grid-row-gap` / `--yuzi-phone-home-grid-first-row-badge-clearance` / `--yuzi-phone-home-grid-compact-padding-inline` | 默认 4 列，内屏 ≤`340px` 切 3 列 |
| 主屏图标与文字 | `--yuzi-phone-home-wallpaper-image` / `--yuzi-phone-home-app-slot-width` / `--yuzi-phone-home-app-icon-size` / `--yuzi-phone-home-app-icon-radius` / `--yuzi-phone-home-app-glyph-size` / `--yuzi-phone-home-app-glyph-weight` / `--yuzi-phone-home-app-label-color` / `--yuzi-phone-home-app-label-shadow` / `--yuzi-phone-home-app-label-line-height` / `--yuzi-phone-home-app-enter-duration` / `--yuzi-phone-home-app-press-scale` / `--yuzi-phone-home-badge-bg` / `--yuzi-phone-home-badge-fg` / `--yuzi-phone-home-qq-icon-start` / `--yuzi-phone-home-qq-icon-end` | 图标 `64px` / `21.875%`；文字图标共用 `.phone-dock-text-icon` 与 `--yuzi-phone-dock-text-icon-start/end` |
| 剧情状态卡 | `--yuzi-phone-home-status-offset` / `--yuzi-phone-home-status-inline-padding` / `--yuzi-phone-home-status-gap` / `--yuzi-phone-home-status-card-min-height` / `--yuzi-phone-home-status-card-padding-block` / `--yuzi-phone-home-status-card-padding-inline` / `--yuzi-phone-home-status-card-radius` | `76px` 最小高度 / `18px` 圆角 |
| Dock | `--yuzi-phone-home-dock-height` / `--yuzi-phone-home-dock-columns` / `--yuzi-phone-home-dock-icon-size` / `--yuzi-phone-home-dock-label-display` / `--yuzi-phone-home-dock-material-width` / `--yuzi-phone-home-dock-material-height` / `--yuzi-phone-home-dock-material-radius` / `--yuzi-phone-home-dock-compact-padding` / `--yuzi-phone-home-dock-settings/visualizer/database/fusion-start/end` | 4 槽 `64px` 本地矢量图标，隐藏可视标签保留无障碍名 |
| 主动请求灵动岛 | `.yuzi-phone-notch.is-proactive` + `--yuzi-phone-proactive-height`（`30px`）/ `--yuzi-phone-proactive-icon-size`（`20px`）/ `--yuzi-phone-proactive-icon-radius`（`6px`）/ `--yuzi-phone-proactive-padding-inline`（`8px`）/ `--yuzi-phone-proactive-dot-size` / `--yuzi-phone-proactive-dot-gap` / `--yuzi-phone-proactive-dot-duration` / `--yuzi-phone-proactive-dot-delay` / `--yuzi-phone-proactive-dot-opacity` | 外壳统一承载，低动态停用脉冲动画 |

## 设置分组列表与公共弹层（新功能美化先查这里）

设置二级页、通用表管理弹窗、变量管理弹窗与多平台配置页统一复用 iOS 分组列表与公共弹层，禁止另起平行样式体系。

实现入口：[`07-settings-grouped.css`](../styles/phone-base/07-settings-grouped.css)、[`07-settings-layers.css`](../styles/phone-base/07-settings-layers.css)、[`settings-layer.js`](../modules/settings-app/ui/settings-layer.js)、[`settings-controls.js`](../modules/settings-app/ui/settings-controls.js)。

| 类型 | 类名 / API | 用途 |
| --- | --- | --- |
| 页面骨架 | `.phone-ios-grouped-page` / `.phone-ios-group-header` / `.phone-ios-group`（`.is-scrollable`）/ `.phone-ios-group-footer` | 卡片外标题、圆角卡片、限高内滚（`--yuzi-settings-group-scroll-max-height` `320px`）、灰色说明 |
| 共用选人 | `.phone-people-entry` / `.phone-people-picker` / `.phone-people-options` / `.phone-people-check` | [五端与正文选人弹层](../modules/person-picker/sheet.js)复用搜索、分段、缩略图与开关，行按 `aria-pressed` 显示选中态，使用设置色与尺寸。 |
| 行 | `.phone-ios-row` + `.is-tappable` / `.is-action` / `.is-action.is-danger` / `.has-thumb` / `.is-block` / `.is-disabled` | 普通行、可点行（`.phone-ios-row-value` + `.phone-ios-row-chevron`）、整行动作、危险动作、带缩略图、块状表单、禁用态 |
| 行内元素 | `.phone-ios-row-label` / `.phone-ios-row-title` / `.phone-ios-row-sub` / `.phone-ios-badge`（`.is-muted` / `.is-danger`）/ `.phone-ios-thumb` / `.phone-ios-row-del` / `.phone-ios-row-empty`（`.is-danger`） | 标题、副标题、徽标、缩略图、行尾删除、空态/错误态 |
| 表单与操作 | `.phone-ios-field-label` / `.phone-ios-field`（`[aria-invalid="true"]`）/ `.phone-ios-search-row` / `.phone-ios-row-actions` / `.phone-ios-mini-btn`（`.is-danger`）/ `.phone-ios-row-issues` | 分组输入框、搜索行、紧凑操作按钮、可换行问题列表。页面与弹层的搜索框共用 [`iosSearchRow()`](../modules/settings-app/ui/ios-builders.js)，沿用外壳表单配色。 |
| 控件 | `.phone-ios-seg` / `.phone-ios-switch` / `.phone-ios-stepper`（`[data-settings-repeat]`、`.phone-ios-stepper-value.is-editable`）/ `.phone-ios-slider-row`（`.phone-ios-slider-value`）/ `.phone-ios-inline-input` / `.phone-ios-details` | 分段、开关、步进器（支持长按与弹层精确输入）、滑块、行内输入、折叠区；经 `bindSettingsGroupedControls()` 桥接隐藏原生字段 |
| 组合块 | `.phone-ios-icon-grid` + `.phone-ios-icon-cell`（`.is-custom` / `.is-match`）/ `.phone-ios-pack-head` / `.phone-ios-font-preview` / `.phone-ios-usage-bar` | 图标网格、资源包卡头、字体预览、容量条 |
| 悬浮按钮预览与角标 | `.phone-toggle-cover-preview` / `.phone-toggle-preview-shell` / `.phone-toggle-preview-button` / `.yuzi-phone-toggle-badge` / `.yuzi-phone-toggle.is-alert-bounce` | 消费 `--yuzi-phone-toggle-preview-size`、`--yuzi-settings-toggle-preview-*`、`--yuzi-phone-toggle-badge-*`、`--yuzi-phone-toggle-bounce-duration` |
| 通讯设置扩展类 | `.phone-comm-nav-pill` / `.phone-comm-num-input` / `.phone-comm-help-btn` / `.phone-comm-tip-panel` / `.phone-comm-sound-actions` / `.phone-comm-proactive-details` / `.phone-comm-lib-*` / `.phone-comm-sheet-actions` / `.phone-comm-tour-*` / `.phone-comm-guide-*` | 定义于 `07-settings-modern.css`，统一消费 `--yuzi-settings-*` token |
| 公共弹层与确认框 | `showSettingsOptionSheet()` / `showSettingsSheet()` / `showSettingsActionSheet()` / `showConfirmDialog()` / `showAlertDialog()` / `openImageCropDialog()` | 默认挂壳内临时层（`{ container }` 支持壳外挂载）；支持 `className` 映射子域配色（如 `.yuzi-qq-settings-layer`）与 `onClose` 租约释放 |

| token 组 | 覆盖内容 |
| --- | --- |
| `--yuzi-theme-group-*` → `--yuzi-settings-group-*` | 分组页底、卡片、分割线、按压底、分段选中底、危险色（昼夜成对） |
| `--yuzi-settings-row-*` / `--yuzi-settings-seg-*` / `--yuzi-settings-stepper-*` / `--yuzi-settings-switch-*` / `--yuzi-settings-slider-value-width` | 行与控件尺寸、排版 |
| `--yuzi-settings-icon-*` / `--yuzi-settings-thumb-*` / `--yuzi-settings-preview-*` / `--yuzi-settings-usage-*` | 图标网格、缩略图、预览块、容量条 |
| `--yuzi-settings-layer-*` / `--yuzi-settings-sheet-*` / `--yuzi-settings-action-*` / `--yuzi-settings-alert-*` | 遮罩、底部面板、操作菜单、确认框 |

## 通用表、审核、小剧场、正文对话与底部面板变量

| 模块 | 核心选择器 | 核心 token 与样式约束 |
| --- | --- | --- |
| **通用表 & 浮动按钮** | `.phone-entry-fab`（`.phone-list-fab` / `.phone-detail-fab`）、`.phone-generic-manage-menu`、`.phone-generic-manage-done`、`.phone-generic-list-preview`、`.phone-generic-detail-edit-actions` | `--yuzi-phone-list-fab-size`（`52px`）、`--yuzi-phone-list-fab-inset`（`18px`）、`--yuzi-phone-list-fab-icon-size`（`22px`）、`--yuzi-phone-list-fab-z-index`（`12`）、`--yuzi-generic-template-*`；FAB 不声明 `data-phone-bottom-bar` |
| **表格更新审核** | `.tur-page` / `.tur-field-label` | `--yuzi-table-review-change-gap`；窄屏 `≤420px` 自动纵排原值/现值 |
| **小剧场广场/论坛/直播** | `.yuzi-theater-live-stage-summary` / `.yuzi-theater-live-story-excerpt` / `.yuzi-theater-live-story-reader` | `--yuzi-theater-square-body-size/comment-line-height/comment-gap`、`--yuzi-theater-forum-nav-icon-size/social-icon-size/bar-label-*`、`--yuzi-theater-live-title-top/story-*/chat-*/reader-line-height` |
| **小剧场小日历** | `.phone-theater-calendar-page` / `.phone-theater-calendar-columns` / `.phone-theater-calendar-days` / `.phone-theater-calendar-day`（`.is-rest`）/ `.phone-theater-calendar-detail` | 颜色在 `00-theme-modes.css`（`--yuzi-theater-calendar-bg/card/wash/text/body-text/muted/accent/soft/weather-*/selected*`），尺寸在 `00-phone-tokens.css`（`--yuzi-theater-calendar-*`），随全局主题切换 |
| **小剧场系统商店** | `.yuzi-theater-shop` | `--yuzi-theater-shop-light-*` / `--yuzi-theater-shop-dark-*` 与 `--yuzi-theater-shop-*`；导航与确认框复用公共组件 |
| **正文对话气泡** | `.yuzi-body-settings` / `.yuzi-body-module*` / `.yuzi-body-dialogue`（`.is-editorial` / `.is-plain` / `.is-inline`）/ `.yuzi-body-avatar` / `.yuzi-body-bubble`（`.is-paired-bilingual`）/ `.yuzi-body-original` / `.yuzi-body-speaker` / `.yuzi-body-emotion` / `.yuzi-body-play` / `.yuzi-body-reroll` / `.yuzi-body-module-view` / `.yuzi-body-people-*` / `.yuzi-body-emotion-grid` | 颜色 `--yuzi-body-default-bubble/text/name`、`--yuzi-body-preview-background`、`--yuzi-body-avatar-background/foreground`、`--yuzi-body-emotion-color/ink-mix/fill-mix`、`--yuzi-body-name-color/text-color/bubble-color/quote-color`；参数 `--yuzi-body-font-size/name-size/line-height/width/spacing/avatar-size/avatar-radius/radius/padding-inline/quote-size`；独立美化模块隔离在各自 Shadow DOM（内置时间栏使用局部 `--yuzi-time-*`） |
| **底部可视化面板** | `.yuzi-bottom-root` / `.yuzi-bottom-panel` / `.yuzi-bottom-dock` / `.yuzi-bottom-content[data-beautified="true"]` / `.yuzi-bottom-delete-actions` / `.yuzi-bottom-icon` | `--yuzi-phone-bottom-opacity`、`--yuzi-phone-bottom-card-width`；切表使用 `data-staging="true"` + `inert` 同帧提交，贴边收起侧栏 `38px` |

## QQ Figma 应用与主题变量

QQ 内置图标统一走 [`modules/qq-v2/ui/figma-icons.js`](../modules/qq-v2/ui/figma-icons.js) 本地 SVG 工厂（`24×24`、`stroke-width: 1.8`、`currentColor`、`svg[data-qq-figma-icon]`）。组件样式只消费 `--yuzi-qq-*` 语义变量，浅色默认与 `[data-yuzi-phone-theme="dark"]` 覆盖一一对应；QQ 不自建主题开关，统一跟随小手机全局主题。

| 变量组 | 覆盖内容 |
| --- | --- |
| `--yuzi-qq-light-*` / `--yuzi-qq-dark-*` | 页面、卡片、输入区、弹窗、头像、图标、遮罩与气泡的主题原值（`--yuzi-qq-legacy-light-surface` 仅为旧别名，生产面统一用 `--yuzi-qq-*-surface` / `--yuzi-qq-*-content-surface`） |
| `--yuzi-qq-surface` / `--yuzi-qq-elevated` / `--yuzi-qq-deep-page` / `--yuzi-qq-subtle` / `--yuzi-qq-control` / `--yuzi-qq-input` | 当前主题下的层级表面与编辑/二级设置背景 |
| `--yuzi-qq-text` / `--yuzi-qq-muted` / `--yuzi-qq-icon` / `--yuzi-qq-line` | 正文、次要文字、图标和分隔线 |
| `--yuzi-qq-bubble-self` / `--yuzi-qq-bubble-other` / `--yuzi-qq-danger` | 消息气泡与危险态 |
| `--yuzi-qq-accent` / `--yuzi-qq-on-accent` | 当前用户占位头像与品牌强调色（不得与 NPC 占位头像混用） |
| `--yuzi-qq-avatar-surface` / `--yuzi-qq-avatar-ink` | NPC 占位头像（浅色 `#f2f3f5 / #cacaca`，深色 `#2c2d2e / #c6c6ca`） |
| `--yuzi-qq-header-*` / `--yuzi-qq-nav-*` / `--yuzi-qq-row-*` / `--yuzi-qq-message-*` / `--yuzi-qq-composer-*` / `--yuzi-qq-tool-*` / `--yuzi-qq-emoji-*` | 四栏根页、会话/联系人行、消息流、输入区、六工具（`--yuzi-qq-tool-interval: 40px` 仅由 `.yuzi-qq-tool-bar` 消费）与表情面板 |
| `--yuzi-qq-dialog-*` / `--yuzi-qq-overlay*` / `--yuzi-qq-jump-*` / `--yuzi-qq-swipe-*` / `--yuzi-qq-image-library-*` / `--yuzi-qq-picker-*` | 弹窗、锚定菜单（`--yuzi-qq-dialog-menu-icon-size: 20px`）、跳转气泡、左滑删除、图库自适应网格（`72px`）、人物选择（头像 `36px` / 勾 `22px`） |
| `--yuzi-qq-quoted-bubble-radius` / `--yuzi-qq-message-quote-*` / `--yuzi-qq-send-switch-*` / `--yuzi-qq-private-stop-*` / `--yuzi-qq-private-voice-*` | 引用气泡、可选发送键（纸飞机/终止键互斥）、语音气泡（`.yuzi-qq-voice-play` / `.yuzi-qq-voice-spinner` / `.is-expanded` / `.is-playing` / `.is-loading`） |

**响应式与可访问性契约**：`--yuzi-qq-readable-text-scale` 继承 `--yuzi-phone-readable-text-scale`，`--yuzi-qq-reduced-transition` 为低动态即时动效 token（`0ms`）。`200-400px` 的超窄手机壳保留四栏和输入工具横向可滚动访问；`800-1200px` 宽屏保持全宽单列，不锁在 `402px` 窄栏也不拆双列；`超窄`、基准和宽屏均禁止散写硬编码字号或颜色补救。

### QQ Figma 02 实测映射（生产权威）

| Figma 02 节点 | 浅/深区域 | 生产 selector | token 组 |
| --- | --- | --- | --- |
| `96:225 / 233:430` | QQ 浅深总区 | `.yuzi-qq-app`、`.yuzi-qq-list-sheet`、`.yuzi-qq-nav` | `--yuzi-qq-*-page` / `surface` / `list-surface` / `tab-surface` |
| `195:3310 / 233:466` | 消息根页（头 `195:3402`，区 `195:3334`，Tab `195:3311`） | `.yuzi-qq-message-root-view`、`.yuzi-qq-identity-header`、`.yuzi-qq-nav` | `--yuzi-qq-root-*` / `--yuzi-qq-list-*` / `--yuzi-qq-nav-*` |
| `131:2570 / 276:957` | 联系人根页 | `.yuzi-qq-contact-root-view`、`.yuzi-qq-contact-row` | `--yuzi-qq-list-surface` / `--yuzi-qq-conversation-*` |
| `130:2095 / 233:732` | 聊天页（头 `130:2096`，流 `130:2110`，输入 `130:2211`） | `.yuzi-qq-chat-header`、`.yuzi-qq-message-stream`、`.yuzi-qq-composer` | `--yuzi-qq-chat-*` / `--yuzi-qq-bubble-*` / `--yuzi-qq-composer-*` / `--yuzi-qq-tool-*` |
| `177:1383 / 233:1072` | 人物资料 | `.yuzi-qq-profile-sheet`、`.yuzi-qq-profile-action-bar` | `--yuzi-qq-profile-*` |
| `177:1529 / 233:1118` | 编辑资料 | `.yuzi-qq-profile-editor-sheet`、`.yuzi-qq-field` | `--yuzi-qq-editor-group-*`（`14px` 圆角） |
| `177:1183 / 233:1201` | 添加菜单 | `.yuzi-qq-message-add-menu` | `--yuzi-qq-dialog-menu-*` / `--yuzi-qq-dialog-surface` |
| `130:2411 / 131:2415` | 跳转气泡与未读 chip | `.yuzi-qq-jump-bubble`、`.yuzi-qq-badge` | `--yuzi-qq-jump-*` / `--yuzi-qq-unread` |
| `279:4682 / 279:4753` | 设置一级与二级 | `.yuzi-qq-settings-root-sheet`、`.yuzi-qq-settings-detail-sheet` | `--yuzi-qq-settings-root-*` / `--yuzi-qq-settings-detail-*`（`27px` 圆角） |
| `407:641 / 407:1786` | 删除弹窗与左滑删除 | `.yuzi-qq-dialog`、`.yuzi-qq-swipe-row` | `--yuzi-qq-dialog-*` / `--yuzi-qq-swipe-*` |

## 多平台通讯 App 与跨端聊天扩展

四端共用 [聊天布局](../styles/phone-base/12-chat-shared.css)。布局读取 `--yuzi-chat-*`，平台样式提供默认颜色和夜间颜色。写宿主 CSS 时，在对应的 App 根节点或独立弹层根节点设置平台变量。共享变量在根节点解析，给子元素单独改平台变量不一定会影响已继承的颜色。

| 用途 | 共享变量后缀 | 平台变量后缀（前缀见下表） |
| --- | --- | --- |
| 页面、内容底色 | `bg`、`surface` | 同名 |
| 主文字、次文字、弱提示 | `text`、`text-secondary`、`text-muted` | 同名 |
| 自己及对方的气泡和文字 | `bubble-self`、`bubble-self-text`、`bubble-other`、`bubble-other-text` | 同名 |
| 聊天室底色 | `room-bg` | 微信用 `bg`，其余用 `chat-bg` |
| 输入栏底色 | `composer-bg` | KakaoTalk 用 `composer-glass`，其余同名 |

例如同时调整微信内页和独立弹层的主文字颜色，可在宿主样式中写 `.yuzi-wx-app, .yuzi-wx-layer { --yuzi-wx-text: #25364A; }`。夜间模式单独配色时，选择器应匹配当前主题并留意优先级。LINE 主题小铺会在聊天室局部覆盖气泡和背景。工坊的 QQ 主题只作用于 QQ，无法通过这组变量改其他 App。

微信、LINE、WhatsApp 与 KakaoTalk 与 QQ 并列，共享 `qq-v2` 领域仓储、媒体租约与世界书同步，按 `conversation.platform` 隔离会话、联系人与角标。样式由 [`01-phone-base.css`](../styles/01-phone-base.css) 引入，全部自定义属性使用 `--yuzi-*` 命名空间，并响应 `[data-yuzi-phone-theme="dark"]` 与 `--yuzi-phone-home-region-background`：

| 样式表 | 根作用域 / 类前缀 | 变量前缀与覆盖内容 |
| --- | --- | --- |
| [`12-wechat-app.css`](../styles/phone-base/12-wechat-app.css) | `.yuzi-wx-app` / `.yuzi-wx-*` | `--yuzi-wx-*`（浅/深色微信页面、导航、底栏、圆角方形与群宫格头像、气泡、转账卡、引用条、操作浮窗、视差推屏与左滑返回） |
| [`13-line-app.css`](../styles/phone-base/13-line-app.css) | `.yuzi-ln-app` / `.yuzi-ln-*` | `--yuzi-ln-*`（浅/深色 LINE 页面、天蓝聊天室、圆形与四分圆群头像、胶囊筛选、双向滑动、已读/时间堆叠与贴图面板） |
| [`14-whatsapp-app.css`](../styles/phone-base/14-whatsapp-app.css) | `.yuzi-wa-app` / `.yuzi-wa-*` | `--yuzi-wa-*`（浅/深色 WhatsApp 页面、五底栏、大标题搜索与筛选胶囊、涂鸦聊天背景、双勾回执、语音波形与双向滑动） |
| [`15-kakaotalk-app.css`](../styles/phone-base/15-kakaotalk-app.css) | `.yuzi-kt-app` / `.yuzi-kt-*` | `--yuzi-kt-*`（浅/深色 KakaoTalk 页面、黄/棕品牌色与多色聊天底、40% 圆角超椭圆头像、玻璃输入栏、未读数字与 KakaoPay/OpenChat 卡片） |
| [`16-chat-ux-extensions.css`](../styles/phone-base/16-chat-ux-extensions.css) | `.yuzi-ux-*` / `.yuzi-pf-*` | 跨平台共享聊天扩展（语音/视频通话遮罩、社交动态流与发帖弹窗、收藏/Keep、位置/礼物卡、LINE 主题预设、AI 生图按钮、媒体灯箱、`给正文看` 多选面板、顶部加载更早消息、批量请求回复、离线暂存条、表情包网格、纯装饰态 `.is-inert-decor`）；扩展专用属性保留 `--yuzi-pf-*` / `--yuzi-feed-*` 命名空间 |
