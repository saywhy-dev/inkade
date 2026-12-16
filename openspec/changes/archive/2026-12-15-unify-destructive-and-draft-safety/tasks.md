# Tasks — Wave 3A：止血与信任底线（删除安全、草稿防丢、批量连选与跨端排期）

对照 [design.md](./design.md) 与 `specs/` 下 3 份规格执行。严守边界：零 DB DDL / 零 Sync 协议改动、不触碰 `apps/web/src/features/mobile-editor/**`、严守高 CC 棘轮（`<= 32`）与 `check:knip` 零死导出。

## 1. 跨端排期预设事实源与原生 Clip 重复 Chip 清理（3A-6、3A-7）

- [x] 1.1 在 `packages/core/src/dates.ts` 新增共享函数 `resolveTaskSchedulePresetDate(preset: "today" | "tomorrow" | "next_week", referenceDate: string)`（`next_week` 统一为下周一）并补充跨周/周三/周日/跨年单测；将 `apps/web/src/features/tasks/schedule-presets.ts` 与 `apps/mobile/src/features/tasks/task-helpers.ts` 迁移至该单一事实源，删除原生端 `today + 7` 私有实现。
- [x] 1.2 删除 `apps/mobile/src/features/capture/CaptureComposerBody.tsx:279-309` 在 `clip` 模式下的重复目标/空间 `chipsBar`，仅保留 `CaptureAccessoryToolbar.tsx:235-252` 作为唯一选择器；更新相关单测并断言页面内每个 `capture-dock-target-*` 与 `capture-dock-space-pill` 唯一存在。

## 2. 破坏性操作三分法与高危入口收口（3A-1、3A-2）

- [x] 2.1 增强 `ConfirmActionDialog` 支持可选高风险确认输入（`confirmTextMatch`），将 `WorkspaceSettings.tsx:128-155`、`WorkspaceMembersCard.tsx:217-259` 的裸 `AlertDialog` 与 `TrashListViews.tsx:120-129` 的 `HoldConfirmButton` 统一收口到 `ConfirmActionDialog`（检查 `HoldConfirmButton` 若 Web 侧零引用则清理死导出或保留供 Mobile 原生设置按设计消费）。
- [x] 2.2 统一同一实体跨入口的删除/撤销/归档契约：任务删除 4 入口（`TaskDetailHeader.tsx` 去内联确认条、`TaskItemCard.tsx` 右键、`TaskDetailSubtasksSection.tsx` 子任务、`useDailyTaskMutations.ts` 补确认与 Toast）、SavedView 删除 2 入口（`SidebarTagTree.tsx` 补 `ConfirmActionDialog` 对齐 `TasksSavedViewsControl.tsx`）、ShareLink 撤销 2 入口（`ShareLinkRow.tsx` 补确认对齐 `ShareLinksSettings.tsx`）、项目归档（`ProjectSettingsDrawer.tsx` 补 5s `withUndo` 对齐 `SpacesSettings.tsx`）。
- [x] 2.3 为 13 处零确认零撤销高危入口逐一按三分法补齐 `ConfirmActionDialog`（不可逆项）或 `withUndo`（可逆项）：`RssPanel.tsx`、`WebhookPanel.tsx`、`PublicSitesSection.tsx`、`AccountSecurityCards.tsx`、`WorkspaceInvitationsCard.tsx`、`BriefingJobCard.tsx`、`ThreadBindingCard.tsx`（unbind）、`AgendaCalendarLayers.tsx`（calendar subscription）、`ProjectMilestonesSection.tsx`、`useDocumentHighlightMutations.ts`、`PdfPageCanvas.tsx`、`TaskDetailLinksAndProperties.tsx`、`TaskDetailTrackingSection.tsx`（reminder），同步补充双语 i18n 文案与单测。

## 3. 编辑保存与草稿防丢生命周期修复（3A-3、3A-4）

- [x] 3.1 重构 `apps/web/src/features/projects/ProjectCustomPropertiesSection.tsx` 文本与数字输入为本地受控草稿，`onBlur` / 非 IME `Enter` 才触发单次 `onUpdateProperties`，失败回滚且不刷屏 Toast；修复 `apps/web/src/features/docs/inspector/SchemaTypedFieldControl.tsx` 提交失败后输入框残留假值问题。
- [x] 3.2 修复 `apps/web/src/features/tasks/TaskDetailDrawer.tsx:207-212` 关闭前等待 `flushPendingTextEdits()` 完成，失败时保留草稿并阻止静默关闭（提供“放弃更改并关闭”），切任务重置草稿态；修复 `apps/web/src/features/docs/inspector/InspectorAnnotationsTab.tsx:58-59` 仅在提交成功后清草稿。
- [x] 3.3 为 `CreateSpaceDialog.tsx`、`CreateProjectDialog.tsx`、`SavedViewCreateDialog.tsx`、`TasksSaveViewDialog.tsx` 接入 `useDraftCloseGuard`；为 `TaskDetailSubtasksSection.tsx`、`TasksSaveViewDialog.tsx`、`TaskAttributeFields.tsx` 补齐 IME `isComposing` 守卫；修复 `LibraryTagEditDialog.tsx` 在输入框内按 `Cmd/Ctrl+Enter` 即可保存。

## 4. 批量多选与 `Shift+Click` 唯一语义收敛（3A-5）

- [x] 4.1 抽取共享纯函数 `computeAnchorRangeSelection`，将 `LibraryListRowItem.tsx`、`LibraryGridCard.tsx`、`useLibrarySelection.ts` 与 `LibraryHighlightsMode.tsx` 的 `Shift+Click` 统一改为区间连选；将 Library SidePeek 预览改绑至显式行尾预览按钮 + `Alt+Click`；在 Tasks 列表头补充全选入口、为 Highlights 补齐 `Esc` 清选区；在 Inbox 批处理确认与文案中明确标识“应用到当前筛选结果”。

## 5. 全量门禁与回归验证

- [x] 5.1 运行 `bun run check:static`、`bun run check:i18n`、`bun run lint`、`bun run typecheck`、受影响 Web/Mobile/Core 单元测试与相关 Playwright E2E（`layout-craft-gates.spec.ts`、`enterprise-agenda.spec.ts`、`control-ui-acceptance.spec.ts`），并执行 `bunx openspec validate unify-destructive-and-draft-safety --strict` 确认零回归、零死导出、零棘轮回退。
