## Agent skills

### Issue tracker

本项目的需求规格和开发任务只记录为本地 Markdown 文件，不发布到远程平台。详细规则见 `docs/agents/issue-tracker.md`。

### Interview records

只有用户明确调用 `$grill-me` 或 `$grill-with-docs` 时，才能创建或更新 `.scratch/<feature-slug>/interview-notes.md`，并逐字记录可见的 Codex 问题与用户回答。普通需求讨论、设计讨论、直接实现，或自然语言要求“问几个问题”均不得写入 `.scratch/`。访谈不得创建或更新 `spec.md`；只有用户明确调用 `$to-spec` 后才能创建或更新正式规格，只有用户明确调用 `$to-tickets` 后才能创建或更新任务文件。详细规则见 `docs/agents/issue-tracker.md`。

### Domain docs

本项目采用单一领域上下文。领域术语与架构决策的读取规则见 `docs/agents/domain.md`。排查手机表格或酒馆底部面板的显示问题，先看[按问题找源码](docs/README.md#表格显示按问题找源码)。



## 内容预设的作者交接

修改小手机公开的主题、字体、生图或展示能力时，遵循 [内容预设作者交接](docs/content-preset-authoring-handoff.md)，同步工作台自带说明、示例、校验与纯测试模拟。普通用户制作美化不需要小手机源码。

## 小手机 UI 美化

新增功能或页面的界面美化，先读 [小手机 UI 变量](docs/phone-ui-variables.md)，复用其中已登记的类名、弹层与 token，尤其是「设置分组列表与公共弹层」一节；不得另起平行样式体系。新增公共美化类型时，同步登记到该文档。
