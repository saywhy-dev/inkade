# Inkade 全局导航架构审计与设计文档

> **状态**：已定稿（已融合全仓 5 模块只读审计与业界标杆 UX 调研结论，对应 OpenSpec 提案 `unified-global-navigation-architecture`）
> **覆盖范围**：Web（`apps/web`）、Desktop 壳（`apps/desktop`）、Mobile（`apps/mobile`）
> **核心目标**：终结全站“单向深潜、跳走回不来、回来丢上下文”的结构性导航断点，以**壳层单一事实源与单点出口**一次性建立统一的 **探索—钻取—回溯（Explore → Drill-down → Return）** 导航体系，禁止按页面打补丁。

---

## 1. 底层问题诊断

Inkade 是一个**网状知识库 + 多视图工作台**，用户在产品内最高频的交互循环是：

```text
扫览集合/关系（看板、表格、任务、收件箱、图谱、今日大纲、⌘K）
  → 钻入某个实体（看一眼、改几句、顺着双链/任务再跳一跳）
  → 立刻退回上一个工作上下文，在原位置继续浏览
```

但当前全站壳层只提供了两样导航能力：
1. **左侧边栏**：面向「切换顶层模块」，每次点击都是重新进入模块（且常丢弃原筛选参数）；
2. **页面内面包屑**：只表达「静态数据归属」（如 `所属空间 / 文档标题`），不表达「动态导航来路」。

由此衍生出 5 类全局同构断点：
- **断点 A — 缺少应用级历史回溯原语**：`TopHeaderBar` 无全局 `←` `→`，全局快捷键无 `⌘[` / `⌘]` / `Alt+←/→`，Tauri 桌面壳无浏览器导航栏，导致桌面端跨页跳转几乎全部变成单向死胡同。
- **断点 B — 返回按钮硬编码或语义错位**：文档页桌面端无返回按钮、移动端硬编码回裸 `/library`；设置页「返回工作区」和 `Esc` 硬编码 push `/daily` 造成历史循环；项目详情返回按钮文案写死“返回项目列表”但实际 pop 回任意来源。
- **断点 C — 上下文与位置恢复严重碎片化**：`useWorkspaceListReturnRestore` 仅覆盖 3 个列表且内存易失；大量整页入口绕过快照记录；Tasks 详情抽屉、Project Tab、Inbox 键盘选中项、Daily 焦点节点、Graph 相机与文档阅读位置均未闭环。
- **断点 D — SidePeek 与 Split 机制分裂且存在状态泄露**：`SidePeekDrawer` 为纯内存单槽且仅支持 Document，内部二次跳转改主路由却不关闭抽屉；Library 内嵌 Split 与全局 WorkspaceSplitPane 并存且行为不一致。
- **断点 E — 移动端与 Web 导航心智脱节**：冷启动深链在 bootstrap 阶段被提前清空；文档内多跳用 `setParams` + 内存 trail 绕过系统返回与 flush；多处 `router.push("/(tabs)/...")` 叠出重复 Tabs 栈。

---

## 2. 全站导航断点审计清单（现状证据）

### 2.1 P0（阻断级：必须首批止血）

| 编号 | 模块 | 断点描述 | 代码位置 |
|---|---|---|---|
| **P0-1** | Shell / Desktop | 全局无 `←` `→` 历史按钮、无 `⌘[`/`⌘]`/`Alt+←/→` 快捷键；Tauri 桌面壳无浏览器导航栏与 Rust 侧导航命令，桌面端跨页后无统一回退路径 | `apps/web/src/components/TopHeaderBar.tsx:68-196`<br>`apps/web/src/components/shell/ShellShortcutsBridge.tsx:111-170`<br>`apps/desktop/src-tauri/src/lib.rs:250-285,372-390` |
| **P0-2** | Docs | 全页文档桌面端无返回入口；移动端返回箭头及错误态硬编码 `openLibrary()` 丢弃来路与筛选；面包屑仅显示所属空间 | `apps/web/src/features/docs/DocumentHeaderTitle.tsx:64-101`<br>`apps/web/src/features/docs/document-detail-view-props.ts:48`<br>`apps/web/src/features/docs/DocumentDetailView.tsx:444` |
| **P0-3** | Settings | 「返回工作区」与 `Esc` 硬编码 push `/daily`，丢失来路且造成 `原页 → 设置 → /daily → 设置` 历史循环；子分区切换全部 push 污染历史栈 | `apps/web/src/components/shell/WorkspaceLayout.tsx:247`<br>`apps/web/src/pages/settings/SettingsLayout.tsx:231-265`<br>`apps/web/src/pages/settings/SettingsNavAction.tsx:67-76` |
| **P0-4** | SidePeek | `SidePeekDrawer` 内部点双链/反链/任务/标签会直接改主路由，但抽屉不随路由变化关闭，导致主视图换页而旧文档仍悬浮 | `apps/web/src/features/shell/SidePeekDrawer.tsx:29-47`<br>`apps/web/src/features/docs/DocumentDetailView.tsx:159-161`<br>`apps/web/src/features/docs/DocumentDetailStage.tsx:52-73` |
| **P0-5** | Tasks | 打开任务详情抽屉只写本地 `detailTaskId` 不写 URL `taskId`，从任务跳关联文档/项目后返回必丢抽屉与选中上下文 | `apps/web/src/features/tasks/useTasksWorkspace.ts:114-121,163-176` |
| **P0-6** | Search / ⌘K | 搜索命中三类落点错误：任务丢 `taskId`、空间命中误跳 `/library`、普通大纲节点丢 `nodeId` | `apps/web/src/components/command-palette/useCommandPaletteHandlers.ts:73-106` |
| **P0-7** | Mobile | 冷启动带凭据 + 深链/Android 分享时，`AppRuntimeBootstrap` 在 `setConnectionReady` 前清空 `pendingDeepLink`，深链永久丢失并落回 Daily | `apps/mobile/app/_layout.tsx:111-131`<br>`apps/mobile/app/+native-intent.tsx:44-71` |

### 2.2 P1（体验断裂级：主链路高发）

| 编号 | 模块 | 断点描述 | 代码位置 |
|---|---|---|---|
| **P1-1** | Shell / Tabs | 桌面 Workspace Tabs 切换与关闭都 push 路由，文档路由又自动开新 Tab，与浏览器后退栈互相污染 | `apps/web/src/components/shell/WorkspaceTabStrip.tsx:117-125,218,255` |
| **P1-2** | Library / Spaces | 右键 Open、HealthAudit、PDF 上传打开、Space Overview/Collaboration/Guidance、SidePeek 转全页均绕过 `recordWorkspaceListSnapshot`，返回丢滚动与焦点 | `apps/web/src/features/library/useLibraryDocRowActions.ts:118`<br>`apps/web/src/features/library/DocumentListView.tsx:233,340`<br>`apps/web/src/features/spaces/SpaceOverviewDrawer.tsx:338-347`<br>`apps/web/src/features/spaces/SpaceCollaborationTab.tsx:122-136` |
| **P1-3** | Docs | 文档内所有二次跳转（双链/反链/任务/属性/标签）及历史版本审阅均不保存阅读滚动位置；历史审阅卸载正文，关闭后滚回顶部；Wikilink 丢弃 `#fragment` | `apps/web/src/features/docs/DocumentWorkspaceHost.tsx:78-112`<br>`apps/web/src/features/docs/DocumentDetailView.tsx:262-280`<br>`apps/web/src/features/docs/useDocumentMirrorAndLinks.ts:63-80` |
| **P1-4** | Tasks | `TaskDetailDrawer` 点击关联文档触发双重 `router.navigate`；`TaskDetailHeader` 正常态无返回按钮、空间名不可点、非项目任务 `onJumpToContext` 不可达 | `apps/web/src/features/tasks/TaskDetailDrawer.tsx:504-507`<br>`apps/web/src/features/tasks/TaskDetailHeader.tsx:224-239` |
| **P1-5** | Projects | `ProjectDetailView` 返回按钮文案写死“返回项目列表”却 pop 回任意来源；`activeTab` 不进 URL，从 Overview 进文档再返回被重置回 Tasks | `apps/web/src/features/projects/ProjectDetailView.tsx:103,265,282-284` |
| **P1-6** | Inbox | 键盘/自动选中 `item` 受 `urlState?.item !== undefined` 门控不落 URL；`unreadOnly` 本地态；队列虚拟列表无返回滚动恢复 | `apps/web/src/features/inbox/useInboxUrlState.ts:121-129`<br>`apps/web/src/features/inbox/useInboxTriage.ts:380`<br>`apps/web/src/features/inbox/InboxQueuePane.tsx:265-279` |
| **P1-7** | Daily | `focusRootId`/`highlightedNodeId`/滚动不持久；切日期不保留 `view` 参数；Daily 任务抽屉未传 `onJumpToContext` 导致项目 chip 缺失 | `apps/web/src/features/daily/useDailyPreferencesAndUi.ts:66-71`<br>`apps/web/src/features/daily/DailyOutlineView.tsx:173-222` |
| **P1-8** | Graph | 跳文档返回后 Sigma 相机缩放/平移、`scopeExpanded`、`layoutVersion` 全丢；自定义实体“打开主入口”为空操作；右键“分栏打开”在移动端失效 | `apps/web/src/pages/GraphPage.tsx:202-214,382-385`<br>`apps/web/src/pages/graph/graph-navigation.ts:9-18` |
| **P1-9** | Search / Trash / Agents | ⌘K 关闭即清空查询与筛选；Trash 无预览、恢复后无直达闭环；Agent 审批打开文档不传 `nodeId` 锚点且 `ActiveAgentActivityBadge` 不可点击 | `apps/web/src/components/command-palette/useCommandPaletteState.ts:50-52`<br>`apps/web/src/pages/TrashPage.tsx:388-397`<br>`apps/web/src/features/inbox/InboxDetailPane.tsx:219-225`<br>`apps/web/src/components/top-header/ActiveAgentActivityBadge.tsx:43-54` |
| **P1-10** | Mobile | 文档内多跳用 `setParams` + 内存 trail，Android 硬件键/iOS 侧滑绕过 trail 与 flush；多处 `router.push("/(tabs)/...")` 叠出重复 Tabs 栈；文档页缺可点空间面包屑；Library `spaceId` 存在清掉后切视图复活 Bug | `apps/mobile/src/editor/useDocumentDetailController.ts:150-210`<br>`apps/mobile/src/features/library/useLibraryTabState.ts:131-140`<br>`apps/mobile/src/editor/DocumentReaderChrome.tsx:175-265` |

### 2.3 P2（一致性与打磨项）

- **SpaceHub 缺层级面包屑**：子空间在侧栏呈树状，但进入子空间后 `SpaceHubHeader` 与 `TopHeaderBreadcrumb` 仅显示当前空间名，无法一键回父空间（`SpaceHubHeader.tsx:63,88-91`、`TopHeaderBreadcrumb.tsx:141-151`）。
- **Library 键盘与鼠标语义分裂**：全宽列表鼠标点击走整页，但 `j/k` 写 `?doc=` 强制进入 Split 预览（`library-keyboard.ts:78-90`）；`boardGroupByField` 与表格列配置仅存本地 state（`useLibraryViewState.ts:56-100`）。
- **多宿主 DOM 选择器串扰**：`InspectorOutlineTab` / `InspectorAnnotationsTab` 用全局 `document.querySelector('[data-slot="document-canvas"]')`，在 Split + Peek 并存时会滚动错文档。
- **零散细节**：Settings `q` 参数被忽略（`SettingsPage.tsx:72-88`）；Trash 路由 tab 标题为 `tabs.untitled`（`router.tsx:361`）；Mobile PDF 深链丢 `page` 参数（`app/doc/[docId].tsx:29-42`）。

---

## 3. 目标导航架构：四层统一原语

遵循 **零兼容策略** 与 **职责分离原则**：不再在各个页面手写零散返回逻辑，而是通过 **4 个壳层统一原语** 覆盖全站。

```mermaid
flowchart TB
  subgraph L1["1. 应用级历史栈 (AppHistoryService)"]
    H1["TopHeaderBar 全局 ← / →"]
    H2["快捷键 ⌘[ / ⌘] / Alt+←→ (含 Tauri)"]
    H3["Workspace Tabs 切换走 replace 解耦"]
  end

  subgraph L2["2. 来源感知返回契约 (NavigationOrigin)"]
    O1["归属面包屑 (Location: Space/Doc)"]
    O2["来源返回 (Trail: navigateBackOrFallback)"]
    O3["Settings / Detail / Error 统一收口"]
  end

  subgraph L3["3. 上下文恢复层 (URL + Snapshot)"]
    S1["主筛选/选中项/Tab/TaskId 进 URL"]
    S2["sessionStorage 滚动/焦点/阅读位/Graph相机"]
  end

  subgraph L4["4. 轻重分流层 (Full vs SidePeek vs Split)"]
    P1["集合工作台默认分流规则"]
    P2["URL 驱动 SidePeek (支持多实体 + 自动收口)"]
  end

  L1 --> L2 --> L3 --> L4
```

### 3.1 原语一：应用级历史服务（`AppHistoryService`）

- **单一实现**：在 `apps/web/src/features/shell/app-history.ts` 建立统一历史管理，基于 TanStack Router history 维护内存级历史条目索引（记录 `{ path, title, kind, timestamp }`，上限 50 条）：
  - `canGoBack` / `canGoForward`、`backLabel` / `forwardLabel`（用于 Tooltip，如「返回 知识库」「前进 Interview Notes」）；
  - `goBack()` / `goForward()`。
- **壳层入口**：
  - 在 `TopHeaderBar` 最左侧（侧栏展开按钮旁）统一渲染紧凑的 `←` `→` 按钮组（桌面端常驻，窄屏在非根页面显示 `←`），禁用态低透明度保持视觉克制（符合 Inkade Calm UI 原则）。
  - 在 `ShellShortcutsBridge` 注册全局快捷键：`⌘[` / `⌘]`（macOS）与 `Alt+←` / `Alt+→`（通用），并在 `workspace-shortcuts-registry.ts` 注册可发现条目。
  - **Tauri 桌面端**：在 `apps/desktop/src-tauri/src/lib.rs` 菜单栏/窗口快捷键透传或直接由 WebView 响应 `⌘[` / `⌘]`，确保无浏览器 chrome 时体验与浏览器/Linear/Obsidian 一致。
- **与 Workspace Tabs 解耦规则**：
  - 切换已有 Tab、关闭 Tab 触发的路由同步一律使用 `replace: true`，**不向后退栈压入“切 Tab”噪音**；
  - 执行 `goBack()` / `goForward()` 时，Tab 条仅高亮匹配的已有 Tab（或更新当前 Tab 指针），**绝不自动新开 Tab**。

### 3.2 原语二：位置（Location）与来路（Trail）语义分离

明确两条铁律，不再混淆面包屑与返回：
1. **面包屑永远表达静态归属（Location）**：
   - 文档页：`[父空间 /] 所属空间 / 文档标题`（支持子空间多级链，点空间去 `/spaces/$spaceId`）。
   - 项目页：`所属空间 / 项目名`。
   - 空间页：`父空间 / 当前空间`（有 `parentId` 时）。
2. **返回动作永远表达动态来路（Trail）**：
   - 全局返回由顶栏 `←` 统一承担；详情页（文档、项目、设置、错误态）不再各自硬编码 `openLibrary()` 或 `/daily`。
   - 统一封装 `navigateBackOrFallback(router, fallback)`：
     - 有应用内同源历史（`canGoBack`）→ `router.history.back()`；
     - 无历史（冷启动直链 / 刷新后 / 外部链接进入）→ 执行语义化兜底：
       - 文档 → 所属空间 `/spaces/$spaceId`（无空间则 `/library`）；
       - 项目 → `/projects`；
       - 任务 → `/tasks`；
       - 设置 → `/daily`（或 `defaultHomeView`）。
   - **设置页（`/settings/*`）专项规则**：
     - 进入设置前记录 `settingsReturnTarget`（来源 `pathname+search`）；
     - 设置子分区切换全部改为 `replace: true`，不再污染历史栈；
     - 点击「返回工作区」或 `Esc` 时，优先 `navigateBackOrFallback` 回到进入设置前的真实页面（如正在编辑的文章或看板），彻底消灭 `/daily` 历史循环。

### 3.3 原语三：URL 状态契约 + 持久化上下文快照

划分清楚“哪些必须进 URL（可刷新、可分享、可回退）”与“哪些进 `sessionStorage` 快照（瞬态视口恢复）”：

| 模块 | 必须进 URL（`replace: true`） | 进 `sessionStorage` 快照（`RouteContextSnapshot`） |
|---|---|---|
| **Library / SpaceHub** | 现有筛选/排序/视图/`doc`/`surface`/`tab` + 补齐 `boardGroup` | 滚动 `scrollTop`、触发行/卡片 `anchorId`（**所有**整页出口统一走单点 helper 记录，消除漏记） |
| **Docs** | `nodeId`、`heading`、`comment`、`page`、`annotation`、`reviewDiff` + 补齐 `review`（历史审阅态） | 按 `docId` 记录阅读容器 `scrollTop` 与 `activeHeadingSlug`；历史审阅开关与后退返回自动恢复 |
| **Tasks** | 现有筛选/视图 + **打开抽屉必写 `taskId`** + `viewId`（保存视图）+ Agenda `date` | 虚拟列表 `scrollTop`、聚焦 `taskId`、看板横向 `scrollLeft` |
| **Projects** | 列表筛选 + 详情补齐 **`tab`（tasks / overview）** | 项目列表 `scrollTop`/`anchorId`、Overview `scrollTop` |
| **Inbox** | `tab`/`q`/`filter` + **所有选中方式（含自动/键盘 j-k）同步 `item`** + 补齐 `unreadOnly` | 虚拟队列 `scrollTop` / `scrollToIndex` |
| **Daily** | 日期路径 + 切日期**保留 `view`** + 可选 `nodeId` | 按日期记录大纲 `scrollTop`、`focusRootId`、右栏滚动位置 |
| **Graph** | 现有筛选 + `selectedNodeId` | Sigma 相机 `{ x, y, ratio }`、`scopeExpanded`、`layoutVersion` |
| **⌘K 搜索** | —（瞬态面板） | 内存/session 保留最近一次 `query / scopeLock / tag`（可一键清空，重开保留上次上下文） |

> **关键约束**：`useWorkspaceListReturnRestore` 升级为 `sessionStorage` 支撑的通用 `RouteContextSnapshotStore`（LRU 上限 48 条），按 `pathname + search` 或实体键恢复，避免内存 Map 丢状态；并且**所有**打开详情的入口必须经过统一的 `openEntityWithSnapshot(...)` 出口，禁止业务组件裸调 `navigation.openDocument` 绕过快照。

### 3.4 原语四：重跳转 vs 轻查看分流矩阵与 SidePeek 升级

#### 1. 四种展示容器的边界定义
- **Full Page（整页路由）**：深度阅读、长文写作、完整编辑与沉浸审阅。
- **SidePeek（右侧抽屉预览）**：在集合工作台或引用关系中**看一眼、改两句、做轻量 triage**，不离开当前上下文。
- **Split（分栏对照）**：需要同时看两份内容（如对照阅读、列表+预览连续过卡片）。统一收口“Library 内嵌 Split”与“全局右侧 SplitPane”的交互边界：列表模式内嵌 Split 仅作 Master-Detail 浏览，全局 Split 仅作跨文档双栏对照，两者在 `<1440px` 互斥且遵循现有 `INKADE_BREAKPOINTS` 工艺不变量。
- **Inline Drawer / Popover（轻量内嵌）**：仅用于局部属性或单日事件快编（如 Agenda Popover）。

#### 2. 全站入口分流矩阵（目标规则）

| 入口场景 | 默认点击（Primary Click） | 修饰键 / 显式动作 | 说明 |
|---|---|---|---|
| **Library — 列表（Split 开）** | 右侧内嵌 Split 预览（`?doc=`） | `Alt+Click` → SidePeek；`⌘+Click` → 全局 Split；标题展开 → 全页 | 修复 `j/k` 在全宽列表下强制开 Split 的不一致：全宽下 `j/k` 仅移动焦点，`Enter` 打开、`Space` 触发 SidePeek |
| **Library — 看板 / 网格 / 表格** | **默认单击进全页**（保护长文 Calm UI 沉浸阅读，靠顶栏 `←` / `⌘[` 秒回原位恢复滚动筛选）；视图设置提供轻量偏好 **`卡片打开方式：全页 / 侧边预览`** | `Space`（聚焦快览）/ `Alt+Click` / 卡片 Peek 按钮 → **SidePeek**；`⌘+Click` → 全局 Split | 吸收 Notion 教训：不强行把长文塞进窄抽屉引起视觉噪音，同时给重度看板 Triage 用户提供一键切 SidePeek 优先的偏好开关 |
| **Library — 高亮模式** | **SidePeek 定位批注** | 展开全页 → `/docs/$docId?comment=...` | 逐条扫览高亮不跳离流 |
| **SpaceHub — 概览/协作/Guidance 文档** | **SidePeek** | 展开全页（记快照） | 保留空间上下文 |
| **Docs — 双链 / 反链 / 相关笔记 / 属性关联** | 单击 → 全页（记原文档滚动位，顶栏 `←` 一键回原位） | `Alt+Click` / Peek 开关 → **SidePeek**；`⌘+Click` → 全局 Split | 修复 Wikilink `#fragment` 解析；`RelatedNotes` 接入 Peek 开关 |
| **Docs — 嵌入任务 / 任务 Popover** | **SidePeek / TaskDetailDrawer**（不离开当前文章） | 展开至 `/tasks?taskId=...` | 写文章时看/改任务不断流 |
| **Tasks — 列表/看板/日历点任务** | 右侧 `TaskDetailDrawer`（**同步写入 `?taskId=`**） | — | 修复刷新/后退丢失任务上下文 |
| **Tasks — 任务内关联文档** | **SidePeek**（主操作） | 显式“全页打开”（修复双重 navigate） | 看参考文档不关任务抽屉 |
| **Projects — Overview 主文档/关联文档/Guidance** | **SidePeek**（主操作） | 展开全页（URL 保留 `tab=overview`） | 审阅项目文档不丢 Overview |
| **Daily — 今日创建 / 继续上次 / 大纲引用 / 任务关联文档** | **SidePeek**（主操作） | 展开全页（带 `nodeId` + 记大纲快照） | 保持今日工作台常驻 |
| **Inbox — 队列项** | 右侧 Master-Detail（全路径写 `?item=`） | “打开完整文档” → 全页（顶栏 `←` 精准回 Inbox 原 item） | 保持高效 triage |
| **Graph — 节点** | 单击 → `GraphNodeDrawer` 预览 | 抽屉“预览文档” → **SidePeek**；“打开全页” → 全页（记 Sigma 相机快照） | 探索图谱不重置布局与缩放 |
| **⌘K 命令面板** | `Enter` → 全页（修复任务/空间/大纲节点落点） | `Alt+Enter` → **SidePeek**；`Shift+Enter` → 全局 Split | 保留上次查询与筛选状态 |
| **Settings — 附件/分享/音频结果文档** | **SidePeek** | 展开全页 | 不离开设置页 |
| **Agents — 审批卡片 / ActiveBadge** | `ActiveBadge` 可点击弹出活跃会话列表；审批“查看目标” → **SidePeek（带 `nodeId` 锚点）** | 展开全页（顶栏 `←` 精准回审批项） | 审完即回审批流 |
| **Trash — 列表项** | 单击 → 只读 SidePeek 预览；恢复后 Toast 提供「打开」直达按钮 | — | 补齐回收站查看与恢复闭环 |

#### 3. SidePeek 升级契约（URL 驱动 + 栈式下钻 + 宿主隔离）
1. **URL 驱动（已定稿：`?peek=doc:<id>`）**：
   - 将 `sidePeek` 编码进 URL search 参数（通过 `replace` 或 `push` 与浏览器历史联动）：刷新与分享保留 Peek；**浏览器后退 / 鼠标侧键 / 触控板双指滑 / `Esc` 均自然关闭抽屉**而不把底层列表一起退走；主路由 `pathname` 变化时自动清空 `peek` 参数，彻底消灭“主路由已切换、旧抽屉仍悬浮”的 P0 Bug。
2. **支持栈式下钻（`peekStack`）**：
   - 在 SidePeek 内点击双链/反链/关联文档时，默认在 **SidePeek 内部 push 一层**（抽屉顶栏自带 `←` 回上一篇 Peek 文档，支持 `Esc` 逐层退或点击遮罩全关），而不是把底层主路由顶掉。
   - 点击「展开为全页」时，清空 `peek` 并跳转到当前栈顶文档全页（同时通过统一出口记录底层列表快照）。
3. **宿主隔离**：
   - 给 `DocumentCanvasFrame` / Inspector 传入当前宿主 container ref 或 scope ID，彻底替换 `document.querySelector('[data-slot="document-canvas"]')` 全局查询，避免 Split/Peek 共存时大纲与批注滚动错文档。

---

## 4. 移动端（`apps/mobile`）Parity 对齐方案

确保 Web 与 Mobile 共享同一套导航心智（Native Stack 本身即具备系统级历史与侧滑手势）：

1. **修复 P0 冷启动深链丢失**：移除 `apps/mobile/app/_layout.tsx:111-131` bootstrap 成功/离线兜底中的 `clearPendingDeepLink()`，仅在真正消费（`useConnectForm` / `useConnectedDeepLinkRedirect`）或显式登出时清理。
2. **消灭重复 Tabs 栈**：新增单点 `navigateToTab(tab, params)` 统一走 `router.dismissTo`；需要从 Space/Project/Inbox 钻取任务再返回的场景，新增独立 Stack 路由 `/task/[taskId]`（替代 `push("/(tabs)/tasks?taskId=")`）。
3. **保留单实例 WebView + 原生返回拦截**：保留 `inStackTrailRef` + `router.setParams` 单 WebView 架构（避免压栈挂载 N × 7.3 MB WebView 及 `EditorCanvasSessionFence` 冲突），trail 补齐 `{ documentId, mode, nodeId, commentId, page }`，通过 `beforeRemove`/`usePreventRemove` + Android `BackHandler` 在 trail 非空时拦截退出并原地 flush + pop，仅 trail 为空时执行 `exitDocumentWithFlush`。
4. **文档顶栏对齐 Web**：参考 `MobileProjectDetailScreen.tsx:320-327`，在 `DocumentReadHeader` / 元信息条提供可点击的所属空间面包屑（跳 `/space/[spaceId]`），并将 `navigateBackOrFallback` 上下文兜底（doc → space/library，而非一律 `/` → Daily）统一收口。
5. **URL 参数受控化**：修复 `useLibraryTabState.ts:131-140` 切视图复活 `spaceId` 的 Bug；`doc/[docId].tsx` 补齐 `page` 参数读取；增加 `app/+not-found.tsx`。

---

## 5. 分波施工路线图

严格遵循 `AGENTS.md` 研发纪律（单次交付 ≤40–60 生产文件、每波可独立验证、零死导出、零循环依赖）：

### Wave 1：壳层历史基座 + Keyed 草稿守卫 + 全站 P0 返回止血
- 实现 `AppHistoryService`（`canGoBack`/`canGoForward` 严格派生自 `__TSR_index`，50 条 `__TSR_key -> label` 稀疏缓存）、`TopHeaderBar` 全局 `←` `→` 与父子空间面包屑、可点击 `ActiveAgentActivityBadge`、`ShellShortcutsBridge` `⌘[`/`⌘]`/`Alt+←→`（编辑态让位、防双触发）；解耦 Workspace Tabs（剥离 `peek` 身份、显式 `replace: true` 切页）。
- 重构 `useUnsavedChangesBlocker` 为按 owner（`main-doc` / `peek-doc` / `settings`）登记的 Keyed Registry，同 pathname 仅瞬态参数变化时不误拦主文档。
- 统一 `navigateBackOrFallback` 收口：移除文档页硬编码 `/library`、修正项目页返回语义、Settings 子分区改 `replace: true` 并记来路返回、修复 `⌘K` 任务/空间/大纲节点落点并保留上次查询。

### Wave 2：统一上下文快照池 + 全站 URL 状态契约
- 在 `route-search.ts` 建立 `withWorkspaceOverlaySearch(schema)` 统一包裹全部已认证路由（排除 public 与 `/mobile-editor/*`），保障 `?peek=` 在 in-place search 更新中不被白名单擦除。
- 将 `useWorkspaceListReturnRestore` 升级为 `sessionStorage` 支撑的 `RouteContextSnapshotStore`（48 条 LRU，支持 `list`/`doc`/`graph`），并通过 `navigation.ts` 单点网关自动捕获离开快照。
- 补齐 Tasks（`taskId`/`viewId`/`agendaDate` + 消除双重导航）、Projects（独立 `projectDetailSearchSchema` 的 `tab`）、Inbox（全路径 `item`/`unreadOnly` + 审批锚点 `nodeId`）、Daily（保留 `view` + `onJumpToContext`）、Docs（`#fragment` + 复用 `reviewDiff` 保阅读位）、SpaceHub 父子面包屑、Library 全宽 `j/k` 修正与 Graph 相机/Trash 闭环。

### Wave 3：URL 驱动可下钻 SidePeek + 黄金组合打开矩阵 + 宿主隔离
- 删除内存单槽 `sidePeekDocId`，将 `SidePeekDrawer` 迁至 URL `?peek=doc:<id>` + pathname 级 `peekStack`（抽屉内 `←`、`DrawerPopup onEscapeKeyDown` `preventDefault()` 单一 Esc 逐层退、base pathname 变化自动关闭、非法 `peek` 可恢复态）。
- 按黄金组合分流矩阵落地：Library/SpaceHub 保持默认全页 + 卡片级 `Space`（`stopPropagation`、作用域隔离）+ `ViewDisplayPopover` `cardOpenMode` 偏好；非知识库工作台默认 SidePeek + 一键展开全页；`⌘K` 支持 `Alt+Enter` 进 Peek；`InspectorOutlineTab`/`InspectorAnnotationsTab` 改为宿主 ref 隔离。

### Wave 4：Mobile 单 WebView Parity + 跨端 E2E 回归门禁
- 修复 Mobile 冷启动 `pendingDeepLink` 提前清空并绑定账号/工作区 scope key；新增 `navigateToTab`（`dismissTo`）与独立 `/task/[taskId]`（`<=220L`）；保留单 WebView + `inStackTrailRef` 原地多跳并用 `usePreventRemove`/`beforeRemove` + `BackHandler` 拦截原生返回执行 flush + pop；补齐文档可点空间面包屑、Library `spaceId` 复活修复、PDF `page` 参数与 `+not-found.tsx`。
- 新增全站全局导航 Playwright E2E 与 Mobile 导航单测，完成独立 Diff Review 与最终里程碑门禁。

---

## 6. 已定稿的产品决策与反腐蚀架构约束

### 6.1 黄金组合决策（基于 Notion / Linear / Obsidian / Tana / NN/g 调研定稿）
1. **按「当前所在工作台」区分默认打开方式**：
   - **知识库（Library / SpaceHub）**：默认单击进全页（保护长文 Calm UI 沉浸阅读）+ 顶栏 `←` / `⌘[` 秒回原位（100% 恢复滚动/筛选/焦点）+ 全视图 `Space` / `Alt+Click` / 显式 Peek 按钮 + 视图设置提供 `卡片打开方式：全页 / 侧边预览` 偏好开关。
   - **非知识库工作台引用文档（Tasks / Projects Overview / Daily / Graph / Settings / Agents）**：默认 **SidePeek 打开**（查资料不断流，抽屉内一键展开全页）。
   - **轻量对象（Tasks / Inbox / Graph 节点）**：保持 Master-Detail / Drawer，选中态完整入 URL。
2. **SidePeek 采用 URL 驱动（`?peek=doc:<id>`）+ `peekStack` 内部下钻**：刷新保留、后退/侧键/`Esc` 自然关闭、路由变化自动收口。
3. **面包屑严守 NN/g 铁律**：面包屑恒表静态归属（`Location`），全局 `←` `→` 与 `navigateBackOrFallback` 恒表动态来路（`Trail`）。

### 6.2 防“修修补补”的统一收口约束
1. **单点导航出口（Single Navigation Gateway）**：所有实体的打开、返回、Peek 切换均通过 `apps/web/src/features/shell/navigation.ts`（Web）与 `apps/mobile/src/navigation/`（Mobile）单点收口；离开集合页时的快照记录由统一路由/导航适配器自动完成，禁止业务组件手写硬编码回跳路径或绕过快照。
2. **单一历史服务与唯一 Esc 分层调度**：`AppHistoryService` 统一管理 `←` `→`、`⌘[`/`⌘]`/`Alt+←→` 与 Workspace Tabs 的 `replace` 解耦；`Esc` 统一按「浮层/弹窗 → SidePeek 逐层退 → 设置页回退」优先级收口，消除各页各自监听 `keydown` 的碎片化逻辑。
3. **零兼容一次性迁移**：旧的内存 `sidePeekDocId` 单槽、文档页硬编码 `onNavigateLibrary` 返回、设置页硬编码 `/daily` 返回、Mobile 重复 `push("/(tabs)/...")` 均在对应波次一次性删除并迁移全部调用方与测试。
