# Proposal

## Why

全仓 Web 工作区已拥有 `ViewDisplayPopover`、`UnifiedFilterBuilder`、`inkadeNotifier`、`EntityContextMenu` 与 `lib/shortcuts.ts` 等中央机制，但大量业务页面采用局部旁路，导致同一种交互随入口漂移：文档详情存在全页、Split、整页替换式 `LibraryStudioPreviewShell` 与 `SidePeekDrawer` 四种容器；SavedView 创建并存完整表单、仅命名、Board 静默直建三套；搜索框在 9 个视图间呈现 4 种入口、清除/Esc/防抖/URL 持久化各不相同；排序显示并存 5 套控件；通知通道外有 14 处裸 `toastManager.add` 与 1 份 `FALLBACK_NOTIFIER`；右键菜单覆盖不全且复制了 3 份 renderer、菜单标注的 `L`/`C`/`⇧⏎` 在全仓无监听实现；快捷键存在全局 `c` 与日程 `c` 抢键、`e` 一键三义、`Cmd+S`/`Cmd+F`/`Cmd+W` 守卫缺口、`SidePeekDrawer` 内部自吞与 7 份手写 `keydown` 守卫，且 `PdfStudyViewer` 选色浮层无 overlay marker 且无法 Esc 关闭。本变更（Wave 3B）将全部 Web 交互骨架收敛到单一中央机制。

## What Changes

- **详情导航、返回恢复、搜索与显示选项统一**：
  - **BREAKING**：废除整页替换式 `LibraryStudioPreviewShell`，文档预览统一收口至 Split master-detail 或全页路由；Drawer/Split 详情选中态统一同步 URL，关闭返回时统一恢复筛选、滚动位置与触发元素焦点（补齐 Projects 筛选与 Threads/Graph 选中态 URL 持久化）。
  - 统一所有列表视图搜索栏交互（`/` 聚焦、`Esc` 清空、独立清除按钮、远程搜索 250ms 防抖、`q` 同步 URL，覆盖 Library / Inbox / Highlights / Projects / Graph / Threads / Audit）。
  - 收敛排序/分组/显示到唯一 `ViewDisplayPopover`（淘汰 `LibraryDisplayOptionsPopover`、`LibrarySortControls`、`LibraryBoardToolbar` 外置 Select；Table 表头点击回写同一排序状态）；SavedView 创建统一为可命名（可选展开配置）单一弹窗，移除 Board 静默直建。
- **统一通知通道与实体菜单元数据**：
  - 将 `inkadeNotifier` 下沉至共享层（`@inkade/ui` 或独立轻量模块）供 `apps/web` 与 `packages/editor` 共用，补齐 `info()`、统一 `withAction`/`withUndo` 关闭语义与错误 `title + description`，清零全仓 14 处裸 `toastManager.add` 与 `FALLBACK_NOTIFIER`。
  - 抽象单一 `EntityActionSpec`，同时驱动右键 `EntityContextMenu`、行内 `···` `Menu` 与快捷键提示；合并 3 份重复菜单 renderer，补齐项目/图谱/回收站右键与 Inbox 行内 `···`，统一危险项 `variant="destructive"` 样式，菜单快捷键提示从注册表反查生成并清除无实现的假提示（`L`/`C`/`⇧⏎`）。
- **单一快捷键注册表与浮层识别契约**：
  - 收敛至单一 `useAppShortcut` 与支持 `overlayOwnerId` 自排除的全局浮层守卫，删除 7 份局部手写守卫。
  - 解决全局 `c` 与日程 `c` 冲突、厘清 `e` 作用域（消除 Daily 注册表假声明）、为 Outline/Task 抽屉/Inspector 接入 `Cmd/Ctrl+S` flush、`Cmd+F` 与 `InlineTrackChangesViewer` / `Agenda` 接入统一浮层守卫、修复 `SidePeekDrawer` 内部文档快捷键被自吞、修复输入态下 `Cmd+W` 误关标签页。
  - 所有浮层（含 `PdfStudyViewer` 选色浮层、`AgendaAnchoredPopover`）强制标记统一 `data-inkade-ui-overlay="true"` 并支持 `Esc`/外点关闭；重命名名实不符的 3 个浮层组件（`GlobalShortcutsDialog`、`MobileViewSwitcherSheet`、`ConflictResolutionDrawer`）。

## Capabilities

### New Capabilities

- `unified-detail-navigation-and-view-controls`: 全站一致的实体详情打开/URL 返回恢复、列表搜索条、唯一 `ViewDisplayPopover` 排序显示与统一 SavedView 创建契约。
- `unified-notifier-and-entity-actions`: 跨 `apps/web` 与 `packages/editor` 的唯一通知通道，以及由 `EntityActionSpec` 驱动的右键/行内菜单与危险项统一样式契约。
- `unified-shortcuts-and-overlay-registry`: 单一快捷键注册与 `overlayOwnerId` 自排除浮层守卫，涵盖冲突仲裁、全局 `Cmd+S`/`Cmd+F` 守卫、强制浮层标记与名实一致的浮层命名。

### Modified Capabilities

<!-- None: 沿用现有 layout-craft / enterprise-agenda-calendar / unified-task-composer 边界，不改动后端 API 或 DB schema。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/ui`：下沉共享 notifier 原语与统一 `useOverlayDismiss` / overlay marker 约定。
  - `packages/editor`：移除 6 处裸 `toastManager.add` 与 `FALLBACK_NOTIFIER`，修复 `InlineTrackChangesViewer` overlay 守卫。
  - `apps/web`：`features/shell/`、`features/library/`、`features/tasks/`、`features/inbox/`、`features/docs/`、`features/projects/`、`features/threads/`、`pages/graph/`、`pages/settings/`、`components/SavedViewCreateDialog.tsx`、`components/command-palette/`。
- **V3 隔离**：纯前端/UI 架构收敛，零后端/DDL/Sync 改动，不触碰 `apps/web/src/features/mobile-editor/**`。
