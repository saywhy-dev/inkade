# ui-badge-tab-and-button-consolidation Specification

## Purpose

收敛 Web 与 `@inkade/ui` 中高度分裂的徽章/胶囊/角标/圆点、Tab/分段/桶切换以及按钮/图标尺寸变体，让同一 UI 语义在全站共享唯一标准原语。

## Requirements

### Requirement: 3C-1 徽章、标签、状态点与计数角标单一原语
系统 SHALL 在 `@inkade/ui` 提供完整的状态点（`StatusDot`）与筛选胶囊（`FilterChip`）原语，业务代码中的状态/计数胶囊 SHALL 统一使用 `Badge`、标签统一使用 `TagPill`（消除 `library/table/tag-cell.tsx` 旁路）、属性选项统一使用 `PropertyOptionPill`，清退业务层手写伪徽章、裸圆胶囊按钮与 7 套散写计数角标；`TagPill` 在 `tone="neutral"` 且可点击的激活态下 MUST 在悬停时加深而非反白。

#### Scenario: 在列表、表格、侧栏与文档头渲染标签、状态点与计数角标
- **WHEN** 用户浏览 Tasks、Library Table、Inspector、Agents 与 Connect AI 页面
- **THEN** 所有标签均通过 `TagPill` 渲染，状态圆点与数字角标采用统一尺寸档位与圆角，不再出现同行圆角与高度参差不齐的手写伪胶囊

#### Scenario: 悬停已激活的中性 TagPill
- **WHEN** 用户在浅色或深色主题下悬停一个 `tone="neutral"`、`active={true}` 且可点击的 `TagPill`
- **THEN** 标签背景与边框呈现明确的悬停加深反馈，不出现比静止态更浅的反白挖洞现象

### Requirement: 3C-2 Tab、分段与桶切换唯一规范
1. 模式切换与桶切换 SHALL 统一使用 `SegmentedControl` + `SegmentedControlItem pressed={boolean}`（清理 `SpaceHubHeader`、`composer-controls`、`ProjectDetailView` 混写 `role="tablist"` 等手写实现）；
2. 真实 Tab 面板切换 SHALL 统一使用 `TabsList variant="underline"` + `TabsTab`；
3. 筛选标签组 SHALL 使用统一 `FilterChip`，不得混用 `role="tab"` 与 `aria-pressed`。

#### Scenario: 在 Inbox、Spaces、Projects、QuickCapture 与 Settings 间切换页签或桶
- **WHEN** 用户切换视图桶、面板 Tab 或筛选标签
- **THEN** 相同语义的切换条在外观、高度、激活态与 ARIA 语义上保持全站一致

### Requirement: 3C-3 按钮与关闭图标尺寸标准化
业务层工具栏操作、行内操作与关闭按钮 SHALL 统一使用 `Button` / `ToolbarButton`（清退高频核心区裸图标 `<button>`）；关闭按钮 SHALL 统一使用 `size="icon-xs" variant="ghost"` 且 `CloseIcon` 不再散写覆盖尺寸类（统一由 `Button` `[&_svg]` 规则继承）；主“新建”操作按钮 SHALL 统一为 `variant="default" size="sm"`。

#### Scenario: 检查各弹窗、抽屉与工具栏的关闭与新建按钮
- **WHEN** 用户在 Settings、QuickCapture、SidePeekDrawer、GraphToolbar 与 ProjectsToolbar 查看关闭与新建按钮
- **THEN** 同语义关闭按钮的图标大小、热区与 hover 样式全站一致，不再出现 4 档不同大小的 `CloseIcon` 与 3 种混用 variant

### Requirement: Surface Button Variant Differentiation Without Breaking Skin Contracts
`Button` SHALL preserve `data-variant="surface"` and `data-tone="neutral"` for skin compatibility while emitting a distinct variant attribute (`data-inkade-variant`) so `outline` (transparent background with crisp border) and `secondary` (solid secondary fill with soft rim) remain visually distinguishable across all 10 skins and `aria-pressed` states, with `-mx-0.5` scoped solely to direct child SVGs.

#### Scenario: Comparing outline and secondary buttons across all 10 skins
- **WHEN** `Button` renders `variant="outline"` beside `variant="secondary"` (including active or `aria-pressed` controls) in light or dark mode across all 10 Inkade skins
- **THEN** both preserve `data-variant="surface"` and `data-tone="neutral"`, while `outline` displays a transparent bordered surface and `secondary` displays a distinct filled surface with legible contrast

### Requirement: Non-Inline Icon Scaling and Centered Spinner Geometry
Solar icon adapters and custom Solar icons without an explicit `size` prop SHALL omit inline `24px` or `width`/`height` style attributes and expose only `1em` SVG sizing attributes so Tailwind `size-*` classes and theme button icon variables govern scale; `Spinner` SHALL center its indicator and size nested SVG indicators to match the outer box.

#### Scenario: Rendering Solar icons and Spinner across compact and large containers
- **WHEN** a Solar icon without `size` renders inside `size-3`, `size-3.5`, or `Button`, and when `Spinner` renders inside `size-2.5`, `size-3`, or `size-5` wrappers
- **THEN** the Solar icon scales cleanly to its container or `--cui-button-icon` instead of falling back to `24px`, and `Spinner` stays centered inside its container without bottom-right clipping
