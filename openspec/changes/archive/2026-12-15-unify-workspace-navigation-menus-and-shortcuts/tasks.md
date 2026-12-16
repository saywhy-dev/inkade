# Tasks — Wave 3B：Web 工作区交互骨架统一（详情导航、通知、菜单、快捷键与浮层）

对照 [design.md](./design.md) 与 `specs/` 下 3 份规格执行。严守包依赖方向（`packages/ui` 不依赖 `core/sdk`，`packages/*` 禁 import `apps/*`）、零死导出（`check:knip`）与高 CC 棘轮（`<= 32`）。

## 1. 唯一共享 Notifier 与裸 `toastManager.add` 清零（3B-3）

- [x] 1.1 在 `packages/ui` 下沉共享 notifier 工厂（补齐 `info()`、统一 `withAction` / `withUndo` 关闭语义、统一错误 `title + description` 展示、移除重复 `withActionAndUndo`），让 `apps/web/src/features/shell/notifier.ts` 复用同一实现；清零全仓 14 处裸 `toastManager.add`（`DocumentTasksPopover.tsx:35`、`OfflineSyncSettings.tsx:79`、`DescriptorSettingRows.tsx:118`、`useCommandPaletteActions.tsx:257`、`MarkdownMirrorPanel.tsx:132`、`useSyncPermissionRevocation.ts:54`、`notifier.ts:124` 以及 `packages/editor` 6 处）与 `useThreadBindingControlMutations.ts` 本地 `FALLBACK_NOTIFIER`，补充单测。

## 2. 单一快捷键注册表、自排除浮层守卫与浮层正名（3B-5、3B-6）

- [x] 2.1 在 `apps/web/src/lib/shortcuts.ts` 实现 `useAppShortcut` 与支持 `overlayOwnerId` 自排除的 `hasActiveOverlayInDom(excludeOwnerId?)`，清理 7 份本地手写 `keydown` 守卫（`ShellShortcutsBridge`、`useInboxKeyboard`、`useApprovalCardState`、`useAgendaKeyboard`、`useReaderBlockCursor`、`review-session`、`SidebarHoverPeek`）。
- [x] 2.2 解决全部快捷键冲突与守卫缺口：用统一 scope 仲裁全局 `c` 与 Agenda `c`；清理 `workspace-shortcuts-registry.ts` 未实现的 Daily `E` 假声明；全局注册 `Cmd/Ctrl+S` flush（覆盖 Outline、Task 抽屉与 Inspector）；为 `useScopedFindShortcut.ts`（`Cmd+F`）、`InlineTrackChangesViewer.tsx`、`useAgendaKeyboard.ts` 接入统一 overlay 守卫；为 `ShellShortcutsBridge.tsx` 的 `$mod+w` 补 `isEditableEventTarget` 守卫；为 `SidePeekDrawer` 传入 `overlayOwnerId` 修复内部文档快捷键被自吞。
- [x] 2.3 为 `PdfStudyViewer.tsx:127-132` 选色浮层和 `AgendaAnchoredPopover.tsx:143` 统一添加 `data-inkade-ui-overlay="true"` 与 `Esc`/外点关闭逻辑；按实际容器一次性重命名 `GlobalShortcutsDialog`、`MobileViewSwitcherSheet`、`ConflictResolutionDrawer` 并迁移全部调用点与测试。

## 3. 单一 `EntityActionSpec` 与右键/更多菜单统一（3B-4）

- [x] 3.1 建立共享 `EntityActionSpec` 与唯一菜单渲染器，合并 `EntityContextMenu.tsx`、`DailyNodeContextMenu.tsx:120-151`、`space-tree-row.tsx:29-47` 三份重复 renderer；补齐 Projects / Graph / Trash 右键菜单与 Inbox 行内 `···` 菜单；统一 Document / Task / Space 右键与头部/设置菜单分组顺序与 `variant="destructive"` 危险项样式；所有菜单快捷键提示改从 `workspace-shortcuts-registry.ts` 反查生成并消除无监听的幽灵提示（`L`/`C`/`⇧⏎`）。

## 4. 详情导航、搜索条、唯一 `ViewDisplayPopover` 与 SavedView 收敛（3B-1、3B-2）

- [x] 4.1 废除整页替换式 `LibraryStudioPreviewShell.tsx`，将 Library Grid/Board/Table 文档预览收敛至 Split master-detail 或全页路由；为 Projects 列表筛选、Threads 选中态与 `askView`、Graph `selectedNodeId` 与筛选参数、Highlights 筛选补齐 URL 持久化与关闭返回时的筛选/滚动/焦点恢复。
- [x] 4.2 抽取共享 `WorkspaceSearchInput` / `useWorkspaceSearchBar`（`/` 聚焦、`Esc` 清空、独立清除按钮、远程 250ms 防抖、`q` 入 URL），收敛 Library list/Studio、Inbox、Highlights、Projects、Graph、Threads、Audit 共 7 个工作区搜索栏。
- [x] 4.3 将 `LibraryDisplayOptionsPopover`、`LibrarySortControls`、`LibraryBoardToolbar` 外置 groupBy Select 收敛进唯一 `ViewDisplayPopover`（Table 表头排序同步回写同一 state）；将 `SavedViewCreateDialog` 收敛为“默认简洁命名 + 可折叠配置”单一弹窗，替换 `TasksSaveViewDialog` 并移除 `LibraryBoardMode.tsx:195-197` 的无命名一键直建。

## 5. 全量门禁与回归验证

- [x] 5.1 运行 `bun run check:static`、`bun run check:deps`、`bun run check:knip`、`bun run lint`、`bun run typecheck`、全量受影响单测与 Playwright E2E（`layout-craft-gates.spec.ts`、`control-ui-acceptance.spec.ts`、`enterprise-agenda.spec.ts`），并执行 `bunx openspec validate unify-workspace-navigation-menus-and-shortcuts --strict` 确认全绿。
