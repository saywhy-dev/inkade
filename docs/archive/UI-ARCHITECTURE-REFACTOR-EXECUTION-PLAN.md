# Inkade UI 架构收敛与全量重构执行设计稿

> **文档角色**：由 [UI-LAYOUT-SPACING-AUDIT.md](./UI-LAYOUT-SPACING-AUDIT.md) 升格而成的工程执行设计稿（遵循 `architect` + `correct` + `oil-frontend` 协议）。  
> **工作分支**：`refactor/ui-architecture-convergence`（基于 `main` @ `1b986a4`，隔离 worktree）  
> **覆盖范围**：**100% 全部已核实 P0（6 项）+ P1（15 组）+ P2（全量清单）**，按 **Wave 1 → Wave 4** 全量实施，**零补丁式修法**。  
> **用户已拍板决策**：`MasterListPane`（Inbox / Library / Threads）三端统一采用 **留白圆角卡片范式（去掉分组 `border-b` 浮空横线）**。

---

## 一、核心架构形态选型（`architect` 协议：双形态对比与单源定型）

在写业务代码前，先锁定 5 个跨模块共享契约的类型、模块归属与所有权边界，确保“一份状态唯一所有者、一类任务唯一正路、调用方认知成本最低”。

### 1.1 宽度与阅读版心契约：`WidthScope` + `ViewDisplayWidthControl`

- **归属模块**：`apps/web/src/features/shell/geometry.ts`（新建）与 `apps/web/src/features/shell/ViewDisplayPopover.tsx`
- **淘汰形态（旧）**：各视图分别读取全局 `workspaceCanvasWidth` / `readerMeasure`，手写 `mx-auto max-w-[960px | 1280px | 820px | 1160px | 740px]`，且 `ViewDisplayPopover` 接受两个松散可选回调导致 `Library list` 出现假选项、`Threads` 把分栏扯离左墙。
- **定型形态（新）**：判别联合让非法状态在类型层不可表达：

```ts
import type { ReaderMeasurePref, WorkspaceCanvasWidth } from "@inkade/core";

export type WidthScope =
  | { readonly kind: "split-pane" }       // Inbox / Library(list) / Threads(status)：恒贴左全宽，禁画布宽度
  | { readonly kind: "board-or-agenda" }  // Library(board|table) / Tasks(board|agenda)：恒全宽流式，禁画布宽度
  | { readonly kind: "single-column"; readonly canvasWidth: WorkspaceCanvasWidth } // Library(grid) / Tasks(list) / Threads(conflicts) / Trash
  | { readonly kind: "reader"; readonly measure: ReaderMeasurePref }; // DocumentDetail / Daily(outline|tasks)

export type ViewDisplayWidthControl =
  | { readonly kind: "none" }
  | {
      readonly kind: "canvas";
      readonly value: WorkspaceCanvasWidth;
      readonly onChange: (next: WorkspaceCanvasWidth) => void;
    }
  | {
      readonly kind: "reader-measure";
      readonly value: ReaderMeasurePref;
      readonly onChange: (next: ReaderMeasurePref) => void;
    };

export function resolveWidthContainerClass(scope: WidthScope): string;
export function resolveReaderMeasureClass(measure: ReaderMeasurePref): string;
```

- **结构性收益**：
  1. `split-pane` 与 `board-or-agenda` 在类型层无法接收 `canvasWidth`，`ThreadsView` 左墙漂移、Library `list` 假选项、Tasks 看板/日程与 Library 表格被 960px 压扁全部从根源消失。
  2. `reader-measure` 统一暴露完整 4 档（`65ch` / `72ch` / `88ch` / `full`），彻底消除 `ViewDisplayPopover` 把用户 `65ch` 静默改写成 `72ch` 的问题；`DailyOutlineView` 彻底删除遗留 `focusRailOpen ? 1160px : 820px` 分支，并与 `DailyFocusTasksList`、`DocumentDetailView` 共享唯一 `resolveReaderMeasureClass`。
  3. `TrashPage` 不再被动受全局 `workspaceCanvasWidth` 静默收窄（或显式提供 `ViewDisplayPopover` 单栏宽度控制——本重构中为 `TrashPage` 接入标准 `ViewHeaderBar` 并默认流式或附带 `ViewDisplayPopover`，保证顶栏与内容对齐、所见即所控）。

### 1.2 `MasterListPane` 槽位契约与圆角卡片范式

- **归属模块**：`apps/web/src/features/shell/MasterListPane.tsx`
- **淘汰形态（旧）**：`MasterListPane` 只管持久化宽度与 `ResizeHandle`，任由三端各自写 `h-10` vs `py-2`(38px)、`p-2` 内嵌全铺 `border-b` 分组头、零外边距 `banners`、三套移动端分栏模型（swap / swap+额外返回条 / 55vh stack）。
- **定型形态（新）**：由 `MasterListPane` 独占全部槽位几何，三端消费方只传内容不写外框边距：
  - `header` 槽：固定 `h-[var(--inkade-subheader-h)]`（40px）`px-[var(--inkade-pad-pane)]`（10px）`border-b border-[var(--inkade-divider)]`；
  - `secondaryFilters` 槽：固定 `px-[var(--inkade-pad-pane)] py-1.5 border-b border-[var(--inkade-divider)]`；
  - `banners` 槽：固定 `p-[var(--inkade-pad-pane)] border-b border-[var(--inkade-divider)]`（`ConflictRadarBanner` 永不贴墙）；
  - 新增 `MasterListGroupHeader`（无 `border-b` 浮空横线，`px-2.5 pt-2.5 pb-1 first:pt-1`，文字基线精确对齐 `8+10=18px`）；
  - 新增 `MasterListBody`（统一 `p-2` 圆角卡片留白容器）；
  - `MasterListRow` 新增 `density?: "compact" | "comfortable"`（`py-1.5` / `py-2.5`，默认 `py-2`），且 `selected` 仅改变背景填充，调用方不再通过 `cn()` 覆写背景类；
  - **绝对不加 `border-l`**（V2 裁决 A2：避免与 Inset 壳 `lg:border` 或 Flush 侧栏 `ResizeHandle` 叠 2px 双线）；
  - 移动端统一为 **master-detail swap**（`hideOnMobileWhenSelected`），Threads 消除 55vh 上下堆叠并补齐移动端详情返回按钮，Library 消除多余的第四条带返航条。

### 1.3 单一断点源 + 派生 1440px 守卫 + `RailHeader`

- **断点单源**（`packages/ui/src/lib/breakpoints.ts`）：`INKADE_BREAKPOINTS.md = 768`、`INKADE_MEDIA_QUERIES.md = "(min-width: 768px)"`、`maxMd = "(max-width: 767px)"`，与 Tailwind `md:` 100% 锁齐，彻底消除 `768–799px` 84px 双顶栏。
- **派生 1440px 守卫**（`apps/web/src/components/shell/WorkspaceLayout.tsx`）：
  - 渲染真源：`const canRenderDesktopRightRail = isDesktop && (!showWorkspaceSplit || isAtLeast1440);`
  - 交互互斥：在 `1024–1439px`（`isDesktop && !isAtLeast1440`）下，打开 Split 自动关闭 RightRail；用户主动点击开启 RightRail（Inspector/Ask/Focus/TOC）时自动关闭 Split，既绝不强插破坏视口、也不静默吞掉用户点击。
- **统一 `RailHeader`**（`apps/web/src/components/shell/RailHeader.tsx`）：
  - `RightRailManager` 的 4 种模式（`inspector` / `focus` / `toc` / `ask`）共享同一 `RailHeader`（`h-[var(--inkade-header-h)] px-3.5 border-b border-[var(--inkade-divider)]`）与统一 `ScrollArea` 主体（`p-3.5`），补齐 `Ask` 模式的标题栏与关闭按钮，消除 `Inspector` 三重嵌套每侧 34px 挤压。

### 1.4 零业务组合件：`BoardLane` 与 `EditorPopoverSurface`

- **归属模块**：`packages/ui/src/composites/BoardLane.tsx`、`packages/ui/src/composites/EditorPopoverSurface.tsx`（零 `@inkade/core` / `@inkade/sdk` / router 依赖，纳入 `@inkade/ui/composites` 与 `@inkade/ui` 主入口，**不进入** `@inkade/ui/primitives` 以维持 Clipper 轻量）。
- **`BoardLane`**：收口 `LibraryBoardMode` 与 `TasksBoardView` 的 12 项分裂（`w-[var(--inkade-board-lane-min)]`、通栏 `h-10 px-3` 列头与分隔线、等宽数字计数、对称 `p-2` 卡片区、底部快捷新增槽与一致的拖拽高亮）。
- **`EditorPopoverSurface`**：收口 12 处编辑器/阅读器浮层（`--radius-menu`、`border-border-overlay`、`bg-popover`、`shadow-[var(--inkade-shadow-overlay)]`、`z-[var(--z-popup)]`、明确 `density: "toolbar" | "menu" | "panel"`）。

### 1.5 原语契约：`SegmentedControl` 单轨属性 + 零 DOM 漏传 + 控件同高

- **`SegmentedControlItem`**（`packages/ui/src/primitives/segmented-control.tsx`）：
  - 新增显式 `pressed?: boolean`（保留原生 `<button>` 语义，**绝不改成 `role="radio"`** 以兼容既有 E2E `getByRole("button")`），当 `pressed !== undefined` 时统一输出 `data-pressed={pressed ? "" : undefined}` 与 `aria-pressed={pressed}`；
  - `activeItemSelector` 收敛为 `:scope > [data-pressed], :scope > [aria-pressed="true"], :scope > [aria-current="page"]`，同步迁移全仓 7 处 `data-checked` 消费者及 `e2e/layout-width-persistence.spec.ts:266`。
- **同排控件等高**：`Input xs` 调至 `h-7 sm:h-6`（24px 对齐 `Button xs`），`SegmentedControl sm` 轨道+项保持总高 `32/28px`（对齐 `Button/Input/Select sm` 且满足 `control-ui-acceptance.spec.ts:783-799` 的 `≤1px` 约束），`Input lg`/`Select lg` 调至 `h-10 sm:h-9`（36px 对齐 `Button lg`），`Textarea` 对齐 `Input` 字号与内边距。
- **清理 DOM 漏传与死 prop**：解构 `ScrollArea` 的 `opticalFadeTone`、`SelectPopup` 的 `matchTriggerWidth` 并删除适配器中未消费的死 props；补齐 `ScrubInput`/`InlineCallout`/`ResizeHandle` 焦点环与 `InlineCallout`/`TagChipsInput`/`TagPill` `≥24px` 命中区。

---

## 二、错误类防复发矩阵（`correct` + `oil-frontend` 平衡表）

> 按「架构 → 类型 → 指明修法的静态/ESLint 规则 → 行为测试 → 文档」从高到低封死，不新增脆弱的像素锁死脚本或无谓的第二套工具链。

| 错误类（历史重复 ≥2 次） | 最高有效拦截层 | 落地载体 | 证红方式（Wave 4 实测） |
| :--- | :--- | :--- | :--- |
| **C1. 分栏/看板滥用 `canvasWidth` 或暴露假选项** | L1 架构+类型 + L2 ESLint | `WidthScope` + `ViewDisplayWidthControl` + `inkade-arch/no-canvas-width-on-split` | 对旧 `ThreadsView.tsx` 跑 ESLint 必红，提示改用 `WidthScope` |
| **C2. 皮肤目录覆写布局几何 Token 或破坏 Clipper CSS 预算** | L1 命名空间隔离 + L2 现有脚本 | `--inkade-*` 仅声明于 `tokens.css`；扩展 `scripts/check-css-tokens.ts`（L1 完备 + 皮肤禁声明 `--inkade-*`）与 `apps/clipper/scripts/verify-bundles.ts`（`styles.css ≤ 480KB`） | 向某皮肤临时写入 `--inkade-header-h` 证红 `check:css-tokens` |
| **C3. `SegmentedControl` 混用 `data-checked`/`data-pressed` 且缺 `aria-pressed`** | L1 原语 API + L2 ESLint + L3 单测 | `SegmentedControlItem` `pressed` prop + `inkade-arch/no-segmented-data-checked` + `controls-hygiene.test.ts` | 对旧 `AppearanceSettings.tsx` 跑 ESLint 必红，提示改用 `pressed` |
| **C4. JS 断点与 Tailwind `md:` 错位（`800` vs `768`）** | L1 单源常量 + L3 E2E | `breakpoints.ts` `md = 768` + `e2e/layout-craft-gates.spec.ts` `768px/799px` 零双顶栏 | 临时回退 `md: 800` 证红 E2E |
| **C5. 浮层硬编码定位压顶栏 / 分栏离墙 / 选项无效 / 批量栏遮末行** | L1 锚定 Popover & 容器留白 + L3 几何 E2E | `DocumentHeaderBar` 改 Popover、`FloatingBulkActionBar` 底部安全垫、`e2e/layout-craft-gates.spec.ts` 5 项行为几何断言 | 对旧 DOM 条件证红 5 项几何断言 |
| **C6. 原始英文枚举 / `.slice(0,1)` 截断译文 / Agent 硬编码 hex** | L1 语义映射与 Token + L2 现有 `check:i18n` & `lint` | `SavedViewCreateDialog` 本地化色名、`tasks.priorityShortNone` 词条、`features/agents/` 清零 11 处 hex | `bun run check:i18n` + `bun run lint` + 单测 |
| **C7. 设计文档过时宣称已撤销规则与旧皮肤数** | L4 文档最后更新 | 同步更新 `docs/UX-DESIGN-SYSTEM.md` 与 `AGENTS.md` | 终验核对 |

---

## 三、Wave 1 → Wave 4 全量施工清单（100% 覆盖 P0 + P1 + P2）

### Wave 1：三层 Token、CSS 层叠、皮肤修复与 UI 原语地基

| 编号 | 覆盖缺陷 | 目标文件 | 具体架构改造 |
| :--- | :--- | :--- | :--- |
| W1-1 | L1 布局/间距/宽度/分隔线/7 级 z-index Token + `--elevation-*` 接通 `--shadow-size` | `packages/ui/src/theme/tokens.css` | 新增全部 `--inkade-*` L1 令牌与统一 `--z-*`（补 `--z-rail`/`--z-float-bar`/`--z-graph-legend`）；将 `--elevation-control/card/raised/overlay` 与 `--inkade-shadow-strength: var(--shadow-size, 1)` 联动，使 `xp`/`windows-98`/`rig` 在浅/暗色均自动归零投影 |
| W1-2 | 皮肤与 Control UI 样式桥接修复（含 P2 皮肤预览锁、滚动渐隐覆盖、`xp`/`98` `color-scheme`、Embed 密度选择器） | `packages/ui/src/control-ui/{control-ui,control-ui-clipper}.css`、`packages/ui/src/vendor/skins/{xp,windows-98}/theme.css`、`apps/web/src/index.css` | 移除 `control-ui.css:258` 对所有皮肤 `--scroll-fade-size: 1rem` 的强覆写，改为 `:root` 默认 `1rem`（Clipper 同补）；`[data-skin-menu-open="true"]` 恢复 `--padding-x: 0.75rem` 并删死变量 `--cui-control-border-width` 及重复 `[data-slot="item"]` 块；`xp`/`windows-98` 加 `color-scheme: light`；`index.css` 补 `html[data-embed="true"][data-density="compact"]`；移除 `control-ui.css` 与 `control-ui-clipper.css` 中重复的 `--z-*`（统一归 `tokens.css`） |
| W1-3 | `prose.css` 未分层 `70ch` 覆写与视口 `-3.5rem` 裁切 | `packages/ui/src/theme/prose.css` | 整文件包裹进 `@layer components { ... }` 使 Tailwind `max-w-*` 生效；`.inkade-prose-host` 开启 `container-type: inline-size` 并将 `@media (min-width: 768px)` 的 `-3.5rem` gutter 切换为 `@container (min-width: 44rem)`，彻底杜绝窄分屏裁切 `EditorDragHandle` |
| W1-4 | `SegmentedControl` 单轨 `pressed`+`aria-pressed` + 7 处 `data-checked` 迁移 | `packages/ui/src/primitives/segmented-control.tsx` + 7 个调用文件 | 新增 `pressed?: boolean` 同时输出 `data-pressed` & `aria-pressed`；轨道+项统一 `sm=28px` / `default=32px` / `lg=36px`；迁移全仓 `data-checked` 至 `pressed` 并移除选择器中的 `data-checked` |
| W1-5 | 控件同高、DOM 漏传清理、焦点环与 24px 命中区、死 prop 清理 | `packages/ui/src/control-ui/adapters/{inkade-input,inkade-select,inkade-textarea,inkade-scroll-area,inkade-popover,inkade-dialog,inkade-drawer,inkade-menu,inkade-tooltip}.tsx`、`packages/ui/src/primitives/{scrub-input,resize-handle,tag-pill}.tsx`、`packages/ui/src/composites/{InlineCallout,TagChipsInput}.tsx` | `Input xs=24px / lg=36px`、`Select lg=36px`、`Textarea` 对齐 `Input`；解构 `opticalFadeTone` / `matchTriggerWidth` 并删除零调用死 prop；补齐 `ScrubInput` / `InlineCallout` / `ResizeHandle` `focus-visible` 环与 `InlineCallout`/`TagChipsInput`/`TagPill` `min-size >= 24px` 命中区 |

### Wave 2：全局壳层断点、Sidebar、MasterListPane、RightRail、WidthScope 与 Daily/DocumentDetail（清零全部 6 个 P0）

| 编号 | 覆盖缺陷 | 目标文件 | 具体架构改造 |
| :--- | :--- | :--- | :--- |
| W2-1 | **P0-2** `768–799px` 双顶栏 + **P1-3** 1440px 守卫绕过 & 分屏错位 & Studio Daily 三层顶栏 + 移动端底栏安全垫统一 | `packages/ui/src/lib/breakpoints.ts`、`apps/web/src/components/{TopHeaderBar,shell/WorkspaceLayout}.tsx`、`apps/web/src/features/shell/WorkspaceSplitPane.tsx`、`apps/web/src/features/docs/DocumentDetailView.tsx` | 统一 `md = 768`；派生 `canRenderDesktopRightRail` + `<1440px` Split/RightRail 互斥切换；主/副分栏顶栏对齐（消除 45px T 形断口）；Studio 预览内嵌 Daily 时禁用重复 header；移动端 `paneManaged` 与普通页面统一基于 `--inkade-mobile-nav-h` 计算安全垫；修/清 `TopHeaderBar.tsx:113` 失效滚动渐隐 |
| W2-2 | **P0-1** `WidthScope` 宽度解耦 + 假选项清零 + **P1-11** `ViewDisplayPopover` `65ch→72ch` 静默改写 & 重复视图切换器 + P2 `footerActions px-0` | `apps/web/src/features/shell/{geometry.ts(新),ViewDisplayPopover.tsx}`、`apps/web/src/features/{threads/ThreadsView,library/DocumentListView,tasks/TasksView,tasks/TasksHeaderBar,tasks/useTasksWorkspace,daily/DailyHeaderBar,daily/DailyOutlineView,daily/DailyFocusTasksList}.tsx`、`apps/web/src/pages/TrashPage.tsx` | 全站接入 `WidthScope` 与 `ViewDisplayWidthControl`；`ThreadsView` 拆掉外层 `max-w-[1280px]`；`Library list/board/table` 与 `Tasks board/agenda` 隐藏 `画布宽度` 假选项；`Tasks` / `Threads` 去除与顶栏重复的弹层内视图切换器并删除死参数 `isWideMode`；`ViewDisplayPopover` 支持完整 4 档 `readerMeasure`（`65ch/72ch/88ch/full`）且为 `footerActions` 补 `px-2`；`TrashPage` 接入标准 `ViewHeaderBar` |
| W2-3 | **P0-5** `MasterListPane` 槽位化 + 统一圆角卡片（无分组 `border-b`）+ `ConflictRadarBanner` 边距 + 三端移动端 swap 统一 + P2 `LibraryListMode` 悬停栏移入 meta 尾 | `apps/web/src/features/shell/MasterListPane.tsx`、`apps/web/src/features/threads/{ThreadsView,ConflictRadarBanner}.tsx`、`apps/web/src/features/inbox/{InboxQueuePane,InboxView,InboxDocumentDetail}.tsx`、`apps/web/src/features/library/{DocumentListView,LibraryListMode}.tsx` | `MasterListPane` 接管 `header`(40px)/`secondaryFilters`/`banners`(10px 留白) 外框与分隔线；导出 `MasterListGroupHeader`（无浮空 `border-b`）与 `MasterListBody`；三端统一圆角卡片与移动 swap 模型；`Threads` 列表接入 `@tanstack/react-virtual` 虚拟化与几何对齐；`LibraryListMode` 悬浮操作移至 meta 行尾不再遮标题；`MasterListRow` 去除消费端同权重背景覆写 |
| W2-4 | **P1-4** `WorkspaceSidebar` & `SettingsLayout` 左右对称 + `SidebarHoverPeek` 对齐 + **P1-4** `RightRailManager` + `RailHeader` 四模式统一（补 Ask 头部）+ **P1-7** Inspector 减负 | `apps/web/src/components/{WorkspaceSidebar,workspace-sidebar/SidebarWorkspaceMenu,workspace-sidebar/SidebarNavLink,workspace-sidebar/SidebarTagTree,shell/RightRailManager,shell/RailHeader(新),ask/AskInkadePanel}.tsx`、`apps/web/src/features/shell/SpaceTreeView.tsx`、`apps/web/src/features/daily/DailyFocusRail.tsx`、`apps/web/src/features/docs/{DocumentInspectorPanel,InspectorShellHeader,InspectorPropertiesTab}.tsx`、`apps/web/src/pages/settings/SettingsLayout.tsx` | 彻底消除 `pl-2.5 pr-3.5`，左栏统一对称 `px-2.5`、单步树缩进 `12px` 与单一左基线；`SidebarHoverPeek` 对齐真实侧栏宽与顶底边距；抽 `RailHeader` 统一 4 模式顶栏（补 Ask 顶栏与关闭钮）与 `ScrollArea p-3.5`；Inspector 消除三重嵌套内距并统一属性标签列宽 `w-24` |
| W2-5 | **P0-3** 排版弹层重锚（脱离 `top-14`）+ **P0-4** Daily 删 `1160px` 接 4 档 `readerMeasure` + **P1-7** `DocumentDetailView` 单层版心与 Sepia 延续 + P2 `OutlineTickScrubber` 删无效 sticky | `apps/web/src/features/docs/{DocumentHeaderBar,DocumentDetailView}.tsx`、`apps/web/src/features/daily/{DailyOutlineView,DailyFocusTasksList,DailyHeaderBar,useDailyPreferencesAndUi}.tsx`、`packages/editor/src/core/TypographyPopover.tsx`、`packages/editor/src/outline/OutlineTickScrubber.tsx` | `DocumentHeaderBar` 排版开关改由锚定 `Popover` 承载（零硬编码 `top-14`，自动贴合触发器并防顶栏/断网横幅重叠）；`DailyOutlineView` 彻底删 `focusRailOpen ? 1160px : 820px` 并接入 4 档 `readerMeasure` + 统一 3 条提示带与 `DailyHeaderBar` 28px 控件同高；`DocumentDetailView` 合并双层版心（Hero 分割线与正文齐平、状态栏共用 `lg:px-8` 与 Sepia 背景）；`OutlineTickScrubber` 移除无效 `sticky top-24` |

### Wave 3：多视图细节、编辑器浮层、Settings/Agent/骨架屏与 Clipper 全面收口

| 编号 | 覆盖缺陷 | 目标文件 | 具体架构改造 |
| :--- | :--- | :--- | :--- |
| W3-1 | **P0-6** `TaskItemCard` 批量选择被裁与移动零入口 + **P1-2** `FloatingBulkActionBar` 遮末行 + **P1-6** `BoardLane` 统一双看板 + `LibraryPowerTable` 全宽与 `scrollMargin` + Tasks 移动 KPI 重复 & Agenda 高度对齐 | `packages/ui/src/composites/BoardLane.tsx(新)`、`packages/ui/src/composites/index.ts`、`packages/ui/src/index.ts`、`apps/web/src/features/tasks/{TaskItemCard,TasksBoardView,TasksVirtualList,TasksView,TasksHeaderBar,TasksAgendaView}.tsx`、`apps/web/src/features/library/{LibraryBoardMode,LibraryGridMode,LibraryPowerTable,DocumentListView}.tsx` | `TaskItemCard` 批量勾选改入卡片内联左侧槽（不靠负外边距 `-left-6`，桌面与移动端均完整可达）；为包含 `FloatingBulkActionBar` 的虚拟列表与网格统一加底部安全垫（`pb-20`）；抽零业务 `BoardLane` 收口 `LibraryBoardMode` & `TasksBoardView` 12 项分裂；`LibraryPowerTable` 放开全宽流式、加粘性表头与 `scrollMargin`；清理 Tasks 移动端重复 KPI tab；对齐 Agenda 左侧 rail 与日历高度及移动端顺序 |
| W3-2 | **P1-8** `AgentComposerPanel` `h-[34px]` 溢出 + 11 处硬编码 hex 清零 + `AutonomyDial` `@container` + `ApprovalCard`/`AgentLedgerRow` 稳定几何 + **P1-9** `GraphPage` 浮卡压图例 | `apps/web/src/features/agents/**`、`apps/web/src/pages/GraphPage.tsx` | `AgentComposerPanel` 改 `min-h-[34px] py-1` 弹性换行不溢出；11 处硬编码 hex 全迁语义 token（`--ade-*` / `*-text`）；`AutonomyDial` 改 `@container` 响应窄右轨；`ApprovalCard` 保持决策前后高度稳定；`AgentLedgerRow` 统一单圆角体系；`GraphPage` 图例升至 `z-[var(--z-graph-legend)]` 且窄视口浮卡底部抽屉化不压图例 |
| W3-3 | **P1-10** i18n 修复 + **P1-14** `Settings` 4 套卡片归一 & `SecuritySettings` 纳入体系 & `AppearanceSettings` 同步分层标注 + `reader.fontSize` 入口 + P2 `CommandPalette` 删条件双线 & `resetAllPreferences` 清理 & 3 弹窗补 `DialogDescription` & `PublicSitePage` 顶栏偏移 token 化 | `apps/web/src/components/{SavedViewCreateDialog,command-palette/CommandPalette}.tsx`、`apps/web/src/features/tasks/{TaskDetailDrawer,TaskSchedulePopover}.tsx`、`apps/web/src/pages/settings/{AppearanceSettings,SecuritySettings,*}.tsx`、`apps/web/src/features/shell/preferences-store.ts`、`apps/web/src/pages/PublicSitePage.tsx`、`packages/i18n/src/locales/{zh-CN,en-US}.ts` | `SavedViewCreateDialog` `aria-label` 本地化且窄屏改单列；`TaskDetailDrawer` / `TaskSchedulePopover` 改用明确 `tasks.priorityShortNone` 词条替代 `.slice(0,1)`；`CommandPalette.tsx:492` 删筛选条重复 `border-t`；Settings 全套件统一用 `SettingsGroup`/`SettingRow`（含 `SecuritySettings`）并统一单值选择器宽度 `w-52` 与弹窗/全页起点；`AppearanceSettings` 补 `reader.fontSize` 入口与「本设备外观 vs 跨设备同步」分组说明；清理零调用 `resetAllPreferences` 陷阱；补齐缺失 `DialogDescription`；`PublicSitePage` 改用 `--inkade-header-h` |
| W3-4 | **P1-15** `EditorPopoverSurface` 收口 12 处浮层 + 格式工具栏 sticky 无 CLS + `ImageNodeView` `max-w-full` + 阅读选中条上下翻转 + 代码块家族收敛 + `ArticleEditor` 删唯一 `74ch` | `packages/ui/src/composites/EditorPopoverSurface.tsx(新)`、`packages/editor/src/{article,outline,core,reader}/**` | 12 处浮层全迁 `EditorPopoverSurface`；格式工具栏改为固定占位/sticky 消除 ~44px CLS；`ImageNodeView` `max-w-full` 避免左溢；`ReaderSelectionBar` 靠近顶边时自动向下翻转；代码块家族收敛为同一头栏/圆角/内边距契约；删除 `74ch`/`76ch`/`780px` 散落版心 |
| W3-5 | **P1-13** 全站 5 处高 CLS 骨架屏同源对齐 + **P1-15** Clipper `@source` 同步、Popup sticky 头与空态高度、SidePanel `100dvh` 与浮层语义色 | `apps/web/src/features/shell/ViewSkeletons.tsx`、`apps/web/src/features/{inbox/InboxQueuePane,threads/ThreadsView,library/DocumentListView}.tsx`、`apps/web/src/pages/settings/SettingsSkeletons.tsx`、`apps/clipper/src/**` | `ViewSkeletons` DocumentDetail 骨架改接 `resolveReaderMeasureClass` 消除 +392px CLS；`Library` 看板加载期渲染泳道骨架；`Inbox`/`Threads` 骨架改用圆角卡片同源结构；`SettingsSkeletons` 使用 `--radius-panel` 避免 10 皮肤闪变；Clipper 同步 `styles.css` `@source` 与 `build.ts`、Popup 顶栏 sticky & 去死白 `min-height`、SidePanel 改 `h-dvh`、浮层接入 semantic vars |

### Wave 4：结构性防回归门禁（先证红、再锁绿）与文档对齐

| 编号 | 目标文件 | 具体落地内容 |
| :--- | :--- | :--- |
| W4-1 | `scripts/check-css-tokens.ts`、`apps/clipper/scripts/verify-bundles.ts` | 新增 L1 `--inkade-*` 令牌完备性检查、禁止 `packages/ui/src/vendor/skins/**` 声明 `--inkade-*`、验证 Clipper `styles.css ≤ 480KB` |
| W4-2 | `scripts/eslint-plugin-inkade-architecture.mjs`、`eslint.config.mjs` | 新增 `inkade-arch/no-canvas-width-on-split` 与 `inkade-arch/no-segmented-data-checked`，错误信息直接指名替代 API（`WidthScope` / `pressed`）；用真实历史错例证红后再恢复全绿 |
| W4-3 | `packages/ui/src/primitives/controls-hygiene.test.ts` + 几何/偏好单测 | 新增 `SegmentedControl` `pressed` + `aria-pressed`、`ScrollArea`/`SelectPopup` 零未知 DOM prop、`WidthScope` 判别逻辑与 `focus-visible` 行为断言 |
| W4-4 | `e2e/layout-craft-gates.spec.ts`、`e2e/layout-width-persistence.spec.ts` | 新增 5 项行为几何断言：①分栏左墙贴合 `|pane.left - shell.left| ≤ 1`；②`768px`/`799px`/`1440px` 零双顶栏且 `<1440px` 分屏与右轨不共现；③`MasterListPane` 头部与卡片对齐、无浮空 `border-b`；④排版 Popover `top >= topbar.bottom`；⑤宽度选项真生效与假选项不可见（同步更新 `layout-width-persistence.spec.ts` 至 `/tasks` 列表态测宽度、看板态测流式） |
| W4-5 | `docs/UX-DESIGN-SYSTEM.md`、`AGENTS.md` | 修正 10 套皮肤说明、统一宽度与 `WidthScope` 规范、删除已撤销的两条过期 ESLint 规则宣称，并按 `correct` 协议在 `AGENTS.md` 维护“规则 ↔ 强制手段”对照表 |

---

## 四、终验标准（每一波独立过门禁 + 终审 13 项全绿 + 真浏览器 2x 视觉 QA）

1. 每完成一波（Wave 1 / 2 / 3 / 4）立即做一次干净原子提交并跑受影响门禁（`typecheck`、`lint`、`check:css-tokens`、`check:i18n`、`bun test`、受影响 E2E）。
2. Wave 4 完成后执行全量 13 项终验门禁：`bun install --frozen-lockfile`、`check:licenses`、`check:i18n`、`check:motion`、`check:css-tokens`、`typecheck`、`lint`、`bun test`、`build`、`check-web-bundle-budget`、`@inkade/clipper` build & verify、`verify:e2e`、Playwright 全套 `test:e2e`。
3. 启动本地真实渲染服务，覆盖核心路由（`/threads`、`/inbox`、`/library` 四视图、`/tasks` 三视图、`/daily`、`/docs/:id`、`/trash`、`/graph`、`/settings`）× 代表视口（`390×844`、`768×1024`、`799×1024`、`1280×800`、`1440×900`、`1920×1080`）× 代表皮肤（`inkade` 浅/暗、`linear`、`xp`、`sketch`）进行真浏览器核查，并派发**无历史上下文的独立 `oil-frontend` 自检线程**抽检关键交互与回归风险。
