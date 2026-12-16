# Proposal

## Why

Lane 4 跨端与原生端只读深查（独立只读审计）显示：原生 Mobile（我们的移动主力端）内部存在显著的组件与交互分裂——111 处 `<Pressable>` 中有 98 处/60 文件在 feature 层手写（`components/native/index.ts` 缺失 `MobileButton`、`MobileSearchInput`、`MobileBadge`、`MobileSectionHeader`、`MobileFilterBar` 导出），6 套手写搜索框、10+ 套伪胶囊、4 套自定义 Header、4 处手写空态、双套 Toast（全局 `ToastHost` + 5 处逐屏 `MobileUndoToast`）与双套主题 token 词汇并存；同时原生端在删除/确认/撤销（4 套机制，优先级修改缺 Undo、冲突与批注删除无保护）、Swipe/长按（Agenda 时间块长按跳 Detail 而非 QuickSheet）、5 个核心页搜索/筛选/清空语义、以及任务详情能力（只读无标题编辑与删除，且 `MobileTaskQuickSheet` 与 `MobileAgendaQuickSheet` 职责重叠）上与 Web 心智脱节。Clipper 扩展也存在 3 套剪藏提交编排、2 套 Toast 与 Extension 页面 5 处裸控件。本变更（Wave 3D）聚焦原生 Mobile 与 Clipper 全面收口，同时严守 V3.5 边界不触碰 `apps/web/src/features/mobile-editor/**`。

## What Changes

- **原生 Mobile 原语补齐、单一 Toast 与 Token 词汇收口**：
  - 在 `apps/mobile/src/components/native/index.ts` 补齐并统一导出 `MobileButton`、`MobileSearchInput`（收口 6 套手写搜索框）、`MobileBadge`/`MobileTag`（收口 10+ 处伪胶囊）、`MobileSectionHeader`、`MobileSearchTrigger` 与 `MobileFilterBar`。
  - 分模块替换 feature 层高频手写 `<Pressable>` 按钮/行/胶囊至 `MobileButton` / `MobileRow` / `MobileBadge`，将 4 处手写空态收口至 `MobileEmptyState`，对齐 4 套自定义 Header 与 `MobileHeader`。
  - **BREAKING**：合并双套 Toast 体系，升级全局唯一 `ToastHost` 原生支持 `tone` / `undo` / `haptic` / 统一底部避让，删除 5 处逐屏挂载的 `MobileUndoToast`。
  - 收口双套主题 token 词汇：feature 层禁止直接读取底层 `colors.(background|card|border|input|primary|ground|onPrimary)`，统一使用 `MobileBorderlessTokens` 语义名并加静态检查守护。
- **原生端交互安全、手势契约与跨端心智对齐**：
  - 确立原生端单一 `ActionSafetyPolicy` 与共享 `ConfirmActionSheet`（可逆操作走统一 Undo Toast——含补齐优先级修改 Undo 与归档备注入口；不可逆操作如批注删除、冲突覆盖走 Sheet 确认；高风险设置项保留 `HoldConfirmButton`；系统级登出阻塞保留 `Alert.alert`）。
  - 在 `packages/core` 定义 `SwipeActionSpec` 并在原生端统一 `MobileRow` 左右滑与长按契约（短按进详情、长按弹 Quick Sheet、行尾 `···` 作无障碍入口；修复 `MobileAgendaTimedBlock` 长按跳 Detail 而非 Quick Sheet）。
  - 统一 `daily` / `tasks` / `inbox` / `library` / `threads` 5 核心页的搜索入口、筛选 Chip 反选与清空语义。
  - 在 `packages/core` 对齐 `TaskActionContract`：补齐原生 `TaskDetailSheet` 标题/备注编辑与删除任务（走统一确认/Undo），明确 `MobileTaskQuickSheet` 与 `MobileAgendaQuickSheet` 共用同一份核心快捷操作面板避免双实现；同步对齐回收站硬删权限门控（尊重 `denyHardDelete`）与原生批注/Inbox 范围提示。
- **Clipper 共享剪藏提交编排与 UI 收敛**：
  - 将 Popup、SidePanel、Content Reader 三套剪藏 payload 构造与提交反馈收口至 `apps/clipper/src/shared/` 的 `buildClipPayload()` + `submitClipWithFeedback()`，统一错误反馈、去重与自动关闭语义。
  - Extension 页面层 5 处裸控件（`PopupAiSummarySection`、`PopupDetailsDisclosure`、`SidePanelHighlightsCard`、`TemplateToolbar`、`TemplateDirectory`）迁移至 `@inkade/ui`；Content Shadow DOM 层抽象 `InkButton` / `InkTag` / `InkToast` 薄原语映射 `PAGE_UI_TOKENS`，严格守住包体积红线（`content-loader.js <= 15KB`、`content-page-ui.js <= 650KB`、`background.js <= 1250KB`）。

## Capabilities

### New Capabilities

- `mobile-native-primitives-and-toast-unification`: 原生 Mobile 完整原生原语出口、唯一 `ToastHost`（含 Undo/haptic）、手写控件收口与 `MobileBorderlessTokens` 单一主题词汇约束。
- `mobile-interaction-and-cross-platform-parity`: 原生端统一安全确认策略、Swipe/长按契约、5 核心页搜索筛选一致化，以及任务详情编辑删除与跨端语义对齐。
- `clipper-shared-submission-and-ui-consistency`: Clipper 三端共享剪藏提交编排、Extension 页面复用 `@inkade/ui` 与 Shadow DOM 薄原语收敛契约。

### Modified Capabilities

<!-- None: 严守 V3.5 隔离红线，不触碰 apps/web/src/features/mobile-editor/**，不改动 DB DDL 或 Sync V2 线协议，且所有 apps/mobile/app/** 路由壳维持 <= 220 行。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/core`：新增 `SwipeActionSpec` / `TaskActionContract` / `ActionSafetyPolicy` 共享契约类型。
  - `apps/mobile`：`src/components/native/`、`src/components/ToastHost.tsx`、`src/features/{daily,tasks,inbox,library,threads,search,editor,settings}/`、`app/`（路由壳严守 `<= 220L`）。
  - `apps/clipper`：`src/shared/`、`src/popup/`、`src/sidepanel/`、`src/content/`、`src/options/`。
  - `packages/i18n`：`zh-CN` / `en-US` 双语同步与 `apps/mobile/src/components/native/i18n-keys.ts` 对称更新。
- **V3 隔离与可并行性**：可与 Wave 3C（Web UI 原语收敛）完全并行实施，互不撞文件；零后端/DDL 改动。
