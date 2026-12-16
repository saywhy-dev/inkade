# Design — Wave 3A：止血与信任底线（删除安全、草稿防丢、批量连选与跨端排期）

## Context

动机与问题实证见 [proposal.md](./proposal.md) 及 4 路只读审计（独立只读审计）。本变更全部落在前端与 `@inkade/core` 纯函数层，**零后端 API 改动、零 DB DDL 改动、零 Sync V2 线协议改动、零触碰 `apps/web/src/features/mobile-editor/**`**，可优先作为 Wave 3 第一批安全落地。

## Goals / Non-Goals

**Goals:**
- 以破坏性操作三分法彻底拉平全站删除/归档/撤权/批处理的确认强度与撤销能力，消灭 13 处零确认零撤销高危入口与同一实体 4 套删除契约。
- 消除项目属性每键直写服务端、任务抽屉关闭静默丢错、批注提交前清草稿、创建类弹窗误关丢稿与 IME 误提交。
- 统一 Tasks / Library / Highlights 区间连选（`Shift+Click`）与批量栏契约；将 `next_week` 排期日期计算收敛到 `packages/core` 双端共享；删除原生 Clip 页重复 Chip。

**Non-Goals:**
- 不改动后端 `delete` / `trash` / `archive` 路由或权限矩阵（仍严格遵守服务端 6-mouth Scope Pushdown 与 `denyHardDelete`）。
- 不在本批重构全站菜单渲染器、快捷键注册表或手写视觉组件（分别归属 Wave 3B / 3C / 3D）。
- 不引入“旧开关/兼容模式”，按零兼容原则一次性迁移调用点与测试。

## Decisions

### D1 · 破坏性操作三分法与 `ConfirmActionDialog` 唯一化
- **分类契约**：
  1. **Tier 1（可逆软删/归档/完成）**：文档移入回收站、空间/项目/收件箱归档、任务完成、大纲节点删除 → 立即执行 + 5 秒 `inkadeNotifier.withUndo`，不弹窗打断。
  2. **Tier 2（不可逆/安全撤权/永久删除）**：任务硬删除（`deleteTask`）、子任务删除、SavedView 删除、分享链接撤销、永久删除回收站文档、工作区/成员移除、Token/Scope/Template/ContextPack、以及 13 处零确认高危入口（RSS、Webhook、Public Site、Account Session、Invitation、Briefing Job、Thread unbind、Calendar Subscription、Milestone、批注/PDF 高亮删除、Entity Link、Reminder）→ 统一由 `ConfirmActionDialog` 承接（高风险工作区删除支持可选名称校验 prop `confirmTextMatch`）。
  3. **Tier 3（范围批处理）**：Inbox 批量清理/归档维持“预览确认 Dialog（筛选变更自动作废）+ Undo”，文案与交互显式标注为“应用到当前筛选结果”。
- **组件收口**：把 `WorkspaceSettings.tsx:128-155`、`WorkspaceMembersCard.tsx:217-259` 的裸 `AlertDialog` 与 `TrashListViews.tsx:120-129` 的 `HoldConfirmButton` 统一迁移到 `ConfirmActionDialog`（高风险项使用 `confirmTextMatch` 或显式确认按钮），同时移除 `TaskDetailHeader.tsx:251-270` 内联确认条，使任务删除在详情/列表右键/子任务/Daily 4 个入口 100% 一致（Daily 抽屉删除同步补齐统一 Toast 反馈）。

### D2 · 统一草稿提交与防丢守卫
- **项目自定义属性**：`ProjectCustomPropertiesSection.tsx:51-134` 的文本/数字输入改为本地受控草稿，仅在 `onBlur` / `Enter`（非 IME 组合态）时与原值比较，有变化才调用一次 `onUpdateProperties`；失败时回滚草稿并弹出错误提示，避免每敲一字发请求 + 刷 Toast。
- **任务抽屉关闭与切实体安全**：`TaskDetailDrawer.tsx:207-212` 将关闭回调改为 `async`：`await autosave.flushPendingTextEdits()` 成功后再 `onOpenChange(false)`；若 flush 失败则保持抽屉打开、保留用户输入并聚焦错误提示（用户可显式点“放弃更改并关闭”）；切换 `task.id` 时重置本地草稿态避免串任务。
- **批注与属性失败保留**：`InspectorAnnotationsTab.tsx:58-59` 改为 `mutateAsync` 成功后才清 `draft`；`SchemaTypedFieldControl.tsx:82-195` 引入本地受控状态，提交失败时回滚或显式标脏而非依赖不变的 `key` 残留假值。
- **防丢与 IME 统一**：`CreateSpaceDialog`、`CreateProjectDialog`、`SavedViewCreateDialog`、`TasksSaveViewDialog` 接入既有 `useDraftCloseGuard`；为 `TaskDetailSubtasksSection.tsx:77-78`、`TasksSaveViewDialog.tsx:56`、`TaskAttributeFields.tsx:186` 补齐 `isImeEvent` / `isComposing` 守卫；将 `LibraryTagEditDialog.tsx:70-79` 的 `Cmd/Ctrl+Enter` 监听挂到表单/输入容器。

### D3 · 批量多选语义统一、跨端排期共享与 Clip 去重
- **Shift+Click 唯一语义**：在 `LibraryListRowItem.tsx:93-98`、`useLibrarySelection.ts:94-100` 引入与 `computeNextBatchSelection`（`useTasksBatchAndKeyboard.ts:36-56`）共享的纯函数 `computeAnchorRangeSelection`，使 `Shift+Click` 在 Library List / Grid / Table / Highlights 中均执行区间连选；Library 的 SidePeek 改为显式行尾预览按钮 + `Alt+Click`（不与 `Shift` 连选及 `Cmd/Ctrl+Click` 分屏冲突）。同步把 Tasks 的全选入口提升到列表头（保留 More 菜单镜像），Highlights 补齐 `Esc` 清选区并明确区分“只读复制/导出（保留选区）”与“变更类批处理（成功后清选区 + Undo）”。
- **排期预设下沉 `packages/core`**：在 `packages/core/src/dates.ts` 新增 `resolveTaskSchedulePresetDate(preset, referenceDate)`（`next_week` 统一走下周一），`apps/web/src/features/tasks/schedule-presets.ts` 与 `apps/mobile/src/features/tasks/task-helpers.ts` 直接复用并删除原生端 `today + 7` 私有实现。
- **原生 Clip 重复 Chip 修复**：删除 `apps/mobile/src/features/capture/CaptureComposerBody.tsx:279-309` 在 `target === "clip"` 下的重复 `chipsBar`，仅保留 `CaptureAccessoryToolbar.tsx:235-252` 作为唯一目标/空间选择器（保留单份 `capture-dock-target-*` 与 `capture-dock-space-pill` `testID`）。

## Risks / Trade-offs

- [修改 Library `Shift+Click` 行为可能影响已有单测/E2E] → 全局搜索 `Shift` 与 `SidePeek` 测试断言并同步迁移到新触发方式（零兼容策略）。
- [任务列表右键删除从“直接删”改为“弹 `ConfirmActionDialog`”] → 补齐组件测试验证取消不发请求、确认才发请求，避免误删。
- [高 CC 棘轮当前 `31/32` 余量仅 1 格] → 所有新增逻辑抽离为小型纯函数/独立 hook，严守单函数圈复杂度 `<= 20`，避免触碰 35 墙与 32 棘轮。

## Migration Plan

按 `1. 跨端排期与 Clip 去重（零风险独立） → 2. 破坏性操作三分法收口 → 3. 草稿保存与防丢生命周期 → 4. 批量多选与 Shift+Click 统一 → 5. 全量门禁` 顺序推进。
