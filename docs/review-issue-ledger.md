# 审查问题台账（1.4.0–1.4.2 历史记录）

> 本文档为 **1.4.0–1.4.2 工程结构审计的历史收口记录**。当前稳定架构事实、模块边界与核心协议请以 [`.arch/`](../.arch/context.mmd) 与 [`architecture-guide.md`](./architecture-guide.md) 为准。

## 历史结构优化摘要

- **1.4.0（P0/P1/P2 收敛）**：入口层、Bootstrap、Phone Core、Table Viewer、Settings App、Beautify 模板、Theater 与发布链路收敛至可检查边界（归档记录：`2026-05-01_1958_P0工程结构边界修复.md`、`2026-05-01_2336_P1工程结构优化收尾.md`）。
- **1.4.2（P1 审计自动化收口）**：
  - **加载互斥**：[`index.js`](../index.js) 通过 `window.__YUZI_PHONE_INSTANCE__` singleton guard 与旧 DOM 痕迹收口扩展/脚本版互斥，由 [`check-script-loader-contract.cjs`](../scripts/check-script-loader-contract.cjs) 守护。
  - **设置与面板清理**：[`flushPhoneSettingsSave()`](../modules/settings/persistence.js) 仅清理扩展防抖并触发宿主 `saveSettingsDebounced()`（非同步落盘）；[`settings-panel.js`](../modules/settings-panel.js) 在重建/卸载时清理旧面板与 listener。
  - **Fusion 资源释放**：[`modules/phone-fusion/runtime.js`](../modules/phone-fusion/runtime.js) 统一 revoke 下载 Object URL，空合并前先 `clearFusionResult()`。
  - **变量读取 readiness**：[`modules/variable-manager/variable-api.js`](../modules/variable-manager/variable-api.js) 具备 MVU bounded wait 及来源 meta 区分。
  - **批量删除与详情一致**：批量删除结果携带 `attemptedRowIndexes` / `failedRowIndexes` / `unattemptedRowIndexes` / `notDeletedRowIndexes`；详情编辑通过 pending/suppress 与外部更新对账。
  - **发布与表源边界**：[`dist/yuzi-phone.bundle.js`](../dist/yuzi-phone.bundle.js) 与 [`dist/yuzi-phone.bundle.css`](../dist/yuzi-phone.bundle.css) 为 manifest 实际加载入口，须随发布提交；正式表源为 `tables/sources/小剧场2.1` 与 `tables/sources/纪要`（`tables/sources/恋爱特化参考` 仅作参考源），分别由 [`check-extension-version-contract.cjs`](../scripts/check-extension-version-contract.cjs) 与 [`check-table-sources-contract.cjs`](../scripts/check-table-sources-contract.cjs) 守护。Phase 7 人工宿主验证未在本台账标记完成。

## 维护规则与验证入口

- 仅追加历史审计记录，不重写当时验证结果；未实施计划统一放入 [`plans/`](../plans)。
- 日常与 CI 检查命令见[构建说明 → 日常开发](../BUILD.md#日常开发)。
