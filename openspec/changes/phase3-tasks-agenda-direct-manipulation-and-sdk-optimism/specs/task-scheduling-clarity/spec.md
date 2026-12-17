# Spec Delta

## ADDED Requirements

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
