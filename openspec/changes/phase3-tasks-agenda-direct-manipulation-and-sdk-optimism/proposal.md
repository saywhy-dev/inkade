# Proposal

## Why

当前任务、日程与知识库/文档高频交互存在三类集中破损：① FullCalendar v7 主题对比变量错绑导致拖入与选区镜像变成黑底黑字并误渲染勾选框、定时块 `overflow: hidden` 裁切 Resize 热区、跨分页 `task: null` 投影死块点击零响应、任务与日程域存在 5 类假联动；② SDK 任务层缺失 `onMutate` 乐观更新与日历缓存联动（且重复任务同步阻塞 `await syncNow()`），导致远程访问粘滞、删除/批量改任务缺乏 `withUndo` 安全网（盲区 #3）；③ 编辑器 `/task` 无回调插报错卡带死按钮（`M3 P0-3`）、`DocumentListView` 全宽滚动层倒置（`M4 P0-9`）、批注卡片悬浮跳动与药丸输入框风格分裂（图 9/11）及 Daily/Library 假联动阻碍核心工作流。需要在 Phase 4 全站抛光前，一次打透任务、日程与核心直操作体验。

## What Changes

- **FullCalendar v7 对比度、Resize、投影死块与暗色微字号修复（图 4/5/6/8/13、`M2 P0-1/2`、`M2-P1-8/9/10`、`M2-P2-17`）**：
  - 修复 `packages/ui/src/theme/fullcalendar.css` `--fc-classic-event-contrast` 与 `--fc-event-contrast-color` 为 `var(--primary-foreground)`；`apps/web/src/features/tasks/useAgendaDragDrop.ts` `Draggable.eventData` 补 `className`/`color`；`AgendaEventCard` 区分 `isMirror`/`isSelectMirror` 隐藏 Checkbox；
  - 解除定时块 `overflow: hidden` 对 `bottom: -4px` Resize 热区的裁切，绘制居中微横线抓手 + `ns-resize` 光标并开启 `eventResizableFromStart`；修复 `.inkade-fc-untimed-event` 后序覆盖 `:hover`、提高暗色混色比例（14%/32%）并收敛 `9px`/`10px` 微字号至 10–11px；月视图多日拖选透传 `scheduledEndDate`；
  - 为 `AgendaCalendarKernel.tsx:194-196` `task === null` 分支增加 `task_summary` 点击打开详情（`M2 P0-2`）；
  - 将 `AgendaCalendarLayers`（8 色点收入 Popover）迁至工具栏右上角独立 Popover；重构 `AgendaTaskQuickEditor` 时长/优先级为 `SegmentedControl` + 色点并分层动作；修复 `AgendaMiniMonth` 周内 hover 反白（`hover:bg-primary/18`）与「今日」`ring-1 ring-primary/60`；统一 `AgendaToolbar` 数量与耗时同口径。
- **`@inkade/sdk` 唯一层任务乐观更新 + `withUndo` 安全网（M1 修正并前置，盲区 #3）**：
  - **严禁在 UI 列表手写第二套乐观补丁**，全部收口至 `@inkade/sdk`：为 `useLocalFirstTaskMutations`（覆盖 `!syncCtx?.engine` 分支与同步 `onMutate` 前置）及 `packages/sdk/src/react/mutations/tasks.ts` 补齐 `onMutate` 乐观缓存 + `onError` 回滚；
  - 将 `local-first-tasks.ts:243-249,479-490` 重复任务的 `await syncNow()` 改为后台非阻塞触发，前置 `markRecentlyCompleted`；
  - 扩展 `replica-cache-sync.ts:103` `syncTaskCachesFromReplica` 同步联动刷新 `calendarEvents` 缓存；清理 `useAgendaTaskCompletion.ts:15` 过时注释（仅保留 `latestByIdRef` 防弹出框脱靶）；
  - 为 `useTaskLifecycleMutations.ts:68,173` 任务删除、批量更新与未完成列表勾选补齐 `inkadeNotifier.withUndo`。
- **任务域 5 类假联动与抽屉体验修复（图 4/7、`M2-P1-3/4/5/6/7/9/11/13`）**：
  - `TasksHeaderBar` 日程隐藏无效 `groupFilter`；`ViewDisplayPopover` 按视图/分组白名单展示 `showCardDetails`/`showCompletedInAll`；有顶栏 `status` 规则时禁用日程「显示已完成」并修正 `is_not completed` 映射；
  - `TasksBoardColumn` 补传 `onClickTag`；统一 4 种 `boardGroupBy` 状态源并收口重复入口；补全单条 `space`/`tag` 客户端过滤透传（`useTasksListModel.ts`）；离场 `list` 自动清空 `selectedBatchIds`；解耦 KPI 计数；
  - `TaskDetailDrawer` 合并两处「更多属性」、子任务区补区段头与顶分割线 + 改 hover/更多菜单 + 修 `Esc` 退出重命名拦截 `onBlur` + 头部补父任务面包屑；任务委派展示在线 `BridgeSession` 绿点并嵌入 `ThreadSteeringBar`。
- **文档/编辑器与知识库非 Agent P0 修复（图 9/11、`M3 P0-3`、`M4 P0-9` Library 半边、`M4-P1-4/6`）**：
  - 修复 `/task` 无回调插报错卡与死按钮（`M3 P0-3`）；修复 `DocumentListView.tsx:171-185` 将全宽 `<ScrollArea lockAxis="x">` 提至 `resolveWidthContainerClass` 外层（`M4 P0-9`）；修复 `MarginaliaHighlightCard`（右上角绝对浮层 + 合并重复「转为待办」）与 `DocumentTasksPopover`（`rounded-md` 输入框 + 专属占位文案）；修复 `DailyNodeContextMenu.tsx:32` `"document"` 模式右键误入任务菜单（`M4-P1-6`）及 `LibraryToolbarHeader` Highlights/Board/Table 假联动（`M4-P1-4`）。

### Wave Dependencies & Boundaries

- **前置依赖**：依赖 Phase 0（`Button` 区分、`DatePicker` 三档高度、`DropIndicator`、`ScrollArea lockAxis="x"`）、Phase 1（委派认领状态机与 `useSessionCapabilities`）及 Phase 2（复用 `ThreadSteeringBar` 与清零 `/threads` 引用）。
- **下游阻塞**：Phase 4（全站骨架对齐、CJK IME 全量审计、设置页重组与最终抛光）在本波打透核心直接操作后收口。
- **禁止越界范围（Non-Goals）**：不在 UI 组件层自造第二套乐观缓存、不修改 Phase 4 负责的设置页 IA 重组与全站 20+ 错误人话化，不纳入 Phase 5 延后的 `G1/G2/G3` 原生能力。

## Capabilities

### New Capabilities

- （无）

### Modified Capabilities

- `enterprise-agenda-calendar`: 修复 FullCalendar 对比色、镜像 Checkbox 抑制、Resize 热区释放与抓手、`eventResizableFromStart`、`task: null` 跨分页点击（`M2 P0-2`）、全天块 hover、暗色微字号（`M2-P2-17`）、`AgendaCalendarLayers` 迁至工具栏 Popover 及快捷编辑器/迷你月历视觉对齐。
- `headless-sdk-lifecycle`: 下沉并锁定任务乐观更新至 `@inkade/sdk` 唯一层（`onMutate`/`onError` 回滚 + 非阻塞重复任务同步 + `syncTaskCachesFromReplica` 联动 `calendarEvents` 刷新）。
- `destructive-action-safety-policy`: 为任务删除、批量修改与未完成列表快速完成勾选补齐 `inkadeNotifier.withUndo` 撤销安全网。
- `task-scheduling-clarity`: 消除任务顶栏/视图/看板/抽屉 5 类假联动，统一 4 种看板分组状态源，并完善 `TaskDetailDrawer` 子任务/面包屑/在线 `BridgeSession` 绿点与内嵌 `ThreadSteeringBar`。
- `unified-task-composer`: 修复 `/task` 无回调报错卡与死按钮（`M3 P0-3`）、`DocumentListView` 全宽滚动层倒置（`M4 P0-9`）、`MarginaliaHighlightCard` 与 `DocumentTasksPopover`、Daily 文档右键分支（`M4-P1-6`）及 Library 工具栏假联动（`M4-P1-4`）。

## Impact

- **受影响代码**：`packages/ui/src/theme/fullcalendar.css`、`packages/sdk/src/react/{mutations/tasks,sync/local-first-tasks,replica/replica-cache-sync}.ts`、`packages/editor/src/{article/article-editor/article-slash-command-groups.tsx,task-embed/InkadeTaskBlock.tsx,task-embed/InkadeTaskNodeView.tsx,core/MarginaliaHighlightCard.tsx}`、`apps/web/src/features/tasks/**`（`useAgendaDragDrop.ts`、`agenda/*`、`components/*`、`hooks/*`、`useTasksListModel.ts`）、`apps/web/src/features/docs/DocumentTasksPopover.tsx`、`apps/web/src/features/daily/DailyNodeContextMenu.tsx`、`apps/web/src/features/library/{DocumentListView,components/LibraryToolbarHeader,components/LibraryBoardColumn,hooks/useLibraryTableState}.tsx*`。
- **受影响测试与门禁**：`tasks-local-first-mutations.test.tsx`、`packages/sdk/src/react/sync/local-first-entities.test.tsx`、`packages/sdk/src/react/replica/replica-tasks.test.ts`、`apps/web/src/features/tasks/**` 单测、Playwright 日程拖拽/Resize 回归、`check:static`、`lint`、`typecheck`、`prepare:mobile-editor` + `verify:mobile-editor`。
