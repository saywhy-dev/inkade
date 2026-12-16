# Proposal

## Why

Lane 1 全仓组件只读普查（独立只读审计）量化揭示了严重的“同物多貌”分裂：尽管 `@inkade/ui` 已有 `Badge`（311）、`TagPill`（20）、`SegmentedControl`（46）、`Button`（887）、`Empty`（41）、`InlineCallout`（19）、`Card`（13）等标准原语，但业务层仍存在 ≥9 套徽章/伪胶囊/状态点/角标（含 ~28 处手写伪徽章、45 处裸圆胶囊按钮、7 套计数角标、4–5 档圆点与 `tag-cell` 绕过 `TagPill`）、≥14 套 Tab/分段/桶切换（含 4 处手写 `role="tablist"` 与 `ProjectDetailView` 混写 ARIA）、314 处裸 `<button>`（54 处纯图标按钮，`CloseIcon` 4 档尺寸 + 17 处无尺寸）、19 处手写虚线空态、~30 处手写语义提示条、12 处 Menu 手写单选（`MenuRadioItem` 业务 0 使用）、工具栏 Checkbox/Switch 混用、4 处手写伪任务勾选框与 129 处手写卡片表面。若不收口并补齐静态 ESLint 护栏，新代码会持续回潮。本变更（Wave 3C）系统收敛 Web 与 `@inkade/ui` 基础组件并安装防回潮护栏。

## What Changes

- **徽章、Tab、按钮与图标尺寸收敛（P0 组件家族）**：
  - 在 `@inkade/ui` 补齐 `StatusDot`、`FilterChip` 与规范化图标按钮尺寸契约（`CloseIcon` 不再散写 `size-*`，统一继承 `Button` `[&_svg]` 规则；关闭按钮统一 `size="icon-xs" variant="ghost"`；主新建按钮统一 `variant="default" size="sm"`）。
  - 清退业务层 ~28 处手写伪徽章、7 套伪计数角标、45 处裸圆胶囊按钮与 `library/table/tag-cell.tsx` `TagPill` 旁路。
  - 将 ≥14 套 Tab/分段/桶切换收敛为两套标准原语：模式/桶切换统一 `SegmentedControl`（修正 `ProjectDetailView` 混写 `role="tablist"`、`SpaceHubHeader`、`composer-controls` 等），真实 Tab 语义统一 `TabsList variant="underline"`；筛选标签统一 `FilterChip`。
  - 收敛高频业务工具栏、关闭与行内操作中的 54+ 处裸图标 `<button>` 到 `Button` / `ToolbarButton`（P2 编辑器局部内联 token 保留专用原语）。
- **空态、错误、提示条、加载、选择器与表面收敛（P0/P1 组件家族）**：
  - 统一空态至 `EmptyState` / `Empty` 标准变体（清退 10 处手写虚线包装 + 9 处纯手写虚线空态）；错误态统一 `ViewLoadErrorCard`（含 2 套 ErrorBoundary 复用同一 surface 与 8+ 处内联 `role="alert"`）；提示条收敛 ~30 处手写语义色 banner 到 `InlineCallout`；加载态清退 13 处裸 `animate-spin`、2 处手写 `animate-pulse`、4 处纯文字 loading 到 `Skeleton` / `Spinner` / `Button loading`。
  - 选择器与布尔控件收敛：12 处 `MenuItem + CheckIcon` 改用 `MenuRadioItem`；6 套 Popover listbox + 4 套裸按钮列表收敛为共享 `SelectPopoverList`；工具栏/弹窗即时开关统一 `Switch`（含 `ProjectsToolbar` 归档开关），表单多选统一 `Checkbox`；4 处手写伪任务勾选框收敛为 `TaskCheckbox`。
  - 表面收敛：高频核心模块（Tasks、Projects、Spaces、Library、Inbox、Agents）中的 129 处手写卡片与 ≥5 套列表行逐步迁移至 `Card` / `MasterListRow`，过滤条与栏头对齐 `PaneHeader` / `ViewHeaderBar`（同步修正 `LibraryGridCard` 等触屏 `hover:none` 可达性缺失）。
- **静态架构 ESLint 护栏锁死防回潮**：
  - 在 `scripts/eslint-plugins/architecture/` 新增并测试架构规则：禁止业务层直调 `toastManager.add`、禁止业务层手写无包装纯图标 `<button>`、禁止 `MenuItem` 手工模拟单选或新增手写虚线空态/重复 `keydown` 守卫（按现有 `inkade-arch/*` 风格与白名单严格收紧）。

## Capabilities

### New Capabilities

- `ui-badge-tab-and-button-consolidation`: 徽章/胶囊/状态点/角标、Tab/分段/桶切换与按钮/图标尺寸的全局单一原语收敛契约。
- `ui-feedback-selector-and-surface-consolidation`: 空态、错误态、提示条、加载态、选择器/布尔控件及核心卡片/列表行表面的全局收敛契约。
- `ui-primitive-architecture-guards`: 面向组件原语旁路与交互护栏绕行的静态 ESLint 架构守护规则，防止新代码回潮。

### Modified Capabilities

<!-- None: 遵守 L1 tokens.css 与 10 skins 隔离契约，不破坏现有 layout-craft / a11y-contrast 门禁。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/ui`：新增 `StatusDot`、`FilterChip`、`SelectPopoverList`、`TaskCheckbox`（或收敛入既有原语出口），增强 `EmptyState` / `InlineCallout` / `Button` 图标继承规则。
  - `apps/web` & `packages/editor`：分模块批量替换 P0/P1 手写旁路组件（保留 P2 编辑器专用内联 token）。
  - `scripts/eslint-plugins/architecture/`：新增架构护栏规则及正反例测试。
- **V3 隔离与门禁**：零后端/DDL/Sync 改动，不触碰 `apps/web/src/features/mobile-editor/**`；全量通过 `check:static`、`check:css-tokens`、`check:knip`（零死导出）、`check:ratchet-lock` 与 10-skin `a11y-contrast-gates` / `layout-craft-gates`。
