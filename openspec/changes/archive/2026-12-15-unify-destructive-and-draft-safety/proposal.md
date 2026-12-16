# Proposal

## Why

四路全仓只读深查（独立只读审计）暴露出一批会直接引发数据误删、静默丢稿、肌肉记忆反转与跨端日期错位的 P0 交互分裂：同一任务删除在 4 个入口拥有 4 套确认/撤销契约，全站另有 13 处高危删除零确认且零撤销；`ProjectCustomPropertiesSection` 每敲一个字符就直写服务端并弹一次成功 Toast，`TaskDetailDrawer` 关闭时异步 flush 不阻断且无草稿兜底，`InspectorAnnotationsTab` 在提交前就清空草稿；`Shift+Click` 在 Tasks 是区间连选、在 Library 却打开 SidePeek；Web 与原生 Mobile 的“下周”分别落到下周一与今天 +7 天；原生 Clip 剪藏页同屏挂载了两排完全重复（连 `testID` 撞车）的目标/空间 Chip。本变更作为 Wave 3 止血批（3A），先消除所有高危数据安全与交互冲突真 Bug，零 DB DDL、零服务端协议改动。

## What Changes

- **破坏性操作三分法（消除同一实体多套删除/归档/确认契约）**：
  - 确立全站统一破坏性操作策略：可逆软删/移入回收站/归档统一直接执行 + 5 秒 `withUndo`；不可逆/安全权限/永久删除统一走 `ConfirmActionDialog`（废除裸 `AlertDialog` 双轨与 Web 孤立的 `HoldConfirmButton`）；批处理/筛选范围操作统一先预览确认（条件变化即作废）+ 撤销。
  - 统一任务删除 4 入口（详情页、列表/看板右键、子任务、Daily 抽屉）、SavedView 删除 2 入口（Tasks 弹出层 vs 侧栏）、ShareLink 撤销 2 入口（文档弹窗/Inspector vs 设置页）、项目归档 Undo，并补齐 RSS、Webhook、Public Site、Account Session、Workspace Invitation、Briefing Job、Thread unbind、Calendar Subscription、Project Milestone、批注/PDF 高亮、实体链接与 Reminder 共 13 处零确认零撤销入口的安全保护。
- **编辑保存与草稿防丢统一生命周期**：
  - 修复 `ProjectCustomPropertiesSection` 每键写库 + 无条件弹 Toast 缺陷，改为 `onBlur`/`Enter` 批次提交 + 失败回滚。
  - 修复 `TaskDetailDrawer` 关抽屉 fire-and-forget flush 丢错问题，补齐关闭等待/草稿保留与重开不串旧态；修复 `InspectorAnnotationsTab` 提交前清草稿导致失败丢字；修复 `SchemaTypedFieldControl` 失败后输入框残留脏值。
  - 补齐 `TaskDetailSubtasksSection`、`TasksSaveViewDialog`、`TaskAttributeFields` 缺失的 IME `isComposing` 守卫与 `LibraryTagEditDialog` 的 `Cmd+Enter` 绑定；为创建类 Dialog（`CreateSpaceDialog`、`CreateProjectDialog`、`SavedViewCreateDialog`、`TasksSaveViewDialog`）接入 `useDraftCloseGuard`。
- **批量多选统一与跨端排期真 Bug 止血**：
  - **BREAKING**：统一全仓 `Shift+Click` 为区间连选（Library `Shift+Click` 改为连选，SidePeek 改绑明确非冲突入口/修饰键），统一 Tasks / Library / Highlights 的多选入口、列表/表头全选、`Esc` 清选区、执行后清选区与底部 `FloatingBulkActionBar`（Inbox 范围批处理在文案与交互上明确区分为“应用到当前筛选结果”）。
  - 将任务排期预设日期解析（`today` / `tomorrow` / `next_week`）下沉至 `packages/core` 单一事实源，Web 与原生 Mobile 共用同一套 `next_monday` 规则。
  - 移除原生 Mobile `CaptureComposerBody` 在 Clip 模式下与 `CaptureAccessoryToolbar` 重复挂载的目标/空间 Chip 行。

## Capabilities

### New Capabilities

- `destructive-action-safety-policy`: 全站破坏性操作（软删、归档、硬删、撤权、批处理）的三分法安全契约与跨入口一致性。
- `entity-draft-and-autosave-lifecycle`: 实体属性、任务抽屉、批注草稿与创建类弹窗的统一提交、防丢拦截、失败保留/回滚与 IME 保护契约。
- `bulk-selection-and-cross-platform-schedule-parity`: 全仓一致的区间连选与批量操作栏契约、Web/Mobile 共享排期预设日期解析，以及原生 Clip 捕获页单套目标选择器约束。

### Modified Capabilities

<!-- None: 不改变现有 DB schema、Sync V2 协议或 6-mouth SQL Scope Pushdown 授权边界。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/core`：新增共享排期预设日期解析 helper（如 `resolveTaskSchedulePresetDate`）及单测。
  - `apps/web`：`features/tasks/`、`features/daily/`、`features/library/`、`features/docs/`、`features/projects/`、`features/inbox/`、`features/threads/`、`components/workspace-sidebar/`、`pages/trash/`、`pages/settings/`、`components/{CreateSpaceDialog,SavedViewCreateDialog}.tsx`。
  - `apps/mobile`：`features/tasks/task-helpers.ts`、`features/capture/{CaptureComposerBody,CaptureAccessoryToolbar}.tsx`。
  - `packages/i18n`：`zh-CN` / `en-US` 双语同步确认文案与 Inbox 范围批处理文案。
- **V3 隔离**：零服务端 API 变更、零 DB DDL 变更、零 Sync V2 改动、不触碰 `apps/web/src/features/mobile-editor/**`，可独立于主分支 V3.2 立即实施。
