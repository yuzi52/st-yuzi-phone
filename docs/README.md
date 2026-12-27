# docs/

玉子手机扩展的开发参考文档目录。运行时不需要这里的任何文件——这些都是给开发者维护扩展时用的资料。

## 入口

- [`.arch/context.mmd`](../.arch/context.mmd) — 可视化架构图总入口（`.arch/` 共含 8 张 `.mmd` 架构图：[`context.mmd`](../.arch/context.mmd)、[`flow-lifecycle.mmd`](../.arch/flow-lifecycle.mmd)、[`flow-table-pipeline.mmd`](../.arch/flow-table-pipeline.mmd)、[`impl/seq-derived-fields.mmd`](../.arch/impl/seq-derived-fields.mmd)、[`body-dialogue/flow.mmd`](../.arch/body-dialogue/flow.mmd)、[`qq-v2/context.mmd`](../.arch/qq-v2/context.mmd)、[`qq-v2/impl/seq-worldbook-sync.mmd`](../.arch/qq-v2/impl/seq-worldbook-sync.mmd)、[`qq-v2/impl/state-scope-session.mmd`](../.arch/qq-v2/impl/state-scope-session.mmd)）。
- [`architecture-guide.md`](./architecture-guide.md) — 玉子手机当前稳定架构事实、模块边界、调用链与新增功能检查清单。
- [`../CONTEXT.md`](../CONTEXT.md) — 统一领域词典与硬业务边界。
- [`phone-ui-variables.md`](./phone-ui-variables.md) — 小手机公共视觉 token、主界面 Figma 映射与禁止硬编码规则。
- [`content-preset-authoring-handoff.md`](./content-preset-authoring-handoff.md) — 内容预设作者交接与公开能力同步规则。
- [`review-issue-ledger.md`](./review-issue-ledger.md) — 1.4.0–1.4.2 工程结构审查历史台账。
- [`../BUILD.md`](../BUILD.md) — 构建、检查、发布与 `dist/` 提交规则。
- [`reference/`](./reference) — SillyTavern 宿主、数据库 API、模板语法和数据样本参考资料。
- **QQ 与多平台聊天页面显示问题**：QQ 从 [`renderPage()`](../modules/qq-v2/ui/app.js) 找对应页面（聊天看 `renderChat()`，联系人看 `renderContactsRoot()`）；微信 / LINE / WhatsApp / KakaoTalk 对应 `modules/qq-v2/ui/{wechat,line,whatsapp,kakaotalk}-app.js`，跨端共享交互与媒体租约见 [`platform-chat-core.js`](../modules/qq-v2/ui/platform-chat-core.js)。

> **AI 检索忽略目录**：排查运行时源码时忽略 `dist/`（构建产物）、`docs/图片与前端知识库/`（外部参考代码）、`.scratch/`（历史访谈草稿）；除非任务明确涉及美化制作工作台，也不要将 `玉子美化/` 混入扩展运行时上下文。

## 表格显示：按问题找源码

- **通用表搜索时，中文还在选词就开始筛选，或光标跳动**：查[输入处理](../modules/table-viewer/list-page-controller.js)的 `handleListSearch()` 和 `restoreSearchSelection()`；[列表搜索检查](../scripts/check-table-viewer-list-search-contract.cjs)覆盖这两种情况。
- **通用表搜出的行不对，或审核筛选、排序不对**：查 [`buildGenericListPageViewModel()`](../modules/table-viewer/list-page-renderer.js)；它先筛选，再按 `listSortDescending` 决定是否反转。
- **手机与底部面板的正倒序不一致，或重开后排序未保留**：查[共享排序设置](../modules/settings/table-sort.js)。两边都按物理表键 `sheetKey` 用 `isTableSortDescending()` 读取、`setTableSortDescending()` 保存。
- **酒馆聊天区的底部可视化面板**：表格更新后面板没刷新，查 [`refreshTableData()`](../modules/bottom-visualization/runtime.js)；默认卡片显示哪些列、如何跳过空值，查 [`buildTableCardsHtml()`](../modules/bottom-visualization/view.js)。
- **底部“审核”没显示本楼更新**：手机审核页正常时，看[底部面板](../modules/bottom-visualization/runtime.js)里的 `subscribeReviewState()` 回调；两处都没更新，再查[审核服务](../modules/table-update-review/service.js)是否调用了 `setReviewState()`。
- **手机表格的美化没生效**：工坊绑定的内容预设没有显示，查[内容预设渲染](../modules/content-presets/renderer.js)；内置或历史模板选错了，查[通用表模板匹配](../modules/phone-beautify-templates/matcher.js)。
- **列表标题或摘要取错列**：从 [`buildGenericRowViewModel()`](../modules/table-viewer/row-view-model.js) 看它用了哪个字段，以及没匹配到字段时如何选值。
- **调整默认布局或字段候选名**：改[通用模板默认值](../modules/phone-beautify-templates/defaults/generic-field-bindings.js)，模板和查看器共用这一份。若是某个模板的自定义值没有生效，再看 [`createGenericTemplateStylePayload()`](../modules/table-viewer/generic-style-payload.js)。
- **新增一行后没有显示**：先在[新增弹窗](../modules/table-viewer/add-row-modal.js)看 `reconcileInsertedRow()` 如何核对数据库实际返回的行数；若写入本身就失败，再查 [`insertTableRow()`](../modules/phone-core/data-api/table-repository.js)。
- **通用表列表刷了两次**：新增后看[新增弹窗](../modules/table-viewer/add-row-modal.js)；外部更新看[通用表运行时](../modules/table-viewer/generic-runtime.js)的 `handleTableUpdate()`，从详情返回看同文件的 `render()`。
- **新增或编辑时下拉选项不对**：两处共用[字段映射](../modules/table-viewer/ddl-field-metadata.js)，先查 `resolveDdlFieldMetadata()` 读到了哪份表定义。
- **批量删除后勾选了错误的行**：在[通用表删除控制器](../modules/table-viewer/row-delete-controller.js)查 `deleteRowsFromList()` 和 `remapRemainingRowIndexes()`；如果数据库返回的已删行就不对，再查 [`deleteTableRowsBatch()`](../modules/phone-core/data-api/table-repository.js)。

## reference/ 子目录

| 文件 | 性质 | 用途 |
|---|---|---|
| [`reference/API_DOCUMENTATION.md`](./reference/API_DOCUMENTATION.md) | 神·数据库 shujuku 外部 API 文档 | 对照 `window.AutoCardUpdaterAPI` 的表格、世界书、锁、AI 调用和预设 API 契约 |
| [`reference/sillytavern-api.txt`](./reference/sillytavern-api.txt) | SillyTavern 宿主接口速查 | 调用 SillyTavern `getContext` / `getRequestHeaders` / `extension_settings` 等 API 时查阅 |
| [`reference/architecture-notes.md`](./reference/architecture-notes.md) | SillyTavern 项目架构详细说明 | 排查路由、事件总线、消息流相关问题时查阅 |
| [`reference/syntax-reference.md`](./reference/syntax-reference.md) | 模板变量与条件表达式语法参考 | 编写或调试数据库模板变量、条件表达式和 `<if>` 标签时查阅 |
| [`reference/自定义表建表指南.md`](./reference/自定义表建表指南.md) | 自定义表结构参考 | 设计或解释用户自定义表结构时查阅 |
| [`reference/theater-scene-extension-spec.md`](./reference/theater-scene-extension-spec.md) | 小剧场 scene 扩展规范 | 新增 theater scene 时查阅 scene contract、删除规则和样式入口 |
| [`reference/builtin-theater-beautify.md`](./reference/builtin-theater-beautify.md) | 内置小剧场美化说明 | 查阅内置广场、论坛、直播、日记、日历美化的字段、存储与测试入口 |
| [`reference/merged-template-sample.json`](./reference/merged-template-sample.json) | 物品表字段样例 | 通用表新增或编辑时，若“类型”或“品质”的下拉选项不对，可对照样例里的建表语句（DDL）和[字段控件检查](../scripts/check-generic-ddl-field-controls.cjs) |
| [`reference/table-source-format.md`](./reference/table-source-format.md) | 表格 Markdown 事实源格式 | 维护 `tables/sources/**` 并合成 `tables/generated/**.json` 时查阅 |
| [`reference/全屏透明浮层美化方法总结.md`](./reference/全屏透明浮层美化方法总结.md) | 早期外部弹幕脚本调研笔记（历史参考） | 了解酒馆正文上方透明覆盖层的基本思路；当前实现以 `modules/fullscreen-overlay/` 为准 |

## 与 plans/ 的关系

- [`docs/`](.)：稳定事实参考——**当前代码怎么工作**、**宿主和数据库 API 怎么调用**、**新增功能必须遵守什么边界**。
- [`plans/`](../plans)：演进规划——**接下来怎么改**、**为什么这么改**、**哪些事项尚未落地**。

每次新增或修订稳定事实参考类文档放入 [`docs/`](.)；每次新增重构或优化方案放入 [`plans/`](../plans)。未实施的计划不写入 [`architecture-guide.md`](./architecture-guide.md)，已实施且会影响后续维护的稳定结论必须同步进入 [`.arch/`](../.arch/context.mmd)、[`architecture-guide.md`](./architecture-guide.md) 或对应 [`reference/`](./reference) 文档。
