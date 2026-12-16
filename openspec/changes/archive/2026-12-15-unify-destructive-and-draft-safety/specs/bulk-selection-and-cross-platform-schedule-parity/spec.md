# Spec Delta — bulk-selection-and-cross-platform-schedule-parity

## Purpose

消除 Tasks 与 Library 间 `Shift+Click` 语义反转、批量操作栏交互分裂、Web 与原生 Mobile“下周”排期日期不一致，以及原生 Clip 页重复渲染目标选择器的缺陷。

## ADDED Requirements

### Requirement: 3A-5 全仓一致的区间连选与批量操作栏
所有支持多选的列表视图（Tasks、Library 文档、Library Highlights）SHALL 将 `Shift+Click` 唯一绑定为基于锚点的区间连选，Library 的 SidePeek 预览 SHALL 改绑至不与多选冲突的显式入口或修饰键；多选列表 SHALL 提供一致的列表/表头全选、`Esc` 清空选区、底部 `FloatingBulkActionBar` 及清晰的执行后选区重置规则；Inbox 的按筛选范围批处理 SHALL 在文案与界面中明确标识为“应用到当前筛选结果”而非条目勾选。

#### Scenario: 在 Library 文档列表使用 Shift+Click 连续多选
- **WHEN** 用户选中 Library 第 1 篇文档后按住 `Shift` 点击第 4 篇文档
- **THEN** 第 1 至第 4 篇文档均进入批量选中态并展示底部批量操作栏，而不再意外打开 SidePeek 抽屉

### Requirement: 3A-6 Web 与原生 Mobile 共享排期预设日期事实源
任务排期预设（`today`、`tomorrow`、`next_week`）的目标日期计算 SHALL 收敛至 `packages/core` 单一纯函数，Web 与原生 Mobile 调用同一函数并对同一参考日产出完全一致的 ISO 日期（`next_week` 统一为下周一）。

#### Scenario: 周三在 Web 与原生 Mobile 点击“下周”排期预设
- **WHEN** 参考日为周三（例如 `2026-12-16`），用户分别在 Web 与原生 Mobile 对任务点选“下周”
- **THEN** 两端写入的 `scheduledDate` 均为下周一 `2026-12-21`

### Requirement: 3A-7 原生 Clip 捕获页单一目标与空间选择器
原生 Mobile 捕获页在 `clip` 模式下 SHALL 仅渲染一套目标类型与目标空间 Chip 选择器，且页面内不得存在重复的 `capture-dock-target-*` 或 `capture-dock-space-pill` `testID`。

#### Scenario: 在原生端切换到 Clip 模式
- **WHEN** 用户在原生 Mobile 捕获页将目标切换为剪藏（`clip`）
- **THEN** 界面仅显示浮动辅助栏中的一套目标与空间选择器，不出现上下两排重复 Chip
