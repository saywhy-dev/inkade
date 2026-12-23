# Inkade V8.1 看板全高泳道与视图切换零跳动改造计划

> **状态**：待确认开工（Unified Execution Blueprint）  
> **范围**：合并「三大看板全高泳道重构」+「全站视图切换器 Zero-Shift 零跳动改造（5 处）」+「`WorkspaceTabStrip` 层级与侧栏 `localStorage` 缓存收口」+「自动化几何门禁与多轮浏览器视觉验收」。

---

## 1. 背景、问题与 E2E 契约基线

1. **三大看板「矮盒截断 + 悬空滚动条 + 半屏黑洞」**
   - `apps/web/src/components/AppShell.tsx`（L1039–L1074）将 `/tasks`、`/daily`、`/library`（Studio 模式）放进普通内容流 `<ScrollArea>`；而 [`TasksBoardView.tsx`](../packages/views/src/views/TasksBoardView.tsx#L233)（`min-h-[200px]` + `items-start`）、[`LibraryBoardMode.tsx`](../packages/views/src/views/library/LibraryBoardMode.tsx#L224)（`min-h-[220px]`）及 [`KanbanColumn.tsx`](../packages/ui/src/patterns/kanban/KanbanColumn.tsx#L88) / [`OutlineKanbanBoard.tsx`](../packages/ui/src/patterns/OutlineKanbanBoard.tsx#L307)（`min-h-[280px]`）按内容高度收缩列高，造成横向滚动条拦腰浮在屏幕上半部，下方占屏 60% 呈空洞；且 6 列强塞触发横向裁切，4 个空列堆砌“拖拽待办到此列”占位盒与常驻输入框。
2. **视图切换器与面板「双向跳动」**
   - [`DocumentListView.tsx`](../packages/views/src/views/DocumentListView.tsx#L252-L589) 用两个独立 `return` 渲染两套 `<PageHeaderSlot>` 与 `<LibraryViewSwitcher>`；切入/切出 `list` 导致 React 整树卸载重建，同时顶栏左右控件暴涨暴跌（类型分段器 / 搜索 / 排序 / 属性模板 / 上传 PDF 瞬间进出顶栏），在窄屏下触发折行直接把切换器从鼠标下方扯走；另外 4 处同源跳动分布在 `TasksFilterBar`、`DailyOutlineView`/`DailyHeaderBar`、`DocumentHeaderBar`、`InboxView`。
3. **顶部 3 层 Chrome 挤压与侧栏历史缓存**
   - `WorkspaceTabStrip` 渲染在 `<TopHeaderBar>` 与筛选条之间造成 3 层堆积与命名分裂（`待办中心` / `全局待办中心` / `任务`）；浏览器保留的 `localStorage["inkade:pane:sidebar"] = 228` 覆盖了新代码 `defaultWidth: 244`，导致真实用户仍看到 `Personal Knowledg...` 截断。
4. **必须无损保留的 E2E 契约**：
   - `data-testid="tasks-board-view"`、`data-board-column="priority:p1"`、`data-testid="board-column-draft|done"`、直接可见的 `按优先级` 切换按钮、`过滤标题、摘要或标签…` 占位符、根节点持久化挂载 `input[accept=".pdf,application/pdf"]`、侧栏宽度限制 `210px–248px`、以及既定白名单文案（`"Inbox"`、`"Library"`、`"Threads"`、`"Today · 今日"`、`"全局待办中心"` 等）。

---

## 2. 分阶段执行方案（Phase 1 → Phase 5，按阶段提交）

### Phase 1：全高视口管道、Tab 栏层级修复与侧栏宽度缓存收口

- **涉及文件**：
  - `apps/web/src/components/AppShell.tsx`
  - `apps/web/src/components/AuthGate.tsx`
  - `apps/web/src/components/WorkspaceTabStrip.tsx`
  - `apps/web/src/components/workspace-sidebar/SidebarWorkspaceMenu.tsx`
  - `packages/i18n/src/locales/zh-CN.ts`、`en-US.ts`
- **具体改造**：
  1. **打通全高视口通道**：将 `/tasks`、`/daily`、`/library`、`/spaces/$spaceId` 等支持全高泳道或局部滚动的路由统一按确定高度容器托管（`<main className="flex min-h-0 flex-1 flex-col overflow-hidden">`），列表/阅读视图在视图内部管理各自 `<ScrollArea>`，看板视图通过 `flex-1 min-h-0` 完整接管剩余高度至视口底边，消除外层双滚动条与高度断链。
  2. **上移 `WorkspaceTabStrip` 层级并统一页签口径**：将 `<WorkspaceTabStrip>` 上移至 `<TopHeaderBar>` **上方**（形成标准的「窗口标签行 → 当前页顶栏 → 页面控制/画布」自然秩序）；精简顶级视图标签名称保持与侧栏一致（`tabs.tasks` 统一并保留 `check:i18n` `zh-CN`/`en-US` 对称）。
  3. **侧栏旧宽度缓存兜底与搜索文案收口**：保留 `defaultWidth: 244`（满足 `210–248px` E2E 门禁），并在读取旧 `inkade:pane:sidebar` 时将历史默认值 `228` 自动升迁或下限保护至 `244px`（同步 `AuthGate.tsx` 读取逻辑）；将侧栏检索触发器窄态占位文案或布局优化，确保在 `244px` 下 `Personal Knowledge Hub` 与搜索框零截断。
- **阶段提交**：`feat(v8.1-p1): pass full-height shell viewport, elevate tab strip, and guard sidebar width`

### Phase 2：Tasks 看板全高泳道重构（4 列精简 + 静默空列 + 按需新增）

- **涉及文件**：
  - `packages/views/src/views/TasksView.tsx`
  - `packages/views/src/views/TasksBoardView.tsx`
  - `packages/i18n/src/locales/zh-CN.ts`、`en-US.ts`（如有新增日程合并列名如 `tasks.bucketUpcoming` / `即将到来`）
- **具体改造**：
  1. **全高弹性轨道**：`TasksView` 根容器改为 `flex h-full min-h-0 w-full flex-col`；`viewMode === "board"` 时 `tasks-body-container` 采用 `flex min-h-0 flex-1 flex-col` 直传 `TasksBoardView`。
  2. **线性全高泳道结构**：轨道使用 `flex min-h-0 flex-1 items-stretch gap-2.5 overflow-x-auto pb-2`（横向滚动条永久锁在窗口最底边）；每列 `<section>` 采用 `flex h-full min-h-0 min-w-[260px] flex-1 flex-col rounded-xl bg-muted/20 p-2`，配 sticky 列头与内部独立纵向滚卡片容器 `min-h-0 flex-1 overflow-y-auto pr-0.5`。
  3. **按日程默认收敛为 4 主列**（1440px 下 `flex-1` 100% 铺满零横向裁切）：
     - **`已过期`**：仅当 `overdue.length > 0` 时在最左侧展示，0 逾期自动隐藏不占死列；
     - **`今天`**：合并今日待办（含今日/今晚提示徽标）；
     - **`即将到来`**：合并原 `明天` / `本周` / `未来规划`，卡片保留具体日期徽标（仍支持跨列拖拽改期）；
     - **`随时待办`**：无日期待办；
     - *（按优先级分组模式继续保留 `P1–P4 / 无优先级` 全 5 列与 `data-board-column="priority:p1"` E2E 契约。）*
  4. **空列静默 + 按需展开新建**：删除常驻 6 个 `<Input />`+`+` 底部表单以及静态 `"拖拽待办到此列"` 大框；空列仅显示简洁列头计数，真实拖拽经过 `isOver` 时高亮落点框 `ring-1 ring-primary/45 bg-primary/[0.05]`；列头与卡片列表末尾提供轻量 ghost `+` / `+ 添加待办` 按钮，点击才原地展开并聚焦输入框，`Esc`/提交/空内容失焦收起。
- **阶段提交**：`feat(v8.1-p2): rebuild Tasks board with full-height swimlanes and 4-column schedule`

### Phase 3：Library 看板与 Daily 看板同源全高泳道升级

- **涉及文件**：
  - `packages/views/src/views/DocumentListView.tsx`
  - `packages/views/src/views/library/LibraryBoardMode.tsx`
  - `packages/views/src/views/DailyOutlineView.tsx`
  - `packages/ui/src/patterns/OutlineKanbanBoard.tsx`
  - `packages/ui/src/patterns/kanban/KanbanColumn.tsx`
- **具体改造**：
  1. `DocumentListView`（Board 模式）与 `DailyOutlineView`（Kanban 模式）在看板态下将全高 `min-h-0 flex-1` 容器完整传递给看板组件（其余列表/阅读/大纲流保留内部 `<ScrollArea>`）。
  2. `LibraryBoardMode`（L222 / L477）升级为 `items-stretch flex-1 min-h-0` 全高泳道与列内独立纵向滚动，保留 `data-testid="board-column-${column.value}"`。
  3. `OutlineKanbanBoard`（L307）与 `KanbanColumn`（L88）移除 `min-h-[280px]` 矮盒与静态虚线空列文字占位盒，升级全高泳道、拖拽高亮与按需展开添加框。
- **阶段提交**：`feat(v8.1-p3): upgrade Library and Daily boards to full-height swimlanes`

### Phase 4：全站 Zero-Shift Chrome（视图切换零跳动重构，5 处全覆盖）

- **4A. `packages/views/src/views/DocumentListView.tsx`（核心零跳动改造）**：
  - 合并 Studio 分支（L252–L549）与分屏列表分支（L551–L727）为**单一持久外框与唯一 `<PageHeaderSlot testId="library-header">`**；
  - 顶栏严格恒定：`title` 固定只放 `{libraryTitleHeading}`，`actions` 跨 4 视图永远保持同一组件树 `[LibraryViewSwitcher compact] → [ViewDisplayPopover] → [更多菜单(属性模板/上传PDF/保存视图)] → [新建文档]`，滑块切换连续不重建、`0px` 位移；
  - 永久挂载 `<input accept=".pdf,application/pdf" ... />` 在组件根节点保障 PDF E2E 用例；
  - 统一的次级过滤控制栏固定位于 `<PageHeaderSlot>` 正下方，收纳 `搜索 (过滤标题、摘要或标签…)`、`类型 (全部/文章/剪藏/大纲)`、`排序 (最近更新 ↓)`，在 `list` 模式自然停靠左栏、`grid/table/board` 模式水平铺开而不瞬移进顶栏。
- **4B. `packages/views/src/views/tasks/TasksFilterBar.tsx` + `TasksHeaderBar.tsx` + `TasksBoardView.tsx`**：
  - `TasksFilterBar` 跨 `清单 / 看板 / 日程` 恒定输出 `[搜索] [筛选]   [全部|未完成|已完成]`，不因切换看板或日程而被右侧新插入的分段器挤跑；
  - `[按日程分桶 | 按优先级]` 移至 `TasksBoardView` 顶部轻量泳道条左侧直接呈现（既保留 E2E 直接点击 `"按优先级"` 的契约，又避免筛选条来回跳动）；
  - 移除 `TasksHeaderBar` 内易引起口径误解的 `3/5 · 60%` 裸数字。
- **4C. `packages/views/src/views/DailyOutlineView.tsx` + `DailyHeaderBar.tsx`**：
  - 保持顶部横幅与主体切换基准平滑对齐；`ViewDisplayPopover` 顶部布局切换段锁定置顶不随子选项变化跳动。
- **4D. `packages/views/src/views/document-detail/DocumentHeaderBar.tsx` + `packages/views/src/views/InboxView.tsx`**：
  - `DocumentHeaderBar` 将最右侧主操作锚定（`Aa` / `编辑·完成` / `•••`），编辑辅助按钮放在独立前置集群以免自移位；
  - `InboxView` 合并 `isEmptyInboxZero` 双 `return` 为单壳 `<PageHeaderSlot>`，归零态禁用已读清理而非重建顶栏。
- **阶段提交**：`feat(v8.1-p4): eliminate view-switcher chrome layout shifts across workspace views`

### Phase 5：几何/零跳动自动化门禁、8 项检查与浏览器多轮视觉复审

- **新增 E2E 几何与稳定性门禁（`e2e/v8-ux-craft-gates.spec.ts`）**：
  1. **Zero-Shift Switcher Gate**：在 `/library` 与 `/spaces/spc_research`（`1440×900` 与 `390×844`）连续切换 `list → grid → table → board → list`，校验 `LibraryViewSwitcher` 外框 `|dx| <= 1 && |dy| <= 1`；
  2. **Full-Height Swimlane Gate**：在 `/tasks` 看板（`1440×900`）校验泳道底距视口底空洞 `<= 40px`、空闲态无 4+ 常驻空白 `<input>` 框、默认按日程无横向溢出半截列。
- **工程门禁全过**：
  - `bun run check:licenses`
  - `bun run check:i18n`
  - `bun run check:motion`
  - `bun run lint`
  - `bun run typecheck`
  - `bun run build:web`
  - `bun test`
  - 全量 `bun run test:e2e`
- **浏览器多轮视觉自循环**：重采 Light/Dark `1440×900`、Laptop `1280×800`、Mobile `390×844` 完整截图，由只读独立视觉审计（`gemini-4-hydrogen` / `xhigh`）核验并迭代至 `VERDICT: PASS`。
- **阶段提交**：`test(v8.1-p5): add zero-shift and full-height swimlane E2E gates and QA polish`
