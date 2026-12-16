# Spec Delta — ui-badge-tab-and-button-consolidation

## Purpose

收敛 Web 与 `@inkade/ui` 中高度分裂的徽章/胶囊/角标/圆点、Tab/分段/桶切换以及按钮/图标尺寸变体，让同一 UI 语义在全站共享唯一标准原语。

## ADDED Requirements

### Requirement: 3C-1 徽章、标签、状态点与计数角标单一原语
系统 SHALL 在 `@inkade/ui` 提供完整的状态点（`StatusDot`）与筛选胶囊（`FilterChip`）原语，业务代码中的状态/计数胶囊 SHALL 统一使用 `Badge`、标签统一使用 `TagPill`（消除 `library/table/tag-cell.tsx` 旁路）、属性选项统一使用 `PropertyOptionPill`，清退业务层手写伪徽章、裸圆胶囊按钮与 7 套散写计数角标。

#### Scenario: 在列表、表格、侧栏与文档头渲染标签、状态点与计数角标
- **WHEN** 用户浏览 Tasks、Library Table、Inspector、Agents 与 Connect AI 页面
- **THEN** 所有标签均通过 `TagPill` 渲染，状态圆点与数字角标采用统一尺寸档位与圆角，不再出现同行圆角与高度参差不齐的手写伪胶囊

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
