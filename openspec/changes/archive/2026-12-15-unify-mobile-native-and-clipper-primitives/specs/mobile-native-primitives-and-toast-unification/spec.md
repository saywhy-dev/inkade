# Spec Delta — mobile-native-primitives-and-toast-unification

## Purpose

补齐原生 Mobile 缺失的基础原生原语，将双套 Toast 合并为全局唯一 `ToastHost`，清理业务层大量手写 `<Pressable>`、空态与搜索框，并收口主题 token 词汇防止视觉漂移。

## ADDED Requirements

### Requirement: 3D-1 原生基础原语完整出口与手写旁路收口
`apps/mobile/src/components/native/index.ts` SHALL 导出完整的原生原语集合（新增 `MobileButton`、`MobileSearchInput`、`MobileBadge`、`MobileSectionHeader`、`MobileSearchTrigger`、`MobileFilterBar`）；业务 feature 层中的按钮、搜索框（6 套）、标签/状态胶囊（10+ 套）、列表行与手写空态（4 处）SHALL 收敛至上述标准原语及 `MobileRow` / `MobileEmptyState` / `MobileHeader`，同时维持全部 `apps/mobile/app/**` 路由壳 `<= 220` 行。

#### Scenario: 在原生端浏览核心页面与设置页
- **WHEN** 用户在 Daily、Tasks、Inbox、Library、Threads、Search 与 Settings 间切换
- **THEN** 搜索输入、按钮、胶囊标签、列表行与空态在各页呈现统一的原生间距、圆角、触控反馈（haptic）与无障碍标签

### Requirement: 3D-2 全局唯一 ToastHost 与单一主题 Token 词汇
1. 原生端 SHALL 仅保留单一全局 `ToastHost`（统一支持 `tone`、`action`、`undo` 倒计时、`haptic` 与统一底部避让），移除 5 处逐屏挂载的 `MobileUndoToast`；
2. 原生 feature 层 SHALL 统一通过 `MobileBorderlessTokens` 语义 token（如 `canvas` / `subtleSurface` / `surfaceRim` / `actionTint`）读取颜色，禁止直接消费底层色板键 `colors.(background|card|border|input|primary|ground|onPrimary)` 并以架构检查守护。

#### Scenario: 在原生端触发普通提示与可撤销提示
- **WHEN** 用户在 Inbox 归档、Tasks 完成任务或在设置页执行操作触发提示
- **THEN** 所有提示均由全局唯一 `ToastHost` 按队列呈现，底部避让高度一致且不会与悬浮底栏重叠，也不存在两套 Toast 叠层
