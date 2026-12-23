# Inkade v1.0 UI 交互模型与设计系统规范（UX & Design System）

> 本文档锁定 Inkade 首版（v1.0）的产品体验标杆、空间布局、键盘交互力学、阅读与编排流程，以及基于 **`cosscom/ui`（`@base-ui/react` + Tailwind v4）** 的视觉系统。目标是做出第一天就能作为高频主力工具使用的完整应用，而非粗糙 MVP。

---

## 1. 设计目标与产品取舍

| 关注维度 | 核心交互模式 | 主动克制的复杂性 |
| :--- | :--- | :--- |
| **每日大纲与会话派发** | 零摩擦每日大纲首页、条目旁直接挂 `AdeThreadChip` 一键派发对话，大纲节点稳定可绑定 | 数据开放互通，不锁定在单一宿主内，兼顾结构化长文与网页剪藏 |
| **Workflowy / Logseq / Tana** | 零延迟全键盘大纲力学（回车新建、Tab 缩进、Alt+↑/↓ 换位、Bullet Zoom-in 聚焦 + 面包屑）、昨日未完成任务一键结转 | 重度 Supertag/Schema 数据库配置负担、纯本地文本块解析导致的锚点漂移 |
| **Bear / Craft / Readwise Reader** | 调研报告默认杂志级沉浸阅读态、右侧滚动同步 TOC、宽表横向滚动、划词追问 Agent / 摘录回大纲、Agent 修改后自动弹 Diff 审阅条 | 用重型可视化积木块存储长文，导致 Agent 读写 Markdown 失真与 Token 浪费 |
| **Obsidian** | `[[双链]]` 自动补全、悬停 `PreviewCard` 预览、反向链接列表（Backlinks）、全库完整 Markdown + 附件一键 ZIP 导出 | 复杂的手动第三方文件同步配置 |
| **Linear / Raycast** | 全局 `⌘K` 命令与检索面板、100% 乐观更新、极简灰阶衬托高信息密度、严格的语义色克制 | 将轻量灵感笔记强行变成重型工单表单 |

---

## 2. 空间信息架构与响应式布局

### 2.1 桌面端：克制的三段 / 四段自适应骨架（V8.2）

1. **左栏：全局导航与空间树（可折叠，默认 `228px`，`4` 段结构）**
   - 顶部紧凑工作区切换与 Split Button（`+ 新建` / 下拉直选空白文章、大纲、模板、链接剪藏或导入）/`⌘K` 命令入口；点击新建直接跳转零弹窗 `/docs/new` 惰性空白画布；
   - 第一/二段核心导航与 Space 树：
     - **Inbox（收件箱）**：统一承接异常阻塞（红点角标由单一数据源 `WorkspaceSummary` / `useUnifiedWorkspaceBadges` 驱动）、静默变更与剪藏，详情支持 `M` + `1–6` 快速归档 Space、行内「快速编辑」及富文本「私人分拣备注（`triage.noteMarkdown`）」；
     - **Today · 今日（`Daily`）**、**待办中心（`Tasks`）**、**Library（知识库）**、**Threads（会话总览）** 与 **Pinned / Spaces（`tone="tinted"` 轻量柔和图标） / Views（按 `isDocumentSavedView` 严格过滤文档视图） / Tags** 目录树；
   - 底部常驻实用工具条（`SidebarFooterUtilities`：实时同步状态、主题切换、废纸篓、快捷键速查、设置弹窗；常驻大型引导卡不再长期占据侧栏）。
2. **中栏：单层 `44px` 顶栏 + 等高 `40px` (`--inkade-subheader-h`) 栏头对齐与 `WidthScope` 宽度契约**
   - 桌面端统一以 `INKADE_BREAKPOINTS`（`md = 768px`、`lg = 1024px`、`xl = 1280px`、`2xl = 1536px`）作为单一响应式断点源，消除 `768–799px` 双层顶栏空窗；顶部统一收敛为单层 `44px`（`--inkade-header-h`）无缝顶栏，`< md` 窄屏或 `embed=1&hide=topbar` 时通过 `ViewHeaderVariantProvider` 退化为行内头部；
   - **页面宽度治理单一真源（`WidthScope` / `resolveWidthContainerClass`）**：
     - `split-pane`（`Inbox` / `Library list` / `Threads status`）：始终贴左全宽 `max-w-none`，禁止套 `mx-auto max-w-*` 或在 `ViewDisplayPopover` 暴露无效的画布宽度选项（由 `inkade-arch/no-canvas-width-on-split` 守卫）；
     - `board-or-agenda`（`Library board|table` / `Tasks board|agenda` / `Daily kanban`）：始终铺满流体宽 `max-w-none`；
     - `single-column`（`Library grid` / `Tasks list` / `Threads conflicts` / `Trash`）：真实响应 `workspaceCanvasWidth`（`fluid` vs `centered 960px`）；
     - `reader`（`DocumentDetail` / `Daily outline|tasks`）：统一由 4 档 `readerMeasure`（`65ch` / `72ch` / `88ch` / `full`）经 L1 光学排版令牌 `--inkade-measure-narrow: 42rem` / `--inkade-measure-default: 48rem` / `--inkade-measure-wide: 60rem` / `none` 驱动，由 `@inkade/editor/core` `DocumentCanvasFrame` 三轨画布网格（`.inkade-doc-canvas-grid`）承接（按版心阈值 `65ch: 1056px` / `72ch: 1152px` / `88ch: 1320px` / `full: ∞` 展开第 3 轨边注）；
   - **`MasterListPane` 统一槽位与圆角卡片范式**：`Inbox` / `Library(list)` / `Threads` 共享 `MasterListPane`、`MasterListBody`、`MasterListGroupHeader`、`MasterListRow`；采用 `40px` 等高栏头 + `p-2` 留白圆角卡片行（无组头浮动 `border-b`、无多余左侧 `border-l`）；
   - **分屏与右轨互斥守卫**：在 `< 1440px` 视口下，`WorkspaceSplitPane` 与桌面端右轨严格互斥，打开任一方自动收起另一方；
   - 视图展示偏好通过统一 `ViewDisplayPopover`（`⇧V`，判别联合 `ViewDisplayWidthControl`）收口，文档阅读排版配置以锚定 `Popover` 挂在操作组下方不遮挡顶栏；
   - `Daily`：沉浸居中的每日大纲画布（支持完整 4 档 `readerMeasure`），纸面正文顶头嵌入轻量 `7 日快切条（DailyInlineWeekStrip）` 以严守 V8 `<= 48px` 单层顶栏不变式，按需展开 `AgentComposerPanel`（`RichMarkdownComposer`）与默认收起、分组可折叠的 `DailyFocusRail`；
   - `Tasks`：默认 List 模式折叠快捷新建栏（按 `N` 立即聚焦展开），行内前置多选复选框（桌面与触屏可达，无负偏移裁切），顶部集成 `SavedView.filter.target = "tasks"` 独立保存视图栏与可逐项清除的活跃筛选 Chip，任务文本经 `InkadeInlineMarkdown` 渲染（保留 `snake_case` 下划线），看板泳道与 `Library` 看板共享 `BoardTrack`/`BoardLane`；
   - `Library`：列表视图默认开启右侧实时分栏预览（`showSplitPreview: true` -> `LibrarySplitMasterDetail`），可在 `Display` 弹层按需切回单列全宽；属性表（`LibraryPowerTable`）默认隐藏低信息密度 `priority` 列（可通过「显示列」勾选开启）；文档打开默认进入文章沉浸阅读态（`72ch` 黄金正文区），按 `E` 或点击工具栏图标进入编辑态；
   - `Space Hub`（`/spaces/$spaceId`）：由 `SpaceHubHeader` 单一拥有 `<h1>` 标题（嵌入式工具栏不再重复输出第二标题），正文区默认强制左 List 右正文分栏呈现；路由 `spaceId` 锁定后端查询边界，清除额外筛选条件时绝不泄漏全库文档；
   - `Tasks`：桌面端单击任务行直接打开右侧 `TaskDetailDrawer`，行尾快捷操作组默认隐藏并在悬浮/聚焦时显现；分组底部 `+ 添加待办` 就地展开行内输入而不抢焦到顶部；`Agenda` 日程视图通过容器锁定高度 + `ResizeObserver` 消除首屏高度跳变（冷加载 CLS `< 0.05`）；
   - `Threads`：`340px` 精简列表栏配无框绑定详情与静态审计摘要。
3. **右栏：互斥单轨上下文容器与四标签统一 Inspector（`DocumentInspectorPanel`，默认 `340px`）**
   - 右侧上下文轨在桌面端严格互斥（同一时刻 `[data-slot="app-right-rail"]` 最多存在 `1` 个），在 **Focus（今日焦点） / TOC（文档大纲） / Inspector / Ask** 之间自动切换或让位；无宿主 `toggleInspector` 的 Mode B/C 嵌入场景自动降级为右滑 `Drawer` 打开同一 `DocumentInspectorPanel`；
   - **内容页四区单一职责骨架（4-Zone Single-Owner，`DocumentDetailView.tsx`）**：
     1. 顶栏与文档身份区：`DocumentHeaderBar`（`44px` 顶栏 / 内嵌 Hero）+ `DocumentHeroIdentityControls`（可选 Emoji/预设 `doc.icon` 与 `doc.docStatus` 状态胶囊）+ `InlineDocumentMetaStrip`；
     2. 三轨阅读与编排主画布：`DocumentCanvasFrame`（列 2 正文/大纲与文末 `EmbeddedDocumentBacklinks`，按版心阈值 `65ch: 1056px` / `72ch: 1152px` / `88ch: 1320px` 满足时列 3 按需激活外边注轨）；
     3. 边缘标题标尺：`OutlineTickScrubber`（外边注轨未激活时展示文档目录刻度）；
     4. 右侧四标签上下文 Inspector（`CanonicalInspectorTab`: `outline` | `annotations` | `relations` | `activity`）：
        - **大纲与属性（`outline`，默认）**：可编辑 `所属空间 / 文档类型 / 标签 / 空间 Typed Schema`、文档目录与核心属性；
        - **批注（`annotations`）**：统一承接划线摘录（`anchorKind = "text_quote"`）、整篇讨论（`anchorKind = "entity"`）与 PDF 区域批注（`anchorKind = "pdf_region"`）；
        - **关联（`relations`）**：`链接 | 局部图谱` 切换、双向引用与语义相关推荐；
        - **动态（`activity`）**：当前活跃 `AdeThreadBinding`（空态为单行 `+ 派发给 Agent`）与时间序动态流、文档信息及共享链接/附件。

### 2.2 移动端响应式 PWA（`< 768px`）

- 左侧导航转为 Base UI `Drawer`；底部常驻轻量 Tab 栏（`Today` / `Inbox` / `Library` / `Threads`）+ 醒目的悬浮 **`+ 快记`** 触发器；
- 点击 `+ 快记` 在 `0.2s` 内弹出底部 `Drawer`：支持输入想法/链接，默认追加到今日大纲末尾或存入 `Inbox`，支持一键勾选「同时派发给 ADE（或留待电脑处理）」；
- 手机端阅读长文报告自动隐藏所有工具栏与侧边栏（Tap 顶部唤出），TOC 改为右下角悬浮触发的底部 `Drawer`。

---

## 3. 核心工作流与交互力学

### 3.1 `Daily` 每日大纲编辑器（`OutlineTreeEditor`）

每个节点都有稳定的数据库 `nodeId`，绝不以整篇文本覆盖保存。必须支持以下零妥协的交互力学：

- **全键盘编辑**：
  - `Enter`：在同级下方新建节点（若当前节点有子级且已展开，则新建为第一个子级）；
  - `Tab` / `Shift+Tab`：缩进为上一个兄弟节点的子级 / 提升到父级之后（更新 `parentNodeId` + `orderKey`）；
  - `Alt + ↑` / `Alt + ↓`：在同级内上下移动节点顺序（携带整棵子树）；
  - `Cmd/Ctrl + Enter`：在「普通条目 / 待办复选框 / 已完成」之间轮转；
  - `Cmd/Ctrl + .`：折叠/展开当前节点子树；
  - `Cmd/Ctrl + ↑` / `Cmd/Ctrl + ↓`：全树/当前聚焦子树一键折叠或展开；
  - `Backspace`（空节点）：先取消缩进，若已是顶层空节点且无绑定会话则删除并回退焦点至上一节点末尾；若挂有 `AdeThreadBinding` 则二次确认防止误删关联记录。
- **中文 IME 输入法安全**：所有快捷键监听必须检查 `event.isComposing || event.keyCode === 229`，绝不在中文拼音组词敲 `Enter` 选词或 `Backspace` 时误触发新建/缩进/删行！
- **Bullet Zoom-in 聚焦**：点击任意节点的圆点符号，将主画布聚焦到该子树，顶部自动显示逐级面包屑（`2026-11-24 > 项目调研 > 并发锁方案`）。
- **昨日未完成结转**：打开今日空白或尚未处理的每日大纲时，若前序最近一天存在未勾选的 Todo 节点，顶部出现克制的轻量横幅：`昨日有 N 条未完成待办 [全部转入今日] [选择转入] [忽略]`，点击即批量复制到今日大纲且不破坏原节点绑定历史。
- **Slash `/` 与 `[[` 触发器**：
  - 输入 `/` 唤出命令浮层：转为待办（`todo`）、派发给 ADE（`dispatch`）、插入代码块（`code`）、引用/插入文档链接（`link`）、**将该节点/子树升格为独立文章**（`promote`）；
  - 输入 `[[` 唤出跨 Space 文档实时联想补全，选择后插入 `[[标题]]` 并同步维护 `document_links`。
- **行内 `AdeThreadChip` 状态胶囊**：
  - 节点行尾按需渲染紧凑胶囊（如 `[Codex · Running · 2m]` / `[Claude Code · Waiting Input]` / `[Codex · Done]`）；
  - 悬停触发 `cosscom/ui` `PreviewCard` 展示最近一条 `lastSummary`、关联 ADE 信息与源工作区；
  - 点击胶囊展开动作菜单或直接跳转 Deep Link（在嵌入宿主内则通知宿主切换到对应 Thread）。
- **节点无弹窗瞬时升维文章**：选中一个主干及其若干子节点（支持 `Daily` 与独立大纲页 `DocumentOutlineStage`），一键瞬时执行「升格为独立文章」，系统直接生成 `article` 并在原位置保留带 `[[新文章]]` 链接的大纲记录，同时通过 Toast 提供快捷「打开 / 改 Space / 撤销」。
- **批量拖拽与多选**：基于 `@atlaskit/pragmatic-drag-and-drop` 支持跨层级精准放置指示线（同级前 / 同级后 / 作为子级），并支持 `Shift+Click` / `Cmd+Click` 多选后批量缩进、移动、归档或删除。

### 3.2 `Library` 纯净阅读画布与可编辑正文流（`ArticleReader` & `ArticleEditor`）

- **V9 克制 Hero 元信息条与零弹窗惰性建档**：`/docs/new` 空白画布直接就绪，标题下方提供可退场的 `NewDocStarterStrip`（`空白文章 | 大纲文档 | 从模板开始 | 粘贴链接剪藏 | 导入 Markdown/PDF`），首笔输入或建块时无闪烁静默落库并切换 URL（未输入离开零空壳文档，允许空标题配合动态摘要展示）；文档顶部（`[data-testid="document-hero"]`）在可编辑 H1 标题下方嵌有一行静止高度 `<= 36px` 的轻量 `InlineDocumentMetaStrip`（就地切 Space、内联 `#Tag` 增删与按需折叠展开 Schema 属性），同时保留右栏 `DocumentInspectorPanel` 作为完整属性与动态面板；仅当存在缺失 `requiredByAgent` 属性时，按 Tier 2 异常显现原则渲染单行琥珀色提醒；正文区顶部工具栏统一采用右对齐 `28×28`（`size="icon-sm"`）纯单色图标。
- **默认阅读态，按需编辑与内嵌反向链接**：剪藏与只读视图默认以沉浸阅读器打开；文章支持流畅编辑，按 `E` 或点击工具栏锁定/编辑图标无感切换阅读批注与编辑态；桌面非只读非嵌入正文右下角提供克制的上下文 AI 图标菜单（`向 AI 提问` / `派发给 ADE 线程`），正文末尾按需直接嵌入 `EmbeddedDocumentBacklinks`。
- **出版级长文排版、零破框版心与三层边注（3-Tier Marginalia）**：
  - 光学行宽令牌（`tokens.css` & `prose.css`）：`65ch` → `42rem`（`--inkade-measure-narrow`）、`72ch` → `48rem`（`--inkade-measure-default`）、`88ch` → `60rem`（`--inkade-measure-wide`）；已移除旧宽块破框（wide-block breakout），宽表格、代码块与嵌块统一收敛在正文版心内，防止跨容器布局抖动；
  - `DocumentCanvasFrame` 三轨栅格（与 `prose.css` 版心限定 `@container doc-canvas` 规则严格对齐：`65ch: 66rem / 1056px`、`72ch: 72rem / 1152px`、`88ch: 82.5rem / 1320px`、`full: ∞`）：主内容居中固定于第 2 轨，满足对应版心阈值且无右轨/分屏冲突时第 3 轨自动展开边注列；
  - **三层渐进式批注（3-Tier Marginalia）**：
    1. **Layer 1 · 外边注轨（`MarginaliaOverlay mode="rail"`）**：仅展示文本锚点批注（通过 `partitionMarginaliaComments` 过滤掉 `anchorKind === "entity"`），随段落位置对齐；
    2. **Layer 2 · 行内锚定浮层（`MarginaliaInlinePopover` / `MarginaliaInlineLayer`）**：窄屏或外轨未激活时，点击正文 `<mark data-highlight-id>` 触发锚定气泡快速查看/回复；
    3. **Layer 3 · Inspector 批注 Tab（`InspectorAnnotationsTab`）**：同时聚合文本锚点批注与整篇讨论（`anchorKind === "entity"`）；
  - 代码块接入 `shiki`（自动随亮/暗主题切换）+ 一键复制 + 语言标签；Mermaid 实时渲染并支持灯箱缩放。
- **Agent 修订审阅流**：当 `document.unreadAgentUpdate === true` 时，文档顶部固定显示轻量提示条：`Agent 已将本文更新至 vN [查看本次变更 Diff] [标为已阅]`，展开内联 `Unified/Split` 行级 Diff 后确认即清除未读标记。
- **划词互动浮层（`Toolbar`）**：阅读文章时选中任意段落文本，上方弹出轻量 `cosscom/ui` `Toolbar`：
  - **追问 Agent**：携带该段落 `selectionAnchorJson` 派发至 ADE，并将新生成的 `AdeThreadBinding` 标为高亮挂在右侧；
  - **摘录至今日大纲**：一键在今日 `Daily` 末尾追加引用块并附上 `[[源文章#锚点]]`；
  - **复制引用链接**。
- **Tiptap + 源码双模编辑**：支持在 `富文本 (Tiptap)` 与 `Markdown 源码` 间零损切换；支持粘贴自动解析、行内 `AdeThreadChip` 与 `[[双链]]` 补全；头部微点实时反馈同步状态、底部状态栏展示字数与版本号并直达右栏 `动态` 修订视图，并发冲突时明确提示 Diff 对比而非静默覆盖。

### 3.3 全局 `⌘K` 命令面板与 Scoped Token 后台

- **`⌘K` 命令面板与设置中心条目级检索**：基于 `cosscom/ui` `Command`，统一承接全文 FTS5 检索（直接高亮命中文档与大纲片段，受前端已登录态或服务端 Scope 保护）、`/` 纯命令过滤模式（`command-slash-mode-badge`）、Space/Tag 快捷筛选 Chip 条、桌面双栏右侧 `DocumentHoverPreviewCard` 实时详情预览、快速跳往今日/某天大纲、直达 `/docs/new` 新建草稿及运行暗色/视图命令；设置中心（`SettingsLayout`）支持跨分组 29 项设置条目即时搜索并平滑滚动高亮落点（`[data-highlighted="true"]`）。
- **Scoped Token 可视化权限面板**：
  - 支持多选勾选 Space 树（直观预览「开启继承子空间后实际覆盖的目录树」）；
  - 单选权限级别（`read` / `append` / `write` / `admin`）+ 强制 `denyHardDelete` 保护开关；
  - 可选 `allowedKinds`（例如只允许 `article` + `clip`）与 `tagAllowlist`；
  - 创建后一次性明文展示 Token，同时提供**一键复制标准 Streamable HTTP `/mcp` 配置 JSON 片段**（可直接粘进 Claude Code / Codex / Cursor / OpenCode）；
  - 修改现有 Token 的 Scope 后**即时热生效**，无需重启服务或重新下发密钥。

---

## 4. `cosscom/ui` 视觉与组件架构（`packages/ui`）

### 4.1 目录分层（防止业务组件污染原语）

```text
packages/ui/src/
├── control-ui/                  # Control UI 接入门面（唯一组件实现源 = @ctrl-ui/react）
│   ├── control-ui.css           # Web/Desktop/Clipper 共用唯一按需 recipe 闭包（theme.css 首位，永不 styles/index.css）
│   ├── skin.tsx                 # InkadeSkinBoundary / INKADE_SKIN_IDS / INKADE_SKIN_ICONS
│   ├── labels.ts                # controlUi.* i18n 槽位
│   └── adapters/                # Inkade → Control UI 无缝适配器（props/命名兼容）
├── appearance/                  # 跨端共享外观引擎（@inkade/ui/appearance：InkadeAppearanceBoundary / SurfaceThemeControl / AccentPresetControl / SkinSelectControl / IconPackSelectControl / applyUiAppearanceToDocument）
├── primitives/                  # 轻量单一 Barrel（@inkade/ui/primitives，Clipper/薄宿主入口）
├── composites/                  # 14 组零业务纯 UI 组合件（@inkade/ui/composites）
│   ├── BoardLane.tsx            # BoardTrack / BoardLane 统一看板泳道
│   ├── EditorPopoverSurface.tsx # 编辑器与阅读器浮层统一视觉壳（4 档密度）
│   ├── TagChipsInput.tsx        # 单框芯片流 + CJK IME 安全 + WAI-ARIA Combobox + flushPending()
│   ├── StepperNumberInput.tsx   # 非抢焦点步进数值输入（失焦/Enter 时夹紧，支持单位）
│   ├── SettingRow.tsx           # 统一设置语法：SettingsGroup(action) / SettingRow / SettingsDisclosure(GridDisclosure) / DangerZone / SectionHeader
│   ├── FloatingBulkActionBar.tsx
│   ├── EmptyState.tsx           # EmptyState + SettingsEmptyCard
│   ├── ConfirmActionDialog.tsx
│   ├── CopyableField.tsx
│   ├── MonoPreviewBlock.tsx
│   ├── KeyValueGrid.tsx
│   ├── InlineCallout.tsx
│   ├── SidebarHoverPeek.tsx
│   └── KbdChordGroup.tsx
├── vendor/skins/                # 9 套官方纯 CSS 皮肤（modern-apple / linear / sketch / cuicui / mastra / rig / xp / windows-98 / refined 随 npm 包）
├── theme/tokens.css             # L1 锁死壳层几何 (--inkade-*) + 亮/暗/四表面/四强调色 + 字体/动效/radius 种子
└── index.ts                     # 显式命名导出（0 行 export *）
```

> **分层纪律**：`packages/editor`（`ArticleEditor`/`ArticleReader`/`OutlineTreeEditor`/`DiffViewer` 等编辑器高阶件）已独立成包；`apps/web/src/features/*` 承载业务组件。`packages/ui` 只保留无状态 UI 原语、Control UI 门面与纯组合件，禁止 `@inkade/core` / `@inkade/sdk`。

### 4.2 视觉色彩、圆角与表面克制令牌（V8 UX Craft）

- **表面、圆角与层级哲学（继承 `cosscom/ui` 与 Linear/Craft/Raycast 高密度克制原则）**：
  - 90% 界面保持中性灰阶与清晰留白：亮色背景 `#ffffff`、侧栏 `neutral-50`，边框使用极细半透明 `--alpha(var(--color-black) / 8%)`；引入语义选中底色 `--surface-active` 区分柔和选中态与悬浮高亮态；
  - 现行 `inkade` 皮肤圆角体系：`--radius: 0.625rem`（10px）种子派生 `--radius-control: 10px` / `--radius-field: 12px` / `--radius-panel: 16px` / `--radius-scene: 18px` / `--radius-popup-item: 8px`（即 `10/10/12/16/18px` 活跃圆角阶梯）；`Card` 与 `Empty` 原语默认保持扁平单框与单层内边距，禁用多套嵌套双框与重装饰外框；
  - **`TagPill` 与 `Badge` 柔和语义着色**：`TagPill`（`packages/ui/src/primitives/tag-pill.tsx`）默认采用 `tone="tinted"` 轻量柔和底色配合 `#` 前缀或 `TAGCON_RULES` 语义小图标；`Badge` 默认柔和无重框，任务行与卡片避免重装饰左侧彩条，顶栏与导航铬保持静态可读计数；
  - **统一设置语法与搜索自展开（`SettingRow.tsx`）**：全站设置分组统一使用 `SettingsGroup`（支持右上角 `action` 动作槽位）与 `SettingsDisclosure`（基于 `GridDisclosure` + `useSettingsDisclosureAutoExpand`，声明式搜索高亮自动展开折叠区）；
  - 静态结构守卫：L1 `--inkade-*` 布局令牌隔离由 `bun run check:css-tokens` 强制校验（禁止皮肤覆写壳层几何）；`SegmentedControlItem` 禁止传无效 `data-checked`（由 `inkade-arch/no-segmented-data-checked` 守卫，必须用 `pressed={boolean}`）；split-pane 禁止消费 `workspaceCanvasWidth`（由 `inkade-arch/no-canvas-width-on-split` 守卫）；其余编码卫生（禁渲染期 ref 写入、禁裸 `localStorage`/clipper 键、禁静默 catch、禁深层嵌套三元、禁内联 `.toISOString().slice(0, 10)`、禁不稳定依赖数组；循环依赖统一交 `.dependency-cruiser.cjs` `no-circular`）由 ESLint `inkade-arch/*` 与 E2E `layout-craft-gates.spec.ts` 执行；Clipper 按 Runtime Split 隔离宿主注入脚本与扩展本地页（由 `apps/clipper/scripts/verify-bundles.ts` 守卫）。
  - 暗色模式绝不使用刺眼纯黑 `#000`，采用 `coss` 柔暖炭灰（`color-mix(in srgb, neutral-950 95%, white)`）配 `--alpha(white / 6%)` 边框，保护长时间代码与长文阅读体验。
- **语义色克制（仅用于状态与信号）**：
  - `queued` → Neutral 灰；
  - `running` → Info 蓝（附带 2 秒周期轻量脉动点）；
  - `waiting_input` → Warning 琥珀色（高可见度，提示人类决策）；
  - `completed` → Success 翠绿；
  - `failed` → Destructive 红；
  - `archived` → Muted 浅灰。
- **排版**：
  - UI 与正文：`Inter` + 系统中文无衬线字体（`PingFang SC`, `Noto Sans SC`, `system-ui`）；
  - 代码、ID、Token 前缀与快捷键提示：`Geist Mono` + `ui-monospace`（配合 `coss` 的 `Kbd` 组件渲染快捷键，如 `⌘ K`）。

### 4.3 体验完整度硬要求（非 MVP 底线）

1. **全操作乐观更新**：大纲打字、勾选、缩进、拖拽、Pin 置顶 0ms 本地反映，失败时自动回滚并弹出可重试 `Toast`。
2. **安全可逆的删除体验**：文档与节点软删除立即触发带 **5 秒「撤销 (Undo)」按钮** 的 `Toast`；所有删除前若节点下挂有活跃 `AdeThreadBinding` 必须二次提示。
3. **连接与离线反馈（`GlobalStatusBannerHost` Budget = 1）**：SSE 断线、鉴权过期/吊销、离线本地降级、存储配额告警、域名迁移、PWA 更新与 Safari ITP 风险统一由 `SessionConnectivityStore`（`useTopGlobalBanner`）按严重度优先级裁剪并交由 `GlobalStatusBannerHost` 渲染，同一时刻顶部**最多展示 1 条全局状态横幅（Budget = 1）**；重连后利用 `Last-Event-ID` 自动补拉增量。
4. **结构化加载与空状态**：禁止全屏粗暴 spinner，使用匹配真实排版的 `Skeleton` 与指导明确操作路径的 `Empty` 状态卡片。
5. **键盘与无障碍**：基于 Base UI 原生 ARIA 与焦点管理，所有模态框、浮层、下拉菜单、侧滑抽屉均支持键盘闭环操作。

### 4.4 多皮肤架构（4 Surface × 4 Accent × 10 Skin）

- **四种 Inkade Surface**（Paper Light / Night / Slate / Sepia）由 `html` 的 `data-surface` / `data-paper` 驱动；
  **四种强调色**（indigo / sage / terracotta / mono）由 `data-accent` 驱动；**十套 Control UI 纯 CSS Skin**
  （4 Standard：`inkade` / `refined` / `modern-apple` / `linear`；6 Expressive：`sketch` / `cuicui` / `mastra` / `rig` / `xp` / `windows-98`）由内容子树根 `<div data-skin>` 驱动，互不叠加作用域。
- **L1/L2 Token 命名空间隔离**：壳层几何、微胶囊尺度、滚动槽与层级（`--inkade-*`：17 个布局/分割令牌 + 5 个微胶囊令牌 + 1 个 `--inkade-scroll-gutter` + 8 个排版密度令牌 + 3 个交互辅助令牌；以及 11 个 `--z-*` 层级令牌，共 12 处声明含 1 处 modal portal 覆写）由 `tokens.css` 独占声明，皮肤目录与 `control-ui.css` 均禁止覆写 L1 布局/层级变量（`check:css-tokens` 强守卫）；固定浅色经典皮肤（`windows-98`）即使在 `.dark` 下也锁定 `color-scheme: light` 防止原生控件反色，`xp` 则自带完整亮/暗两套调色板与 `color-scheme`。
- `<InkadeSkinBoundary skin={createInkadeSkin({ id: uiSkinId })}>` 只渲染 `<div data-skin={id}>`；
  `skin.id` 必须与 DOM 属性逐字一致，`data-skin` 严禁挂到 `<html>`，skin 对象严禁携带
  `colorScheme` / `motion`（否则会劫持 `.dark` 与 `data-motion="reduced-pulse"`）。
- **圆角种子代数**：`[data-skin="inkade"]` 内 `--radius: 0.625rem`（10px）为种子，活跃圆角显式锁定为 `--radius-control: 10px` / `--radius-field: 12px` / `--radius-panel: 16px` / `--radius-scene: 18px`（`10/10/12/16/18px`，另有 `--radius-popup-item: 8px`）；其余皮肤使用各自 `theme.css` 的 `--radius` 种子，由各皮肤 `[data-skin][data-skin]` 规则覆盖，绝不继承 Inkade `:root` 的结果值造成膨胀。
- **字体栈**：每个非 inkade 皮肤显式重申 `"Inter", "PingFang SC", "Noto Sans SC"`，避免皮肤自带的 `--font-sans` 丢失中文回退。
- **双层 Token 桥接与 Prose 分层**：`theme.css` 的 `:where(:root, [data-skin])` 为 0 特异性，Inkade `:root` 与 `[data-skin="inkade"]` 桥接始终生效；`prose.css` 通过 `@layer components` 声明 `.inkade-prose` 默认宽，允许外层 `resolveReaderMeasureClass` 工具类干净覆盖；Inkade 侧浮层层级统一使用 `--inkade-shadow-overlay`。
- **设置入口**：`AppearanceSettings` 诚实区分「本设备外观（主题/壳层/表面/强调色/10 套皮肤悬浮预览/动效）」与「阅读与工作区偏好（跨设备同步：字体/字号/阅读版心/工作台画布宽度/标签页）」。

### 4.5 Wave 0–4 收敛后的关键设计不变量（永久门禁基准）

1. **10 皮肤 Card / Badge 与 Contrast 契约**：
   - 卡片单层清晰边界（Zero Double-Rim Invariant）：`inkade`、`linear`、`mastra`、`sketch`、`cuicui`、`modern-apple` 等皮肤均禁止 `--cui-card-border-width: 0px`，且禁止在非零实体 `border` 上叠加 `0 0 0 <rim>` 的 `box-shadow` 双层描边；默认 `inkade` 皮肤卡片采用与 `field` 同线宽的单层 `1px solid var(--border)`（`elevation="flat"` 零阴影、`elevation="raised"` 仅叠纯漫反射 `--skin-elevation-shadow`）；外层 `<Card className="p-0">` 只承担外框与圆角，内边距由 `<CardContent>` 独占，杜绝双倍 padding；
   - 三阶单线边框与选值器统一契约：全站输入控件（`Input` / `SelectTrigger` / `DatePicker` / `AutocompleteInput` / `StepperNumberInput` / `TagChipsInput`）与全部 8 个领域选择器（`PickerSelectTrigger` 默认态）统一绑定 `data-inkade-field="surface"`（`1px solid var(--input)` + `var(--card)` 填充 + 统一响应式 `data-inkade-size` 高度，严禁借用 `Button outline` 导致边框偏暗或透明透底）；普通次级动作按钮 `Button[data-inkade-variant="outline"]` 静态边框同步对齐 `var(--input)` 色阶，由 `skin.test.tsx` 与 `picker-size-contract.test.tsx` 守卫；
   - `linear` 皮肤 Badge 防白底白字：`linear-surfaces.css` 按 `[data-color="neutral"][data-variant="default"]` 与 `[data-color="primary"][data-variant="default"]` 显式分流（`--cui-badge-foreground: var(--primary-foreground)`），保证 `/settings/tokens-scope` 权限徽章亮/暗模式均清晰可读；
   - `xp` / `windows-98` 固定色板补全 9 种语义色 Badge（`neutral` / `primary` / `red` / `orange` / `yellow` / `green` / `blue` / `purple` / `pink`），通过 `--badge-*-foreground` 锁定 WCAG AA 对比度；`sketch` 皮肤显式覆盖 `[aria-current="page"]` 与 `.bg-surface-active` 选中态。
2. **`inkade` 暗色 4 级景深阶梯**：
   - `.dark[data-skin="inkade"]`（`inkade-skin.css`）严格保持从画布到浮层的 4 级渐进亮度阶梯：`--background: oklch(0.17 0 0)` < `--card: oklch(0.205 0 0)` < `--muted: oklch(0.225 0 0)` < `--popover: oklch(0.24 0 0)`，配合 `color-mix` 侧栏底色与半透明 `--border`，杜绝纯黑塌陷与同阶粘连。
3. **动效时长体系 SSOT（`tokens-base.css`）**：
   - 全站过渡与微交互时长统一绑定 `tokens-base.css` 语义令牌：`--duration-stagger: 40ms`、`--duration-micro: 80ms`、`--duration-quick: 150ms`、`--duration-fast: 150ms`、`--duration-normal: 220ms`、`--duration-slow: 300ms`、`--duration-medium: 320ms`（统一配合 `prefers-reduced-motion: reduce` 与 `html[data-motion="reduced-pulse"]` 全局降级至 `0.01ms`）。
4. **Single Rim 唯一外框原则**：
   - 任何单层交互表面（`[data-inkade-field="surface"]`、Marginalia 边注卡片、`BoardLane` 泳道、`TaskDetailDrawer` 及浮层面板）最多仅保留一层 `1px` / `0.5px` 轮廓或柔和投影（`--cui-field-border-width: 1px`），校验错态以单层 `--destructive` 边框取代双层外环，禁止外框嵌套与重装饰左侧彩条。
5. **Space 默认左 List 右正文与作用域/错态/QuickCapture 收敛**：
   - `SpaceHubView` 默认以 `LibrarySplitMasterDetail`（左 List 右正文预览）渲染且顶部唯一 `<h1>` 标题，路由 `spaceId` 不可被「清除筛选」破坏；不存在的 Space 渲染 `space-hub-not-found`（无「新建文章」入口），不存在的文档渲染 `document-not-found-card` 并提供主按钮「返回知识库」；
   - 错误态通过 `ViewLoadErrorCard` 严格对齐领域文案（如 `/tasks` 500 展示「无法加载待办」而非「无法加载文档」）；
   - `QuickCapture` 桌面待办模式支持原地 `data-expanded="true"` 放大（保留草稿、当前 Tab 与 URL），开启「创建后继续」提交后同步清稿且绝不触发 `data-resetting="true"` 闪烁。
6. **垂直居中与禁止 CSS 行框支柱陷阱**：
   - 单行列表项（任务行、里程碑行、属性行、完成圆圈、色点）一律使用 `flex items-center`；禁止在非 `flex` 块级 `<div>` / `<button>` 上用手工 `mt-0.5` 包裹 `<Checkbox>` / 完成圆圈 / 色点来凑视觉居中；
   - 多行内容需要与首行控件对齐时，使用与行高匹配的 `flex h-5 shrink-0 items-center` 槽位，禁止靠外部 margin 把控件整体下沉。
7. **Inset 壳内 Single Rim 无框法则**：
   - 主工作区、日程双栏、项目子区块位于 Inset 外壳内时，禁止再嵌套 `rounded-xl border bg-card` 大卡；项目详情以底边 Tab + 无框内容流承载任务、主文档、关联文档与里程碑；
   - 空态禁止在实线卡内再套 `border-dashed` 虚线盒，统一使用安静淡字与就近 action；低频设置（自定义属性、讨论）收进抽屉，不占主视窗。
8. **`PaneHeader` 单行 40px 跨分栏契约**：
   - L1 令牌 `--inkade-pane-header-h: var(--inkade-subheader-h)`（40px）与 `--inkade-pane-divider: var(--inkade-divider)` 只声明在 `packages/ui/src/theme/tokens.css`，皮肤不得覆写；
   - 所有分栏页面（`/inbox`、`/tasks?view=agenda`、`/library`、`/threads`、`/spaces/$spaceId`、`/projects/$projectId`、`/docs` + Inspector）的栏头必须使用 `<PaneHeader seamGroup="…" />`：固定单行 `h-[var(--inkade-pane-header-h)]`、`flex-nowrap`、`overflow-hidden`，由组件独占 `border-b border-[var(--inkade-pane-divider)]`，禁止调用方再叠加 `flex-wrap` / `py-2` / `py-2.5` / `min-h-11` 或第二条全宽横线；
   - 高频动作留在 40px 行内，低频动作收进 `⋯` 溢出菜单（`Menu` + `MenuPopup`），不得通过折行或裁切容纳；
   - 自动门禁：同组 `[data-pane-header]` 在 1280×800 与 1440×900 下 `|Δbottom| <= 0.5px`、高度 `|rect.height - 40| <= 0.5px`；`/daily` 的 Today Focus 底线与写作区之间保持 24px 呼吸间距，写作区分区头改为无底线 `今日笔记` + 静默工具，禁止 `<12px` 紧贴双线。
9. **Micro-Pill 18/20/24px 与同层 `--pill-radius` 契约**：
   - L1 尺度令牌声明于 `tokens.css`：`--inkade-pill-h-compact: 1.125rem`（18px）、`--inkade-pill-h: 1.25rem`（20px）、`--inkade-pill-h-chip: 1.5rem`（24px）、`--inkade-pill-text: 0.6875rem`（11px）、`--inkade-pill-text-chip: 0.75rem`（12px）；
   - 8 个语义边界令牌 `--{info,success,warning,destructive}-{border,subtle}` 在 `tokens-base.css` 与 `control-ui.css` 的亮/暗双模同时声明，取代零散 `border-{semantic}/NN`；
   - 默认 `--pill-radius: var(--radius-control)` 声明于 `control-ui-base.css` 的 `@layer components`（禁放无层 `control-ui.css`），7 套自定义皮肤（`cuicui: 9999px`、`linear: 9999px`、`mastra: calc(var(--radius) * 1.75)`、`sketch: 4px`、`xp: 2px`、`windows-98: 0px`、`rig: 0px`）均在同一 `@layer components` 层内单次覆写；
   - `Badge` 的 `sm`/`default`/`lg` 高度与字号采用全局 `:where(...)` 规则（`xp`/`windows-98` 将 `sm` 覆写为 `1rem`）；`Button`/`Input` 响应式高度阶梯严格限定 `[data-skin="inkade"]` 与 `:not([data-skin] *)`；
   - 白名单定制胶囊原语（`TagPill`、`TagList` 溢出胶囊、`PropertyOptionPill`、`FilterChip`、`AdePlatformBadge`、`AdeThreadChip`）统一绑定 `rounded-[var(--nest-radius,var(--pill-radius))]` 与 1px `border` 轮廓（排除正圆指示点、`TagPill` 删除按钮 `data-slot="tag-pill-remove"`、`FilterChip shape="rounded"` 与 `AdeThreadChip` 状态点）；由 `check:css-tokens` 以 PostCSS + TS AST 永久守卫。
10. **ScrollArea Overlay 默认与复古皮肤垫片**：
    - `control-ui-base.css` 的 `@layer components` 声明 `--cui-scroll-area-scrollbar-size: 0.375rem`（6px），`tokens.css` 派生 `--inkade-scroll-gutter: calc(var(--cui-scroll-area-scrollbar-size) + 2px)`（8px）；
    - `ScrollArea` 的 `lockAxis="x"` 不再强制锁定 `scrollbarGutter="stable"`，默认维持 overlay 无额外占位；
    - 复古皮肤 `xp`（17px）与 `windows-98`（16px）在皮肤根与 ScrollArea 根双写尺寸，并仅在真实溢出时通过 `::before` 第二列垫片预留轨道空间（不触碰 `::after`）。
11. **Zero-CLS Document Canvas 与异步块固有几何**：
    - `prose.css` 移除宽块破框并将 `.inkade-prose mark` / `mark[data-inkade-mark]` 的 `padding-inline` 清零；
    - `DocumentCanvasFrame` 与 `prose.css` 采用 3 组版心限定 `@container doc-canvas` 阈值（`65ch: 66rem / 1056px`、`72ch: 72rem / 1152px`、`88ch: 82.5rem / 1320px`、`full: ∞`），且 `measuredWidth === 0` 时返回 `false` 防止首帧抖动；
    - `packages/editor/src/core/block-geometry.ts` 统一异步块固有几何：`InkadeViewBlock`（容器 `max-h-[24rem]`，`limit >= 10` 骨架 `h-[24rem]`、`< 10` 骨架 `h-[12rem]`）、`MermaidBlock`（`min-h-[12rem]`）、`InkadeArtifactBlock`、`InkadeTaskBlock`（`min-h-[2.75rem]` / 紧凑 `min-h-[2.125rem]`）与图片占位（`min-h-32`）；`DocumentDetailSkeleton` 复用 `.inkade-doc-canvas-grid` 三轨骨架（目标冷加载 `CLS < 0.02`）。
12. **Composer 纯类名尺寸与 Drawer / Dialog / Popover 面板节奏契约**：
    - `RichMarkdownComposer` 禁止内联 `style={{ minHeight }}`，改由 `minHeightClassName` 与 `minRows`（`1..12`）静态 Tailwind 字面量查表（`bordered`/`borderless` × `standard`/`compact`，如 `inline/borderless/1` → `min-h-7`）驱动；
    - `DrawerPanel` / `DialogPanel` 提供类型化 `padding: "default" | "compact" | "none"`，`DrawerHeader` 提供 `bordered?: boolean`，`DrawerPopup` / `DialogPopup` 输出 `data-has-close-button` 并由 `--_popup-header-close-clearance: 2.75rem` 集中预留关闭按钮净空；
    - `PopoverPopup` 已彻底删除 `viewportClassName`，统一经单通道 `density: "default" | "compact" | "flush"` + `className` 控制内边距（传入显式 padding 工具类自动将 `data-padding` 降为 `"none"` 防双倍 padding）；`overflow-*`/`max-h-*` 滚动约束仅挂内层可滚动元素（如 `<ScrollArea>`）。

### 4.6 活视觉基线维护规范（`docs/ui-baseline/INDEX.md`）

- **检索索引**：全站页面截图与源码对照索引归档于 [docs/ui-baseline/INDEX.md](./ui-baseline/INDEX.md) 与机器清单 [docs/ui-baseline/manifest.json](./ui-baseline/manifest.json)（详细采集规则见 [docs/ui-baseline/README.md](./ui-baseline/README.md)）。
- **先查后采原则**：任何 UI/UX 审查、样式重构或缺陷排查启动前，必须先查阅 `INDEX.md` 已有基线；仅当 `manifest.json` 的 `commitSha` 落后于当前页面改动或目标状态标为 `⬜ 待补采` 时按需增量补采，避免盲目全站重拍。
- **同波次刷新纪律**：凡修改页面布局、视觉样式、交互态、i18n 文案或皮肤 Token，必须在同一波次验收收口时重拍受影响页面的 `captures/<screen>/...` 截图并同步更新 `manifest.json`（`commitSha` / `capturedAt`）与 `INDEX.md`。

### 6.3 Control UI 上游升级常青 SOP（5 步标准流，锁定基线 `@ctrl-ui/react@0.15.0`）

1. **一键升级**：`bun update @ctrl-ui/react`；若 `patches/@ctrl-ui+react@0.15.0.patch` 冲突，重新执行
   `bun patch @ctrl-ui/react` → 剥离 `lucide-react` 静态 fallback（替换为 `dist/lib/lucide-fallback.js`）
   → `bun patch --commit`，并确认 patch 文件名与 `package.json` `patchedDependencies` 一致。
2. **三项增量对比**：对比 `dist/skin.d.ts` 的 `SkinIconName` 新增键 → 补 `INKADE_SKIN_ICONS`（当前覆盖
   89/89）；对比 `dist/styles/theme.css` 与新增 recipe（新的 `--z-*`/单提供者变量/默认英文 prop）→ 更新
   `control-ui.css` 与 `labels.ts`；若皮肤 registry 更新，核对 `vendor/skins/*` 的 knob 变量名。
3. **门禁全跑**：`bun install --frozen-lockfile` + `check:licenses/i18n/motion/lint/typecheck/test/build`
   + `apps/clipper` 的 `verify`（Runtime Split 注入脚本隔离、重依赖黑名单、双端 Manifest 校验）。
4. **实浏览器抽样**：跑全量 15 个 E2E，并按 Wave 6 六维探针抽样多皮肤 / 中文 / z-index / 圆角。
5. **锁定基线**：在提交信息与本文件记录新的 `@ctrl-ui/react` 版本号，保持通道 3（npm 唯一组件源 +
   薄门面 + 按需皮肤）不变。
