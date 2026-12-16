# Tasks — Wave 3C：Web UI 基础原语大收敛与架构 ESLint 护栏

对照 [design.md](./design.md) 与 `specs/` 下 3 份规格执行。严守红线：零后端/DDL 改动、不往 skin 写 `--inkade-*`、`check:knip` 零死导出、高 CC `<= 32`、保留 P2 编辑器专用内联 token 不强行泛化。

## 1. `@inkade/ui` 缺失原语补齐与尺寸规范（3C-1、3C-3、3C-5）

- [x] 1.1 在 `packages/ui/src/` 新增并导出 `StatusDot`（`xs/sm/md`）、`FilterChip`、`SelectPopoverList`（统一 `role="listbox"` + 键盘高亮）与 `TaskCheckbox`，补充原语单元测试；确认全部新增导出在同批被消费（零死导出）。

## 2. P0 徽章、Tab/桶切换与按钮/关闭图标收敛（3C-1、3C-2、3C-3）

- [x] 2.1 清退徽章与标签旁路：将 `library/table/tag-cell.tsx:100,119` 迁移至 `TagPill`；将业务层 ~28 处手写伪徽章、7 套伪计数角标与 45 处裸圆胶囊按钮分模块收敛至 `Badge` / `FilterChip` / `StatusDot`（覆盖 Agents、Inbox、Docs、Projects、Library、CommandSearchHeader、Connect AI）。
- [x] 2.2 收敛 Tab、分段与桶切换：将 `SpaceHubHeader.tsx`、`composer-controls.tsx`、`InboxQueuePane.tsx`、`TasksHeaderBar.tsx`、`ProjectDetailView.tsx:186`（清理外层 `role="tablist"` 混写）、`SettingsMobileHeader.tsx`、`DailyInlineWeekStrip.tsx` 统一收敛至 `SegmentedControl`（模式/桶）、`TabsList variant="underline"`（真实 Tab）或 `FilterChip`，更新对应单测与 E2E。
- [x] 2.3 收敛按钮与 `CloseIcon` 尺寸：清退高频业务区的 54+ 处纯图标裸 `<button>` 至 `Button` / `ToolbarButton`；全仓 58 处 `CloseIcon` 去除散写 `size-*` 覆盖，统一关闭按钮为 `Button size="icon-xs" variant="ghost"`；统一主新建操作按钮为 `variant="default" size="sm"`（修正 `TemplatesSettings` 动态切 variant 等漂移）。

## 3. P0 空态、错误态、提示条与加载态收敛（3C-4）

- [x] 3.1 空态与错误态收敛：统一业务空态使用 `EmptyState` / `Empty` 标准变体（清退 10 处手写虚线包装与 9 处纯手写虚线空态）；让 `ViewErrorBoundary` 与 `AppErrorBoundary` 复用 `ViewLoadErrorCard` 统一 surface，将 8+ 处内联 `role="alert"` 与 ~30 处手写语义色 banner 迁移至 `InlineCallout`。
- [x] 3.2 加载态收敛：将 13 处裸 `animate-spin`、2 处手写 `animate-pulse` 骨架（`InspectorActivityTimelineSection`、`VersionTimelinePanel`）与 4 处纯文字 loading（`ProjectDetailView`、`ProjectTasksSection`、`BriefingsPanel`、`ProjectMainDocumentSection`）迁移至 `Skeleton`、`Spinner` 与 `Button loading`。

## 4. P1 选择器、布尔控件与高频容器表面收敛（3C-5）

- [x] 4.1 选择器与布尔控件收敛：将 12 处 `MenuItem + CheckIcon` 单选改用 `MenuRadioGroup` + `MenuRadioItem`；将 6+4 套 Popover 列表收敛至 `SelectPopoverList`；将工具栏/显示选项即时开关统一为 `Switch`（含 `ProjectsToolbar` 归档开关，梳理 `DigitalGardenFormFields` / `ScopeTreeSections` / `BriefingDialogSections` 混用）；将 4 处手写任务勾选框收敛至 `TaskCheckbox`。
- [x] 4.2 容器头、卡片与列表行表面收敛：将 Tasks、Projects、Spaces、Library、Inbox、Agents 中的高频手写卡片与列表行（129 处卡片 / ≥5 套列表行）收敛至 `Card`、`MasterListRow`、`PaneHeader` / `ViewHeaderBar`；同步修复 `LibraryGridCard.tsx:113` 触屏 `hover:none` 操作不可达问题。

## 5. 架构 ESLint 护栏与全量验证（3C-6）

- [x] 5.1 在 `scripts/eslint-plugins/architecture/` 新增 `no-raw-toast-manager`、`no-raw-icon-button-or-dashed-empty` 与 `no-adhoc-keydown-overlay-guard` 规则并注册到 `eslint.config.mjs`，在 `scripts/eslint-plugin-inkade-architecture.test.ts` 补齐正反例单测。
- [x] 5.2 运行 `bun run check:static`（14/14）、`bun run check:css-tokens`、`bun run check:motion`、`bun run lint`、`bun run typecheck`、全量受影响单测、`bun run build:web` 与 Playwright E2E（`layout-craft-gates.spec.ts`、`a11y-contrast-gates.spec.ts`、`control-ui-acceptance.spec.ts`、`uiux-craft-gates.spec.ts`），并执行 `bunx openspec validate consolidate-web-ui-primitives-and-arch-guards --strict` 确认零回归。
