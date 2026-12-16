# Design — Wave 3D：原生 Mobile & Clipper 原语、交互一致性与跨端对齐

## Context

动机与实证见 [proposal.md](./proposal.md) 及 Lane 4 只读深查（独立只读审计）。按既定“端分层战略”，原生 Mobile（`apps/mobile`）是移动端主力载体，必须具备与桌面 Web 对等的工艺与交互一致性。本变更零后端/DDL/Sync 改动，严格遵守 **V3.5 隔离红线（不触碰 `apps/web/src/features/mobile-editor/**`）**、**路由壳 `<= 220L`** 以及 **Clipper 注入体积上限**（`content-loader.js <= 15KB`、`content-page-ui.js <= 650KB`、`background.js <= 1250KB`），可与 Wave 3C 并行实施。

## Goals / Non-Goals

**Goals:**
- 补齐 `apps/mobile/src/components/native/index.ts` 原语出口，把双套 Toast 合并为全局唯一 `ToastHost`，清理 feature 层大量手写 `<Pressable>`、6 套搜索框、10+ 伪胶囊、4 套空态与双套主题 token 词汇。
- 通过 `packages/core` 共享契约（`ActionSafetyPolicy`、`SwipeActionSpec`、`TaskActionContract`）统一原生端确认/撤销、手势、5 核心页搜索筛选以及任务详情编辑删除能力。
- 统一 Clipper 三端剪藏提交编排与反馈，Extension 页复用 `@inkade/ui`，Shadow DOM 抽象薄原语并严守包体积红线。

**Non-Goals:**
- 不触碰 `apps/web/src/features/mobile-editor/**`（留待 V3.5 `@inkade/editor-host` 拆包后再做阅读器/编辑器精修）。
- 不把 Web 的 Popover/悬浮工具条照搬到移动端（坚持原生 BottomSheet / Swipe / Haptic 平台习语，仅对齐底层语义与安全契约）。
- 不新增数据库表或 Sync 协议字段。

## Decisions

### D1 · 原生 Mobile 原语补齐、单一 `ToastHost` 与 Token 词汇锁死
- **原生原语出口**：在 `apps/mobile/src/components/native/` 新增并从 `index.ts` 统一导出：
  - `MobileButton`（收敛 `MobileShellPrimitives.tsx:138-171` 与 feature 层手写按钮）；
  - `MobileSearchInput`（提供 `variant="header|sheet|find|shell"`、统一清除按钮与 haptic，替换 `SearchBarHeader`、`LibraryFilterBar`、`ShellOfflineSearchCard`、`CaptureTriggerBar`、`DocumentTriggerSheet`、`DocumentInNoteFindBar` 6 套手写实现）；
  - `MobileBadge` / `MobileTag`（收敛 `SpacePickerChips`、`TaskMetaBadges`、`LibraryDocumentRow`、`NativeProjectsList`、`TabsStatusBanners`、`LibraryHighlightsFeed` 等 10+ 套伪胶囊）；
  - `MobileSectionHeader`、`MobileSearchTrigger`、`MobileFilterBar`。
- **单 ToastHost 合并**：升级 `apps/mobile/src/components/ToastHost.tsx` 支持 `tone`、`undoAction`、`durationMs`、`haptic` 与全局统一安全底距（动态感知悬浮胶囊底栏高度），删除 5 处逐屏挂载的 `MobileUndoToast`（`app/(tabs)/inbox.tsx`、`NativeTasksListParts.tsx`、`LibraryTrashList.tsx`、`MobileAgendaView.tsx`、`DocumentSheetsHost.tsx`）并移除废弃组件防死导出。
- **Token 词汇收口**：将 `ShellOfflineSearchCard`、`ShellInfoCard`、`ShellSyncAndHapticsCards`、`SpacePickerChips`、`app/shell.tsx` 中残余的底层色板键 `colors.(background|card|border|input|primary|ground|onPrimary)` 迁移至 `MobileBorderlessTokens` 语义名，并在架构测试/ESLint 中禁止 feature 层直接引用原始色板键。

### D2 · `packages/core` 跨端行为契约与原生交互对齐
- **统一安全策略（`ActionSafetyPolicy`）**：
  - 可逆变更（任务完成/改状态/**改优先级**、Inbox 归档/移动/稍后、恢复回收站文档、文档移入回收站）→ 统一走全局 `ToastHost` Undo（Inbox 归档同步提供可选“留一句备忘”入口，与 Web 对齐）；
  - 不可逆变更（删除任务、删除批注、冲突强制覆盖、回收站永久删除）→ 统一走新增共享 `ConfirmActionSheet`（永久删除严格尊重 `denyHardDelete` 权限锁标）；
  - 高危连接/缓存设置（切服、清缓存、丢弃死信）→ 保留 `HoldConfirmButton`；系统登出阻塞 → 保留 `Alert.alert`。
- **统一手势契约（`SwipeActionSpec`）**：所有原生列表行收口到 `MobileRow`（含补齐 Thread/Highlights/Project/DailyFocus 行）；短按进详情、长按弹快捷操作 Sheet（修复 `MobileAgendaTimedBlock.tsx:168-170` 长按误跳 Detail）、行尾 `···` 作无障碍备用入口；左右滑动作与颜色按实体注册表统一。
- **5 核心页搜索筛选 + 任务详情对齐**：`daily` / `tasks` / `inbox` / `library` / `threads` 统一接入 `MobileSearchTrigger` 与 `MobileFilterBar`（统一反选与“全部”清空语义）；为 `TaskDetailSheet` 补齐标题/备注编辑与受 `ConfirmActionSheet` 保护的删除任务，抽取共享任务快捷操作主体由 `MobileTaskQuickSheet` 与 `MobileAgendaQuickSheet` 复用（避免双实现漂移），确保不嵌套两层 `MobileBottomSheet` / `GestureHandlerRootView`。

### D3 · Clipper 共享剪藏编排与 UI 薄原语
- 在 `apps/clipper/src/shared/clip-submission.ts` 抽离 `buildClipPayload()` 与 `submitClipWithFeedback()`，收敛 `usePopupClipActions.ts:47-140`、`useSidePanelAdeActions.ts:116-202` 与 `PageUiRoot.tsx:147-182` / `page-actions.ts:55-71` 三套提交编排，统一去重、错误处理、成功反馈与自动关闭行为。
- 将 Extension 页面层 5 处裸控件（`PopupAiSummarySection`、`PopupDetailsDisclosure`、`SidePanelHighlightsCard`、`TemplateToolbar`、`TemplateDirectory`）替换为 `@inkade/ui` 原语；在 `apps/clipper/src/content/ui/` 抽离零重依赖的 `InkButton`、`InkTag`、`InkToast` 映射 `PAGE_UI_TOKENS` 替换 51 处散写样式，并在构建后实测产物体积不超限。

## Risks / Trade-offs

- [修改 `apps/mobile/app/**` 易触碰 `<= 220` 行路由壳墙] → 全部筛选栏、确认态与表单逻辑放进 `apps/mobile/src/features/**`，路由壳文件只保留极薄拼装并每步跑 `bun run check:health:strict`。
- [删除 `MobileUndoToast` 与升级 `ToastHost` 可能影响依赖 `testID` 的原生单测] → 保留稳定语义 `testID` 并同步迁移 `apps/mobile` 全量测试（349+ 项）。
- [Clipper 抽离共享代码可能无意把重依赖打入 `content-page-ui.js`] → `content` 薄原语保持零 `@inkade/ui` React 全包引入，构建后硬校验 3 个 bundle 体积阈值。

## Migration Plan

按 `1. packages/core 共享契约 → 2. 原生原语 + 单 ToastHost + Token 收口 → 3. 原生手势/安全策略/5 页筛选/任务详情编辑删除 → 4. Clipper 共享提交编排与 UI 收敛 → 5. 全量门禁 + verify:mobile-editor + Clipper 体积校验` 顺序落地。
