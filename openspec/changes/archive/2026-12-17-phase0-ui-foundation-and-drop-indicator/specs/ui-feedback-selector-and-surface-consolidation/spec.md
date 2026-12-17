# Spec Delta

## MODIFIED Requirements

### Requirement: 3C-4 空态、错误态、提示条与加载态单一原语
系统 SHALL 统一使用 `EmptyState`/`Empty`（其中 `density` 与 `surface` 正交生效，虚线表面不得覆盖紧凑内边距）、`ViewLoadErrorCard`/`InlineCallout` 以及 `Skeleton`/`Spinner`/`Button loading` 渲染全部空态、错误态、提示条与加载态。

#### Scenario: 在各核心模块触发加载、空态、错误与提示条
- **WHEN** Tasks、Projects、Spaces、Library、Docs Inspector、Inbox 与 Settings 处于加载、空列表、请求失败或内联提示状态
- **THEN** 页面均通过统一反馈原语渲染，在 10 套皮肤与亮暗主题下维持一致的圆角、内边距与 WCAG AA 对比度

#### Scenario: 渲染紧凑虚线空态卡片
- **WHEN** 业务组件或设置面板渲染 `density="compact"` 且 `surface="dashed"` 的 `Empty` / `EmptyState`
- **THEN** 容器保持虚线边框的同时维持紧凑 `py-6` 垂直留白，不被默认 `py-10` 撑高

## ADDED Requirements

### Requirement: Single-Layer Input, Card, Dialog, and Pagination Geometry
Shared field and surface primitives SHALL avoid stacked paddings and dead layout offsets: `InputGroup` SHALL zero redundant inner horizontal padding, `ScrubInput` SHALL retain `data-inkade-field="surface"`, `Card(surface="embedded")` SHALL tighten padding, `DialogPopup`/`DialogFooter` SHALL drop redundant viewport offsets and dead `bare` contracts, and `WorkspacePaginationFooter` SHALL include vertical breathing padding.

#### Scenario: Inspecting adorned inputs, embedded cards, scrub inputs, and pagination footers
- **WHEN** a view renders an `Input` with `startAddon`/`endAddon`, an active `ScrubInput`, an embedded `Card`, a `DialogPopup`, or `WorkspacePaginationFooter`
- **THEN** input text aligns cleanly without doubled horizontal padding, `ScrubInput` keeps its unified surface border, embedded cards use compact padding, and pagination footer text has vertical separation from its top hairline
