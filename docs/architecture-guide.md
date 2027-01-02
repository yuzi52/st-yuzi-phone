# 玉子手机架构指南

[架构图总览](../.arch/context.mmd)说明模块关系。[源码索引](README.md)按问题定位文件，[领域词典](../CONTEXT.md)定义产品术语。这里保留跨模块约束、存储归属与发布入口。

## 架构图

| 范围 | 图 |
| --- | --- |
| 全局模块 | [`.arch/context.mmd`](../.arch/context.mmd) |
| 加载、显隐、启停和切聊 | [`.arch/flow-lifecycle.mmd`](../.arch/flow-lifecycle.mmd) |
| 表格分流、写入、审核与旁路 | [`.arch/flow-table-pipeline.mmd`](../.arch/flow-table-pipeline.mmd) |
| 派生写入、切聊屏障与退避 | [`.arch/impl/seq-derived-fields.mmd`](../.arch/impl/seq-derived-fields.mmd) |
| 工坊内容预设与多画布渲染 | [`.arch/content-presets/context.mmd`](../.arch/content-presets/context.mmd) |
| 小剧场多场景与安全删除 | [`.arch/phone-theater/context.mmd`](../.arch/phone-theater/context.mmd) |
| 全屏浮层与弹幕调度 | [`.arch/fullscreen-overlay/context.mmd`](../.arch/fullscreen-overlay/context.mmd) |
| AI 生图与表格图片归属 | [`.arch/image-generation/context.mmd`](../.arch/image-generation/context.mmd) |
| 正文气泡、音频与提示词投影 | [`.arch/body-dialogue/flow.mmd`](../.arch/body-dialogue/flow.mmd) |
| 设置中心和资产 | [`.arch/settings/context.mmd`](../.arch/settings/context.mmd) |
| QQ 聊天域 | [`.arch/qq-v2/context.mmd`](../.arch/qq-v2/context.mmd) |
| QQ 作用域会话 | [`.arch/qq-v2/impl/state-scope-session.mmd`](../.arch/qq-v2/impl/state-scope-session.mmd) |
| QQ 世界书投影与删聊 | [`.arch/qq-v2/impl/seq-worldbook-sync.mmd`](../.arch/qq-v2/impl/seq-worldbook-sync.mmd) |

## 入口与生命周期

- 扩展版由 [`manifest.json`](../manifest.json) 加载 `dist/yuzi-phone.bundle.js` 和 `dist/yuzi-phone.bundle.css`。酒馆助手脚本版按 GitHub 标签从 jsDelivr 加载同一对文件。两种形态互斥。构建和发布见 [`BUILD.md`](../BUILD.md)。
- [`index.js`](../index.js) 负责单例、初始化与卸载。检测到已有实例或旧挂载痕迹时提示并中止，仅令牌所有者能释放单例。
- [`bootstrap/`](../modules/bootstrap/app-bootstrap.js) 挂载入口、登记宿主事件和 Slash 命令。[路由模块](../modules/phone-core/routing.js)管理手机页面栈，[路由渲染](../modules/phone-core/route-renderer.js)校验异步提交时的页面令牌。失败只回滚仍匹配目标和令牌的导航，恢复已弹出的历史项。
- [后台调度](../modules/phone-core/background-services.js)归扩展启用态。隐藏手机保留后台服务。停用或卸载释放资源，切聊屏障仅恢复最新聊天代次。禁用态冷启动时暂缓初始化 QQ 运行时、模板修复与预设索引，待启用时再拉起；QQ 默认图库并发预装，不阻塞启动主路径。
- [表格生图宿主](../modules/image-generation/table-image-host.js)统一处理图片归属。普通表格切页允许任务继续。切聊或停用使旧请求失效，取消后只清理该请求独占的新图片。
- [底部可视化面板](../modules/bottom-visualization/runtime.js)是酒馆旁路，由后台调度管理。它与手机共用表格排序、审核状态和主题字体。底部美化绑定独立于手机表格。宿主接管聊天布局时使用固定面板。[全屏浮层](../modules/fullscreen-overlay/layer-runtime.js)同属旁路，自动播放物理表只消费审核结果通道。
- [正文气泡](../modules/body-dialogue/runtime.js)保留原始聊天数据，按角色卡和聊天管理渲染资源、音频与受管主世界书提示词。

## 手机路由与外观

| 路由 | 入口与约束 |
| --- | --- |
| `home` | [主屏](../modules/phone-home/render.js)管理网格、Dock 和角标 |
| `table:<sheetKey>` | [路由渲染器](../modules/phone-core/route-renderer.js)按统一目录先尝试工坊美化，再选小剧场或通用表 |
| `app:<sheetKey>`、`theater:<sceneId>` | 兼容旧链接或历史项，排除在跨表循环和工坊绑定之外 |
| `table-generic:<sheetKey>` | [通用表](../modules/table-viewer/render.js)接小剧场「编辑原表」，跳过工坊内容预设 |
| `qq`、`qq:<platform>` | [通讯路由](../modules/qq-v2/ui/route-lifecycle.js)后台准备候选页，成功后提交，过期即释放 |
| `settings`、`table-update-review`、`fusion`、`variable-manager` | [设置](../modules/settings-app/render.js)、[审核](../modules/table-update-review/index.js)、[缝合](../modules/phone-fusion/render.js)、[变量](../modules/variable-manager/index.js) |

- 跨表顺序只读 [`table-navigation/catalog.js`](../modules/table-navigation/catalog.js)。横向切表用 `replaceCurrentRoute()`，不压栈。零表、单表、失活、管理态或无锚点时不可切表。
- **小剧场编辑桥**通过 `editableTables` 和 `table-generic:<sheetKey>` 打开原表。首次编辑保留当前小剧场作为返回锚点。跨表后再编辑才可用 `navigateToReplacingHistoryTop()` 替换旧浏览锚点，审核来源不可替换。返回先回到当前 Theater，失败时恢复被替换的旧锚点。
- 标题栏复用 [`navigation-ui.js`](../modules/phone-core/navigation-ui.js) 的三槽布局。手机窄屏用容器查询。屏幕及底条使用 `.yuzi-phone-screen`、`.yuzi-phone-home-indicator`，不得暴露 `.phone-screen` 或 `.phone-home-indicator`。公共控件与变量见 [UI 变量](phone-ui-variables.md)。
- [`style.css`](../style.css) 聚合样式，变量使用 `--yuzi-` 命名空间。四端共用 [聊天骨架](../styles/phone-base/12-chat-shared.css)。[主题模块](../modules/settings-app/services/appearance-settings/theme-settings.js)在宿主根和手机壳设置同一 `data-yuzi-phone-theme`，小剧场样式遵循各场景约定。
- QQ 输入区的 `textarea` 经 `requestAnimationFrame` 每帧最多测量一次，高度不变时不写样式。壳层 `MutationObserver` 忽略输入框自己的高度变化。
- [`i18n/`](../modules/i18n/index.js) 只翻译系统文案。表名、单元格、人物、正文、提示词及内置小剧场名保持来源原样。

## 宿主集成

会话级操作通过 [`context-bridge.js`](../modules/integration/context-bridge.js) 取当前宿主上下文。页面和领域仓储经宿主适配模块调用酒馆接口，避免缓存旧聊天上下文或直写宿主全局对象。监听和等待应随所属运行时清理。

| 能力 | 入口与约束 |
| --- | --- |
| 宿主事件 | [`event-registry.js`](../modules/bootstrap/event-registry.js) 转发切聊和删聊等事件。删聊事件仅带文件名，消歧由 [QQ 宿主适配](../modules/qq-v2/host/adapter.js)负责 |
| 世界书读取来源 | [读取栏适配](../modules/worldbook-reading/st-catalog-adapter.js)和通讯共用[宿主聊天标识](../modules/integration/chat-identity.js)。[来源解析](../modules/worldbook-reading/sources.js)按需读取角色绑定、聊天绑定或自选书，按书名去重并隔离单书错误。页面随切聊和世界书更新刷新。 |
| 世界书投影读写 | [QQ 世界书网关](../modules/qq-v2/worldbook/st-gateway.js)经宿主整书读写保留扩展字段。即时保存需等待结果，提交后不再修改传入对象 |
| 数据库插件 | [表格接口](../modules/phone-core/data-api.js)访问 `AutoCardUpdaterAPI`。[宿主和数据库参考](reference/)按需查阅 |

## 表格读写与后台服务

- 表格列表、行、锁与 SQL 经 [`data-api.js`](../modules/phone-core/data-api.js)。业务写入必须排队并等待数据库实际结算。超时只告警，不能提前释放队列重试。禁止用 `importTableAsJson()` 整库覆盖进行行操作。
- 数据库插件负责聊天保存与更新通知。普通 CRUD、SQL 和缝合导入不传 `skipChatSave` 或 `skipNotify`，成功后不再补发投影刷新。模板导入的成功响应不保证宿主最终落盘。
- SQL 查询入口发布后才视为就绪，禁止探针。错误归一化与结算见 [`sql-repository.js`](../modules/phone-core/data-api/sql-repository.js) 和 [`mutation-settlement.js`](../modules/phone-core/data-api/mutation-settlement.js)。
- [批量删除](../modules/phone-core/data-api/table-repository.js)优先用最多 900 个参数的单条 SQL。只有成功且影响行数吻合时直接确认，否则按删前行 ID 对账。SQL 一旦发出不得退回 `deleteRow`。对账失败为 `partial_unknown`，页面按 `notDeletedRowIndexes` 保留选择。
- 小剧场 scene 只收集删除计划，不拼 SQL。[删除模块](../modules/phone-theater/delete-service.js)按表依次确认结果。当前不做跨表单条 SQL，不承诺跨表事务原子性。
- [更新回调分发](../modules/phone-core/callbacks.js)对每种通知共用一个底层回调。真实退订句柄是派生服务启动条件，部分启动失败须回滚。[派生调度](../modules/phone-core/derived-fields/derived-field-service.js)同一轮复用表快照和候选索引，写前校验代次、填表轮次和待更新数。同一来源最多两次真实写入。重试与切聊时序以架构图为准。
- 派生表按别名定位，先预检字段。禁止通过 `sqlite_master` 或 `pragma_table_info` 探测。批量更新经 CTE 返回 `row_id AS target_row_id`，避免绑定会被宿主改写的物理表名。
- [本楼审核](../modules/table-update-review/service.js)同楼重复通知沿用当前基准，单表更新复用其余快照。只有权威快照完整时才通过 [`result-channel.js`](../modules/table-update-review/result-channel.js)交付自动浮层。底部面板轻量订阅审核变更（仅审核页按需读取）并合并同帧刷新。

## QQ 与设置中心

- QQ 主壳在 [`app.js`](../modules/qq-v2/ui/app.js)。微信、LINE、WhatsApp、KakaoTalk 的视觉与专属页共用[跨端引擎](../modules/qq-v2/ui/platform-app-engine.js)、[共用聊天室](../modules/qq-v2/ui/platform-chat-room.js)（含已加载消息的本地聊内搜索）及[壳层](../modules/qq-v2/ui/platform-shell-kit.js)/[弹窗](../modules/qq-v2/ui/platform-dialogs-kit.js)原语；微信与 QQ 共用[目录模型](../modules/qq-v2/ui/conversation-model.js)的拼音分组。领域操作统一经 [`facade.js`](../modules/qq-v2/application/facade.js)，媒体租约由 [`render-leases.js`](../modules/qq-v2/application/render-leases.js)管理。按平台隔离会话、联系人与未读。
- [作用域协调器](../modules/qq-v2/runtime/scope-coordinator.js)切聊时撤销旧会话并串行处理宿主操作。旧代次禁止写入。可见 QQ 路由切聊后重挂。隐藏手机只释放或暂停界面资源，后台请求继续。
- [世界书投影](../modules/qq-v2/worldbook/projection-service.js)按完整 `conversationId` 唯一定位新版条目。旧 `QQ｜…` 条目保留。缺少合法时分时不伪造 `[00:00]`。同 ID 多条时停止写入并保留待同步状态。删除宿主聊天须先唯一消歧并确认投影清理成功，才删除本地作用域。
- [世界书读取](../modules/worldbook-reading/context-resolver.js)独立产生 `{{世界书内容}}`。蓝灯条目直接纳入，绿灯按最近有效正文与会话尾部（QQ 每会话倒序取最近 3 条有效消息）在一次请求中匹配和递归去重，随后按模板解释规则处理。不应用酒馆 token 预算、概率或冷却。
- 「数据库当前 API」由 QQ [请求模块](../modules/qq-v2/request/service.js)委托 `AutoCardUpdaterAPI.callAI(messages)`。虚拟预设不持久化或回退其他 API。陪聊使用独立指令预设，禁止世界书写入。
- [设置入口](../modules/settings-app/render.js)按子页装配依赖。[页面运行时](../modules/settings-app/page-runtime.js)管理事件、弹层和订阅，离页释放资源；公共设置行、页面辅助与弹层收敛在 [`ios-builders.js`](../modules/settings-app/ui/ios-builders.js)、[`page-helpers.js`](../modules/settings-app/ui/page-helpers.js) 与 [`settings-layer.js`](../modules/settings-app/ui/settings-layer.js)。TTS 与通讯配置通过 QQ 门面读写，正文与工坊配置归各自模块。
- [设置持久化](../modules/settings/persistence.js)合并宿主保存请求。`flushPhoneSettingsSave()` 触发保存，涉及外观资产和引用的操作用 `waitForPhoneSettingsSave()` 等待资产事务和设置提交。读取世界书栏按聊天保存非默认来源，仅自定义模式保存书名列表。条目取消项仍为 `{ 书名: { UID: false } }`，排除词全局共用。

## 本地存储

运行时不得直接使用 `localStorage` 或 `sessionStorage`。新增持久化使用设置模型或专用仓储。

| IndexedDB | 所属模块 | 内容 |
| --- | --- | --- |
| `yuzi-phone-qq-v2` | [聊天仓储](../modules/qq-v2/storage/state-store.js) | v4 将聊天状态放入 `scopes`，交互状态放入 `ux_scopes`，均按 `scopeId` 分片。`state` 存跨聊天共享设置与资源元数据，`media` 存原始 Blob。旧 `state/root` 在升级事务迁移 |
| `yuzi-phone-appearance-assets` | [外观资产](../modules/settings/appearance-asset-repository.js) | 壁纸、图标、入口封面、底栏图片和本地字体。宿主存 `yuzi-appearance:` 引用 |
| `yuzi-phone-appearance-packs` | [外观包仓库](../modules/settings-app/services/appearance-settings/appearance-pack-repository.js) | 导入的外观包，最多 20 包，单包 20 MB，总量 100 MB |
| `yuzi-phone-template-workshop-v2` | [工坊仓储](../modules/content-presets/repository.js) | 内容预设及页面、浮窗、底部、QQ 的美化绑定。同批变更采用事务 |
| `yuzi-phone-body-dialogue` | [正文仓储](../modules/body-dialogue/repository.js) | 按角色卡保存人物与媒体，按聊天保存音频，另存正文美化模块 |
| `yuzi-phone-table-image-ownership` | [表格生图宿主](../modules/image-generation/table-image-host.js) | 稳定生图归属，独立于 QQ 图片库 |
| `yuzi-phone-cache` | [旧缓存清理](../modules/cache-manager.js) | 兼容清理历史缓存，不保存业务数据 |

QQ 末引用删除与媒体回收同事务落定。图片资料包需通过完整校验再批量保存。外观资产提交后才发布设置引用，资源缺失时保留引用并回退默认。

## 变更检查

- 路由、数据结构或生命周期接口变化时先更新对应架构图，再跑 [`check-arch-diagrams-contract.cjs`](../scripts/check-arch-diagrams-contract.cjs)。
- 新增小剧场通过 [场景注册表](../modules/phone-theater/scenes/index.js) 接入，场景扩展细节见 [scene 规范](reference/theater-scene-extension-spec.md)。改内置表优先改 [表源](../tables/sources/)，按 [构建指南](../BUILD.md) 生成产物。
- 公开美化、字体、生图和展示能力按 [作者交接](content-preset-authoring-handoff.md)同步。通用 UI 优先复用现有变量和设置控件。
- 交付前执行 `npm run lint`、`npm run check:ci`、`npm run build`，确认单 JS 和单 CSS 产物已更新。
