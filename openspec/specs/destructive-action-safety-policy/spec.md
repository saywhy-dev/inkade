# destructive-action-safety-policy Specification

## Purpose

建立全站统一的破坏性操作三分法安全契约，确保同一实体在不同入口（详情、列表右键、侧栏、设置页、批处理）具备一致的确认强度与撤销能力，消除零确认零撤销误删与多套确认组件并存。

## Requirements

### Requirement: 3A-1 破坏性操作三分法与单一确认弹窗
系统 SHALL 按操作可逆性强制执行三类安全策略：
1. 可逆软删除、移入回收站、归档与完成切换 SHALL 直接执行并弹出统一的 5 秒撤销提示（`withUndo`），不阻塞弹窗；
2. 不可逆删除、彻底删除与权限/安全撤权 SHALL 统一通过 `ConfirmActionDialog` 确认（高风险工作区/永久删除要求输入名称或显式危险确认），禁止裸用第二套 `AlertDialog` 或孤立长按确认按钮；
3. 批处理与筛选范围操作 SHALL 先展示受影响条数与范围的预览确认，筛选条件变化时自动作废旧预览，执行后提供撤销。

#### Scenario: 同一实体从不同入口触发删除或撤销
- **WHEN** 用户分别从任务详情页、任务列表/看板右键、子任务行或今日页任务抽屉删除任务，或分别从 Tasks 下拉与侧栏删除 SavedView，或分别从文档弹窗与设置页撤销分享链接
- **THEN** 同一实体在所有入口执行完全一致的确认或撤销契约，不存在一处弹窗确认而另一处零确认零撤销静默删除

#### Scenario: 触发高危设置或附属实体删除
- **WHEN** 用户在设置页或工作区面板删除 RSS 源、Webhook、Public Site、会话、工作区邀请、Briefing 任务、Thread 解绑、日历订阅、项目里程碑、批注/PDF 高亮、实体链接或提醒
- **THEN** 可逆项触发统一撤销提示，不可逆项弹出 `ConfirmActionDialog` 确认，不存在任何静默不可逆删除

### Requirement: 3A-2 项目与实体归档可逆一致
项目、空间与收件箱条目的归档操作 SHALL 明确区分状态并保证可逆反馈一致，其中项目归档 SHALL 提供与空间归档一致的撤销恢复能力。

#### Scenario: 在项目设置抽屉归档项目
- **WHEN** 用户在项目设置抽屉点击归档项目
- **THEN** 系统执行归档并展示带撤销动作的提示条，点击撤销可立即恢复项目为未归档状态

### Requirement: Uniform Undo Safety Net for Task Delete, Batch Mutation, and Filtered Completion
Soft-deleting tasks, executing batch task updates, and completing tasks inside an uncompleted-filtered list SHALL provide an immediate `inkadeNotifier.withUndo` toast reversing the mutation on click without requiring confirmation dialogs.

#### Scenario: Deleting, batch-updating, or completing a task in an open-only list
- **WHEN** a user deletes a task, submits a batch task update, or checks off a task while viewing an uncompleted-only filter
- **THEN** the mutation applies immediately and surfaces a 5-second Undo toast that cleanly reverts the task state if clicked
