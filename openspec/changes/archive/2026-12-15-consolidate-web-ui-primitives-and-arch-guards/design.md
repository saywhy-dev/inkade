# Design — Wave 3C：Web UI 基础原语大收敛与架构 ESLint 护栏

## Context

动机与量化基线见 [proposal.md](./proposal.md) 及 Lane 1 只读审计（独立只读审计）。本变更专注收口 `packages/ui`、`packages/editor` 与 `apps/web` 中大量绕过标准原语的手写变体，并补齐静态 ESLint 护栏防回潮。零后端/DDL/Sync 改动，严守 L1 `tokens.css` 边界（禁往 skin 写 `--inkade-*`）与 10-skin 亮暗对比度门禁。

## Goals / Non-Goals

**Goals:**
- 在 `@inkade/ui` 补全缺失小原语（`StatusDot`、`FilterChip`、`SelectPopoverList`、`TaskCheckbox`），不引入任何死导出。
- 分模块批量清退 P0（徽章/伪胶囊/角标、Tab/桶切换、裸图标按钮与 `CloseIcon` 尺寸漂移、空态/错误/提示条/加载态）与 P1（Menu 单选、Popover 列表、工具栏 Checkbox/Switch、核心卡片/列表行）手写变体。
- 在 `scripts/eslint-plugins/architecture/` 固化防回潮规则，使新代码无法再绕过共享原语。

**Non-Goals:**
- 保留 P2 语境专用内联原语不强行统一（编辑器内联节点 token `OutlineTriggerPopover.tsx:209` / `TriggerCommandMenu.tsx:187`、`ThemePreviewControls.tsx:167-336` 主题预览单选卡片、`GraphLegend.tsx:104-115` 图例圆点）。
- 不改动原生 Mobile 与 Clipper（由 Wave 3D 并行推进）。

## Decisions

### D1 · `@inkade/ui` 缺口原语补齐与图标尺寸继承
- **`StatusDot`**：提供固定语义档位（`xs`=`size-1.5`、`sm`=`size-2`、`md`=`size-2.5`），替代全仓 37 处 4–5 档散写 `rounded-full` 状态点。
- **`FilterChip`**：基于 `TagPill`/`Badge` 几何提供统一可切换筛选胶囊，收口 `CommandSearchHeader.tsx:51-122`、`TokenPresetCustomizePanel.tsx:111-131` 与 45 处裸 `rounded-full` 胶囊按钮。
- **`SelectPopoverList`**：统一带 `role="listbox"`、`aria-selected` 与键盘高亮的可搜索弹层列表，收口 `DocumentTagComboPicker`、`EntityPickerPopover`、`TaskPriorityPickerPopover`、`TagChipsInput` 等 6+4 套 Popover 列表。
- **`TaskCheckbox`**：统一任务完成/批量勾选圆框/方框视觉与 ARIA，替代 `TaskLeadingBatchToggle`、`TaskSubtasksList`、`TaskCardBody`、`TaskItemRowActions` 4 处手写方框/圆框。
- **`CloseIcon` 继承规则**：所有关闭按钮统一 `Button size="icon-xs" variant="ghost"`（特殊全屏/弹窗顶栏仅在明确需要更大触控热区时使用 `icon-sm`），移除 `CloseIcon` 上 40 处散写的 `size-2.5/3/3.5`，由 `Button` 的 `--cui-button-icon` / `[&_svg]` 规则统一决定图标大小。

### D2 · P0/P1 四大视觉家族按模块安全迁移
1. **徽章与标签**：`library/table/tag-cell.tsx:100,119` 迁移至 `TagPill`；~28 处手写伪徽章（`AutonomyDial`、`AgentLedgerRow`、`InboxBatchPreviewDialog`、`ProjectsView:73`、`ContextPackEditorForm:205`、`ProjectMilestonesSection:69` 等）与 7 套伪计数角标迁移至 `Badge size="sm"`。
2. **Tab / 分段 / 桶切换**：模式与桶切换统一 `SegmentedControl`（含清理 `ProjectDetailView.tsx:186-207` 的外层 `role="tablist"` 混写、迁移 `SpaceHubHeader.tsx:118-145`、`composer-controls.tsx:112-145`、`InboxQueuePane.tsx:96-114`、`TasksHeaderBar.tsx:73-97`）；真实 Tab 统一 `TabsList variant="underline"`；清理 `DailyInlineWeekStrip` 与 `SettingsMobileHeader` 样式漂移。
3. **空态 / 错误 / 提示条 / 加载**：统一业务空态使用 `EmptyState`（含清退 10 处 `<Empty>` 外层手写 `border-dashed` 包装与 9 处纯手写虚线空态）；`ViewErrorBoundary` 与 `AppErrorBoundary` 复用 `ViewLoadErrorCard` 统一 surface；~30 处语义色提示条与 8+ 处内联 `role="alert"` 收敛至 `InlineCallout`；13 处裸 `animate-spin`、2 处手写 `animate-pulse`（`InspectorActivityTimelineSection`、`VersionTimelinePanel`）与 4 处纯文字 loading 收敛至 `Skeleton` / `Spinner` / `Button loading`。
4. **Menu 单选、布尔开关与高频表面**：12 处 `MenuItem + CheckIcon` 改用 `MenuRadioGroup` + `MenuRadioItem`；工具栏即时开关统一 `Switch`（含 `ProjectsToolbar.tsx:80,137` 与 `DigitalGardenFormFields`/`ScopeTreeSections`/`BriefingDialogSections` 内部混用梳理）；高频工作区（Tasks、Projects、Spaces、Library、Inbox、Agents）卡片与列表行分批收敛至 `Card` / `MasterListRow` / `PaneHeader` / `ViewHeaderBar`，并补齐 `LibraryGridCard.tsx:113` 的 `[@media(hover:none)]` 触屏可达性。

### D3 · 静态 ESLint 护栏（防回潮）
- 在 `scripts/eslint-plugins/architecture/` 新增规则并挂入 `eslint.config.mjs`（附正反例单测 `eslint-plugin-inkade-architecture.test.ts`）：
  1. `no-raw-toast-manager`：除 `@inkade/ui` notifier 实现自身外，禁止业务与编辑器直接调用 `toastManager.add`。
  2. `no-raw-icon-button-or-dashed-empty`：禁止业务层手写仅含图标+`aria-label` 的裸 `<button>`（要求走 `Button`/`ToolbarButton`）及手写 `border-dashed` 伪空态容器（白名单放行 `@inkade/ui` 原语与显式注明的拖拽放置区）。
  3. `no-adhoc-keydown-overlay-guard`：禁止业务层重复定义本地 `isEditableEventTarget` / `hasActiveOverlayInDom` 旁路守卫，强制从 `lib/shortcuts.ts` 消费。

## Risks / Trade-offs

- [涉及文件面广，一次性大改容易引发 10-skin 对比度或 E2E 选择器回归] → 严格按组件家族拆分成 5 个独立小切片，每片完成后立即跑 `lint:changed` + 目标单测 + `layout-craft-gates` / `a11y-contrast-gates` / `control-ui-acceptance`。
- [替换 `ProjectDetailView` / `InboxQueuePane` / `SpaceHubHeader` 的 Tab DOM 结构可能触及 E2E `role="tab"` 选择器] → 迁移前全仓扫描 `data-testid` 与 `getByRole("tab")` 用例，保持所有稳定 `data-testid` 不变并同步更新受影响断言。
- [高 CC 棘轮 `31/32` 极紧] → 新增原语与 ESLint 规则均保持小函数低复杂度（`<= 15`），同步严守 `check:knip` 零死导出。

## Migration Plan

按 `1. @inkade/ui 补齐小原语 → 2. P0 徽章/Tab/按钮与 CloseIcon 收敛 → 3. P0 空态/错误/提示条/加载态收敛 → 4. P1 选择器/开关与核心表面收敛 → 5. ESLint 护栏 + 10-skin E2E 与全量门禁` 顺序落地。
