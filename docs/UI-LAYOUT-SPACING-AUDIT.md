# Inkade UI 间距、布局、画布宽度与组件一致性深度调研报告

> **文档状态**：基线调研已完成（Round 0：截图定位 + 扩散排查 + Git 演化溯源），正在通过多路并行子线程开展全仓库组件细节交叉审计与多轮核验。  
> **基线提交**：`main` @ `4ebc1af5d3bbd99f092fd25c467050f8063204e9`  
> **调研范围**：`apps/web/src/**`、`packages/ui/src/**`、`packages/editor/src/**`、`apps/clipper/src/**`、`packages/core/src/preferences.ts`、`e2e/**`

---

## 一、核心问题复盘（基线两轮实测发现）

### 1.1 问题组 A：`Threads` 列表栏间距错乱与全站间距体系漂移

#### A1. 截图实测几何证据（`/threads`，2x Retina DPR，内宽 `272 CSS px`）

- 面板边界：左边框 `x=409..410`，右 `ResizeHandle` 边框 `x=955..956`，内宽 `544 phys px = 272 CSS px`（对应 `apps/web/src/features/threads/ThreadsView.tsx:292` 的 `minWidth={272}`）。
- 顶栏高度：内高 `86 phys px + 2px border = 44 CSS px`（`h-11`）。

| 区域 | 代码实现 | 左右外边距（CSS px） | 上下几何与具体缺陷 |
| :--- | :--- | :--- | :--- |
| 搜索框（`header`） | `ThreadsView.tsx:281` `border-b border-border/50 px-2.5 py-2`，内含 `Input size="xs"` | `10px / 10px` | `Input xs` 为 `sm:h-5.5`（`22px`）+ `py-2`（`16px`）= `38px`；底部 `border-b` 贴边全宽 |
| 状态筛选（`secondaryFilters`） | `ThreadsView.tsx:295` `border-b border-border/50 px-2.5 py-1.5`，内含 `SegmentedControl size="sm"` | `10px / 10px` | `SegmentedControl sm` 为 `sm:h-6`（`24px` + 轨道 `2px`）+ `py-1.5`（`12px`）≈ `38px`；底部 `border-b` 贴边全宽 |
| 分组标题行（`Daily · 2026-12-04`） | `ThreadsView.tsx:363-366` `<div className="p-2">` 内嵌套 `mb-0.5 ... border-b border-border/50 px-2.5 py-1.5` | 底部横线 `8px / 8px`；文字与计数 `18px / 18px` | **上松下死挤**：上方 `p-2(8px) + py-1.5(6px) = 14px` CSS 留白（含字行距视觉约 `18px`）；下方 `border-b` 左右各缩 `8px` **悬空截断**；横线下方距选中卡片仅 **`2px`（`mb-0.5`）** |
| 选中会话卡片（`MasterListRow`） | `MasterListPane.tsx:125` `rounded-md px-2.5` + `ThreadsView.tsx:363` 外层 `p-2` | 卡片外沿 `8px / 8px`；内文字 `18px` | 卡片左右边缘比上方搜索/筛选控件（`10px`）多突出 `2px`，同时右侧与竖分割线之间留下 `8px` 悬空通道；同列并存 `0px / 8px / 10px / 18px` 四条水平对齐线 |
| 左侧主导航栏（同张截图左侧） | `WorkspaceSidebar.tsx:257` `py-2.5 pl-2.5 pr-3.5` | `10px / 14px` | 选中态 `Threads` 胶囊与搜索行 `+` 按钮实测右距 `28 phys px = 14 CSS px`，明显宽于左侧 `10px` |

#### A2. 全站间距与控件尺寸扩散现状

1. **Sidebar 与 Settings 导航左右不对称及内部缩进漂移**：
   - `SidebarWorkspaceMenu.tsx:98` 顶栏切换器 `h-11 px-1.5`（`6px`），`SidebarWorkspaceMenu.tsx:265` 搜索行 `pl-2.5 pr-3.5`（`10px / 14px`）；
   - `WorkspaceSidebar.tsx:257` 主体 `py-2.5 pl-2.5 pr-3.5`（`10px / 14px`），分组标题 `px-2.5`（`369, 403`），置顶链接 `px-2.5 py-1`（`382`）；
   - `SidebarNavLink.tsx:41` 主导航项 `px-2.5 py-1.5`，但 `SpaceTreeView.tsx:264` 空间树行用 `px-2 py-1`（`8px`），`SidebarTagTree.tsx:104, 128` 标题 `px-2.5` 而行项 `px-2 py-1`；
   - `WorkspaceSidebar.tsx:470` 底部状态栏被 `a2ca806` 改成了 `pl-2.5 pr-3`（`10px / 12px`），造成左栏从上到下出现 `6px / 8px / 10px / 12px / 14px` 五种右边距；
   - `SettingsLayout.tsx:177, 225, 291, 399, 426, 433` 同样存在顶部 `p-3`（`12px`）、导航 `py-2 pl-2.5 pr-3.5`（`10px / 14px`）、底部 `px-4 py-3`（`16px`）、内容顶栏 `pl-6 pr-3`（`24px / 12px`），以及两处内容容器分别写 `py-5 pb-10` 与 `py-6 md:pt-8 md:pb-8`。
2. **`MasterListPane` 三大消费端（Inbox / Library / Threads）槽位不统一**：
   - `MasterListPane.tsx:73-84` 仅封装宽度持久化与 `ResizeHandle`，对 `header` / `secondaryFilters` / `banners` / `children` / `footer` 零间距和边框约束；
   - `DocumentListView.tsx:683` 的 `header` 为固定 `h-10 px-2.5`（`40px`），而 `InboxQueuePane.tsx:185` 与 `ThreadsView.tsx:281` 用 `px-2.5 py-2` 包裹 `Input size="xs"`（`38px`）；
   - 行密度与空态/骨架不一致：`InboxQueuePane` 骨架屏仍为全铺 `divide-y` + `px-3.5 py-2.5`，行用 `py-2.5`；`LibraryListMode.tsx:112, 151` 外层 `p-2 pb-6 md:pb-2`，行用 `py-1.5 | py-2.5`；`ThreadsView.tsx:363` 外层 `p-2` 内部混装全铺 `border-b` 分组头 + `mb-0.5` + `py-2`。
3. **页面容器、右轨、栏高与微件高度不统一**：
   - 顶栏与栏高：`TopHeaderBar.tsx:179` / `SidebarWorkspaceMenu.tsx:98` / `RightRailManager.tsx:140` 用 `h-11`（`44px`），`ViewHeaderBar.tsx:74` / `DocumentHeaderBar.tsx:269` / `DocumentListView.tsx:683` 用 `h-10`（`40px`），`ThreadsView` / `InboxQueuePane` 搜索头为 `38px`；
   - 控件高度：`inkade-input.tsx:24` `xs` 为 `sm:h-5.5`（`22px`），`segmented-control.tsx:16` `sm` 为 `sm:h-6`（`24px`）；
   - 页面内容边距：`DailyOutlineView.tsx:106` & `TasksView.tsx:203` 用 `px-4 pt-3 lg:px-6`，`TrashPage.tsx:140` 用 `px-4 py-3.5 lg:px-6`，`ThreadsView.tsx:434` 详情用 `p-4 lg:p-6`，`InboxDocumentDetail.tsx:228, 460` & `DocumentDetailView.tsx:351` 用 `px-4 lg:px-8`，`AskPage.tsx:10` / `ConnectAiPage.tsx:75` 用 `px-4 sm:px-6 lg:px-8`；右轨 `RightRailManager.tsx:154` 用 `p-2.5`，而 `DocumentInspectorPanel.tsx:104` 用 `p-3.5`；
   - 分隔线透明度混用 `border-border/40`、`/50`、`/60`、`/70` 及无透明 `border-border`。
4. **Token 体系缺布局间距层 + `ScrollArea` 补丁孤岛**：
   - `packages/ui/src/theme/tokens.css`（`L6-L115`）定义了色值、圆角、阴影与动效，但**没有任何布局间距 / 栏内边距 / 栏头高度 token**；
   - `@ctrl-ui/react` 10 套皮肤各自重定义 `--padding-x` / `--padding-y`（`xp`/`windows-98`: `0.625rem / 0.375rem`；`modern-apple`/`linear`: `0.75rem / 0.375rem`；`sketch`/`cuicui`: `1rem / 0.625rem`；`rig`: `1.125rem / 0.6875rem`；`control-ui.css:271, 285` 本身就有 `0.375rem` 和 `0.25rem` 两套值）；
   - `e7c5b20` 仅为 `DocumentDetailView.tsx:349` 补充了 `contentClassName="w-full min-w-0 max-w-full"`，其余近 20 处 `<ScrollArea>` 未统一处理（`AskResultsPane.tsx:64` 直接在 `<ScrollArea>` 上写 `pr-1`）。

---

### 1.2 问题组 B：「画布宽度 / 版心宽度 / 显示弹层」作用域错位与假选项

#### B1. 截图实测问题（`/threads` 侧栏收起 + `画布宽度：居中`）

- `ThreadsView.tsx:257-260` 将 `canvasWidth === "centered" && "mx-auto max-w-[1280px]"` 套在了包含 `<MasterListPane>` 与右侧详情区的整块容器 `threads-body-container` 上。
- 在视口主区宽度大于 `1280px` 时：
  1. 本应贴死左墙的 `<MasterListPane>` 被整体推离左边界，左侧凭空出现整条竖向空白死区（截图红框处），右侧同样留空；
  2. `<MasterListPane>` 无 `border-l`，搜索与筛选栏的两根 `border-b` 横线在左侧半空齐刷刷截断，与上方全宽贴边的 `TopHeaderBar` 强烈割裂；
  3. 右侧详情内容在 `ThreadsView.tsx:434` 本就写死了 `mx-auto max-w-[72ch]`，切“居中”对正文排版毫无增益。

#### B2. 全站宽度 / 版心 / 显示弹层扩散问题矩阵

| 视图 / 模块 | 展示的控制项 | 实际作用节点 | 缺陷表现 |
| :--- | :--- | :--- | :--- |
| `Threads`（状态分栏） | `ViewDisplayPopover`: 视图模式 + 画布宽度 | `ThreadsView.tsx:259` `mx-auto max-w-[1280px]` | 把无左边框的 `MasterListPane` 扯离左墙；弹层内“视图模式”与顶栏平铺分段控件重复 |
| `Threads`（冲突雷达） | 同上 | `ThreadsView.tsx:250` `mx-auto max-w-[960px]` | 同页两种模式两套宽度上限（`1280px` vs `960px`），`ViewHeaderBar` 全宽不对齐 |
| `Library`（`list` 模式） | `ViewDisplayPopover`: 画布宽度（可点击） | `DocumentListView.tsx:628-789` 未消费 `canvasWidth` | **假选项**：可点击并写入偏好，但页面完全无变化 |
| `Library`（`grid/table/board`） | 同上 | `DocumentListView.tsx:536, 572` `mx-auto max-w-[960px]` + `LibraryGridMode.tsx:64` | 二级筛选条（`L442`）全宽贴边、正文缩成 `960px`；看板在宽屏被迫出横向滚动条 |
| `Inbox`（收件箱分栏） | 无此开关 | `InboxView.tsx:102` 永远全宽 | 与 `Threads`、`Library(list)` 同为 `MasterListPane` 分栏，行为却各异 |
| `Tasks`（列表/看板/日程） | `ViewDisplayPopover`: 视图模式 + 画布宽度 | `TasksView.tsx:204` `mx-auto max-w-[960px]` | 全局共享偏好导致在 Threads 选“居中”会连带压扁 Tasks 4 列看板与 FullCalendar 周历；弹层内“视图模式”与 `TasksHeaderBar.tsx:128-156` 重复 |
| `Daily`（大纲/看板/待办） | `kanban`: 画布宽度；大纲/待办: 版心宽度（标准/宽栏/全宽） | `DailyOutlineView.tsx:107-113`、`DailyFocusTasksList.tsx:74` | 1）`DailyFocusRail` 已外移至 `WorkspaceLayout.tsx:325` `RightRailManager`，但 `focusRailOpen ? max-w-[1160px] : max-w-[820px]` 仍保留，打开右轨后主区变窄而大纲反而突跳变宽；2）`72ch`（标准）与 `88ch`（宽栏）在 Daily 中完全无差别 |
| `Trash`（回收站） | 无开关 | `TrashPage.tsx:141` `mx-auto max-w-[960px]` | 无入口却被动受全局 `workspaceCanvasWidth` 控制，顶栏全宽、列表居窄 |
| `DocumentDetail`（分屏） | `TypographyPopover`（4 档 `65ch/72ch/88ch/full`） | `DocumentDetailView.tsx:342` `isSplitOpen ? "max-w-4xl"` | 开启分屏后强行覆盖所有版心选项；且与 `ViewDisplayPopover`（3 档）及 `AppearanceSettings`（`全宽铺满/居中宽栏` + `data-checked` vs `data-pressed`）文案与档位分裂 |
| `ViewDisplayPopover` 底部按钮 | `footerActions` | `ViewDisplayPopover.tsx:269` `px-0` | 按钮水平内边距为 `0`，hover 背景直接紧贴图标与文字 |

---

### 1.3 历史演化溯源与深层根因

#### Git 关键节点时间线

1. **`9c5ded2`（V8.2 基线）**：`ThreadsView` 原本是自洽的全铺贴边列表（无外层 `p-2`，分组头 `px-3 py-1.5 border-b` 贯通左右，列表行 `px-3 py-2 border-b`）；`InboxQueuePane` 也为全铺无 `p-2`。
2. **`a2ca806` / `66cb1c3`（V8 Phase B & QA）**：将 `DailyFocusRail` 迁出到外部右轨，但未清理 `DailyOutlineView` 的 `focusRailOpen ? 1160px : 820px`；Sidebar 仅将底栏改成 `pl-2.5 pr-3`，遗留主体和搜索栏的 `pl-2.5 pr-3.5`。
3. **`7044695`（Phase 4 溶解 `@inkade/views`）**：引入 `MasterListPane` 与圆角卡片式 `MasterListRow`，将 `ThreadsView` 与 `InboxQueuePane` 列表套入 `<div className="p-2">`，但 `ThreadsView` 保留了旧全铺分组头 `border-b` 并加了 `mb-0.5` / `mb-1.5`，同时保留了外层 `threads-body-container` 的 `mx-auto max-w-[1280px]`。
4. **`e7c5b20` / `7efdcfa` / `6822b4f` / `a2f820e` / `dce9d79`（Control UI 替换与点状救火）**：先后修了双边框、`CommandPalette` 断线、`SettingRow` 对齐、Daily 空容器幽灵间距；`dce9d79` 号称统一 Inbox/Threads `MasterListPane`，却只改了顶部两个筛选槽位（`px-2.5`），完全未触碰下方 `p-2` 与分组头。
5. **`85f3e67` + `4ebc1af`（Structural Zeroing + 26 冲突大合入）**：两条长分支合入后完整保留上述间距与宽度遗留。

#### 四大根因

1. **设计系统缺少“布局间距 & 页面宽度”Token 契约**（有颜色/圆角/阴影/动效 token，独缺空间与宽度基线）。
2. **壳组件抽象只包结构不包几何规范**（`MasterListPane`、`WorkspaceLayout`、`ViewDisplayPopover` 允许消费端各自硬编码边距、栏高与宽度作用域）。
3. **跨代架构迁移只换壳不重验遗留前提**（无左边框 `MasterListPane` 配 `mx-auto max-w-[1280px]`、外置右轨配 `focusRailOpen ? 1160px : 820px`、悬浮滚动条配 `pr-3.5`）。
4. **E2E 质量门禁存在几何间距与作用域盲区**（`e2e/layout-craft-gates.spec.ts:675-679` 只断言 `leftGap >= 6 && |leftGap - rightGap| <= 3`；`e2e/layout-width-persistence.spec.ts:118` 只断言 `/tasks` 变窄超过 `100px`，从不校验分栏左边缘贴合、跨带对齐、分隔线贯通、选项是否真生效）。

---

## 二、多路子线程全量交叉调研计划（PI DeepSeek V4.1 Flash Route）

### Round 1：10 路全覆盖深度扫描（只读并行）

所有子线程统一使用 `provider: pi`、`model: magpie/auto/deepseek-v4.1-flash`、`reasoningLevel: high`，只读分析源码并输出带 `file:line` 证据、严重度（`P0/P1/P2`）和收敛建议的结构化清单：

| 线程 | 分片主题 | 核心覆盖范围 | 线程 ID | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| T1 | Design Tokens、Control UI CSS 与 10 套皮肤几何审计 | `packages/ui/src/theme/**`、`control-ui/**`、`vendor/skins/**`、`apps/web/src/index.css` | `@thread:thr_xd8cxj37qn` | done |
| T2 | UI Primitives、Adapters 与 Composites 几何/契约审计 | `packages/ui/src/{control-ui/adapters,primitives,composites}/**` | `@thread:thr_h5wbkxr463` | done |
| T3 | 全局壳层、Sidebar、TopHeaderBar、TabStrip、RightRail 与 SplitPane | `apps/web/src/components/{AppShell,TopHeaderBar,WorkspaceSidebar,WorkspaceTabStrip,shell,top-header,workspace-sidebar}/**`、`features/shell/{SpaceTreeView,ViewHeaderBar,WorkspaceSplitPane}.tsx` | `@thread:thr_m34e38pjwd` | done |
| T4 | `MasterListPane` 三端横向交叉对比（Inbox × Library List × Threads） | `features/shell/MasterListPane.tsx`、`features/inbox/**`、`features/threads/**`、`features/library/{DocumentListView,LibraryListMode,LibrarySharedControls}.tsx` | `@thread:thr_s5egik9seu` | done |
| T5 | Library 多视图、Tasks 多视图与 Trash 布局/控件审计 | `features/library/{LibraryGridMode,LibraryBoardMode,LibraryPowerTable,table/**}`、`features/tasks/**`、`pages/TrashPage.tsx` | `@thread:thr_pki4kzi2pm` | done |
| T6 | Daily、DocumentDetail、Inspector 与 Typography 审计 | `features/daily/**`、`features/docs/**`、`packages/editor/src/core/TypographyPopover.tsx` | `@thread:thr_tmdndmsccq` | done |
| T7 | Editor & Reader 工具栏、浮层菜单、NodeViews 与 Diff 视觉一致性 | `packages/editor/src/{article,outline,core,reader}/**` | `@thread:thr_h7jmzweswz` | done |
| T8 | Settings 套件、全局 Dialog/Drawer/CommandPalette 与独立页面 | `pages/settings/**`、`components/{SettingsModal,GlobalCommandPalette,command-palette,QuickCapture*,Create*,SavedView*,DigitalGarden*,GlobalShortcuts*,AuthGate,Onboarding*,ask}/**`、`pages/{Ask,Graph,ConnectAi,ClipperPair,QuickCapture,PublicShare,PublicSite}Page.tsx` | `@thread:thr_m82fi9nphu` | done |
| T9 | Agent 控件、骨架屏（CLS）与 Clipper 扩展 UI 一致性 | `features/agents/**`、`features/shell/{DispatchAdeDialog,PromoteNodeDialog,SpaceSchemaEditor,ViewSkeletons}.tsx`、`apps/clipper/src/{ui,content}/**` | `@thread:thr_mjwtady8j2` | done |
| T10 | 全局偏好契约、选项有效性矩阵与 E2E/静态门禁盲区审计 | `ViewDisplayPopover.tsx`、`preferences-store.ts`、`packages/core/src/preferences.ts`、`e2e/**`、`scripts/check-css-tokens.ts`、`docs/UX-DESIGN-SYSTEM.md` | `@thread:thr_udxkkuyzt2` | done |

### Round 2：5 路交叉核验与对抗仲裁（只读并行，PI DeepSeek V4.1 Flash）

针对 Round 1 十份报告之间暴露的**跨线程矛盾、未验证的编译后 CSS 层叠假设、高危 P0 真实性及修复方案副作用**，派发第二轮 5 路独立复核线程：

| 线程 | 核验主题 | 核心仲裁 / 复核目标 | 线程 ID | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| V1 | CSS 层叠、10 皮肤与 Token 冲突仲裁 | 复核 `T1-01` 皮肤预览锁跳变、`html[data-density]` 有无写入者（T1 vs T10 冲突）、`--radius-panel` 在 10 皮肤表现、Tailwind `h-*` vs CU `block-size` 胜负、`prose.css:2` 未分层覆盖 | `@thread:thr_h6egbf4y8y` | done |
| V2 | 壳层断点、RightRail、SplitPane 与 MasterListPane 仲裁 | 复核 `768–799px` 双顶栏（T3 P0-1）、`MasterListPane` 是否应加 `border-l`（T4 vs `6822b4f` 双边框冲突）、`DailyOutlineView` `focusRailOpen` 正确宽度规则（T6 vs Round 0 冲突）、排版面板 `top-14` 压顶栏（T6 P0-1）、`1440px` 守卫单向失效、Studio 三层顶栏、`OutlineTickScrubber` sticky 失效 | `@thread:thr_6p88pk28bw` | done |
| V3 | 表格/看板/虚拟列表/浮层裁切与溢出 P0/P1 复核 | 逐条核实 `LibraryPowerTable` 1426px 滚底/无 sticky、`TaskItemCard` `-left-6` 裁切、`FloatingBulkActionBar` 压末行、`DigitalGardenDialog` 768px 裁切、`GraphPage` 浮卡遮图例、`AgentComposerPanel` `h-[34px]` 裁切、`ImageNodeView` 工具栏左溢、`LibraryListMode` 悬停栏压标题、`CommandPalette` 2px 双线、`SavedViewCreateDialog` 硬编码英文 aria-label | `@thread:thr_a5c45695ri` | done |
| V4 | 偏好契约、假选项、控件属性与 E2E 兼容性核验 | 核实 6 项外观偏好不同步服务端（T10 P1-1）、`resetAllPreferences` 回滚陷阱、`ViewDisplayPopover` 静默把 `65ch` 改 `72ch`、`SegmentedControl` 30 处 `data-checked`/`data-pressed`/a11y 现状、`inkade-scroll-area` `opticalFadeTone` DOM 泄漏与 adapter 丢弃 props、现有 E2E 改造影响面 | `@thread:thr_4c3sknyby2` | done |
| V5 | 全局调优架构与分波落地蓝图校验 | 对照 `AGENTS.md` 包依赖方向、`UX-DESIGN-SYSTEM.md`、`check-css-tokens.ts`、`eslint-plugin-inkade-architecture.mjs` 和 Clipper 体积约束，设计并校验分波（Wave 1–4）零回归架构收敛方案与自动化门禁清单 | `@thread:thr_gfqtascuxc` | done |

---

## 三、Round 1 交叉调研发现汇总（T1–T10 全量去重版）

> 以下为第一轮 10 路 PI DeepSeek V4.1 Flash 子线程的静态源码与构建产物扫描结果汇总（按严重度与系统域归类，跨线程冲突项已标记 `[待 Round 2 仲裁]`）。

### 3.1 高危 / 阻断级问题汇总（P0 候选，共 9 项）

| 编号 | 来源 | 位置 | 问题摘要 |
| :--- | :--- | :--- | :--- |
| R1-P0-1 | T1 | `packages/ui/src/control-ui/control-ui.css:262-276, 279-296` | **皮肤预览“防跳变锁”反向制造跳变** `[待 V1 实证]`：`[data-skin-menu-open="true"]` 与 `ui-skin-select-popup` 写死 `--padding-x:0.5rem; --text-body:0.8125rem`，而 `[data-skin="inkade"]` 未定义这两项并继承 CU 默认 `1rem / 0.875rem`，打开皮肤下拉瞬间按钮内边距减半（16→8px）、字号缩小（14→13px）。 |
| R1-P0-2 | T3 | `WorkspaceLayout.tsx:81` + `TopHeaderBar.tsx:179,241,258,360` + `breakpoints.ts:5` | **`768–799px`（iPad 竖屏）双标题栏 + 空白顶栏** `[待 V2 复核]`：`WorkspaceLayout` 用 `INKADE_MEDIA_QUERIES.md`(800px) 控制 embedded/inline，而 `TopHeaderBar` 用 Tailwind `md:`(768px)，导致 768–799px 间顶栏面包屑与切换器同时消失、只剩空条与孤立分隔线，下方再叠 `h-10` inline 头共 84px。 |
| R1-P0-3 | T4 / T10 / 基线 | `ThreadsView.tsx:256-262`、`DocumentListView.tsx:169,628`、`MasterListPane.tsx:58-69` | **画布宽度作用域破坏分栏 + Library `list` 假选项**：`ThreadsView` 把 `mx-auto max-w-[1280px]` 套在含无左边框 `MasterListPane` 的整行上致左栏漂离左墙；`DocumentListView` 在默认 `list` 视图暴露可点击的 `画布宽度` 却零消费，同时全局联动压扁 Tasks 看板/日程与 Trash。 |
| R1-P0-4 | T4 | `ThreadsView.tsx:264-277` + `ConflictRadarBanner.tsx:124-128` | **Threads `banners` 槽裸传圆角卡片贴死面板墙**：有冲突时自带 `rounded-lg border` 的 `ConflictRadarBanner` 零外边距直接顶死 `MasterListPane` 左右边界与 `ResizeHandle`。 |
| R1-P0-5 | T4 | `MasterListPane.tsx:58-69`、`InboxDocumentDetail.tsx:159`、`DocumentListView.tsx:748-757` | **三端移动端分栏模型三套割裂**：Inbox 用 swap+详情内嵌返回、Library 用 swap+额外 44px 返回条（第四条带）、Threads 用固定 `max-h-[55vh]` 上下堆叠且无返回条。 |
| R1-P0-6 | T5 | `LibraryPowerTable.tsx:63-70`、`inkade-table.tsx:30`、`DocumentListView.tsx:535-536` | **居中模式表格 1426px 宽被锁 960px 且无粘性表头** `[待 V3 复核]`：11 列总宽 1426px，横向滚动条位于 300 行最底部且未开 `data-sticky-header`，长列表下右侧 4 列和表头实质不可达，列宽拖拽亦几乎无效。 |
| R1-P0-7 | T6 | `DocumentHeaderBar.tsx:277` + `WorkspaceTabStrip.tsx:170` + `TopHeaderBar.tsx:179` | **文档排版弹窗硬编码 `top-14`（56px）压住顶栏** `[待 V2 复核]`：开启 TabStrip（32px）+ TopHeaderBar（44px）= 76px 时，排版面板顶边直接嵌进顶栏；断网横幅叠加上更严重，而 40px 内嵌栏下又悬空 16px。 |
| R1-P0-8 | T6 / 基线 | `DailyOutlineView.tsx:107-120`、`useDailyPreferencesAndUi.ts:26`、`DailyFocusRail.tsx:352-357` | **Daily 主列宽度因 `focusRailOpen` 遗留逻辑反常跳变 340px** `[待 V2 仲裁]`：`DailyFocusRail` 已迁至外部 `RightRailManager`，但主容器仍按 `focusRailOpen` 在 `820px` 与 `1160px` 间切换；开右轨反而变宽、右轨从 Focus 切到 Inspector 又骤缩 340px。 |
| R1-P0-9 | T8 | `GraphPage.tsx:937,973`、`DigitalGardenDialog.tsx:280` | **窄屏/矮屏信息丢失与表单裁切** `[待 V3 复核]`：Graph 页 `w-80 z-20` 节点浮卡在 ≤600px 视口完全覆盖左下角无 z-index 的图例并占满画布；`DigitalGardenDialog` 长表单缺 `overflow-y-auto`，768px 高度笔记本上中段字段被 `DialogPopup` `max-h` 裁掉无法填写。 |

### 3.2 系统性中危问题汇总（P1，按领域归类）

#### 领域 1：Design Tokens、CSS 层叠与 10 套皮肤（T1）
- **10 套皮肤几何漂移失控**（`T1-03`）：`--control-h` 26px(`xp`/`98`)→40px(`sketch`/`rig`)（1.54×）、`--padding-x` 10→18px（1.8×）、`--text-body` 12→16px（1.33×）；`inkade` 是唯一未定义 `--padding-x`/`--text-body` 靠 CU 默认兜底的皮肤。
- **两套阴影系统断连**（`T1-02`）：`tokens.css:143-155` 的 `--elevation-*` 未乘 `--shadow-size`，且 `control-ui.css:157-159` 只补了 `.dark` 分支，浅色下 `xp`/`98`/`rig` 扁平皮肤仍挂 32px 大模糊投影。
- **通用 `--scroll-fade-size:1rem` 覆盖 6 套皮肤设计**（`T1-04`，`control-ui.css:301-303`），同时 `clipper` 未定义退化为 `0px`。
- **`xp`/`windows-98` 固定浅色缺 `color-scheme: light`**（`T1-05`），在 `html.dark` 下原生滚动条/控件呈暗色。
- **`prose.css:2` 未分层 `max-width:70ch` 压死 Tailwind `max-w-*`**（`T1-06`，`InlineTrackChangesViewer.tsx:272` `max-w-[76ch]` 与 `InkadeArtifactBlock.tsx:192` `max-w-none` 实测失效）；**`prose.css:678-682` `-3.5rem` 负外边距按视口 `@media (min-width:768px)` 触发**（`T1-07` & `T7 P1-3`），窄分屏裁切 `EditorDragHandle` 且令编辑列相对阅读列左偏 56px。
- **`--z-*` 双标尺冲突**（`T1-08`，`control-ui.css:91-100` 10/20/30/70+ vs 应用层 `z-10/20/30/40`）与 **分割线 `--border` 叠透明度对比度跌至 1.03:1**（`T1-09`）。

#### 领域 2：UI Primitives、Adapters 与 Composites 契约（T2）
- **同排控件系统性高矮不齐**（`T2 P1-1`）：`inkade-button/input/select.tsx` 手写 `sm:` 压缩档（`Input xs 22px`、`Button xs 24px`、`SegmentedControl sm 26px`、`Button/Input/Select sm 28px`、`Input/Select lg 34px` vs `Button lg 36px`），而 CU 侧 `TabsList` 固定 `40px`；`control-ui.css:120-124` 已声明 `--control-h-*` 却零消费。
- **`SegmentedControl` 可访问性与状态属性双轨**（`T2 P1-2` / `T10 P2-2`）：`segmented-control.tsx:79-107` 缺 `role` 和 `aria-pressed`/`aria-selected`，消费端混用 `data-checked` 与 `data-pressed`。
- **焦点环四套并存 + 两处缺失**（`T2 P1-3`）：`scrub-input.tsx:78` `outline-none` 无替代、`InlineCallout.tsx:62` 关闭钮零 focus 样式、`resize-handle.tsx:276` 仅 1px 变色。
- **`ScrollArea` 静默漏传 `opticalFadeTone` 到 DOM**（`T2 P1-4`，`inkade-scroll-area.tsx:53,63-76`）。
- **`Textarea default` 与 `Input default` 内边距/字号不齐**（`T2 P1-5`）；**`PopoverPopup` 的 `viewportClassName` 破坏 CU 同心圆角计算**（`T2 P1-6`，18 处调用）。
- **原生图标按钮命中区低于 24px 下限**（`T2 P1-8`：`InlineCallout` 20px、`TagChipsInput` 16px、`TagPill` 18px）及 **5 个 Popup 适配器静默吞 props**（`T2 P2-1`）。

#### 领域 3：全局壳层、Sidebar、TopHeaderBar、RightRail 与 SplitPane（T3）
- **分屏左右顶部错位 45px**（`T3 P1-1`）：`WorkspaceSplitPane.tsx:217` 自带 `~45px` 工具栏，主 pane 无对应条，中线处呈 T 形断口。
- **`1440px` 分屏×右轨守卫单向生效**（`T3 P1-2`，`WorkspaceLayout.tsx:127-130`）：分屏已开时手动点右轨按钮可绕过守卫强插 336px 右轨。
- **RightRail 四模式头部/边距完全分裂，Ask 模式无头无关闭按钮**（`T3 P1-3` & `T6 P1-7`）：TOC（44px 无线 + `p-2.5` 再叠 `px-2.5`）、Inspector（44px+40px + `p-3.5`）、Focus（44px 有线 + `p-4`）、Ask（**0 头部、无关闭键** + `p-4`）。
- **`SidebarHoverPeek` 与展开态三套宽/高基准且头底各留死带**（`T2 P1-7` & `T3 P1-4`）：`w-[272px] top-12 bottom-2 left-2` vs 展开态默认 `244px`、`h-11`(44px)、`lg:p-1.5`(6px)。
- **移动端底栏高度与预留 `padding-bottom` 脱节**（`T3 P1-5`）：`MobileNavChrome` ~56px vs `paneManaged` 预留 `64+env` vs 非 `paneManaged` 预留 `pb-20`(80) / `md:pb-6`(24)。
- **Sidebar 内部六条左对齐基线与两种树缩进步长**（`T3 P1-6`：`SpaceTreeView` 14px vs `SidebarTagTree` 12px，叠加 `px-2` 与内联 `paddingLeft` 冲突）。

#### 领域 4：MasterListPane 三端、Library/Tasks 多视图与 Trash（T4 / T5）
- **`MasterListPane` 三端 11 槽位全面漂移**（`T4`）：三套宽/断点（`360 md` / `288 md` / `340 lg`）、栏高 `38 / 40 / 38↔66px`、`Threads` 零虚拟化、`LibraryListMode.tsx:290-298` 悬浮操作栏压住标题第二行 ~50px、`MasterListRow` 背景类被 4 处同权重 `cn()` 覆写、详情顶栏 `44 / 40 / 0px`。
- **双看板 13 维度 12 项分裂**（`T5`）：`LibraryBoardMode`（内缩列头线、Badge 计数、priority 无色、左 0 右 2 不对称、无快捷新增、外包圆角分组卡）vs `TasksBoardView`（通栏列头线、mono 数字、P1–P4 有色、对称 `p-2`、底部快捷新增、裸分段控件）。
- **Tasks 列表批量选择按钮被左边界裁切 8px 且移动端不可达**（`T5 P1-1`，`TaskItemCard.tsx:446` `sm:absolute sm:-left-6` 落在 `px-4 overflow-y-auto` 外）。
- **`useTasksWorkspace.ts:664` 的 `isWideMode` 是死参数**（`T5 P1-2`，`TasksHeaderBar.tsx:46` 丢弃为 `_isWideMode`）。
- **`FloatingBulkActionBar` 遮挡 Library（42px）/ Tasks（18px）末行**（`T5 P1-3`）；**Library 表格与网格虚拟化缺 `scrollMargin`**（`T5 P1-4`）。
- **Trash 双顶栏 + `text-base` 唯一大号标题**（`T5 P1-5`）；**Tasks 移动端重复渲染两套 KPI tabs 且顶栏高达 76px**（`T5 P1-6`）；**Agenda 左侧 rail（`max-h-[580px]`）与日历（`620px`）不等高且移动端被推到日历下方**（`T5 P1-7`）。

#### 领域 5：Daily、DocumentDetail、Inspector 与 Editor/Reader（T6 / T7）
- **DocumentDetail 双层版心打架 + Hero 分割线悬空宽出 100–145px**（`T6 P1-1`）；正文 `lg:px-8` 与状态栏 `lg:px-6` 错 8px 且 Sepia 底色在状态栏硬切（`T6 P1-2`）；**Studio 预览 Daily 文档叠出三层 40px 顶栏**（`T6 P1-10`）；**`OutlineTickScrubber` `sticky` 在 `absolute` 父级下恒失效**（`T6 P1-11`）。
- **Inspector 300px 窄轨三重内距每侧 34px 仅剩 204px 正文**（`T6 P1-8`）+ 属性 Tab 标签列 `w-20 / w-24 / w-28` 三条竖线（`T6 P1-9`）+ 三个右轨滚动条两制（`ScrollArea` vs 裸 `overflow-y-auto`，`T6 P1-12`）。
- **Daily 一页五套宽度（`820 / 1160 / 960 / 740 / 780`）+ 三条提示带三种卡片语汇 + `DailyHeaderBar` 24/28px 错高**（`T6 P1-3,4,5,6`）。
- **Editor/Reader 浮层与块组件大分裂**（`T7`）：格式工具栏非 sticky 且开合产生 ~44px CLS（`P1-1`）；`ImageNodeView` 300px 右锚定工具栏溢出 `42%` 窄图并被 `overflow-x-hidden` 裁掉左钮（`P1-2`）；浮层圆角三套（`--radius-popover` / `rounded-lg` / `rounded-xl`+pill，`P1-4`）、同类命令菜单三套密度（`P1-5`）、版心 6 套宽度（含全仓唯一 `ArticleEditor.tsx:684` `74ch` 与 `76ch`/`780px`，`P1-6`）、阅读选中条无翻转压首行（`P1-7`）、代码块家族 4 套几何（`P1-8`）。

#### 领域 6：Settings、全局 Dialog/Overlay、Agent、骨架屏 CLS 与 Clipper（T8 / T9）
- **Settings 卡片原语 4 套并存**（`SettingsGroup --radius-panel`、`rounded-xl`、`rounded-lg`、`Card`）+ `SecuritySettings` 整页脱离体系 + 弹窗态/全页态起点跳动 12–20px + 单值选择器 5 种宽度 + 3 个弹窗缺 `DialogDescription` + `PublicSitePage` 硬写 `top-[53px]`（`T8`）。
- **`SavedViewCreateDialog` `max-w-md` 内强制双列挤压 + `aria-label={colorName}` 疑似硬编码英文违反 i18n**（`T8 P1-3` `[待 V3 复核]`）；`CommandPalette.tsx:434/492` 疑似 `border-b` + `border-t` 叠 2px 双线（`T8 P2-7` `[待 V3 复核]`）。
- **Agent 控件家族**：`AgentComposerPanel.tsx:399` `h-[34px] overflow-hidden` + `flex-wrap` 在 <460px 容器裁切第二行 host chip（`T9 P1-2`）；`features/agents/` 11 处硬编码 hex 绕过 `*-text` 与 10 套皮肤（`T9 P1-3`）；`ApprovalCard` 决策前后高度塌缩 36px（`T9 P1-1`）；`AgentLedgerRow` 单行 4 种圆角（`T9 P1-4`）；`AutonomyDial` 用 viewport `sm:grid-cols-3` 在窄右轨挤爆（`T9 P1-5`）。
- **全站骨架屏严重 CLS**（`T9`）：`ViewSkeletons.tsx:118` DocumentDetail 骨架宽 `max-w-6xl`(1152px) vs 真实 `760px`（**+392px 剧烈重排**）；`Library` 看板加载期展示宫格骨架；Inbox/Threads 骨架外框与真行不一致；`SettingsSkeletons` 圆角/描边/底色三重闪变。
- **Clipper 扩展**：`apps/clipper/src/ui/styles.css:5-7` `@source` 与 `build.ts:200-206` 脱钩；Popup 固定 400px 无 sticky 头且空态 `min-height:400px` 死白；SidePanel 用 `100vh` 必出滚动条；网页注入浮层 `page-ui-styles.ts` 全套硬编码色与 Web 脱节。

#### 领域 7：偏好契约、设计文档漂移与门禁盲区（T10）
- **同一「外观」设置页一半同步服务端、一半只落 localStorage**（`T10 P1-1`）：`shellStyle / accentPreset / uiSkinId / motionProfile / typesetPreset / hoverPeek` 6 项永不进入 `pendingServerPatch`。
- **`ViewDisplayPopover.tsx:237-239` 点击「标准」把用户 `65ch` 静默改写成 `72ch`**（`T10 P1-2`）；`reader.fontSize` 设置页缺入口；`daily.focusRailOpen` 与 `activeRightRail` 双源陈旧；`resetAllPreferences` 存在服务端回滚陷阱。
- **设计文档漂移与空壳门禁**（`T10 D1–D8, P1-4`）：`UX-DESIGN-SYSTEM.md:145` 宣称由 `inkade-arch/no-priority-left-stripe` 与 `no-toolbar-odometer` 守卫，但 `scripts/eslint-plugin-inkade-architecture.mjs` 实际 **0 实现**；文档仍写 `4 Skin`、`Daily 760px`、`prose 70ch/16px/1.75` 等多处过时值；全仓库 E2E 零条断言校验 `master-list-pane.left === workspace.left` 或选项生效性。

### 3.3 Round 1 跨线程冲突与待核验热点（移交 Round 2 V1–V5）

1. **`html[data-density]` 有无写入点（T1 vs T10 冲突）**：T10 称由 `embed-config.ts:266` 写入，T1 称全仓无写入点且为死规则 → **交 V1 核实**。
2. **皮肤预览锁 `T1-01` 的 16→8px / 14→13px 跳变是否真实命中实际按钮/文字**：`inkade-button.tsx` / `AppearanceSettings.tsx` 是否用 Tailwind `px-*` 覆盖了 CU `--padding-x`？→ **交 V1 核实构建产物与实际组件**。
3. **`--radius-panel` 在 10 套皮肤中是否真为固定 10px（T8 存疑）** + **Tailwind `h-*` vs CU `block-size` 在构建 CSS 中的真实层叠胜负（T2 存疑）** → **交 V1 核实**。
4. **`MasterListPane` 是否应加 `border-l`（T4 建议 vs `6822b4f` 去双边框历史）** + **`DailyOutlineView` 右轨开启时究竟应删掉 `1160px` 分支还是改 `Boolean(activeRightRail)`（T6 建议 vs Round 0 观察）** → **交 V2 仲裁**。
5. **`CommandPalette.tsx:434/492` 2px 双线是否与 `e2e/control-ui-acceptance.spec.ts:595` 冲突（T8 vs E2E 门禁）** + **V3 其余 8 项裁切/溢出/i18n P0/P1 逐行验证** → **交 V3 核实**。

---

## 四、Round 2 对抗核验终审仲裁与系统性调优总蓝图

> Round 2（V1–V5 + 主协调器对 `@ctrl-ui/react` 源码及 `DocumentListView.tsx:440-627` 二次复核）共驳回/纠偏 **8 项误报、夸大或带副作用的错误建议**，确保以下终审结论与执行蓝图 **100% 源码实证、零虚构 API、零 E2E 踩雷**。

### 4.1 关键争议项与误报剔除清单（Round 2 终审裁决）

| # | 原 Round 1 / 子线程主张 | 终审裁决 | 源码实证与纠偏结论 |
| :--- | :--- | :--- | :--- |
| A1 | `DigitalGardenDialog` 无滚动容器导致 768px 裁切（T8 P0-2） | **FALSIFIED（剔除）** | V3 证实 CU `DialogBody` 自带 `grid min-h-0 overflow-y-auto` 且 `control-ui.css:241-247` 将 `> form` 设为 `flex-col min-h-0 flex-1`，中段可正常滚动 |
| A2 | `MasterListPane` 应补充 `border-l`（T4 建议） | **FALSIFIED（驳回方案）** | V2 证实会与 Inset 壳 `AppShell.tsx:287`（`lg:border`）及 Flush 侧栏 `ResizeHandle` 叠出 **2px 双线**，且现有 E2E 只锁 `borderRightWidth==="0px"` 不会报警；正确方案是禁止在含 `MasterListPane` 的行容器套 `mx-auto max-w-*` |
| A3 | `DailyOutlineView` 把 `focusRailOpen` 改为 `Boolean(activeRightRail)`（T6 建议） | **FALSIFIED（驳回方案）** | V2 证实 `DailyFocusRail` 已外移至 `RightRailManager`，`DailyOutlineView.tsx:126` 仅剩单列；保留 `1160px` 仍会在空间变窄时反向撑宽大纲。正确方案是**彻底删除 `1160px` 分支**，由 `readerMeasure` 单源控制 |
| A4 | 皮肤预览锁 `T1-01` 把按钮内边距砍半（16→8px）、字号 14→13px（T1 P0） | **PARTIAL（降级为 P2/P3）** | V1 核查构建产物证实：Tailwind `@layer utilities`（`px-*`/`text-xs`）击败 CU `@layer components`，页面内 4 个 `Button` 与 `SegmentedControl` 全免疫；**仅皮肤 Select 触发器本身** `padding-inline` 从 `12px→6px` 跳动（字号仍为 `0.75rem` 不变），另锁内 `--cui-control-border-width` 为死变量 |
| A5 | `--radius-panel` 恒 10px（T8）；`--radius-2xl/xs` 皮肤子树外归零（T1-13）；Portal 逃逸缺 `data-skin`（V1 新主张） | **FALSIFIED（全部驳回）** | V1 实测 `--radius-panel` 随皮肤变化（`0/8/10/12/14/16px`），`2xl/xs` 不归零；**主协调器二次核对** `packages/ui/node_modules/@ctrl-ui/react/dist/ui/{dialog,select,popover}.js` 证实 CU 已在每个 Portal 内部自动注入 `...skinScopeAttributes(skin)`，严禁将 `data-skin` 挂到 `document.body` |
| A6 | `html[data-density="compact"]` 是死规则（T1）vs 全局密度冲突（T10） | **PARTIAL（澄清）** | V1 证实 `embed-config.ts:257-269` 仅在 `config.embed=true` 时写入、非 embed 时 `delete`；规则存活但仅限 Embed 模式，应补全选择器为 `html[data-embed="true"][data-density="compact"]` |
| A7 | `prose.css:678` `-3.5rem` 使编辑列左偏 56px（T1-07）；`LibraryPowerTable` 缺 `data-sticky-header`（T5） | **PARTIAL（纠偏）** | V1 证实 `padding-left:3.5rem` 抵消了文本位移（正文未偏，但窄分屏下负外边距仍裁切 `EditorDragHandle`）；V3 证实全仓无 `data-sticky-header` API（属虚构开关），真实问题是表格在 `max-w-[960px]` 下溢出 1426px 且表头不粘性 |
| A8 | V4 称 `DocumentListView` `list` 分支消费了 `canvasWidth`；T10/V5 提议加回两条 ESLint 规则 | **FALSIFIED（主协调器复核纠正）** | 核对 `DocumentListView.tsx:440,532,567,627` 嵌套三元表达式：`L572` 是 `grid/table` 分支，**`L627` 的 `list` 分支确实零消费 `canvasWidth`**（原假选项结论 100% 成立）；V4 证实 `no-priority-left-stripe`/`no-toolbar-odometer` 是 `ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md:350,360` 刻意删除的规则，应同步删改 `UX-DESIGN-SYSTEM.md:145` 而非加回 |

---

### 4.2 最终核实确认的缺陷优先级总榜（已剔除全部误报）

#### 确认 P0（6 项 — 必须首批根治）
1. **画布宽度作用域破坏分栏 + Library `list` 假选项**（`ThreadsView.tsx:250,259`、`DocumentListView.tsx:169,627`、`TasksView.tsx:204`、`TrashPage.tsx:141`）—— 实锤。
2. **`768–799px`（iPad 竖屏）84px 双顶栏 + 空白主顶栏**（`breakpoints.ts:4,15` `800px` vs Tailwind `md:768px`，影响 `WorkspaceLayout.tsx:81,170-171`、`TopHeaderBar.tsx:241,258,282`）—— V2 实锤。
3. **文档排版弹窗硬编码 `top-14`（56px）侵入 76px/84px 顶栏**（`DocumentHeaderBar.tsx:277` vs `WorkspaceTabStrip` 32px + `TopHeaderBar` 44px / inline header 40px）—— V2 实锤（且无 E2E 定位耦合）。
4. **Daily 主列宽度因 `focusRailOpen ? 1160px : 820px` 遗留逻辑反常跳变 340px + 65/72/88 三档退化**（`DailyOutlineView.tsx:107-120`、`DailyFocusTasksList.tsx:74`）—— V2 实锤。
5. **Threads 列表栏混血排版（14px 上空 / 浮空截断 `border-b` / 2px `mb-0.5` 贴卡片 / 四条对齐线）+ `ConflictRadarBanner` 零外边距贴死 pane 墙**（`ThreadsView.tsx:264-277,363-375`、`ConflictRadarBanner.tsx:124-128`）—— 基线 + T4 + V3 实锤。
6. **Tasks 列表批量选择按钮被 `overflow-y-auto` 裁掉 14px（仅剩 2px 竖条）且移动端零入口**（`TaskItemCard.tsx:441-449` `sm:absolute sm:-left-6` + `hidden sm:flex`）—— V3 实锤并确认比首轮更严重。

#### 确认 P1（核心高优，15 项）
1. **`prose.css:2` 未分层 `max-width:70ch` 压死 Tailwind `max-w-*`**（`InlineTrackChangesViewer.tsx:272`、`InkadeArtifactBlock.tsx:192`、`PresentationModal.tsx:379` 实测被夹在 70ch）+ `prose.css:678` `-3.5rem` 按视口触发在窄分屏裁切 `EditorDragHandle`（V1/T7 实锤）。
2. **`FloatingBulkActionBar` 遮挡末行（Library 42px / Tasks 18px）**（`FloatingBulkActionBar.tsx:34`、`DocumentListView.tsx:571`、`TasksVirtualList.tsx:316`）—— V3 实锤。
3. **`WorkspaceLayout.tsx:126-130` `1440px` 分屏×右轨守卫单向可绕过** + **分屏左右顶部错位 45px**（`WorkspaceSplitPane.tsx:217`）+ **Studio 预览 Daily 叠出 3 层顶栏（32/44/40px）**（V2 实锤）。
4. **RightRail 四模式头部/边距完全分裂，Ask 模式 0 头部无关闭键**（`RightRailManager.tsx:140,154`、`AskInkadePanel.tsx:155`、`DailyFocusRail.tsx:101`、`InspectorShellHeader.tsx:19,51`）+ **Sidebar `pl-2.5 pr-3.5` 左右不对称与 6 条左对齐线** + **`SidebarHoverPeek` 宽/高/死带错位**（T3 实锤）。
5. **MasterListPane 三端 11 槽位漂移 & 移动端三套模型（swap / swap+返回条 / 55vh stack）& Threads 零虚拟化**（T4 实锤）。
6. **`LibraryPowerTable` 1426px 宽在 960px 居中版心内横向溢出、无粘性表头且横滚条落在表底** + `isWideMode` 死参数（`TasksHeaderBar.tsx:46`）+ 双看板 13 维度 12 项分裂 + Trash 双顶栏 `text-base`（T5/V3 实锤）。
7. **`DocumentDetailView` 双层版心导致 Hero 分割线悬空宽出 ~90px**、正文 `lg:px-8` vs 状态栏 `lg:px-6`（Sepia 硬切）、Inspector 300px 窄轨三重内距剩 204px 正文与三套标签列宽（T6/V1 实锤）。
8. **`AgentComposerPanel.tsx:399` `h-[34px]` 固定高度 + `flex-wrap` 在 <560px 容器导致第二行 host chip 溢出压住输入区** + `features/agents/` 11 处硬编码 hex 绕过皮肤 + `AutonomyDial` viewport 断点挤爆窄右轨（T9/V3 实锤）。
9. **`GraphPage.tsx:937,973` 右侧 320px 浮卡在 W<620px 压住无 z-index 图例**（V3 实锤）。
10. **i18n 与文案硬编码缺陷**：`SavedViewCreateDialog.tsx:185` `aria-label={colorName}` 输出原始英文枚举；`TaskDetailDrawer.tsx:233` 与 `TaskSchedulePopover.tsx:496` 用 `t("tasks.priorityNone").slice(0,1)` 截断译文（V3 实锤）。
11. **`ViewDisplayPopover.tsx:237-239` 点击「标准」静默将用户 `65ch` 改写成 `72ch`（+80px）** + 同栏顶栏/弹层重复渲染视图切换器 + `reader.fontSize` 设置页缺入口（V4 实锤）。
12. **`inkade-scroll-area.tsx:53` `opticalFadeTone` 与 `SelectPopup.matchTriggerWidth` 未解构导致 React 19 DOM unknown-prop 警告** + `SegmentedControl` 缺 `aria-pressed` 且 `data-checked`/`data-pressed` 双轨并存 + `InlineCallout`/`TagChipsInput`/`TagPill` 命中区 <24px 且缺焦点环（V4/T2 实锤）。
13. **全站骨架屏 CLS**：`ViewSkeletons.tsx:97`（`max-w-6xl` 1152px vs 真实 `760px` +392px 跳变）、`InboxQueuePane` 全铺骨架 vs 卡片真行、`ThreadsView` 裸线骨架、`Library` 看板复用宫格骨架、`SettingsSkeletons` 在 `rig/98/xp/sketch` 皮肤圆角跳变（T9/V4 实锤）。
14. **CSS 表面与皮肤一致性**：`tokens.css` `--elevation-*` 未乘 `--shadow-size`（浅色 xp/98/rig 挂 32px 阴影）；`control-ui.css:301` 通用 `--scroll-fade-size:1rem` 覆盖 6 套皮肤设计且 Clipper 为 0；`xp`/`98` 缺 `color-scheme:light`；`--z-*` 双标尺；`border-border/50` 对比度仅 1.03:1；`Settings` 4 套卡片原语 + `SecuritySettings` 脱离体系（T1/T8 实锤）。
15. **Editor 浮层与工具栏分裂**：格式工具栏非 sticky 且开合 44px CLS；12 处浮层圆角/密度/z-index 不统一；阅读选中条无上下翻转压首行；代码块家族 4 套几何；`Clipper` `styles.css:5-7` `@source` 与 `build.ts` 脱钩（T7/T9 实锤）。

#### 确认 P2（重点整理，值得顺手清理）
- `control-ui.css:262-276` 皮肤预览锁修复 `--padding-x:1rem`、删死变量 `--cui-control-border-width`（消 Select 触发器 12→6px 跳动）；
- `CommandPalette.tsx:492` 删除筛选条 `border-t border-border/60`（消条件态 2px 双线）；
- `ImageNodeView.tsx:110` `max-w-[calc(100vw-24px)]` → `max-w-full`；`LibraryListMode.tsx:289` 悬浮操作移入 meta 行尾；
- `TopHeaderBar.tsx:113` 修复全路由失效的滚动光学渐隐（或移除死代码）；`OutlineTickScrubber.tsx:32` 删除无效 `sticky top-24`；
- `ViewDisplayPopover.tsx:269` 底部按钮补水平内边距；`AppearanceSettings` 明确标注「本设备外观」vs「跨设备同步」分层说明，删除或修复无调用方的 `resetAllPreferences`；清理 13 个零调用的静默吞掉 props；同步更新过时的 `docs/UX-DESIGN-SYSTEM.md`（修正 `4 Skin` / `Daily 760px` / 删除已下线的两条 ESLint 声明）。

---

### 4.3 三层 Token 契约与目标架构（融合 V1–V5 终审版）

#### 1. 三层最小完备 Token 体系（严守命名空间隔离与 Clipper 瘦身）

| 层 | 落点 | 令牌定义（净增 ~1.2KB raw / ~0.4KB gzip） | 覆盖权限 |
| :--- | :--- | :--- | :--- |
| **L1 布局几何（框架锁死）** | `packages/ui/src/theme/tokens.css` `:root` | `--inkade-header-h: 2.75rem`(44px)、`--inkade-subheader-h: 2.5rem`(40px)、`--inkade-tabstrip-h: 2rem`(32px)、`--inkade-mobile-nav-h: 3rem`(48px)；`--inkade-pad-pane: 0.625rem`(10px)、`--inkade-pad-row-x: 0.625rem`、`--inkade-pad-row-y: 0.5rem`、`--inkade-pad-block: 0.875rem`(14px)；`--inkade-measure-narrow: 65ch`、`--inkade-measure-default: 72ch`、`--inkade-measure-wide: 88ch`；`--inkade-board-lane-min: 18rem`；`--inkade-divider` / `--inkade-divider-strong`；统一 7 级 `--z-*`（迁入 `tokens.css`，补 `--z-rail`/`--z-float-bar`/`--z-graph-legend`） | **仅 `:root` 声明，10 套皮肤目录禁止覆盖 `--inkade-*`** |
| **L2 表面与控件桥接（皮肤协同）** | `control-ui.css` & `control-ui-clipper.css` | `--inkade-shadow-strength: var(--shadow-size, 1)` 让 `--elevation-*` 乘子化（`xp`/`98`/`rig` 不再挂 32px 阴影）；删除 `control-ui.css:301` 通用 `--scroll-fade-size:1rem` 覆写让皮肤值生效（Clipper 补默认值）；`xp`/`windows-98` 根加 `color-scheme: light`；`prose.css` 整文件包入 `@layer components` + `@container` 替换 `768px` 视口查询 | 10 套皮肤继续通过 CU 品牌 token 控制自身质感，不碰壳层几何 |
| **L3 共享壳层与几何原语** | `apps/web/src/features/shell/geometry.ts` + 5 个共享容器 | 1）**`MasterListPane` + `MasterListRow`**：壳内包 `header`（固定 `h-10 px-2.5`）、`filters`、`banners`（强制 `px-2.5 py-1.5 border-b`，修 `ConflictRadarBanner` 贴墙）、`list`（统一内边距、行密度与状态枚举）；**绝不加 `border-l`**；<br>2）**`RightRailManager` + `RailHeader`**：TOC / Inspector / Focus / Ask 四模式统一 `h-11` 头与 `px-3.5` / `p-3.5` 节奏 + 派生渲染 `canOpenRail`（修 1440px 绕过）；<br>3）**`BoardLane`**（`packages/ui/src/composites/BoardLane.tsx`，零业务）：统一 Library × Tasks 双看板列头、对称 `p-2`、底栏新增槽与拖拽反馈；<br>4）**`WidthScope` 判别模型**：`split/board/table/agenda` 恒为全宽流式（`ViewDisplayPopover` 不渲染 `画布宽度` 假选项）；`single-list`（Trash/Tasks list/Threads conflicts）支持 `fluid | centered`；`reader/outline`（DocumentDetail/Daily outline & tasks）统一 4 档 `readerMeasure`（`65ch/72ch/88ch/full`，彻底删 `1160px`/`740px`/`74ch`/`76ch` 散落值）；<br>5）**`EditorPopoverSurface` + 几何同源 Skeleton**：收口 12 处编辑器浮层与 5 处高 CLS 骨架屏 | 视图层选枚举档位，禁止手写 `mx-auto max-w-[...]` 与零散 `pl-2.5 pr-3.5` |

> **关键约束校验（来自 V4 E2E 影响面审计）**：
> - `SegmentedControl` **不要**把 `role` 改成 `radio`/`tab`（会打断 `layout-width-persistence.spec.ts:104,111` 等 ≥4 处 `getByRole("button")`），改为 **Item 新增 `pressed?: boolean` 同时输出 `data-pressed` + `aria-pressed`**，`activeItemSelector` 兼容 `[data-pressed],[aria-pressed=true]`，并同步迁移 7 个 `data-checked` 文件与 `layout-width-persistence.spec.ts:266`；
> - `control-ui-acceptance.spec.ts:783-799` 锁定了 `/library?view=grid` 工具栏 `Input / SegmentedControl / Select` 高度差 `≤1px`，调整控件高度时须保持 `sm` 档严格同高（28px）而**不要**大规模重写 143 处 Button；
> - `layout-width-persistence.spec.ts:107-126` 在 `/tasks` 看板页断言点击 `居中` 变窄，当 W3 收紧“看板自动全宽、仅列表受画布宽度控制”时须同步将该 E2E 切换到 `/tasks` 列表态测宽度生效、在看板态测控件隐藏/流式。

---

### 4.4 分波执行路线图（Wave 1 → Wave 4，最小爆炸半径）

| 波次 | 目标与覆盖项 | 核心改动文件组 | 验收命令 |
| :--- | :--- | :--- | :--- |
| **Wave 1：Token、CSS 层叠与原语地基** | L1/L2 Token 落地、`prose.css` 进 `@layer components` + `@container`、`--elevation` 接 `--shadow-size`、`xp/98` `color-scheme:light`、皮肤锁 3 行修复、`index.css` embed 限定、`Input xs`/`SegmentedControl sm` 同高对齐、`SegmentedControl` `pressed` + `aria-pressed`、`ScrollArea`/`SelectPopup` 清理 DOM 漏传 prop 与 13 个死 prop | `packages/ui/src/theme/{tokens,prose}.css`、`control-ui/{control-ui,control-ui-clipper}.css`、`vendor/skins/{xp,windows-98}/theme.css`、`apps/web/src/index.css`、`packages/ui/src/control-ui/adapters/{inkade-input,inkade-scroll-area,inkade-select,*}.tsx`、`primitives/segmented-control.tsx` | `bun run check:css-tokens`、`bun test`、`bun run build`、`check-web-bundle-budget`、`@inkade/clipper verify` |
| **Wave 2：壳层断点、Sidebar、MasterListPane 与宽度作用域** | **解决全部 6 个 P0**：统一 `breakpoints.ts` `md=768` 消除 768–799px 双顶栏；`ThreadsView` 删除外层 `max-w-[1280px]` & 列表分组重排（统一卡片无浮空线，或全铺分隔线二选一）；`MasterListPane` 槽位化（含 `banners` 外边距与三端统一 `h-10` 头）；`WorkspaceSidebar` & `SettingsLayout` 消除 `pl-2.5 pr-3.5` 不对称；`RightRailManager` 增 `RailHeader` + 补 Ask 头部 + 派生 1440px 守卫；`DocumentHeaderBar` 排版弹层脱离 `top-14` 改 Popover/token 定位；`DailyOutlineView` 删 `1160px` 并接入 4 档 `readerMeasure`；`ViewDisplayPopover` 消除假选项、重复视图切换器与 `65ch→72ch` 静默改写 | `packages/ui/src/lib/breakpoints.ts`、`apps/web/src/features/shell/{geometry.ts(新),MasterListPane,ViewDisplayPopover,ViewHeaderBar}.tsx`、`components/{AppShell,TopHeaderBar,WorkspaceSidebar*,shell/WorkspaceLayout,shell/RightRailManager}.tsx`、`features/{threads,inbox,library,daily,docs,tasks}/**`、`pages/TrashPage.tsx`、`pages/settings/AppearanceSettings.tsx` | `bun run typecheck`、`bun run lint`、`bun run check:i18n`、`playwright test e2e/layout-craft-gates e2e/layout-width-persistence e2e/settings-chrome-mobile` + 2x 真浏览器截图复验 |
| **Wave 3：多视图细节、编辑器浮层、Settings/Agent/骨架屏与 Clipper 收口** | `TaskItemCard` 批量钮回正（补移动端入口）；`FloatingBulkActionBar` 防遮末行；抽 `BoardLane` 统一双看板；`LibraryPowerTable` 放开全宽 + `scrollMargin`；`Trash` 接 `ViewHeaderBar`；`AgentComposerPanel` `min-h-[34px]` + 11 处 hex 清零 + `@container`；`GraphPage` 图例 `z-30`；`CommandPalette` 删条件态双线；`SavedViewCreateDialog` & `TaskDetailDrawer` 修 i18n；`EditorPopoverSurface` 收口 12 处浮层 + 格式工具栏 sticky + `ImageNodeView` `max-w-full`；5 处高 CLS 骨架屏同源对齐；Settings 4 套卡片归一 + `SecuritySettings` 改造；Clipper `@source` 同步与 popup sticky 头 | `packages/ui/src/composites/{BoardLane,EditorPopoverSurface}.tsx`、`features/{library,tasks,agents,docs}/**`、`packages/editor/src/**`、`pages/{GraphPage,TrashPage,settings/*}.tsx`、`components/{SavedViewCreateDialog,command-palette/CommandPalette}.tsx`、`apps/clipper/src/**` | 全量 `bun test`、`bun run build`、`@inkade/clipper verify`、`playwright test` 全套 E2E |
| **Wave 4：防回归自动化门禁与文档对齐** | `check-css-tokens.ts` 新增 4 项静态守卫（L1 token 完备性、皮肤禁声明 `--inkade-*`、禁 `border-border/(40\|50\|60\|70)` 裸透明叠加、Clipper CSS ≤480KB）；`eslint-plugin-inkade-architecture.mjs` 新增 `no-canvas-width-on-split` 与 `no-dual-selected-attr`；`controls-hygiene.test.ts` 补齐 `aria-pressed` 与 focus-visible 断言；`e2e/layout-craft-gates.spec.ts` 新增 **5 项几何断言**（①分栏左墙贴合 `|pane.left - shell.left| ≤ 1`；②768/800/1440 零双顶栏；③`header`/`row` 左右对齐 & 分隔线贯通全宽；④排版弹层 `top >= topbar.bottom`；⑤选项有效性白名单断言）；同步更新 `docs/UX-DESIGN-SYSTEM.md`（删已下线的两条 ESLint 声明、修正 10 皮肤与宽度规格） | `scripts/check-css-tokens.ts`、`scripts/eslint-plugin-inkade-architecture.mjs`、`apps/clipper/scripts/verify-bundles.ts`、`packages/ui/src/primitives/controls-hygiene.test.ts`、`e2e/layout-craft-gates.spec.ts`、`docs/UX-DESIGN-SYSTEM.md` | 全量 13 项终验门禁全绿 |

---

### 4.5 改造不可逾越的 5 条红线

1. **10 套皮肤正交**：`--inkade-*` 布局 token 禁入皮肤目录；`data-skin` 保持仅挂内容子树（CU Portal 自动传播），不写入 `<html>` 或 `<body>`。
2. **强调色正交**：布局与间距 token 严禁耦合 `--inkade-accent-*`。
3. **i18n 双语 100% 对称**：新增键（如 `tasks.priorityShortNone`、`RailHeader` 标题等）须 `zh-CN`/`en-US` 同批补齐并过 `bun run check:i18n`。
4. **Clipper 零重依赖隔离**：`control-ui-clipper.css` 只引入 L1 必要子集，禁止任何皮肤 `@import` 或 `@inkade/ui` 根入口导入，实测 `styles.css ≤ 480KB`。
5. **零新增 AGPL/GPL 依赖**：全部收敛通过自有 CSS token、Tailwind 与 `packages/ui/src/composites/` 完成，0 新增 npm 依赖，`bun run check:licenses` 保持 100% Permissive。
