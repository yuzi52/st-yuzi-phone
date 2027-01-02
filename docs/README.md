# docs/

玉子手机的开发参考。先按问题找源码，再查相关架构图和约束。

## 入口

- 从[全局架构图](../.arch/context.mmd)进入[启停与切聊](../.arch/flow-lifecycle.mmd)、[表格流水线](../.arch/flow-table-pipeline.mmd)、[派生调度](../.arch/impl/seq-derived-fields.mmd)、[工坊预设](../.arch/content-presets/context.mmd)、[小剧场](../.arch/phone-theater/context.mmd)、[全屏浮层](../.arch/fullscreen-overlay/context.mmd)、[AI 生图](../.arch/image-generation/context.mmd)、[正文气泡](../.arch/body-dialogue/flow.mmd)或[设置中心](../.arch/settings/context.mmd)。
- 聊天域看 [QQ 模块图](../.arch/qq-v2/context.mmd)、[作用域会话](../.arch/qq-v2/impl/state-scope-session.mmd)与[世界书投影](../.arch/qq-v2/impl/seq-worldbook-sync.mmd)。
- [架构指南](./architecture-guide.md)记录跨模块约束与存储归属。[领域词典](../CONTEXT.md)记录产品术语。
- [UI 变量](./phone-ui-variables.md)说明公共样式与控件。[作者交接](./content-preset-authoring-handoff.md)说明公开美化能力如何同步。
- [构建指南](../BUILD.md)说明检查、打包和发布。[审查台账](./review-issue-ledger.md)保留历史记录。
- [共享值转换工具](../modules/utils/value-coercion.js)提供文本、数组、对象与整数的归一化。

> 日常源码检索跳过 `dist/`、`docs/图片与前端知识库/`、`.scratch/` 和 `docs/reference/`。需要核对宿主或模板约定时按下文索引查参考文件。`玉子美化/` 仅在制作工作台相关任务中查阅。

## QQ 与多平台聊天

以下路径从 [`modules/qq-v2/`](../modules/qq-v2/) 开始。先在 [QQ 模块图](../.arch/qq-v2/context.mmd) 确认职责，再按问题跳到源码。

| 现象或任务 | 从这里查 |
|---|---|
| 页面跳转、返回、换页闪烁 | [页面装配与渲染](../modules/qq-v2/ui/app.js) 的 `renderPage()`、[顶栏构建](../modules/qq-v2/ui/app-headers.js)、[事件派发](../modules/qq-v2/ui/app-events.js)、[页面快照](../modules/qq-v2/ui/view-snapshot-cache.js) |
| 菜单位置、Esc、焦点恢复 | [QQ 弹层](../modules/qq-v2/ui/overlays.js)、[聊天弹窗](../modules/qq-v2/ui/chat-dialogs.js)，其他平台看[公共弹层](../modules/qq-v2/ui/platform-shell-kit.js)与[公共弹窗](../modules/qq-v2/ui/platform-dialogs-kit.js) |
| 联系人、邀请、群管理 | [好友和群操作](../modules/qq-v2/ui/contact-actions.js)、[人物和会话资料](../modules/qq-v2/ui/profile-pages.js)、[资料选图](../modules/qq-v2/ui/profile-images.js) |
| 列表分组、时间、未读、滚动锚点 | [列表模型](../modules/qq-v2/ui/conversation-model.js)（含 QQ/微信通讯录拼音分组） |
| 普通列表、助手或添加好友 | [会话查询](../modules/qq-v2/application/facade.js)隔离陪聊，[仓储](../modules/qq-v2/domain/repository.js)先筛选再取摘要。通讯录保留群聊，[选群成员](../modules/qq-v2/ui/contact-actions.js)只取 QQ 私聊，[迁移好友](../modules/qq-v2/ui/platform-chat-core.js)按真名跨平台查私聊 |
| 未读角标或通知不对 | [主屏角标](../modules/phone-home/qq-unread.js)排除静音，[四端列表](../modules/qq-v2/ui/platform-chat-core.js)保留各平台规则。[主动通知](../modules/fullscreen-overlay/sources/qq.js)按事件编号批量取会话，手动测试仍从全部普通会话挑选 |
| 左滑误触或失效 | [指针处理和会话删除](../modules/qq-v2/ui/conversation-swipe.js)、[消息引用](../modules/qq-v2/ui/message-swipe.js) |
| 输入、气泡和头像 | [输入与多选](../modules/qq-v2/ui/chat-composer.js)、[消息流](../modules/qq-v2/ui/message-stream.js)、[头像和装饰](../modules/qq-v2/ui/chat-visuals.js) |
| 图库缩略图、选图弹层 | [QQ 图片资料](../modules/qq-v2/ui/image-library.js)、[资料选图](../modules/qq-v2/ui/profile-images.js)、[四端选图](../modules/qq-v2/ui/platform-chat-core.js)、[通讯设置](../modules/settings-app/pages/comm-settings.js)、[正文选图](../modules/settings-app/pages/body-dialogue.js)共用 [createLibraryLoader](../modules/utils/observers.js) |
| 生成图片、播放语音、释放临时地址 | [单条任务](../modules/qq-v2/ui/message-tasks.js)、[界面缓存与释放](../modules/qq-v2/ui/render-lease-coordinator.js)、[临时地址租约](../modules/qq-v2/application/render-leases.js) |
| 语音生成、试听、音色包 | [语音运行时](../modules/qq-v2/application/voice-runtime.js)、[预设事务](../modules/qq-v2/application/voice-preset-transaction.js) |
| QQ 设置 | [设置页](../modules/qq-v2/ui/settings-pages.js)、[表单控件](../modules/qq-v2/ui/settings-controls.js)、[校验与保存](../modules/qq-v2/ui/settings-model.js) |
| 微信、LINE、WhatsApp、KakaoTalk | 平台专属页在 `ui/{wechat,line,whatsapp,kakaotalk}-app.js`。共用[页面引擎](../modules/qq-v2/ui/platform-app-engine.js)、[聊天室与聊内搜索](../modules/qq-v2/ui/platform-chat-room.js)、[公共弹窗](../modules/qq-v2/ui/platform-dialogs-kit.js)和[布局](../styles/phone-base/12-chat-shared.css) |
| 切聊、请求、通话、动态与世界书 | [通讯路由](../modules/qq-v2/ui/route-lifecycle.js)、[请求队列](../modules/qq-v2/request/service.js)、[主动调度](../modules/qq-v2/application/runtime-proactive-scheduler.js)、[通话与动态](../modules/qq-v2/application/runtime-call-social.js)、[媒体流水线](../modules/qq-v2/application/runtime-media-pipeline.js)、[世界书投影](../modules/qq-v2/worldbook/projection-service.js)与[辅助条目](../modules/qq-v2/application/runtime-auxiliary-worldbook.js) |
| 领域仓储与聊天存储 | [仓储装配](../modules/qq-v2/domain/repository.js)（[归一化](../modules/qq-v2/domain/repository-normalization.js)·[按会话索引查询](../modules/qq-v2/domain/repository-queries.js)·[事务变更](../modules/qq-v2/domain/repository-mutations.js)）、[v4 分片仓储](../modules/qq-v2/storage/state-store.js)、[交互状态](../modules/qq-v2/storage/ux-state-store.js) |

## QQ 性能与数据一致性

| 场景 | 入口 | 回归检查 |
|---|---|---|
| 打开、关闭会话与切聊 | [门面](../modules/qq-v2/application/facade.js)获取聊天上下文，[运行时](../modules/qq-v2/application/production-runtime.js)校验当前会话 | [生产运行时](../scripts/check-qq-v2-production-runtime-contract.cjs) |
| 待回复、重试与取消 | [请求队列](../modules/qq-v2/request/service.js)读取 `getPendingReplyState` 摘要，实际生成时取完整历史。判定规则见 [isPendingUserMessage](../modules/qq-v2/domain/message-semantics.js) | [手动请求](../scripts/check-qq-v2-request-contract.cjs) |
| 回复提交与未读数 | [动作校验](../modules/qq-v2/protocol/action-service.js)传入当前打开会话的查询方法。[仓储](../modules/qq-v2/domain/repository.js)在 `applyActionBatch` 内校验回复边界并更新未读数 | [动作批次](../scripts/check-qq-v2-action-service-contract.cjs)、[未读](../scripts/check-qq-v2-production-runtime-contract.cjs) |
| 主动消息、跨会话记忆、动态 | [候选会话](../modules/qq-v2/proactive/service.js)与[按会话读取历史](../modules/qq-v2/domain/repository.js) | [主动消息](../scripts/check-qq-v2-proactive-contract.cjs) |
| 正文漏计、重复计数或混入隐藏消息 | [宿主正文](../modules/qq-v2/host/adapter.js)、[有效回复判定](../modules/qq-v2/domain/message-semantics.js)、[请求正文](../modules/qq-v2/prompt/materializer.js) | [正文事件](../scripts/check-qq-v2-host-contract.cjs)、[主动计数](../scripts/check-qq-v2-production-runtime-contract.cjs) |
| 设置页加载预设、保存后选中错误 | [预设页共用流程](../modules/settings-app/pages/preset-editor.js)、[按类别读取](../modules/qq-v2/application/production-runtime.js) 的 `listSharedResources` | [按需读取](../scripts/check-qq-query-performance-contract.cjs)、[指令编辑](../scripts/check-ai-instruction-preset-page-behavior.cjs) |
| 指令输入、未保存提示或回复选项 | [指令页](../modules/settings-app/pages/ai-instruction-presets.js)输入时只读当前卡片。手机和 QQ 共用[设置选项](../modules/qq-v2/ui/settings-model.js)，选择预设只取编号和名称 | [指令编辑](../scripts/check-ai-instruction-preset-page-behavior.cjs)、[通讯设置](../scripts/check-qq-global-settings-contract.cjs) |
| 首次并发读取与事务隔离 | [分片仓储](../modules/qq-v2/storage/state-store.js) | [分片读取](../scripts/check-qq-v2-state-store-slice-perf.cjs) |
| 通讯设置与音色绑定 | [领域仓储](../modules/qq-v2/domain/repository.js) 的 `settingsOnly` 只取设置，`contextOnly` 保留人物和会话，默认读取完整作用域。音色设置与聊天页共用 `voiceProfiles` | [查询性能](../scripts/check-qq-query-performance-contract.cjs)、[音色绑定](../scripts/check-qq-voice-synthesis-contract.cjs) |
| 图库白图、预加载或离页后仍在读取 | [加载工具](../modules/utils/observers.js)按各页滚动范围排队，每个视图最多同时读四项。[QQ 页面](../modules/qq-v2/ui/app.js)恢复后重新监听，[界面缓存](../modules/qq-v2/ui/render-lease-coordinator.js)回收闲置地址 | [图库加载](../scripts/check-qq-image-library-lazy-load-contract.cjs)、[图片回收](../scripts/check-qq-render-lease-coordinator.cjs) |
| 正文选图缺少新素材 | [正文资源](../modules/body-dialogue/resources.js)通过 [readSharedResources](../modules/qq-v2/storage/state-store.js) 读取最新共享记录，再按分区筛选。仅预览或选中时取原图 | [跨连接读图](../scripts/check-qq-v2-state-store-slice-perf.cjs) |
| 校准头像框或套装引用丢失 | [手机图片资料页](../modules/settings-app/pages/comm-settings.js) 从预览读取当前变换，[仓储](../modules/qq-v2/domain/repository.js) 的 `updateAvatarFrameTransform` 只更新原素材的位置和缩放 | [图片资料包与校准](../scripts/check-qq-image-library-pack-contract.cjs) |
| 删除、撤回与媒体回收 | [领域仓储](../modules/qq-v2/domain/repository.js) 的 `deleteMessages`、`removeUnreferencedAssets` | [会话删除](../scripts/check-qq-conversation-delete-contract.cjs)、[媒体存储](../scripts/check-qq-media-storage-contract.cjs) |

## 表格显示：按问题找源码

- **小剧场首屏或配图不对**，从[表格目录](../modules/table-navigation/catalog.js)到[场景分流](../modules/phone-theater/render.js)。[内置页](../modules/phone-theater/builtin/runtime.js)按表更新显示，[图片控制](../modules/phone-theater/builtin/image-controller.js)在生成时核对最新内容。见[行为检查](../scripts/check-theater-builtin-behavior.cjs)。
- **小剧场模板删除**看[确认与离页](../modules/phone-theater/interactions.js)、[删除前核对](../modules/phone-theater/delete-service.js)和[部分失败检查](../scripts/check-theater-delete-concurrency.cjs)。内置页的「编辑原表」进入[通用表删除](../modules/table-viewer/row-delete-controller.js)。

- **通用表搜索时，中文还在选词就开始筛选，或光标跳动**：查[输入处理](../modules/table-viewer/list-page-controller.js)的 `handleListSearch()` 和 `restoreSearchSelection()`；[列表搜索检查](../scripts/check-table-viewer-list-search-contract.cjs)覆盖这两种情况。
- **通用表搜出的行不对，或审核筛选、排序不对**：查 [`buildGenericListPageViewModel()`](../modules/table-viewer/list-page-renderer.js)；它先筛选，再按 `listSortDescending` 决定是否反转。
- **手机与底部面板的正倒序不一致，或重开后排序未保留**：查[共享排序设置](../modules/settings/table-sort.js)。两边都按物理表键 `sheetKey` 用 `isTableSortDescending()` 读取、`setTableSortDescending()` 保存。
- **酒馆聊天区的底部可视化面板**：表格更新后面板没刷新，查 [`refreshTableData()`](../modules/bottom-visualization/runtime.js)；默认卡片显示哪些列、如何跳过空值，查 [`buildTableCardsHtml()`](../modules/bottom-visualization/view.js)。
- **底部“审核”没显示本楼更新**：手机审核页正常时，看[底部面板](../modules/bottom-visualization/runtime.js)里的 `subscribeReviewState()` 轻量回调（仅审核页按需读取状态）；两处都没更新，再查[审核服务](../modules/table-update-review/service.js)是否调用了 `setReviewState()`。
- **手机表格的美化没生效**：工坊绑定的内容预设没有显示，查[内容预设渲染](../modules/content-presets/renderer.js)；内置或历史模板选错了，查[通用表模板匹配](../modules/phone-beautify-templates/matcher.js)。
- **列表标题或摘要取错列**：从 [`buildGenericRowViewModel()`](../modules/table-viewer/row-view-model.js) 看它用了哪个字段，以及没匹配到字段时如何选值。
- **调整默认布局或字段候选名**：改[通用模板默认值](../modules/phone-beautify-templates/defaults/generic-field-bindings.js)，模板和查看器共用这一份。若是某个模板的自定义值没有生效，再看 [`createGenericTemplateStylePayload()`](../modules/table-viewer/generic-style-payload.js)。
- **新增一行后没有显示**：先在[新增弹窗](../modules/table-viewer/add-row-modal.js)看 `reconcileInsertedRow()` 如何核对数据库实际返回的行数；若写入本身就失败，再查 [`insertTableRow()`](../modules/phone-core/data-api/table-repository.js)。
- **通用表列表刷了两次**：新增后看[新增弹窗](../modules/table-viewer/add-row-modal.js)；外部更新看[通用表运行时](../modules/table-viewer/generic-runtime.js)的 `handleTableUpdate()`，从详情返回看同文件的 `render()`；批量删除收尾看[列表控制器](../modules/table-viewer/list-page-controller.js)与[状态批处理](../modules/table-viewer/state.js)。
- **新增或编辑时下拉选项不对**：两处共用[字段映射](../modules/table-viewer/ddl-field-metadata.js)，先查 `resolveDdlFieldMetadata()` 读到了哪份表定义。
- **删除模式勾选或搜索变慢**：查[列表筛选](../modules/table-viewer/list-page-renderer.js)的 `visitVisibleRows()` 和[勾选处理](../modules/table-viewer/list-page-controller.js)。
- **批量删除后勾选了错误的行**：在[通用表删除控制器](../modules/table-viewer/row-delete-controller.js)查 `deleteRowsFromList()` 和 `remapRemainingRowIndexes()`；如果数据库返回的已删行就不对，再查 [`deleteTableRowsBatch()`](../modules/phone-core/data-api/table-repository.js)。

## 其他核心域：按问题找源码

| 问题 | 源码入口 |
| --- | --- |
| 设置跳转或离页清理 | [设置路由](../modules/settings-app/render.js)、[页面清理](../modules/settings-app/page-runtime.js) |
| 设置共用控件与弹层 | [iOS 行构建](../modules/settings-app/ui/ios-builders.js)、[页面辅助](../modules/settings-app/ui/page-helpers.js)、[弹层托管](../modules/settings-app/ui/settings-layer.js) |
| 设置子页 | [外观](../modules/settings-app/pages/appearance.js)、[通讯](../modules/settings-app/pages/comm-settings.js)、[生图](../modules/settings-app/pages/image-generation.js)、[正文气泡](../modules/settings-app/pages/body-dialogue.js) |
| 设置保存与迁移 | [设置模型](../modules/settings/schema.js)、[持久化](../modules/settings/persistence.js) |
| 正文流式显示、双语、模块和时间条 | [总控](../modules/body-dialogue/runtime.js)、[气泡渲染](../modules/body-dialogue/renderer.js)、[美化模块](../modules/body-dialogue/beautify-modules.js)、[时间条](../modules/body-dialogue/time-bar.js) |
| 正文朗读、预生成、重新生成 | [语音](../modules/body-dialogue/voice.js) |
| 正文人物库与导包 | [主世界书投影](../modules/body-dialogue/worldbook.js)、[仓储](../modules/body-dialogue/repository.js)、[人物包](../modules/body-dialogue/people-pack.js) |
| 全屏浮层启停、审核触发与排队 | [浮层生命周期](../modules/fullscreen-overlay/layer-runtime.js)、[审核结果](../modules/fullscreen-overlay/review-result-coordinator.js)、[调度](../modules/fullscreen-overlay/scheduler.js) |
| 全屏弹幕与表格弹窗 | [来源目录](../modules/fullscreen-overlay/source-catalog.js)、[弹幕](../modules/fullscreen-overlay/renderers/scrolling-barrage.js)、[表格弹窗](../modules/fullscreen-overlay/renderers/table-popup.js)、[行内弹窗](../modules/fullscreen-overlay/renderers/inline-table-popup.js) |
| 工坊导入、导出和绑定 | [工坊操作](../modules/content-presets/workshop-service.js)、[仓储事务](../modules/content-presets/repository.js) |
| 内容预设显示与生图 | [页面](../modules/content-presets/renderer.js)、[浮层](../modules/content-presets/overlay-renderer.js)、[QQ 皮肤](../modules/content-presets/qq-skin.js)、[生图动作](../modules/content-presets/image-actions.js) |
| AI 生图请求 | [入口](../modules/image-generation/runtime.js)、[编排](../modules/image-generation/orchestration.js)、[生成服务](../modules/image-generation/service.js) |
| 角色映射与提示词翻译 | [映射](../modules/image-generation/character-mapping.js)、[翻译](../modules/image-generation/prompt-translation-service.js) |
| 表格图片归属 | [图片宿主](../modules/image-generation/table-image-host.js)、[归属仓库](../modules/image-generation/stable-image-ownership-repository.js) |
| `{{世界书内容}}` 缺少条目 | [选择读取来源](../modules/settings-app/pages/worldbook-source-picker.js)、[来源解析](../modules/worldbook-reading/sources.js)、[宿主目录](../modules/worldbook-reading/st-catalog-adapter.js)、[上下文匹配](../modules/worldbook-reading/context-resolver.js) |
| 词汇替换或输入快捷键 | [词汇替换](../modules/table-content-replacement/service.js)、[快捷键](../modules/input-shortcuts/runtime.js) |

## 定向契约测试速查

仓库 `scripts/check-*.cjs` 覆盖各模块契约。改单一模块时可先按前缀定向运行 `node scripts/<脚本>.cjs`，收敛后再执行全量 `npm run check:ci`：

| 修改域 | 优先运行的 `scripts/` 前缀或关键脚本 |
| --- | --- |
| **架构边界 / 生命周期 / 外壳 CSS** | `check-arch-diagrams-contract.cjs`、`check-p0-boundary*`、`check-p1-*`、`check-p2-*`、`check-yuzi-css-variable-namespace-contract.cjs`、`check-route-*`、`check-phone-shell-*`、`check-window-behavior.cjs` |
| **设置中心 / 外观字体 / 语言 / 快捷键** | `check-settings-*`、`check-appearance-*`、`check-phone-language-*`、`check-input-shortcuts-*`、`check-media-upload-contract.cjs` |
| **通用表格 / 写删 SQL / 派生 / 审核** | `check-generic-*`、`check-table-viewer-*`、`check-table-delete-*`、`check-table-mutation-*`、`check-sql-repository-*`、`check-derived-fields-*`、`check-chronicle-*`、`check-table-update-*`、`check-table-navigation-*`、`check-table-content-replacement-*` |
| **小剧场 / 缝合 / 变量 / 底部面板** | `check-theater-*`、`check-fusion-*`、`check-variable-manager-*`、`check-bottom-*`、`check-table-sources-contract.cjs` |
| **工坊内容预设 / 美化作者交接** | `check-content-presets-*`、`check-beautify-*`、`check-yuzi-beautify-host-import-contract.cjs` |
| **QQ 多平台 / TTS / 预设 / 世界书读取** | `check-qq-v2-*`、`check-qq-*`（含 `check-qq-voice-*` / `check-qq-beautify-*` / `check-qq-media-*`）、`check-ai-instruction-*`、`check-worldbook-*`、`check-shujuku-template-renderer-contract.cjs` |
| **全屏浮层 / 正文对话气泡 / AI 生图** | `check-fullscreen-overlay-*`、`check-body-dialogue-*`、`check-image-generation-*`、`check-image-prompt-*` |

## reference/ 子目录

按问题打开对应参考文件即可。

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

## 文档维护

稳定的模块关系和业务约束见[架构图](../.arch/context.mmd)与[架构指南](./architecture-guide.md)。需求规格和开发任务按[本地任务记录规则](./agents/issue-tracker.md)管理。
