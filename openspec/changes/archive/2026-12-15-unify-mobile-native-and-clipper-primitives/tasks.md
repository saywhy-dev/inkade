# Tasks — Wave 3D：原生 Mobile & Clipper 原语、交互一致性与跨端对齐

对照 [design.md](./design.md) 与 `specs/` 下 3 份规格执行。严守红线：不触碰 `apps/web/src/features/mobile-editor/**`、`apps/mobile/app/**` 路由壳 `<= 220` 行、双语 `zh-CN`/`en-US` 与 `i18n-keys.ts` 100% 对称、零死导出（`check:knip`）、Clipper 注入体积严守上限。

## 1. `packages/core` 跨端行为契约定义（3D-3、3D-4）

- [x] 1.1 在 `packages/core` 新增轻量跨端契约模块（`ActionSafetyPolicy`、`SwipeActionSpec`、`TaskActionContract`）并补充单测，供 Web 与原生 Mobile 共享同一操作安全等级、手势语义与任务操作集定义。

## 2. 原生 Mobile 原语补齐、单一 `ToastHost` 与 Token 收口（3D-1、3D-2）

- [x] 2.1 在 `apps/mobile/src/components/native/` 补齐并从 `index.ts` 导出 `MobileButton`、`MobileSearchInput`、`MobileBadge`、`MobileSectionHeader`、`MobileSearchTrigger`、`MobileFilterBar` 与共享 `ConfirmActionSheet`，补充组件单测。
- [x] 2.2 合并双套 Toast：升级全局 `apps/mobile/src/components/ToastHost.tsx` 支持 `tone`、`undo`、`haptic` 与统一悬浮底栏避让；移除 5 处逐屏挂载的 `MobileUndoToast` 及废弃文件，同步更新 Inbox/Tasks/Trash/Agenda/Document 撤销调用与测试。
- [x] 2.3 清退原生业务层手写控件：将 6 套手写搜索框收口至 `MobileSearchInput`，10+ 套伪胶囊收口至 `MobileBadge`，4 处手写空态收口至 `MobileEmptyState`，4 套自定义 Header 对齐 `MobileHeader`，高危手写 `<Pressable>` 按钮/行（含 Thread/Highlights/Project/DailyFocus）收口至 `MobileButton` / `MobileRow`。
- [x] 2.4 收口双套主题 token 词汇：迁移 `ShellOfflineSearchCard`、`ShellInfoCard`、`ShellSyncAndHapticsCards`、`SpacePickerChips`、`app/shell.tsx` 至 `MobileBorderlessTokens` 语义名，并在静态检查中禁止 feature 层直接读取底层色板键。

## 3. 原生交互安全策略、手势、5 核心页筛选与任务详情补齐（3D-3、3D-4）

- [x] 3.1 按 `ActionSafetyPolicy` 拉平原生确认与撤销：为任务优先级修改补齐 Undo Toast；为 Inbox 归档补齐可选“留备忘”动作；为批注删除、冲突覆盖与任务删除接入 `ConfirmActionSheet`；回收站接入尊重 `denyHardDelete` 的硬删门控。
- [x] 3.2 统一手势与 5 核心页搜索筛选：修复 `MobileAgendaTimedBlock.tsx:168-170` 长按改为打开快捷操作 Sheet 与 `TaskListRowItem` 对齐；在 `daily`、`tasks`、`inbox`、`library`、`threads` 统一接入 `MobileSearchTrigger` 与 `MobileFilterBar`（统一反选与“全部”清空语义）。
- [x] 3.3 补齐原生 `TaskDetailSheet` 标题与备注编辑及删除任务入口，抽离共享快捷操作核心由 `MobileTaskQuickSheet` 与 `MobileAgendaQuickSheet` 共用（严禁嵌套双层 `MobileBottomSheet`），同步更新 `zh-CN` / `en-US` 文案与 `apps/mobile/src/components/native/i18n-keys.ts`。

## 4. Clipper 三端剪藏编排与 UI 收敛（3D-5）

- [x] 4.1 在 `apps/clipper/src/shared/` 抽象 `buildClipPayload()` 与 `submitClipWithFeedback()`，将 Popup（`usePopupClipActions`）、SidePanel（`useSidePanelAdeActions`）与 Content Reader/HUD（`PageUiRoot` / `page-actions`）三端提交编排收口至单一路径并补充单测。
- [x] 4.2 将 Extension 页面 5 处裸控件（`PopupAiSummarySection`、`PopupDetailsDisclosure`、`SidePanelHighlightsCard`、`TemplateToolbar`、`TemplateDirectory`）迁移至 `@inkade/ui`；在 Content Shadow DOM 层抽象 `InkButton` / `InkTag` / `InkToast` 薄原语映射 `PAGE_UI_TOKENS` 收口 51 处散写样式，并实测构建产物满足 `content-loader.js <= 15KB`、`content-page-ui.js <= 650KB`、`background.js <= 1250KB`。

## 5. 全量门禁与跨端回归验证

- [x] 5.1 运行 `bun run check:static`（重点核对 `check:health:strict` 路由壳 `<= 220L`、`check:i18n`、`check:knip`、`check:ratchet-lock`）、`bun run lint`、`bun run typecheck`、`bun run verify:mobile-editor`、`bun test packages/core apps/mobile/app apps/mobile/src apps/clipper`，以及 `bunx openspec validate unify-mobile-native-and-clipper-primitives --strict`，确认全绿。
