## Agent skills

### Issue tracker

本项目的需求规格和开发任务只记录为本地 Markdown 文件，不发布到远程平台。详细规则见 `docs/agents/issue-tracker.md`。

### Interview records

只有用户明确调用 `$grill-me` 或 `$grill-with-docs` 时，才能创建或更新 `.scratch/<feature-slug>/interview-notes.md`，并逐字记录可见的 Codex 问题与用户回答。普通需求讨论、设计讨论、直接实现，或自然语言要求“问几个问题”均不得写入 `.scratch/`。访谈不得创建或更新 `spec.md`；只有用户明确调用 `$to-spec` 后才能创建或更新正式规格，只有用户明确调用 `$to-tickets` 后才能创建或更新任务文件。详细规则见 `docs/agents/issue-tracker.md`。

### Domain docs

本项目采用单一领域上下文。领域术语与架构决策的读取规则见 `docs/agents/domain.md`。排查手机表格或酒馆底部面板的显示问题，先看[按问题找源码](docs/README.md#表格显示按问题找源码)。

## 架构图与 AI 检索边界

- 理解全局模块边界、生命周期与核心协议，优先阅读 `.arch/context.mmd` 及对应子图，再查 [docs/README.md](docs/README.md) 与 [docs/architecture-guide.md](docs/architecture-guide.md)。
- **检索忽略目录**：排查运行时源码时不要检索 `dist/`（构建产物）、`docs/图片与前端知识库/`（外部参考代码）、`.scratch/`（历史访谈草稿）；除非任务明确涉及美化制作工作台，也不要将 `玉子美化/` 混入扩展运行时上下文。
- [`docs/reference/`](docs/README.md#reference-子目录)仅在需要核对宿主接口、表结构或模板规范时打开对应文件，日常源码检索跳过该目录。

## 轻量降熵护栏（借鉴 ADD / arch-model）

- **Rule of Two（共性抽离）**：同类界面骨架、跨模块协议或状态流程出现第 2 次时，优先收敛到共享深模块，禁止复制粘贴出平行的大文件。
- **先齐边界再落码**：涉及跨模块边界、路由、持久化结构或核心同步协议的改动，先核对并同步更新对应 `.arch/*.mmd`，再改代码。
- **文档不堆流水账**：微观防御与边界校验优先用模块封装和行为测试守住，不向 `docs/architecture-guide.md` 或 `CONTEXT.md` 追加代码逐行复述或历史修 bug 流水账。

## 内容预设的作者交接

修改小手机公开的主题、字体、生图或展示能力时，遵循 [内容预设作者交接](docs/content-preset-authoring-handoff.md)，同步工作台自带说明、示例、校验与纯测试模拟。普通用户制作美化不需要小手机源码。

## 小手机 UI 美化

新增功能或页面的界面美化，先读 [小手机 UI 变量](docs/phone-ui-variables.md)，复用其中已登记的类名、弹层与 token，尤其是「设置分组列表与公共弹层」一节；不得另起平行样式体系。新增公共美化类型时，同步登记到该文档。
