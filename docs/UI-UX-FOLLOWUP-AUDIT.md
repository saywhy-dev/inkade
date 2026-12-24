# Inkade UI/UX 复盘审计记录（图一～图五 & 全站工具栏扫描）

> **基线提交**：`d93967c8`（`dev`）
> **状态**：已完成独立对抗式 Plan Review 并按拍板决策完成**切片 1 → 4 全部实施与提交**（方案 B `tokens.css` 显式 `:root, [data-skin]`；`TaskComposer` 无框标题 + Popover 恢复按需富文本备注；评论/讨论框连带升至 `RichMarkdownComposer`）。
> **说明**：图一与 `AgendaViewOptionsPopover` 已在本地运行态服务（headless Chrome）实测复现；其余项目及 Plan Review 修订均基于当前源码逐行核对。

---

## 一、核心缺陷总表（图一～图五）

| 编号 | 截图/场景 | 现象 | 实锤根因 | 同类波及范围 | 修订后计划修法 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **F1** | 图一：资料库看板 `ViewDisplayPopover` | 点击「分组字段」与「排序」无下拉列表弹出（但「最近更新」箭头已旋转 180°） | ① `packages/ui/src/control-ui/control-ui.css` 与 `control-ui-clipper.css` 引入的 `packages/ui/node_modules/@ctrl-ui/react/dist/styles/theme.css:304-311` 用 `:where(:root, [data-skin])` 覆盖了 `packages/ui/src/theme/tokens.css:52-54`，导致 `[data-skin]` 内 `--z-overlay: 70`、`--z-modal: calc(var(--z-overlay) + 1) = 71`、`--z-popup: 80`（与 `:root` 倒挂）；② `packages/ui/src/lib/overlay-scope-core.tsx:136` 的 `MODAL_ANCESTOR_SELECTOR` 含 `[role="dialog"]`，误把 Base UI `Popover.Popup`（`role="dialog"`, `data-surface="floating"`）判作模态，令内层 `Select` 被降级到 `calc(var(--z-modal) + 1) = 72`，低于外层 `Popover` 的 `80` | 实测 `ViewDisplayPopover`（`popZ=80, selZ=72`）与 `AgendaViewOptionsPopover`（`popZ=80, selZ=72`）；同源 4 处 `PopoverPopup + SelectPopup`（含 `SidebarCustomizePopover.tsx:86`/`SelectPopup` L93、`InboxHandoffMenu.tsx:174`/`SelectPopup` L189）；`apps/clipper/src/ui/`（popup/sidepanel/options，经 `styles.css:3` 引入 `control-ui-clipper.css`，目前仅 `ClipperShellHeader.tsx:95` 用 `PopoverPopup` 无嵌套 `Select`）；以及非模态 `role="dialog"` 浮层：`AgendaAnchoredPopover.tsx:128-129`、`EditorPopoverSurface.tsx:44-48`（同时覆盖 `InlineLookupPopover.tsx:258` 与 `MarginaliaInlinePopover.tsx:339`）。注：`apps/clipper/src/content/` 走独立 Shadow DOM（`z-index: 2147483640–2147483647`），含 `ReaderPrefsPopover.tsx:66`、`HighlightOverlay.tsx:333`、`ReaderOverlayContent.tsx:259`、`ReaderOverlayView.tsx:92`，不引入 `control-ui-clipper.css` 也无 `overlay-scope`，**剔除出本次改造名单** | **不可直接把 `--z-*` 写进 `control-ui.css`**（会撞 `skin.test.tsx:136` 与 Tier G1 `check-css-tokens.ts:635`）。可选 **方案 A**：经 `patches/@ctrl-ui+react@0.15.0.patch` 对齐 `theme.css:304-311` 并跑 `bun install` 刷新安装副本；或 **方案 B（零 patch 单源）**：在 `packages/ui/src/theme/tokens.css` 将 `--z-*` 声明到 `:root, [data-skin]`（specificity `(0,1,0)` 压过 `theme.css` 的 `:where` `(0,0,0)`，`tokens.css:83` 的 `(0,2,0)` 仍可覆盖）。同步在 `MODAL_ANCESTOR_SELECTOR` 排除 `[data-surface="floating"]` / `[data-popup-kind="popover"]`，并在 `EditorPopoverSurface.tsx:48` 与 `AgendaAnchoredPopover.tsx:128` 补 `data-surface="floating"`；补真实浏览器 `elementFromPoint` 守卫（勿改 Tier G1 `scripts/check-css-tokens.ts`） |
| **F1b** | 图一附带发现 | 看板（及表格）分组下拉出现两个「优先级」 | `apps/web/src/features/library/components/LibraryToolbarHeader.tsx:224-229`（硬编码在 L227）与 **`apps/web/src/features/library/table/sections.tsx:143`** 均硬编码 `{ value: "priority" }` 后又展开 `selectFields` / `groupableSelectFields` 未去重（`SavedViewCreateDialog.tsx:188-199` 为自由 `<Input>`，无此问题） | 凡 space schema 含 `priority` 的看板与表格视图 | **两处同步**过滤 `key === "priority"`（或按 `value` 去重），保留虚拟 `priority` 列语义与 `noSelectFieldDesc` 判定一致 |
| **F2** | 图二：资料库网格卡片 Hover | 右上角出现半截发糊黄星 + 白色渐层块压住中文标题；Hover 背景几乎无感 | `apps/web/src/features/library/components/LibraryGridCard.tsx:119-134` 常驻 `pinned-indicator` 淡出与浮层 `PinIcon` 淡入同时发生（双星叠影）；浮层硬编码 `bg-gradient-to-l from-card via-card/95 to-transparent pl-6` 压在标题上；卡片 `hover:bg-accent/25`（L295）色差极微弱 | 全站 11 处 `bg-gradient-to-l` 悬浮操作条（见第三节）；`FloatingTriggerMenu.tsx:289` 底部渐隐与 `apps/mobile` 的 `LinearGradient` 明确排除 | 按第四节修订后的 **A 类 / B 类 / 紧凑行内槽位** 逐处落地（避免 30px 胶囊塞进 25px 子任务行、避免透明无槽位叠字、保留触屏双显与必要 testId 兼容） |
| **F3** | 图三：收件箱选中卡片 | 暖纸选中底色偏深发土，右上角 `⋯` 附近出现突兀白块；全局选中色深浅不一 | `packages/ui/src/theme/tokens-surfaces.css:19,75,119` 中 `--inkade-surface-surface-active` 在 `light` 为 `rgba(0,0,0,0.055)`（~`#f1f1f1`），在 `light-dimmed` 为 `#e5e1d8`，在 `sepia` 跳至 `#e6dac4`（深 2 倍+）；`apps/web/src/features/inbox/InboxQueueRowItem.tsx:360` 写死 `from-background`（`#fbf8f1`）叠加在 `#e6dac4` 上 | 消费 `bg-surface-active` 的 4 个文件：`HighlightFeedCard.tsx:155`、`LibraryGridCard.tsx:27`、`MasterListPane.tsx:178`、`task-card-derivations.ts:129,135`；`linear/skin.css:92` 绑定 `--linear-control-selected`；`inkade-skin.css:113,142` 与 `linear/theme.css:161` 绑定 `--surface-active`。且 `packages/core/src/theme/appearance-tokens.ts:62-75`（零 DOM/RN 跨端真源）定义了静态色 `light-dimmed.surfaceActive = "#e5e1d8"`，被 `appearance-tokens.test.ts:88` 硬断言 1:1 相等；`CANONICAL_PAPER_SEPIA`（L207-231）不含 `surfaceActive` | **严禁向 `light-dimmed` 的 `--inkade-surface-surface-active` 写入 `color-mix(...)`**（会炸跨端契约与 `appearance-tokens.test.ts:88`）；统一改为**静态暖墨 hex/rgba** 并同步 `appearance-tokens.ts:73`（保留原变量名满足 `skin.test.tsx:911`）；若 Web 新增 `--surface-hover` / `--surface-selected` 令牌（当前仓库尚不存在），须同步核查 `check:css-tokens` 与 `skin.test.tsx` |
| **F4** | 图四：日程月视图跨天新建浮层 | 顶部日期范围被裁切且左侧标题被挤成 0px；仍是带框纯文本输入框（无富文本备注入口） | ① `apps/web/src/features/tasks/agenda/AgendaCreatePopover.tsx:66-77` 在 `width={360}` + `overflow-hidden` 中把图标、标签与带 `shrink-0` 的完整星期日期范围塞进同一行；且 **L76 内层容器缺 `min-h-0 overflow-y-auto`**（对比 `AgendaTaskQuickEditor.tsx:252`）；② 前轮 Plan Review 调整了 D4，将 `docs/UI-UX-MASTER-REMEDIATION-PLAN.md` 改为保留 `TaskComposer` 仅升级备注 `<Textarea>`；提交 `20f0087f` 只替换了默认折叠的备注框，`TaskComposer.tsx:192-239` 标题仍是带框 `<Input startAddon={<PlusIcon />}>`（聚焦触发 `--cui-field-focus-border-color`，`inkade-skin.css:341` 为 `color-mix(in oklab, var(--primary) 72%, var(--card) 28%)`，仅在 `terracotta` 主色下呈橘色），且 `showNotesToggle = variant !== "popover"` 默认藏掉备注按钮；③ **`DocumentTasksPopover.tsx:188` 另显式硬编码 `showNotesToggle={false}`**，且 L177 依赖 `[&_[data-control-family=field][data-control=true]]:rounded-md` | `TaskComposer` 共 5 处调用（popover 2 / inline 3）；另 `TaskDetailCommentsSection.tsx:208`、`InspectorAnnotationsTab.tsx:123`、`BubbleHighlightPanel.tsx:146`、`marginalia-slots.tsx:70` 仍为裸 `Input`/`Textarea` | 日期头改为双行或短格式且 `min-w-0` 防裁切；**`AgendaCreatePopover.tsx:76` 必补 `min-h-0 overflow-y-auto`** 并验证 `Esc`/`Enter`/聚焦与 WCAG 2.4.7 `:focus-visible` 指示器；**待拍板**：标题去框 + 恢复按需备注（同步处理 `DocumentTasksPopover.tsx:177,188` 与 `TaskComposer.test.tsx:229-243`），或非日程处切回唤起 `QuickCapture` |
| **F5** | 图五：待办 → 日程显示设置弹窗 | 顶部空出一截 + 一条悬空横线，下方只有「保存为视图」1 个按钮 | `apps/web/src/features/tasks/TasksHeaderBar.tsx:127-201` 在 `board`/`agenda` 下传 `toggles={[]}`、`widthControl="none"`，仅剩 `footerActions`；`apps/web/src/features/shell/ViewDisplayPopover.tsx:464-475` 的 `ViewDisplayFooterActions` 无条件渲染 `<Separator />`；同文件 `ViewDisplayCardOpenModeSection`（L229-L231）也漏判上方区块；且 L579-592 存在 **`extraContent`、`cardOpenModeControl`** 及 **`ViewDisplayWidthSection`（L132, L163）在移动 `<sm` 隐藏（`hidden ... sm:flex`）** 的悬空分隔线隐患 | **待办 → 看板** 同样必现；日程顶栏滑块与二行齿轮双入口；`TasksSavedViewsControl.tsx:58` 在 **`savedViews.length === 0` 时返回 `null`**，若直接收掉 `footerActions` 则 **`list`/`board`/`agenda` 三态都会丢掉首个保存视图入口** | 两处分隔线守卫补齐 **`hasAboveWidth`、`widthControl`、`cardOpenModeControl`、`extraContent`**，且 `<sm` 隐藏 `widthControl` 场景同步给分隔线加 `sm:block`（或仅计移动端可见项）；隐藏空壳滑块前先确保 `savedViews.length === 0` 时在 `list`/`board`/`agenda` 三态仍有唯一可见的新建保存视图入口 |

---

## 二、全站工具栏与菜单扫描（17 处 `ViewHeaderBar` / `PaneHeader`）

### 2.1 空壳 Popover、双设置入口与重复操作

| 页面 / 位置 | 文件 | 问题 | 建议 |
| :--- | :--- | :--- | :--- |
| 待办 → 日程 & 看板 | `apps/web/src/features/tasks/TasksHeaderBar.tsx:182` | `ViewDisplayPopover` 退化为空壳（悬空线 + 仅「保存为视图」） | 补全分隔线守卫；无有效显示选项时隐藏滑块触发器，**同步更新全部 4 个 `view-display-trigger` E2E**（见第六节） |
| 待办 → 日程（双层工具栏） | `apps/web/src/features/tasks/components/AgendaToolbar.tsx:198` | 第 1 行空壳滑块 vs 第 2 行 `AgendaViewOptionsPopover` 齿轮（真设置项） | 收掉第 1 行滑块，或将日程设置收敛进顶栏唯一入口 |
| 待办「保存为视图」重复 & 0 视图空洞 | `apps/web/src/features/tasks/components/TasksSavedViewsControl.tsx:58,157` | 与 `ViewDisplayPopover` 底部重复 `common.filterSaveAsView`；但 **L58 在 `savedViews.length === 0` 时返回 `null`** | 以 `TasksSavedViewsControl`（或固定可见的保存入口）作为 `list`/`board`/`agenda` 三态唯一真源，确保 0 视图时仍可新建 |
| 资料库（3 项重复 + 3 层叠栏） | `apps/web/src/features/library/components/LibraryStudioContentPane.tsx:47-72` / `LibraryToolbarHeader.tsx:504-526` / `apps/web/src/features/library/DocumentListView.tsx:413-436` | 「字段 Schema」「保存视图布局」「清除筛选」同时出现在 `⋯` 菜单与 Studio 次级工具条；`清除筛选` 叠加 `UnifiedFilterChipsBar` 可达 3 处；看板有筛选时「保存为视图」也在 `ViewDisplayPopover` Footer 与 `ChipsBar` 重复 | 每项操作保留唯一主入口，压平重复工具条 |
| 废纸篓单控件 Popover | `apps/web/src/pages/trash/TrashBulkActionsBar.tsx:141` | `ViewDisplayPopover` 仅含 1 个「流式/居中」开关 | 可内联紧凑分段按钮（或保留作统一习惯） |

### 2.2 单项 / 条件退化 `⋯` 菜单（共 6 处，含 Plan Review 补漏 2 处）

| 页面 / 位置 | 文件 | 现状 | 建议 |
| :--- | :--- | :--- | :--- |
| 收件箱顶栏 | `apps/web/src/features/inbox/InboxView.tsx:130` | `⋯` 菜单永远只有 1 项「清理已读」（无已读时点开只有一个禁用按钮） | 改为带 tooltip 的直点图标按钮（保留 `inbox-clear-read-menu-item` 兼容与快捷键提示） |
| 设置 → 模板列表行 | `apps/web/src/pages/settings/TemplatesSettings.tsx:187` | 「编辑」旁 `⋯` 菜单永远只有 1 项「删除」 | 直接外露 Trash 图标按钮（保留确认弹窗；**同步更新 `settings-loop2-polish.test.tsx:287-325`**） |
| 设置 → 分享链接 | `apps/web/src/pages/settings/ShareLinksSettings.tsx:204` | 链接过期后仅剩「撤销」1 项 | 过期态直接外露撤销按钮 |
| 设置 → 同步引擎卡片 | `apps/web/src/pages/settings/offline-sync/SyncEngineStatusCard.tsx:397` | 缺 `onExportEscapeZip` 时仅剩「验证与修复」1 项 | `>=2` 项时才包 `Menu`，否则直 render `Button` |
| **AI 连接 → 已连接 Agent 列表**（补漏） | `apps/web/src/pages/connect-ai/ConnectedAgentsAndGuardrailsSection.tsx:241-267` | `⋯` 菜单**永远只有 1 项**（`killSwitchAction` / 紧急断开，带 `data-testid="agent-kill-switch-${tok.id}"`） | 直接外露断开按钮（保留二次确认与 testId） |
| **待办详情 → 子任务行**（补漏） | `apps/web/src/features/tasks/components/TaskDetailSubtasksSection.tsx:86-114,175` | 仅剩 1 个子任务（`totalCount === 1`）时 `moreItems` 只含「删除」1 项（条件退化） | 仅 1 项时评估直出删除图标，或保留稳定位置但用紧凑 `<=22px` 图标按钮（见 B3） |

### 2.3 已核查健康区域（无需过度改造）

- `DailyHeaderBar` + `DailyHeaderMenu`
- `DocumentHeaderBar` + `DocumentHeaderMenu` + `InspectorShellHeader`
- `GraphToolbar`（3 层职责正交）
- `ProjectsView`、`ProjectDetailView`、`SpaceHubView`
- `HighlightsToolbar`、`AuditLogsToolbar`
- `SpacesSettings`、`WorkflowStatesPanel`、`ScopeRuleRowList`、`PublicSitesSection`、`TokenListGroup`、`ContextPackList`、`TasksBulkMoreMenu`、`TasksBulkScheduleMenu`、`DocumentHeaderMenu`（2+ 项；`TaskDetailHeader` 仅在回调全空时理论退化）
- `InboxBriefingFailedView` / `InboxBlockingQuestionView` / `InboxClipDetailView`（均带 `overflowItems.length > 0` 守卫）
- `SidebarCustomizePopover`（与设置页复用同一组件是有意设计；仅需修其内部 `SelectPopup` 的 F1 z-index 倒挂）

---

## 三、11 处 `bg-gradient-to-l` 悬浮遮罩扩散清单（含 Plan Review 碰撞修正）

| 文件 | 硬编码起色 | 现状 / Plan Review 发现的约束 | 修订后落位方案 |
| :--- | :--- | :--- | :--- |
| `apps/web/src/features/library/components/LibraryGridCard.tsx:130` | `from-card` | 3 按钮胶囊约 `82px` 宽，未置顶卡上 `top-2 right-2` 仍盖单行短标题；`library-wave3a-diffusion.test.tsx:124-131` 锁 `pinned-indicator`（`group-hover:opacity-0`），L75-76/121 锁标题无 `pr-7` | A 类实色描边微胶囊 + 合并图钉视觉（**决定 `pinned-indicator` testid 去留并同步单测**），窄卡/单行短标题改预留槽位或底部角标避免实色胶囊盖字；触屏端保持 `actions` / `peek` 节点唯一不重叠；禁止对 2 行 `<h2>` 加整块 `mask-image` |
| `apps/web/src/features/inbox/InboxQueueRowItem.tsx:360` | `from-background` | `#e6dac4` 上白块；触屏端当前同时显示时间与 `static` 按钮 | B 类透明底原地替换；**保留 `[@media(hover:none)]` 双显分支** |
| `apps/web/src/features/library/components/LibraryListRowItem.tsx:231` | `from-background` | `LibraryListRowItem.test.tsx:136-147` 锁 `peekOverlay` 无 `shrink-0`、必含 `absolute`/`pointer-events-none`/`opacity-0`；触屏端双显 | B 类透明底原地替换（或保留 flex 尾槽并同步单测）；**保留 `[@media(hover:none)]` 双显分支** |
| `apps/web/src/features/tasks/components/TaskItemRowActions.tsx:52` | `from-background` | 内含 `batch-select` + 带 `hidden sm:inline` 文案的 `TaskSchedulePopover` + `size="xs"` 预览按钮，非纯 `icon-xs`；无 `has-[[data-popup-open]]`（靠 `schedulePopoverOpen` prop）；`<sm` 走正常流式 | A 类须**明确是否对列表行传 `compact={true}` 收起文案至 `icon-xs`**，并保留 `sm:` 响应式与 `has-[[data-popup-open]]` |
| `apps/web/src/features/tasks/components/TaskDetailSubtasksSection.tsx:160` | `from-background` | `py-1 text-xs` 行高仅 ~24–26px，**30px A 类微胶囊超高撞行** | 改用**紧凑无边框 `<=22px` 图标槽位或 flex 尾槽**（不套 30px 描边微胶囊） |
| `apps/web/src/components/workspace-sidebar/SidebarNavLink.tsx:61` | `from-sidebar-accent` | 实为 `<Kbd>` 快捷键提示；无 badge/dot 时无槽位可替，有 badge/dot 时淡出计数会丢未读可见性 | 改 flex 内联（窄侧栏隐藏或接受截断宽度），不强行做原地替换 |
| `apps/web/src/components/workspace-sidebar/SidebarTagTree.tsx:94` | `from-sidebar-accent` | **实为 Saved Views（已保存视图）而非标签树**；行内无右侧元信息可淡出，透明 2 按钮（~42px）会直接叠压视图名 | 改 **flex 尾槽** 或 **紧凑实色描边微胶囊**，避免透明叠字 |
| `apps/web/src/components/workspace-sidebar/space-tree/space-tree-row.tsx:91` | `from-sidebar-accent` | `docCount === 0` 时无数字；个位数（~10px）替换为 2 按钮（42px）会向左溢出 ~32px 盖空间名 | 改 **flex 尾槽按需显隐** 或 **紧凑实色微胶囊**（仅在宽度足够且 `>=2` 位数场景避免硬叠） |
| `apps/web/src/features/docs/BacklinksPanel.tsx:348` | `from-muted` | 无右侧元信息；`docs-wave3a-diffusion.test.tsx:242-246` 锁 `backlink-arrow-overlay` 含 `absolute` | 改 flex 尾槽（常驻留白 ~18px 或接受 hover 轻微缩窄）或紧凑角标，**同步更新 `docs-wave3a-diffusion.test.tsx:242-246`** |
| `apps/web/src/features/library/table/tag-cell.tsx:68` | `from-muted` | 依赖 `hover:bg-muted` | 紧凑微胶囊 `+` 或 flex 尾槽透明底 |
| `apps/web/src/features/docs/DocumentPropertiesGrid.tsx:166` | `from-background` | `docs-wave3a-diffusion.test.tsx:182-186` 锁删除按钮含 `absolute`、`right-0`、`bg-gradient-to-l`、`md:opacity-0` | flex 尾槽透明底 `×`（避免盖住属性值），**同步更新单测** |

> 明确排除：`packages/editor/src/core/FloatingTriggerMenu.tsx:289`（底部滚动渐隐 `bg-gradient-to-t`）与 `apps/mobile/src` 的 SVG `LinearGradient`。

---

## 四、悬浮操作胶囊统一设计规范（修订版）

彻底废弃 `bg-gradient-to-l from-<hardcoded> pl-6` 长渐层糊字方案，按场景收敛为三类形态：

1. **A 类（实色描边悬浮微胶囊，行高 ≥32px 且非窄栏文字撞车处）**：`bg-popover` + `1px` `border-border-overlay` + `shadow-[var(--elevation-control)]` + `rounded-lg` + `p-0.5 gap-0.5`（内层 `icon-xs` 24px，总高 28px，与圆角同心）。完全解耦行/卡底色；`opacity 120ms` + 轻 `scale(0.98 → 1)`；`focus-within` / `has-[[data-popup-open]]` 保持显示；两行 `line-clamp-2` 标题禁止整块施加横向 `mask-image`。
2. **B 类（原地透明槽位替换，仅限确实有等宽右侧元信息可替的行）**：`InboxQueueRowItem`、`LibraryListRowItem` 等。hover / focus-within / menu-open 时原位信息淡出、透明底操作按钮接管；**触屏 `[@media(hover:none)]` 保留双显分支**，避免丢时间或操作入口。
3. **C 类（紧凑 flex 尾槽 / ≤22px 无边框图标，用于矮行与无右槽行）**：`TaskDetailSubtasksSection`（行高 ~25px）、`SidebarTagTree`（Saved Views）、`space-tree-row`（`docCount===0` 或个位数）、`SidebarNavLink`（`<Kbd>`）、`BacklinksPanel`、`DocumentPropertiesGrid`。避免强塞 30px 胶囊超高或透明叠字撞车。

### 同步校准的表面色阶（严守跨端契约）

- 保留 `--inkade-surface-surface-active` 变量名（`skin.test.tsx:911` 要求 4 个主题块均包含）。
- `light-dimmed`（`tokens-surfaces.css:75`）**必须维持静态 hex/rgba** 并同步 `packages/core/src/theme/appearance-tokens.ts:73`，确保 `appearance-tokens.test.ts:88` 通过且不破坏 React Native 原生端颜色可用性。
- `sepia`（`tokens-surfaces.css:119`）同步下调为温和暖墨静态色（或独立语义别名 `--surface-hover` / `--surface-selected`，注意二者当前全仓尚不存在，新增须过 `check:css-tokens` 与 `skin.test.tsx`）。

---

## 五、全局待办 / 笔记 / 评论类纯文本输入框盘点（含补漏 2 处）

| 类别 | 文件 | 现状 | 建议 |
| :--- | :--- | :--- | :--- |
| `TaskComposer`（popover） | `AgendaCreatePopover.tsx:79`、`DocumentTasksPopover.tsx:177,188` | 带框 `<Input>`；`TaskComposer` 默认隐藏备注且 **`DocumentTasksPopover.tsx:188` 显式硬编码 `showNotesToggle={false}`**、L177 依赖 `data-control-family=field` | 改无框 `unstyled` 标题 + 恢复按需备注（`AgendaCreatePopover.tsx:76` 必补 `min-h-0 overflow-y-auto`），或仅日程保留微卡片、其余切 QuickCapture |
| `TaskComposer`（inline） | `DailyFocusTasksList.tsx:263`、`ProjectTasksSection.tsx:155`、`AgendaBacklogSection.tsx:279` | 带框 `<Input>` + 按需展开 `RichMarkdownComposer` 备注 | 去粗框盒子感，或按最终拍板切 QuickCapture |
| 子任务新增 | `TaskDetailSubtasksSection.tsx:281` | 独立手写裸 `<Input>` | 保持极简无框行内回车连录 |
| 任务评论框 | `TaskDetailCommentsSection.tsx:208` | 单行裸 `<Input>`（`TaskDetailCommentsSection.test.tsx:118-262` 强断言 `<input>` 与 `Enter` 行为） | 若迁移至 `RichMarkdownComposer`，须同步重写该测试契约 |
| 文档讨论框 | `InspectorAnnotationsTab.tsx:123` | 裸 `<Textarea>` | 收敛至轻量 `RichMarkdownComposer` |
| 高亮备注框（补漏） | `packages/editor/src/core/BubbleHighlightPanel.tsx:146` | 裸 `<Textarea>` | 评估是否纳入富文本统一或保持极简 |
| 批注 fallback 框（补漏） | `packages/editor/src/core/marginalia-slots.tsx:70` | 默认 fallback `<Textarea>` | 评估是否保持轻量 fallback |
| 收件箱快编标题 | `InboxInlineQuickEditPanel.tsx:34` | 无框 `<Textarea>`（正文已富文本） | 已较干净，仅统一交互细节 |
| 日程快捷编辑标题 | `AgendaTaskQuickEditor.tsx:265` | 带框 `<Input>` | 可改为无框点按编辑，减少盒套盒 |
| 移动端原生表单 | `DailyQuickAppendDock.tsx:273`、`TaskCreateSheet.tsx` 等 | RN 原生 `MobileInput` | 合理保留，统一规范 |
| 已合规富文本真源 | `QuickCaptureFormFields.tsx:169`、`QuickCapturePageContent.tsx:317`、`AgentComposerPanel.tsx:121`、`InboxTriageQuickNoteSection.tsx:208`、`ProjectMainDocumentSection.tsx:181`、`TaskDetailDrawer.tsx:211` | `borderless RichMarkdownComposer` | 保留为主入口 |

> 注：设置页 Prompt 模板、导入表单、冲突解决、导出备注、归档说明、项目摘要、Schema 字段描述等配置表单保留标准 `<Textarea>`，不纳入富文本改造。

---

## 六、上一轮优化为何漏项 & 已知边界

1. **静态测试盲区（F1）**：`skin.test.tsx:132` 只检查 `control-ui.css` 展开文本，未测 `@ctrl-ui/react/styles/theme.css:304-311` 对 `[data-skin]` 内 `--z-*` 的覆写。同根已知边界：`packages/ui/src/lib/shortcuts.ts:74` 与 `apps/web/src/features/inbox/useInboxKeyboard.ts:95` 仍将 `[role="dialog"]` 视为阻塞模态（后续可评估补 `:not([data-surface="floating"])`）；`getStackedModalZIndices(1)` 返回 `modalZIndex: 90` 撞 `--z-toast: 90`（`ToastViewport` 实际用 `z-[calc(var(--z-toast)+40)] = 130`，现实不遮挡），且被 `overlay.test.tsx:564-599` 锁定，暂不顺手改。
2. **只改布局不改表面与跨端契约（F2 / F3）**：`d37e7b6e` 批量引入 `absolute + bg-gradient-to-l`，未建浮层原语、未同步校准跨端 `appearance-tokens.ts` 与触屏双显。
3. **计划口径偏离 + 验收缺滚动容器检查（F4）**：`20f0087f` 只替换默认折叠的备注框，未验证 popover 默认视觉、360px 窄头裁切及 `overflow-y-auto` 滚动容器。
4. **缺少两条组件级护栏（F5 & 工具栏扫描）**：`ViewDisplayPopover` 未全量守卫分隔线条件与 `<sm` 隐藏项；`Menu` 缺少「单项操作不包 `⋯`」约定。
5. **治理与预算约束**：切片 1–4 均须控制在 `check:diff-budget`（≤40 生产文件 warn / ≤60 fail）内；涉及 `packages/ui` 与 UI 的切片（1/3/4）均须跑 `bun run prepare:mobile-editor` 与检查 `docs/ui-baseline/`；**严禁**修改 Tier G1 `scripts/check-css-tokens.ts`。

---

## 七、建议修复切片顺序（Plan Review 终版）

1. **切片 1（P0）**：
   - F1 选定 **方案 A**（`patches/@ctrl-ui+react@0.15.0.patch` 修改 `theme.css:304-311` + 跑 `bun install`）或 **方案 B**（`tokens.css` 显式 `:root, [data-skin]` 零 patch 替代）。
   - `MODAL_ANCESTOR_SELECTOR` 排除 `[data-surface="floating"]` / `[data-popup-kind="popover"]`；在 **`EditorPopoverSurface.tsx:48`** 统一补 `data-surface="floating"`（覆盖 `InlineLookupPopover` 与 `MarginaliaInlinePopover`）+ `AgendaAnchoredPopover.tsx:128` 补 `data-surface="floating"`；剔除 Clipper `content/` Shadow DOM 组件。
   - F1b 同步去重 **`LibraryToolbarHeader.tsx:224-229`** 与 **`table/sections.tsx:143`**。
   - 补真实浏览器 `elementFromPoint` 守卫（覆盖 4 处 `PopoverPopup + SelectPopup` 组合，确保不抽离到全局根破坏 `InkadeModalDepthContext`）。
   - 验收：`bun run test`（含 `overlay.test.tsx:455-465,564-599`、`skin.test.tsx`）+ `bun run prepare:mobile-editor` + 真实浏览器探针。

2. **切片 2（P1）**：
   - F5 `ViewDisplayPopover` 两处分隔线守卫补齐 `hasAboveWidth`、`widthControl`、`cardOpenModeControl`、`extraContent` 及 `<sm` 隐藏 `widthControl`（`sm:block`）场景。
   - `TasksHeaderBar` 隐藏空壳滑块前，先落定 **`savedViews.length === 0` 在 `list`/`board`/`agenda` 三态下唯一的新建保存视图入口**。
   - 资料库 Studio 重复按钮收口（修正路径 `apps/web/src/features/library/DocumentListView.tsx:413-436`）。
   - 6 处单项/条件退化 `⋯` 菜单处理（含 `ConnectedAgentsAndGuardrailsSection.tsx:241-267` 与 `TaskDetailSubtasksSection.tsx:86-114`；保留 `inbox-clear-read` 与 `agent-kill-switch-*` testId）。
   - 必跑回归：**全部 4 个 `view-display-trigger` E2E**（`e2e/layout-width-persistence.spec.ts:141`、`e2e/layout-craft-gates.spec.ts:714,726,934,939,944,949`、`e2e/control-ui-acceptance.spec.ts:811`、`e2e/workspace-studio.spec.ts:549`、`e2e/unified-ux-overhaul.spec.ts:253,282,283,293`）+ 单测（`tasks-components-interactions.test.tsx`、`tasks-remediation.test.tsx:168`、`tasks-wave3-closeout.test.tsx:173`、`library-golden-combo.test.tsx:307`、`library-views.test.tsx:371`、`router/route-views.test.tsx:1031`、**`settings-loop2-polish.test.tsx:287-325`**）。

3. **切片 3（P1）**：
   - F3 `light-dimmed` 保持静态 hex/rgba 并同步 `packages/core/src/theme/appearance-tokens.ts:73`（过 **`appearance-tokens.test.ts:88`**）；`sepia` 同步调浅（保留变量名过 `skin.test.tsx:911`）。
   - F2 按 A/B/C 三类重写 11 处 `bg-gradient-to-l`：重点修正 `TaskDetailSubtasksSection`（≤22px 紧凑槽位）、`TaskItemRowActions`（`compact` + `sm:` + `has-[[data-popup-open]]`）、`LibraryGridCard`（`pinned-indicator` testid 去留 + 窄卡防盖标题）、`SidebarTagTree`/`space-tree-row`/`SidebarNavLink`/`BacklinksPanel`（flex 尾槽防叠字）、`InboxQueueRowItem`/`LibraryListRowItem`（保留 `[@media(hover:none)]` 双显）。
   - 同步更新全部锁定测试（6 个 `bg-gradient-to-l` 单测 + `library-wave3a-diffusion.test.tsx:75-89,121-136` + `LibraryListRowItem.test.tsx:136-147` + `docs-wave3a-diffusion.test.tsx:182-186,242-246`）。
   - 验收：`bun run test` + **`bun run test:e2e:a11y`** + **`e2e/control-ui-acceptance.spec.ts`** / `craft-wiring-invariants.spec.ts` / `uiux-craft-gates.spec.ts` + **`bun run prepare:mobile-editor`** + `docs/ui-baseline/`。

4. **切片 4（P1）**：
   - 先拍板 `TaskComposer` 最终形态（含 `DocumentTasksPopover.tsx:177,188`、评论/讨论框及 `BubbleHighlightPanel.tsx:146` / `marginalia-slots.tsx:70` 边界）。
   - `AgendaCreatePopover.tsx:66-77` 修复窄头裁切并**必补 `min-h-0 overflow-y-auto`**，实测 `Esc` / `Enter` 与 WCAG 2.4.7 可见焦态。
   - 同步更新 **`TaskComposer.test.tsx:229-243`**、`TaskDetailCommentsSection.test.tsx:118-262`、`DocumentTasksPopover.test.tsx`、`agenda-kernel.test.tsx`；若有 i18n 改动则同步 `zh-CN`/`en-US` 并跑 `bun run check:i18n`；验收必跑 **`bun run prepare:mobile-editor`** 与核查 `docs/ui-baseline/`。
