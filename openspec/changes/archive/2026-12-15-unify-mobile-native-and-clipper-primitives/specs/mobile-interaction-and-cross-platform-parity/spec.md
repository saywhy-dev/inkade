# Spec Delta — mobile-interaction-and-cross-platform-parity

## Purpose

统一原生 Mobile 内部的删除/确认/撤销安全级别、滑动与长按手势契约、5 核心页搜索筛选语义，并补齐任务详情编辑/删除等关键跨端心智落差。

## ADDED Requirements

### Requirement: 3D-3 原生端统一 ActionSafetyPolicy 与 Swipe/长按契约
1. 原生端 SHALL 遵循由 `packages/core` 定义的统一 `ActionSafetyPolicy`：可逆变更（含任务优先级修改、归档/移动/完成）统一提供 Undo Toast（收件箱归档同步提供可选留备忘入口）；不可逆数据变更（批注删除、冲突覆盖、删除任务）走共享 `ConfirmActionSheet`；高危连接/缓存设置保留 `HoldConfirmButton`；系统登出阻塞保留 `Alert.alert`；
2. 依据 `packages/core` 的 `SwipeActionSpec`，所有列表行 SHALL 统一 `MobileRow` 契约：短按进入详情、长按打开快捷操作 Sheet（修复 `MobileAgendaTimedBlock` 长按误跳详情页）、行尾 `···` 作为无障碍入口，各实体左/右滑语义明确注册且一致。

#### Scenario: 在原生端长按日程时间块或修改任务优先级
- **WHEN** 用户在原生日程视图长按某个时间块，或在任务详情修改任务优先级
- **THEN** 长按时间块与长按任务列表行一致打开快捷操作 Sheet；修改优先级后提供与修改状态一致的撤销提示

### Requirement: 3D-4 5 核心页搜索筛选一致化与任务详情跨端对齐
1. 原生 `daily`、`tasks`、`inbox`、`library`、`threads` 5 核心页 SHALL 统一使用 `MobileSearchTrigger` 与 `MobileFilterBar`，保持一致的搜索入口、筛选 Chip 反选与“全部”清空语义；
2. 原生 `TaskDetailSheet` SHALL 补齐标题与备注编辑及受确认保护的任务删除能力（同步复用统一快捷操作区消除 `MobileTaskQuickSheet` 与 `MobileAgendaQuickSheet` 双实现重复）；原生回收站 SHALL 尊重 `denyHardDelete` 权限契约与 Web 语义保持一致，且绝不触碰 `apps/web/src/features/mobile-editor/**`。

#### Scenario: 在原生端编辑并删除一条任务
- **WHEN** 用户在原生待办页点开任务详情，修改标题或备注并保存，随后点击删除任务
- **THEN** 标题与备注修改持久化成功，点击删除后按统一安全策略确认并执行删除，两端对“任务详情”的能力预期不再割裂
