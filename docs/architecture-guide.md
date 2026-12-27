# Yuzi Phone 玉子手机架构说明

> **阅读导航**：全局拓扑、核心流程与状态机先看 `.arch/` 架构图；表格/底部面板排障看[按问题找源码](./README.md#表格显示按问题找源码)；术语见[`CONTEXT.md`](../CONTEXT.md)；公共视觉变量见[`phone-ui-variables.md`](./phone-ui-variables.md)；构建命令见[`BUILD.md`](../BUILD.md)。

**架构图索引（`.arch/` 共 8 张，由 [`check-arch-diagrams-contract.cjs`](../scripts/check-arch-diagrams-contract.cjs) 守护）**：
- 全局上下文与子域分层：[`.arch/context.mmd`](../.arch/context.mmd)
- 加载互斥、启停与窗口/后台生命周期：[`.arch/flow-lifecycle.mmd`](../.arch/flow-lifecycle.mmd)
- 表格目录分流、读取与写入/批删流水线：[`.arch/flow-table-pipeline.mmd`](../.arch/flow-table-pipeline.mmd)
- 后台派生服务启停、切换屏障与退避时序：[`.arch/impl/seq-derived-fields.mmd`](../.arch/impl/seq-derived-fields.mmd)
- 正文对话气泡、Shadow DOM 模块、按需朗读与世界书投影流：[`.arch/body-dialogue/flow.mmd`](../.arch/body-dialogue/flow.mmd)
- QQ 多平台独立聊天域分层：[`.arch/qq-v2/context.mmd`](../.arch/qq-v2/context.mmd)
- QQ v2 世界书唯一投影与同步收敛：[`.arch/qq-v2/impl/seq-worldbook-sync.mmd`](../.arch/qq-v2/impl/seq-worldbook-sync.mmd)
- QQ v2 Scope Session 状态机：[`.arch/qq-v2/impl/state-scope-session.mmd`](../.arch/qq-v2/impl/state-scope-session.mmd)

## 1. 项目定位、双发布形态与加载互斥

Yuzi Phone 是 SillyTavern 第三方扩展前端壳层，不是独立业务数据库；表格读写与世界书等能力依托 SillyTavern 宿主与神·数据库（`window.AutoCardUpdaterAPI`）。

| 形态 | 加载入口 | 更新机制 | 共享与互斥约束 |
| --- | --- | --- | --- |
| **扩展版** | [`manifest.json`](../manifest.json) 加载 `dist/yuzi-phone.bundle.{js,css}` | SillyTavern `auto_update` 拉取 `main` | 与脚本版共享源码与 `dist/`，改源码必重建并提交 `dist/` |
| **酒馆助手脚本版** | JS-Slash-Runner 取 GitHub tags 首项（失败回退 `y67`），经 jsDelivr 加载 `dist/` | 发版打 tag 后刷新页面生效 | 严禁与扩展版同时启用，避免重复挂载 UI/Slash/运行时 |

**加载互斥硬边界**（流程见 [`.arch/flow-lifecycle.mmd`](../.arch/flow-lifecycle.mmd)）：
- [`index.js`](../index.js) 通过 `acquireSingletonGuard()` 检查 `window.__YUZI_PHONE_INSTANCE__` 与旧 DOM 痕迹；冲突仅提示并中止，不自动销毁旧实例。guard 只允许当前 `ownerToken` 清理自有记录。
- 脚本 loader 在请求 GitHub tags 前与 append CSS/JS 前两次复检旧痕迹（`yuzi-phone-root`/`standalone`/`toggle`/`settings`/`css`/`js`）。
- 守护脚本：[`check-script-loader-contract.cjs`](../scripts/check-script-loader-contract.cjs)、[`check-extension-version-contract.cjs`](../scripts/check-extension-version-contract.cjs)。

## 2. 顶层模块分层、路由与外壳契约

### 2.1 核心入口索引

| 层级 | 核心文件 | 职责与硬边界 |
| --- | --- | --- |
| **入口层** | [`index.js`](../index.js) | 单例互斥、初始化/销毁总控、资源恢复屏障与全局 cleanup，不承载业务页面 |
| **Bootstrap** | [`app-bootstrap.js`](../modules/bootstrap/app-bootstrap.js)、[`toggle-button.js`](../modules/bootstrap/toggle-button.js)、[`event-registry.js`](../modules/bootstrap/event-registry.js)、[`command-registry.js`](../modules/bootstrap/command-registry.js) | 挂载壳与设置面板、悬浮入口拖拽、宿主事件转发与 Slash handler 注入；显隐切换调 `onPhoneActivated()`/`onPhoneDeactivated()` |
| **Phone Core** | [`state.js`](../modules/phone-core/state.js)、[`lifecycle.js`](../modules/phone-core/lifecycle.js)、[`routing.js`](../modules/phone-core/routing.js)、[`route-runtime.js`](../modules/phone-core/route-runtime.js)、[`route-renderer.js`](../modules/phone-core/route-renderer.js)、[`navigation-ui.js`](../modules/phone-core/navigation-ui.js) | 维护路由栈、激活态、`routeRenderToken`、异步页面提交、公共标题栏与表更新回调分发 |
| **Slash / Window** | [`slash-commands.js`](../modules/slash-commands.js)、[`modules/window/{runtime,drag,resize}.js`](../modules/window/runtime.js) | `/yuziphone*` 通过 handler 注入，不直碰 Core 状态；壳拖拽/缩放走 `getWindowInteractionRuntime()`，销毁后重建，松手单次 `savePhoneSettingsPatch()` |

### 2.2 路由表与跨表导航契约

| 路由 | 渲染入口 | 定位与约束 |
| --- | --- | --- |
| `home` | [`renderHomeScreen()`](../modules/phone-home/render.js) | 主屏网格与 Dock |
| `table:<sheetKey>` | [`loadRouteRenderer()`](../modules/phone-core/route-renderer.js) → Theater / Generic | **唯一正常表格入口**，按统一目录（Theater → Generic）分派；允许工坊内容预设尝试渲染 |
| `app:<sheetKey>` / `theater:<sceneId>` | 同上 / [`renderTheaterScene()`](../modules/phone-theater/render.js) | 仅历史链接与 history 兼容，不参与跨表循环与内容预设绑定 |
| `table-generic:<sheetKey>` | [`renderTableViewer()`](../modules/table-viewer/render.js) | 专用于小剧场「编辑原表」，强制通用表列表、跳过工坊内容预设（通用表模板仍生效） |
| `qq` / `qq:*` | [`createQQRouteLifecycle()`](../modules/qq-v2/ui/route-lifecycle.js) | 保留旧页，后台完成作用域/数据/皮肤/底栏准备后同帧提交；过期 token 立即释放候选页 |
| `table-update-review` | [`renderTableUpdateReview()`](../modules/table-update-review/index.js) | 审核系统 App |
| `settings` / `fusion` / `variable-manager` | 各页 `render*` | 设置 App、模板缝合、楼层变量管理 |

**导航硬不变量**：
- 表级循环切换唯一顺序源为 [`getSheetKeys()`](../modules/phone-core/data-api/table-repository.js) → [`table-navigation/catalog.js`](../modules/table-navigation/catalog.js)（禁页面自行 `orderNo` 排序或 `Object.keys(rawData)`）；切换经 [`requestTableNavigationSwitch()`](../modules/table-navigation/controls.js) 调 [`replaceCurrentRoute()`](../modules/phone-core/routing.js)，不压栈，QQ 不参与。
- 零表、单表、锚点缺失、失活或管理态必须在 controller 与 controls 双层 guard。
- 所有异步渲染必须校验 `routeRenderToken`；失败回滚须同时校验目标 route 与 `routeRenderToken`，`navigateBack()` 失败须恢复已弹出的 history entry。

### 2.3 全局标题栏、Shell 命名空间与高频输入边界

- **标题栏深模块**：[`navigation-ui.js`](../modules/phone-core/navigation-ui.js) 封装三槽布局、chevron 图标与标题省略；几何事实集中于 [`00-phone-tokens.css`](../styles/phone-base/00-phone-tokens.css) 与 [`06-layout-nav-core.css`](../styles/phone-base/06-layout-nav-core.css)（高 `54px`、图标 `24px`、热区 `32px`）。消费者只覆写颜色角色，窄屏重排基于 `.yuzi-phone-screen` 的 `@container yuzi-phone-screen`（`cqi`），禁用 `@media` 判手机窄屏。短操作组用 `.has-inline-actions` 留首行，宽操作组用 `.has-secondary-actions` 放第二行。
- **Shell 独占命名空间契约**：屏幕和 Home Indicator 固定使用 `.yuzi-phone-screen`、`.yuzi-phone-home-indicator`，**不得暴露** `.phone-screen`、`.phone-home-indicator` 等通用 shell class；所有静态与新增自定义变量必须使用 `--yuzi-` 前缀。隔离依靠命名空间而非加载顺序或 `!important`。
- **高频输入与 Observer 边界**：QQ composer 的 `textarea` 自动增高经 `requestAnimationFrame` 合并，同一 `textarea` **每帧**最多测量一次且仅在目标高度变化时写 style。Shell 的 `MutationObserver` 必须忽略 `textarea` 自身的 style 高度变化，仅处理页面切换、底栏显隐、主题等结构变更。

## 3. 后台派生服务生命周期与调度契约

> 启停回滚、聊天切换屏障与防抖退避时序见 [`.arch/impl/seq-derived-fields.mmd`](../.arch/impl/seq-derived-fields.mmd)。

- **生命周期所有权**：[`background-services.js`](../modules/phone-core/background-services.js) 属于扩展 `enabled` 生命周期（隐藏小手机不停止，扩展 disabled / `destroy()` 完整清理），统一管理“纪要今日关系”、“小日历派生字段”和底部可视化服务的启停与聊天切换屏障。
- **启停回滚与屏障**：任一派生服务启动失败或 generation 失效时，两侧均须幂等 `stop()`；logger/disposer 异常不得中断清理。切聊天先停旧 generation，忽略第 1 段 `table-update` 中间态，等第 2 段后再稳态 250ms；3.5 秒未齐仅对最新 generation 兜底恢复一次，过期 generation 回调禁止写状态。
- **订阅复用**：[`subscribeTableUpdate()`](../modules/phone-core/callbacks.js) 只注册一个 native callback 并用 `Set` 分发，注销须传回同一 callback；不可用返回 `null` 禁伪造 noop disposer。派生服务遇无效 disposer 必判启动失败并回滚；屏障允许订阅暂缺并由 3.5 秒超时兜底。
- **共享调度器不变量**（[`derived-field-service.js`](../modules/phone-core/derived-fields/derived-field-service.js)）：
  - `table-fill-start` 立即暂停并清 timer，`table-update` 解除暂停后经 600ms debounce 合并通知风暴。
  - 每轮选表复用单次快照 `availabilityReadContext`；区分 `source_signature`、`input_signature` 与 `pending_update_count`，为 `0` 禁写。
  - 同一 `source_signature` 最多发出 **2 次**真实 mutation（首次 + 至多一次同源补写），普通通知不返还预算；仅 source/generation/enabled 变更重建预算。
  - SQLite 未就绪走独立 1000ms availability timer（不耗查询预算），真查询失败按 `1s / 2s / 5s` 有界退避。
- **候选表与 SQL 重绑定**：经 `getTableAvailabilityViaApi()` + 本地字段预检再走别名感知校验（禁 `sqlite_master` / `pragma_table_info`）。有序候选：纪要日期锚点 `quanjushujubiao → global_state → current_status → sheet_quan_ju_shu_ju_biao`；纪要目标 `jiyaobiao → chronicle → sheet_ji_yao_biao`；小日历目标 `xiaorilibiao → small_calendar_days → sheet_xiao_ri_li_biao`。批量派生 `UPDATE` 须由 CTE 输出 `row_id AS target_row_id` 再 `WHERE row_id = cte.target_row_id`，禁用 `表名.row_id` 硬限定以兼容拼音表名重绑定。

## 4. SillyTavern 宿主集成层与已确认 API 边界

所有宿主全局对象仅允许存在于 [`modules/integration/`](../modules/integration/context-bridge.js)（`context-bridge`、`event-bridge`、`tavern-helper-bridge`、`toast-bridge`、`inline-message-bridge`、`input-shortcuts`、`cleanup`）、QQ host adapter 与 worldbook gateway；UI、Facade 与领域仓储严禁直访 `SillyTavern`、`TavernHelper`、`fetch('/api/...')` 或 world-info cache。桥接层须返回可降级值，监听与异步等待全部纳入 runtime cleanup。

| 宿主 API / 事件 | 本项目唯一入口 | 稳定契约与边界 |
| --- | --- | --- |
| `SillyTavern.getContext()` | [`getFreshSillyTavernContext()`](../modules/integration/context-bridge.js) | 会话级操作每次必须重取 fresh context，严禁跨聊天缓存 |
| `getWorldbookNames()` | [`getWorldbookNames()`](../modules/integration/tavern-helper-bridge.js) | 归一化字符串数组供设置下拉；失败按契约降级或报错 |
| `getCharWorldbookNames('current')` | [`getCurrentCharacterWorldbooks()`](../modules/integration/tavern-helper-bridge.js) | 当前角色主书 + 附加书唯一事实源（QQ 写入取主书/首附加书；读取栏取全部） |
| `getWorldbook(name)` | [`st-catalog-adapter.js`](../modules/worldbook-reading/st-catalog-adapter.js) | 专供 `{{世界书内容}}` 读取链，strict + silent，失败由 Resolver 静默返空 |
| `context.loadWorldInfo(name)` | [`st-gateway.js`](../modules/qq-v2/worldbook/st-gateway.js) | 读取整本世界书并复用宿主 cache，禁直调 `/api/worldinfo/get` |
| `context.saveWorldInfo(name, data, true)` | [`st-gateway.js`](../modules/qq-v2/worldbook/st-gateway.js) | `true` 绕过 debounce，Promise settlement 为完成边界；写后禁再改传入对象，不换用会清 `extensions` 的条目 CRUD |
| `POST /api/characters/chats` | [`listCharacterChatFiles()`](../modules/qq-v2/host/adapter.js) | 携带 `getRequestHeaders()` 与 `{ avatar_url, simple: true }`，专用于跨角色同名聊天删除消歧 |
| `CHAT_CHANGED` | [`event-registry.js`](../modules/bootstrap/event-registry.js) → QQ / 后台服务 | 刷新 fresh context，触发后台屏障与 QQ“当前聊天唯一投影”收敛 |
| `CHAT_DELETED` | [`event-registry.js`](../modules/bootstrap/event-registry.js) → [`production-runtime.js`](../modules/qq-v2/application/production-runtime.js) | 仅传文件名且角色可能已变；须结合持久化 host metadata 与 `/api/characters/chats` 消歧，禁把当前 `hostId` 当删除事实 |
| `WORLDINFO_UPDATED` | [`st-catalog-adapter.js`](../modules/worldbook-reading/st-catalog-adapter.js) | 仅刷新当前挂载的“读取世界书”页，dispose 时退订 |

## 5. 表格数据 API、SQL 读写与批量删除契约

> 表格读取、目录分流与写入/批删流水线见 [`.arch/flow-table-pipeline.mmd`](../.arch/flow-table-pipeline.mmd)。

业务层统一经 [`data-api.js`](../modules/phone-core/data-api.js) 及子仓库（`table-repository`、`sql-repository`、`lock-repository`、`mutation-queue`、`mutation-settlement`、`import-export-repository`）访问 `AutoCardUpdaterAPI`（接口参考见[`API_DOCUMENTATION.md`](./reference/API_DOCUMENTATION.md)）。

- **查询与写队列**：查询经 [`callApiWithTimeout()`](../modules/phone-core/db-bridge.js)；写入经 [`enqueueTableMutation()`](../modules/phone-core/data-api/mutation-queue.js) + [`callMutationApiToSettlement()`](../modules/phone-core/db-bridge.js) 串行等待 settlement（超 30s 只告警一次，不释放队列或重试）。
- **一致性铁律**：
  - `modules/` 运行时 CRUD 严禁调用 `importTableAsJson()` 整库覆盖。
  - 严禁传 `skipChatSave`/`skipNotify`；正常 CRUD、Raw SQL 与 Fusion 模板导入成功后不得追加二次投影刷新（归 shujuku 所有；聊天级模板导入底层存在异步吞错，不可将 `success: true` 夸大为可靠落盘）。
- **SQL 只读与写入归一化**：
  - `querySql`/`executeSqlQuery`/`queryTableRows` 存在即 SQLite readiness（未发布返 `runtime_not_ready`，禁跑 `SELECT 1` 探针）；仅返回 `null` 且 `getLastSqlApiError()` 匹配 `method` 与开始时间才提升错误码。
  - [`normalizeSqlMutationSettlement()`](../modules/phone-core/data-api/mutation-settlement.js) 校验对象形态、数组 `errors` 与非负整数 `changes`；`errors` 非空、`saved:false`、`ok:false`、`success:false` 均判失败且顶层 `changes: null`。
- **批量删除契约**：
  - `deleteTableRowsBatch()` 在 SQLite 就绪时走单条参数化 `DELETE FROM <safeTable> WHERE row_id IN (...)`（上限 `900` 参数）。仅 `ok && changes === 请求数` 可直接判全成功，其余一律按删前 `row_id` 对账（不可用/失败返 `partial_unknown` fail-closed）。
  - **SQL 一旦发出严禁 fallback 到 `deleteRow`**；仅发出前缺能力、映射失败或超参数上限可退回倒序逐行 `deleteRow`。
  - 返回必含 `attemptedRowIndexes`、`failedRowIndexes`、`unattemptedRowIndexes`、`notDeletedRowIndexes`；UI 保留选择消费 `notDeletedRowIndexes`，锁重排用删前锁快照并识别数据库已完成重排。
  - **小剧场删除边界**：小剧场 scene 只收集删除计划，不拼 SQL。delete service 按表等待 `deleteTableRowsBatch()`，当前不做跨表单条 SQL，不承诺跨表事务原子性。

## 6. QQ v2 独立聊天域核心边界

> 模块分层见 [`.arch/qq-v2/context.mmd`](../.arch/qq-v2/context.mmd)，Scope Session 状态机见 [`.arch/qq-v2/impl/state-scope-session.mmd`](../.arch/qq-v2/impl/state-scope-session.mmd)，世界书同步收敛见 [`.arch/qq-v2/impl/seq-worldbook-sync.mmd`](../.arch/qq-v2/impl/seq-worldbook-sync.mmd)。

QQ v2（`__qq__`，路由 `qq` / `qq:*`）是独立系统 App，禁恢复任何 QQ v1 兼容分支。UI 仅经 [`facade.js`](../modules/qq-v2/application/facade.js) 交互，编排在 [`default-runtime.js`](../modules/qq-v2/runtime/default-runtime.js) 与 [`production-runtime.js`](../modules/qq-v2/application/production-runtime.js)。

- **五套消息平台与跨端共享内核**：
  - 除 QQ 主壳（[`app.js`](../modules/qq-v2/ui/app.js)）外，扩展同步提供微信（[`wechat-app.js`](../modules/qq-v2/ui/wechat-app.js)）、LINE（[`line-app.js`](../modules/qq-v2/ui/line-app.js)）、WhatsApp（[`whatsapp-app.js`](../modules/qq-v2/ui/whatsapp-app.js)）与 KakaoTalk（[`kakaotalk-app.js`](../modules/qq-v2/ui/kakaotalk-app.js)）四套并列通讯 App，统一路由 `qq:<platform>`，共用 `qq-v2` 领域仓储、媒体租约、AI 回复/主动消息与世界书投影，按 `conversation.platform` 隔离会话、联系人与悬浮入口未读角标（[`toggle-unread-badge.js`](../modules/bootstrap/toggle-unread-badge.js)）。
  - 跨端共享原语收敛在 [`platform-chat-core.js`](../modules/qq-v2/ui/platform-chat-core.js)、[`pacing-engine.js`](../modules/qq-v2/ui/pacing-engine.js)（回复节拍与在线/输入态）、[`call-overlay.js`](../modules/qq-v2/ui/call-overlay.js)（语音/视频通话遮罩与记录）、[`show-to-story.js`](../modules/qq-v2/ui/show-to-story.js)（给正文看多选摘录）与 [`ux-state-store.js`](../modules/qq-v2/storage/ux-state-store.js)（按作用域存储置顶/免打扰/收藏等扩展交互状态）。

- **Scope Session 与分离存储**：
  - [`scope-coordinator.js`](../modules/qq-v2/runtime/scope-coordinator.js) 每次 refresh 立即撤销旧 Session 并串行于单一 host mutation lane，旧写入以 `scope_inactive` 终止；`CHAT_CHANGED` 时可见 QQ 路由须重挂。
  - `yuzi-phone-qq-v2`（[`state-store.js`](../modules/qq-v2/storage/state-store.js)，v2）分离 `state/root` 元数据与 `media` store 原始 Blob（v1→v2 同事务原子迁移）；列表只读轻量元数据，末引用删除与媒体回收同事务提交。用户上传资料禁入生图目录；图片资料包（[`image-library-pack.js`](../modules/qq-v2/resources/image-library-pack.js)，`schemaVersion: 1`，单图 ≤8MB）全校验后单事务写入。
- **世界书“当前聊天唯一投影”与 fail-closed**：
  - [`projection-service.js`](../modules/qq-v2/worldbook/projection-service.js) 维护条目名 `YuziQQ｜私聊｜人物真名｜<完整 conversationId>` / `YuziQQ｜群聊｜群名｜<完整 conversationId>`（`conversationId` 为主身份，`entryUid` 快定位，marker 仅辅助，外部整书重写丢 marker 不建重复条目）；正文首尾独立 `<yuzi>` / `</yuzi>`，合法时分 `[HH:mm]`（缺失禁伪造 `[00:00]`）；旧 `QQ｜...` 遗留条目永不触碰。
  - 每次切聊天遍历仓储全部 host metadata 清理非当前投影；`CHAT_CHANGED`/`CHAT_DELETED` 串行执行。删宿主聊天须先唯一消歧（重名查 `/api/characters/chats`，有歧义/失败一律 unresolved fail-closed）→ 取消请求 → 确认世界书返回 `removed` 后再删 IndexedDB scope；同书重复 `conversationId` 保持 pending fail-closed。
- **独立 `{{世界书内容}}` 读取链路**：[`context-resolver.js`](../modules/worldbook-reading/context-resolver.js) 与投影完全独立。仅扫当前角色主书 + 全部附加书中“读取世界书栏”选中且未禁用条目（排除 QQ 投影），扫描文本为最近 2 条有效 AI 正文 + 人物真名 + 每相关会话最近 3 条可读语义：蓝灯全开、绿灯递归 ≤10 轮去重、逐条 EJS/MVU 渲染后再合并执行单次请求级 [`shujuku-template-renderer.js`](../modules/worldbook-reading/shujuku-template-renderer.js) 白名单解释（无 `eval`，不走酒馆 token 预算/概率/冷却），整体失败静默返空。
- **数据库虚拟预设与设置归属**：
  - `qq-v2.database-current-api` 为运行时只读虚拟预设，经 `window.AutoCardUpdaterAPI.callAI(messages)` 调用，不读写配置、不持久化、不可用 fail-closed。普通 API 预设经 [`api-endpoint-policy.js`](../modules/qq-v2/api-endpoint-policy.js) 允许公网 HTTP/HTTPS（TTS 限回环/私网 HTTP）。
  - 预设选择、主动开关/间隔、上下文/历史条数、注入总闸/跨度/每会话条数（默认 30，0 不限）、标签提取（默认 `content`）/排除（仅作用成功 AI 楼层）、发送键（`sendButtonEnabled`，空闲只落库、纸飞机提批次、有待提交消息排除主动候选）属全局设置；`bookName`/`channelName` 属宿主聊天级；单会话覆盖属会话级。主动周期按总成功 AI 楼层整数倍触发不存旧计数，无事实变更不写世界书。
- **助手陪聊**：以 `assistantCharacterId` 复用私聊引擎，全局人物库在 `sharedResources.assistantCharacters`（[`assistant-characters.js`](../modules/qq-v2/domain/assistant-characters.js)）；不可写世界书，不进普通消息/联系人/群/主动候选。
- **窗口、租约与隐藏恢复**：[`view-snapshot-cache.js`](../modules/qq-v2/ui/view-snapshot-cache.js) 上限 4（不含图库）；[`render-lease-coordinator.js`](../modules/qq-v2/ui/render-lease-coordinator.js) 管理 Blob URL 租约（背景 8 / 头像 48 / 表情 96，图库 `createLazyLoader` 4 并发）；[`message-window.js`](../modules/qq-v2/ui/message-window.js) 首屏 50 条、经 `fromSequence` 刷窗口（不限制 AI/全量读取）。隐藏手机仅失效 UI epoch 与未提交读/租约，不停后台请求或世界书同步。

## 7. 业务 UI 模块职责速览

### 7.1 模块职责表

| 模块 | 核心入口 | 职责与核心硬边界 |
| --- | --- | --- |
| **Home 主屏** | [`modules/phone-home/`](../modules/phone-home/render.js) | view-model + `patchHomeGrid`/`patchHomeDock` 局部更新；禁整屏黑幕遮罩，首页状态栏与标签共用 `homeAppLabelColorMode`（`white`/`black`），离首页恢复 `phoneThemeMode` |
| **Table Viewer** | [`modules/table-viewer/`](../modules/table-viewer/render.js) | 全部物理表统一走 generic runtime（禁按表名建分支）；`createViewerRuntime()` 管清理。列表 `rowKey`/`rowVersion` patch，批删仅限可见未锁定行；详情编辑实时查锁、行级 `updateTableRow()`、`suppress` + `pendingExternalTableUpdate` 对账；自定义 CSS 经 `sanitizeCSS()` 注入 `.phone-generic-template-*` |
| **Table Update Review** | [`modules/table-update-review/`](../modules/table-update-review/index.js) | 计算本楼净变化并经 [`result-channel.js`](../modules/table-update-review/result-channel.js) 交付浮层；[`update-gap.js`](../modules/table-update-review/update-gap.js) 借 `chatMetadata.yuziTableUpdateReviewAnchor` 统计连续未更新楼数。跳转：Theater 直达 `table:<sheetKey>`；Generic 写 `attemptId` intent 定位详情，详情回列表、列表 `navigateBack()` 回审核 |
| **Settings App** | [`modules/settings-app/`](../modules/settings-app/render.js) | `pages[mode]` 页面对象 + [`pageRuntime`](../modules/settings-app/page-runtime.js) 代理 + [`page-context-builders.js`](../modules/settings-app/page-renderers/page-context-builders.js) 注入（禁直引 core service）。`flushPhoneSettingsSave()` 仅清防抖并调宿主 `saveSettingsDebounced()`（非同步落盘），等资源提交用 `waitForPhoneSettingsSave()`。含外观/字体（`css-url` 限 `https://`、`@import` 置顶、本地 15MB/30MB、总数 ≤12；全局裁剪层 [`08-image-crop.css`](../styles/phone-base/08-image-crop.css) `z-index: 10020`）、TTS、输入快捷键（[`modules/input-shortcuts/`](../modules/input-shortcuts/runtime.js)，仅处理聚焦 `#send_textarea` 原文插入/包裹）、日志（[`failure-log.js`](../modules/qq-v2/request/failure-log.js)，当前聊天内存 ≤50 条脱敏）、读取世界书（稀疏 `{ 书名: { UID: false } }`）、词汇替换（无规则零表订阅） |
| **Beautify / 工坊** | [`modules/phone-beautify-templates/`](../modules/phone-beautify-templates/matcher.js) + [`modules/content-presets/`](../modules/content-presets/workshop-service.js) | 两套存储隔离：旧 Beautify 只读兼容（写 API 拒返 `BEAUTIFY_USER_TEMPLATE_WRITE_DISABLED`，恢复只清表级 `bindings` 不动 `render.fieldBindings`）；新工坊写 `yuzi-phone-template-workshop-v2`，`applyPreset()` 同事务提交页面/弹窗/底部/QQ 绑定，作者规范见[`content-preset-authoring-handoff.md`](./content-preset-authoring-handoff.md) |
| **Fusion 模板缝合** | [`modules/phone-fusion/`](../modules/phone-fusion/render.js) | 经 `revokeFusionDownloadUrl()`/`clearFusionResult()`/`cleanupFusionPageResources()` 释放 Object URL；导入仅认严格 `true` / `{ success: true }`，不追加投影刷新 |
| **Theater 小剧场** | [`modules/phone-theater/`](../modules/phone-theater/render.js) | [`scenes/index.js`](../modules/phone-theater/scenes/index.js) 注册冻结契约（`id`/`appKey`/`tables`/`primaryTableRole`/`editableTables`/`buildViewModel`/`collectDeletableKeys`/`deleteEntities`/`renderContent`/可选 `mountBuiltin`、`bindInteractions`），核心禁 `sceneId` 分支；typed delete key `role:rowIndex:encodedIdentity`；表格生图由 [`table-image-host.js`](../modules/image-generation/table-image-host.js) 与聊天级 signal 持有。详见[`theater-scene-extension-spec.md`](./reference/theater-scene-extension-spec.md)与[`builtin-theater-beautify.md`](./reference/builtin-theater-beautify.md) |
| **Variable Manager** | [`modules/variable-manager/`](../modules/variable-manager/index.js) | 最新楼层变量拍平卡片视图；MVU 优先（bounded wait，写必调 `replaceMvuData`）→ TavernHelper fallback；点号路径、`data-var-path` 事实源，删除自动父路径去重 |
| **Body Dialogue** | [`modules/body-dialogue/`](../modules/body-dialogue/runtime.js) | 按角色卡/聊天隔离渲染正文对白气泡、情绪头像、双语排版、按需/预生成/重生成朗读及 Shadow DOM 美化模块（内置时间栏 + 用户导入模块，流程见 [`.arch/body-dialogue/flow.mmd`](../.arch/body-dialogue/flow.mmd)）；流式期间暂停观察并还原生成楼层，提示词仅同步至角色卡主世界书；资产存于 `yuzi-phone-body-dialogue`，不改原正文也不混入 QQ 媒体库 |
| **Fullscreen Overlay** | [`modules/fullscreen-overlay/`](../modules/fullscreen-overlay/layer-runtime.js) | 扩展 `enabled` 生命周期，`pointer-events: none`（`z-index: 8998`）；物理表唯一自动入口为 `result-channel.js`，QQ 来源订阅 `proactive/service.js`；模型 registry 含 `scrolling-barrage`（仅直播表）、`table-popup`（物理表 + QQ，并发 ≤6）、`inline-table-popup`（插最新可见 AI `.mes_text` 后，临时 DOM 刷新不恢复）；严格串行 scheduler，隐藏即暂停、关闭即销毁 |
| **Bottom Visualization** | [`modules/bottom-visualization/`](../modules/bottom-visualization/runtime.js) | 宿主界面非手机 route，归 `background-services.js` 屏障；复用 `table-sort.js`、审核 Store、`deleteSheetRows` 与手机主题/字体变量；独立美化存 `bottomByTable`（`bottom` surface + `@scope` 隔离，导航返 `unavailable`）；TauriTavern 托管 ChatSurface 时悬浮降级固定且不插正文选项；`scroll-chain.js` 仅普通面板/导航边界接续 `#chat` |
| **i18n 系统语言** | [`modules/i18n/`](../modules/i18n/index.js) | 全局 `phoneLanguage`（`zh-CN`/`en`），`t()` 仅译系统文案，严禁翻译来源数据（表名、单元格、角色名、正文、提示词正文、内置小剧场名等）；模块级元数据用 getter 动态取译文 |

### 7.2 小剧场编辑桥（硬语义）

小剧场经 `editableTables` 声明可编辑原表，通过 `table-generic:<sheetKey>` 强制打开通用表格列表（跳过工坊内容预设）：
- 首次编辑或从首页/审核进入后的首次编辑调用 [`navigateTo()`](../modules/phone-core/routing.js)，保留当前 Theater 为返回锚点。
- 在 `table:<sheetKey>` 跨表浏览链中再次进入编辑时，调用 [`navigateToReplacingHistoryTop()`](../modules/phone-core/routing.js) 移除旧表浏览锚点并压入当前 Theater（严禁用于审核来源，严禁替代 `replaceCurrentRoute()` 切表语义）。
- 编辑页返回必须先经 `navigateBack()` **回到当前 Theater**，再次返回才回初始 Home / Review；编辑路由渲染失败时撤销临时入栈并**恢复被替换的旧锚点**，过期 `routeRenderToken` 失败不得改写新 history。

## 8. 样式分层、持久存储清单与新增功能检查清单

### 8.1 样式分层与主题调度

- 总入口 [`style.css`](../style.css) 按层 import：`00-phone-shell` → `01-phone-base`（聚合 `styles/phone-base/`，含 `12-qq-app.css` `.yuzi-qq-app`）→ `02-phone-nav-detail` → `05-phone-generic-template`（`.phone-generic-template-scope`）→ `06-phone-theater`（`phone-theater/index.css`：`00-core` → 各 scene）→ `12-variable-manager`（`.vm-page`）→ `13-content-presets` → `16-fullscreen-overlay` / `17-input-shortcuts`。
- 通用模板 token 优先级：`payload inline (--yuzi-generic-template-*) > --yuzi-generic-template-resolved-* > --yuzi-theme-* > fallback`；公共 token 登记于 [`phone-ui-variables.md`](./phone-ui-variables.md)。
- `phoneThemeMode`（`'light' | 'dark'`）由 [`applyPhoneThemeMode()`](../modules/settings-app/services/appearance-settings/theme-settings.js) 双挂 `#yuzi-phone-standalone[data-yuzi-phone-theme]` 与 `html[data-yuzi-phone-theme]`，禁建并行主题属性；Theater 不纳入全局暗色覆盖链路。

### 8.2 持久存储与 IndexedDB 命名清单

生产模块**禁止**裸用 `localStorage`/`sessionStorage`；`indexedDB.open()` 仅允许出现在专用 repository 或历史清理层（受 [`check-p1-storage-boundary-contract.cjs`](../scripts/check-p1-storage-boundary-contract.cjs) 守护），配置项统一经 [`modules/settings/persistence.js`](../modules/settings/persistence.js) 读写。

| IndexedDB 数据库名 | 唯一所属模块 | 存储内容与隔离边界 |
| --- | --- | --- |
| `yuzi-phone-qq-v2` | [`modules/qq-v2/storage/state-store.js`](../modules/qq-v2/storage/state-store.js) | QQ v2 `state/root` 元数据与 `media` 原始 Blob（v2 分离，禁写回表格） |
| `yuzi-phone-appearance-assets` | [`modules/settings/appearance-asset-repository.js`](../modules/settings/appearance-asset-repository.js) | 壁纸、图标、悬浮入口封面、本地字体与底栏图片 Blob（宿主留 `yuzi-appearance:` 引用） |
| `yuzi-phone-appearance-packs` | [`modules/settings-app/services/appearance-settings/appearance-pack-repository.js`](../modules/settings-app/services/appearance-settings/appearance-pack-repository.js) | 用户导入外观美化包仓库（上限 20 包 / 单包 20MB / 总量 100MB） |
| `yuzi-phone-template-workshop-v2` | [`modules/content-presets/repository.js`](../modules/content-presets/repository.js) | 玉子美化预设与页面/弹窗/底部/QQ 绑定（覆盖、删除、清绑定须单事务完成） |
| `yuzi-phone-body-dialogue` | [`modules/body-dialogue/repository.js`](../modules/body-dialogue/repository.js) | 正文对话人物、情绪图片、音频与美化模块库（按角色卡/聊天隔离） |
| `yuzi-phone-table-image-ownership` | [`modules/image-generation/table-image-host.js`](../modules/image-generation/table-image-host.js) | 表格生图目标归属记录 |
| `yuzi-phone-cache` | [`modules/cache-manager.js`](../modules/cache-manager.js) | 历史兼容缓存清理层（仅留 `cacheRemove()`，非事实源） |

### 8.3 新增功能前检查清单

- **路由与生命周期**：新增 route 同步改 `loadRouteRenderer()`；页面必须有 runtime、`dispose()`、断连清理与异步失效校验；后台服务须接入 `enabled`/`disabled`/`destroy` 及聊天切换屏障。
- **数据与 SQL**：写表必走 `enqueueTableMutation()` + `callMutationApiToSettlement()`，禁用 `importTableAsJson()`、`skipChatSave`/`skipNotify` 及写后二次刷新；SQL 批删发出后严禁 fallback 到 `deleteRow`，settlement 须走 `normalizeSqlMutationSettlement()`。
- **宿主与存储**：新宿主 API 先落 bridge/gateway 并同步第 4 节表；新持久化走 settings schema 或专用 IndexedDB repository 并通过存储边界检查。
- **UI、样式与 i18n**：复用 `navigation-ui.js`、[`phone-ui-variables.md`](./phone-ui-variables.md) 登记组件与 `--yuzi-*` token；限定样式根；系统文案走 `t()`、来源数据严禁翻译。
- **表源、架构图与发布**：改表模板先改 [`tables/sources/`](../tables/sources)（正式源：`小剧场2.1`、`纪要`；参考源：`恋爱特化参考`）再跑 `npm run tables:check` / `tables:build`；改跨模块边界先同步 `.arch/*.mmd`；发布前必跑 `npm run lint`、`npm run check:ci`、`npm run build` 并提交更新后的 `dist/`。
