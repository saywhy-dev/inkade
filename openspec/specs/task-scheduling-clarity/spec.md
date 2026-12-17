# task-scheduling-clarity Specification

## Purpose

降低待办清单与看板在同分组内的视觉重复噪音，为长标题腾出清晰的两行阅读空间，并在用户将任务安排到截止日期之后时给出及时但非破坏性的越期提示。

## Requirements

### Requirement: B3 待办清单与看板同组去重及两行长标题
当待办清单按日期分组或看板按排期/状态分列时，行内与卡片 SHALL 隐藏与所属分组标题完全重复的日期或状态标签，并在跨日或混排视图自动恢复；长标题允许多行完整可读且虚拟列表不发生行重叠。

#### Scenario: 同日与跨日视图切换
- **WHEN** 用户在按“今天”分组的待办列表或按状态分列的看板查看长标题任务，随后切入跨日筛选或搜索结果
- **THEN** 同组内不再逐行重复显示当天日期或所属列状态，两行长标题在虚拟滚动中高度准确无重叠；进入跨日或混合状态视图后自动恢复对应日期与状态标识

### Requirement: B4 排期越过截止日独立轻提醒
当用户通过拖动或快捷排期将任务安排至晚于其截止日期的日期时，系统 SHALL 仅更新排期字段而不修改截止日期，同时向用户展示明确的越期提醒。

#### Scenario: 拖动任务排期晚于截止日
- **WHEN** 一条截止日期为周四的任务被拖动安排到周五执行
- **THEN** 任务排期成功更新为周五、原截止日期仍保持为周四，界面即时弹出越期轻提醒提示用户该安排已超过截止日

### Requirement: View-Scoped Task Filters, Single Board Grouping Source, and Batch Reset
Tasks views SHALL display only filter and display controls valid for the active view/group (`groupFilter` hidden in Agenda, Agenda `showCompleted` disabled when top-bar `status` overrides it, `is_not completed` mapped accurately), unify `boardGroupBy` onto a single state source, forward single `space`/`tag` filters and `onClickTag`, clear `selectedBatchIds` on leaving `list`, and decouple KPI counts from active groups.

#### Scenario: Switching between Tasks List, Board, and Agenda views with filters and batch selection
- **WHEN** a user selects items in `list` and switches to `agenda`, sets a top-bar `status` rule, or switches `boardGroupBy` and clicks a tag on a board card
- **THEN** leaving `list` clears `selectedBatchIds`, Agenda hides `groupFilter` and disables overridden `showCompleted`, Board reflects the single `boardGroupBy` state (including SavedViews) with working `onClickTag`, and KPI counts stay consistent

### Requirement: Cohesive Task Detail Drawer with Online Bridge Delegation and Steering
`TaskDetailDrawer` SHALL merge duplicate "More properties" panels, render a subtask section header with top border, hover/more menu, `Esc` rename blur guard, and parent breadcrumb, display an online `BridgeSession` green indicator during delegation, and embed `ThreadSteeringBar` for live steering.

#### Scenario: Editing subtasks, canceling rename with Esc, or viewing delegated session in TaskDetailDrawer
- **WHEN** a user presses `Escape` while renaming a subtask, navigates into a subtask drawer, or opens a delegated task with an active session/online Bridge
- **THEN** `Escape` cancels rename cleanly without blur double-submit, the header displays a parent breadcrumb, delegation highlights online `BridgeSession` status, and `ThreadSteeringBar` allows inline steering
