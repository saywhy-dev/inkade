# Design — Wave 3B：Web 工作区交互骨架统一（详情导航、通知、菜单、快捷键与浮层）

## Context

动机与问题实证见 [proposal.md](./proposal.md) 及 Lane 2 / Lane 3 只读深查（独立只读审计）。本变更在 Wave 3A（安全与草稿防丢）之后推进，专注把 Web 与 `packages/editor` 全部“中央件 + 局部旁路”双轨收口为单一机制，零后端/DDL/Sync 改动，不触碰 `apps/web/src/features/mobile-editor/**`。

## Goals / Non-Goals

**Goals:**
- 消除文档第 3 套预览容器 `LibraryStudioPreviewShell`，拉齐所有工作区详情 URL 同步、列表搜索、唯一 `ViewDisplayPopover` 与单一 SavedView 弹窗。
- 将通知通道下沉共享层并清零 14 处裸 `toastManager.add`；用 `EntityActionSpec` 统一驱动右键、行内 `···` 与快捷键提示。
- 用单一 `useAppShortcut` + `overlayOwnerId` 自排除机制替代 7 份本地 `keydown` 守卫，补齐浮层强制标记与名实一致命名。

**Non-Goals:**
- 不在本批批量重构手写视觉组件（徽章/卡片/裸按钮，归属 Wave 3C）或原生 Mobile/Clipper（归属 Wave 3D）。
- 不新增服务端筛选或排序 API（所有列表搜索/排序继续复用现有客户端/查询参数能力）。

## Decisions

### D1 · 详情导航、列表搜索、唯一显示面板与 SavedView 创建
- **废除 `LibraryStudioPreviewShell`**：在 `DocumentListView.tsx:254-270` 与 `useLibraryStudioNavigation.ts:183-200` 中移除整页替换式预览壳，Grid/Board/Table 点击卡片按统一契约进入 Split master-detail（或全页路由 `/docs/$docId`），关闭/返回统一复用筛选/滚动/焦点恢复 hook。
- **URL 持久化补齐**：`ProjectsView.tsx:189-193`（`q/space/status/archived`）、`useThreadsWorkspace.ts:116`（`selectedId/askView`）、`GraphPage.tsx:220-224`（`selectedNodeId` 与筛选参数）、`LibraryHighlightsMode.tsx`（`q/status/color`）统一接入路由 search params，避免返回列表丢状态。
- **统一列表搜索契约**：抽取共享 `WorkspaceSearchInput` / `useWorkspaceSearchBar`（`/` 聚焦、`Esc` 清空、独立 `X` 按钮、远程搜索 250ms debounce、`q` 同步 URL），收敛 Library list/Studio、Inbox、Highlights、Projects、Graph、Threads、Audit 共 7 处列表搜索。
- **唯一 `ViewDisplayPopover` 与单一 SavedView 弹窗**：将 `LibraryDisplayOptionsPopover`、`LibrarySortControls`、`LibraryBoardToolbar` 外置 groupBy Select 统一整合进 `ViewDisplayPopover`（Table 表头排序同步回写同一 state）；将 `SavedViewCreateDialog` 演进为“默认简洁命名 + 可折叠高级筛选配置”单一组件，替换 `TasksSaveViewDialog` 并移除 `LibraryBoardMode.tsx:195-197` 的无命名直建。

### D2 · 共享 Notifier 下沉与 `EntityActionSpec` 单一菜单源
- **Notifier 下沉**：在 `packages/ui/src/composites/notifier.ts`（或 `@inkade/ui` 导出层）提供 `createInkadeNotifier(toastManager)` 与默认单例，包含 `success(3000)` / `info(4000)` / `warning(6000)` / `error(5000, title + description)` / `withUndo(5000, 点击先关再执行)` / `withAction(6000, 点击先关)`，删除冗余 `withActionAndUndo` 别名；`apps/web/src/features/shell/notifier.ts` 薄封装或直接重导出，清零全仓 14 处裸 `toastManager.add`（含 `packages/editor` 6 处与 `FALLBACK_NOTIFIER`）。
- **`EntityActionSpec`**：在 `apps/web/src/features/shell/entity-actions.ts` 定义统一动作描述符（`id / label / icon / shortcutId / group / destructive / disabled / onSelect`），由单一共享 renderer 同时产出右键 `EntityContextMenu` 与行内/头部 `DropdownMenu`（淘汰 `DailyNodeContextMenu.tsx:120-151` 与 `space-tree-row.tsx:29-47` 两份重复 renderer）；补齐 Projects / Graph / Trash 右键菜单与 Inbox 行内 `···`；所有危险项统一 `variant="destructive"`；`shortcutId` 必须从 `workspace-shortcuts-registry.ts` 反查，不存在真实监听的假提示（`L`/`C`/`⇧⏎`）要么补齐真实监听、要么从菜单移除。

### D3 · 单一快捷键守卫、自排除 `overlayOwnerId` 与强制浮层标记
- **`useAppShortcut` 与 `overlayOwnerId`**：在 `apps/web/src/lib/shortcuts.ts` 扩展 `hasActiveOverlayInDom(excludeOwnerId?: string)`：仅当存在不属于 `excludeOwnerId` 的 `[data-inkade-ui-overlay="true"]` / `[role="dialog"]` / `[role="alertdialog"]` / `[role="menu"]` / `[cmdk-root]` 时才判定为被遮挡。`SidePeekDrawer` 分配稳定 `overlayOwnerId` 并透传给内部 `DocumentDetailView`，彻底解决内部快捷键被自身抽屉吞掉的问题。
- **冲突与漏洞清零**：
  - `c` 键：在 Agenda 聚焦于日历网格时优先“新建日程”，其余工作区打开 QuickCapture（通过统一 priority/scope 仲裁而非偶发 window 监听顺序）。
  - `e` 键：从 `workspace-shortcuts-registry.ts:44,51` 删除未实现的 Daily `E` 假声明（或按实际大纲编辑语义明确标注作用域）。
  - `Cmd/Ctrl+S`：注册为全局保存 flush 快捷键，覆盖 Article、Outline、Task 抽屉与 Inspector，阻止浏览器“保存网页”。
  - `Cmd/Ctrl+F`（`useScopedFindShortcut.ts:38-61`）、`InlineTrackChangesViewer.tsx:161-204`、`useAgendaKeyboard.ts:55-66` 全部切入统一守卫，删除 7 份本地手写守卫；`ShellShortcutsBridge.tsx` 的 `$mod+w` 增加 `isEditableEventTarget` 守卫防输入框误关标签页。
- **浮层标记与正名**：为 `PdfStudyViewer.tsx:127-132` 选色浮层和 `AgendaAnchoredPopover.tsx:143` 补齐 `data-inkade-ui-overlay="true"` 与统一 `useOverlayDismiss`（`Esc` + 外部点击关闭）；重命名 `GlobalShortcutsDialog` → `GlobalShortcutsDrawer`、`MobileViewSwitcherSheet` → `MobileViewSwitcherDrawer`、`ConflictResolutionDrawer` → `ConflictResolutionDialog` 并一次性迁移全部调用方。

## Risks / Trade-offs

- [重命名 3 个浮层组件与删除 `LibraryStudioPreviewShell` 会影响既有引用和测试] → 全仓 `batch_search` 一次性迁移所有 import、testId 与单测（遵守零兼容策略，并通过 `check:knip` 验证零残余死文件）。
- [快捷键作用域调整可能触发既有快捷键单测断言变化] → 同步更新 `shortcuts` / `agenda` / `inbox` / `document` 键盘测试并新增 `SidePeekDrawer`、`Cmd+F`、`Cmd+S`、`PdfStudyViewer` 回归测试。

## Migration Plan

按 `1. 共享 Notifier 下沉与裸调用清零 → 2. 单一快捷键/浮层守卫与命名修正 → 3. EntityActionSpec 与菜单统一 → 4. 详情导航/搜索/ViewDisplayPopover/SavedView 收口 → 5. 全量门禁` 顺序实施。
