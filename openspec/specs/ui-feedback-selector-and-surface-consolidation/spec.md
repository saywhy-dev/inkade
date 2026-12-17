# ui-feedback-selector-and-surface-consolidation Specification

## Purpose

收敛 Web 工作区中的空态、错误态、提示条、加载态、选择器/布尔控件以及卡片/列表行容器表面，消除大量绕过既有 `@inkade/ui` 原语的手写样式漂移。

## Requirements

### Requirement: 3C-4 空态、错误态、提示条与加载态单一原语
1. 空态 SHALL 统一通过 `EmptyState` / `Empty` 标准变体渲染（其中 `density` 与 `surface` 正交生效，虚线表面不得覆盖紧凑内边距），清退业务层手写虚线框包装与纯手写虚线空态；
2. 视图级错误与 ErrorBoundary SHALL 复用 `ViewLoadErrorCard` 统一表面，内联错误块与语义提示条 SHALL 统一收敛至 `InlineCallout`（清退 ~30 处手写语义色 banner）；
3. 加载态 SHALL 统一使用 `Skeleton`、`Spinner` 与 `Button loading`，清退业务手写 `animate-pulse` 骨架、裸 `animate-spin` 图标与纯文字“加载中”。

#### Scenario: 在各核心模块触发加载、空态、错误与提示条
- **WHEN** Tasks、Projects、Spaces、Library、Docs Inspector、Inbox 与 Settings 处于加载、空列表、请求失败或内联提示状态
- **THEN** 页面均通过统一反馈原语渲染，在 10 套皮肤与亮暗主题下维持一致的圆角、内边距与 WCAG AA 对比度

#### Scenario: 渲染紧凑虚线空态卡片
- **WHEN** 业务组件或设置面板渲染 `density="compact"` 且 `surface="dashed"` 的 `Empty` / `EmptyState`
- **THEN** 容器保持虚线边框的同时维持紧凑 `py-6` 垂直留白，不被默认 `py-10` 撑高

### Requirement: 3C-5 选择器、布尔控件与核心容器表面统一
1. 菜单内单选 SHALL 统一使用 `MenuRadioGroup` / `MenuRadioItem`（替换 12 处 `MenuItem + CheckIcon`）；需弹层搜索单选的场景 SHALL 复用共享 `SelectPopoverList`；
2. 工具栏与显示选项中的即时布尔开关 SHALL 统一使用 `Switch`（含 `ProjectsToolbar` 归档开关），多选与表单项使用 `Checkbox`，任务勾选统一 `TaskCheckbox` 原语；
3. 核心工作区（Tasks、Projects、Spaces、Library、Inbox、Agents）的高频卡片与列表行 SHALL 收敛至 `Card` / `MasterListRow`，头部与过滤条对齐 `PaneHeader` / `ViewHeaderBar`，触屏设备下 hover 行操作（如 `LibraryGridCard` Pin 按钮）SHALL 具备 `[@media(hover:none)]` 可达回退。

#### Scenario: 在桌面与触屏下操作筛选开关、菜单单选与列表卡片
- **WHEN** 用户在 `ProjectsToolbar` 切换含归档开关、在 `DocumentHeaderMenu` / `LibrarySharedControls` 选择单选项，或在触屏查看 `LibraryGridCard`
- **THEN** 即时开关统一为 `Switch`、菜单单选具备标准 radio ARIA 与勾选态、卡片边框与圆角跨页面统一且触屏无需 hover 即可触达核心操作

### Requirement: Single-Layer Input, Card, Dialog, and Pagination Geometry
Shared field and surface primitives SHALL avoid stacked paddings and dead layout offsets: `InputGroup` SHALL zero redundant inner horizontal padding, `ScrubInput` SHALL retain `data-inkade-field="surface"`, `Card(surface="embedded")` SHALL tighten padding, `DialogPopup`/`DialogFooter` SHALL drop redundant viewport offsets and dead `bare` contracts, and `WorkspacePaginationFooter` SHALL include vertical breathing padding.

#### Scenario: Inspecting adorned inputs, embedded cards, scrub inputs, and pagination footers
- **WHEN** a view renders an `Input` with `startAddon`/`endAddon`, an active `ScrubInput`, an embedded `Card`, a `DialogPopup`, or `WorkspacePaginationFooter`
- **THEN** input text aligns cleanly without doubled horizontal padding, `ScrubInput` keeps its unified surface border, embedded cards use compact padding, and pagination footer text has vertical separation from its top hairline

### Requirement: Domain-Matched Loading Skeletons Across All Workspace Surfaces
Tasks (list/board/agenda), `TaskDetailDrawer`, Agenda `overviewLoading`, `DocumentDetailSkeleton` (honoring `compact` and header slots), `AuthLoadingSkeleton` (route-aware), `PublicSitePage` (two-column), `SpaceHubView` tasks tab, `DailyOutlineView` tasks mode, `ProjectDetailView`, and `GraphCanvas` SHALL render domain-matched skeletons instead of borrowed or unpadded shapes.

#### Scenario: Loading Tasks Agenda, Document Split Detail, Public Site, or Space Tasks
- **WHEN** any workspace view transitions through initial load or Agenda date-range refresh
- **THEN** each surface renders a structured skeleton matching its layout geometry and horizontal padding without mismatched outline dots or edge-to-edge card strips

### Requirement: Zero-Occlusion Hover Actions and Touch-Reachable Node Controls
Row/card hover action bars (`TaskItemRowActions`, `LibraryGridCard`, `LibraryListRowItem`, `InspectorOutboundRelationsSection`, `BacklinksPanel`) SHALL occupy dedicated layout slots so neither desktop hover nor touch visibility obscures titles or metadata, and `OutlineItemNodeView`, `InkadeTaskBlock`, and `CalloutNodeView` SHALL expose touch-accessible node/action triggers without hover.

#### Scenario: Inspecting cards and outline nodes on touch devices or narrow viewports
- **WHEN** a user views Library cards, Task rows, Backlinks, Outline nodes, Task embeds, or Callout blocks on a touch device without pointer hover
- **THEN** action buttons never overlap trailing titles or dates, and Outline node menus, Task jump triggers, and Callout type switchers remain directly reachable by tap
