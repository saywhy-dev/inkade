# Inkade 应急修复与体验打磨执行计划（Composer · Task Drawer · PreviewCard · Reader）

> **基线分支**：`main` @ `1981931`
> **状态**：Track 1–5 已确认执行范围（Track 5 锁定为 **方案 A**）；Track 6–8（第二轮实机巡检新增根因与扩散项）已全部入档，待确认后一次性串联执行并热更 `:3456`。
> **目标**：根治统一富文本输入框（`RichMarkdownComposer`）基础视觉/样式缺陷、重构待办详情抽屉的数据无损性与交互范式、清零悬浮预览卡对齐缺陷、阅读态双横线、残留原生表单组件、菜单空图标槽位及悬浮工具栏滚动滞后问题，并将每类根因编码为永久防退化门禁。

---

## 一、全局问题与影响面总览

| Track | 优先级 | 缺陷簇 | 根因定位 | 扩散波及范围 |
| :--- | :--- | :--- | :--- | :--- |
| **Track 1** | **P0** | `RichMarkdownComposer` 直角边框、Placeholder 隐身、嵌套双边框 | ① 引用不存在的 `--radius-input`（应为 `--radius-control`）退化为 `0px`；② `prose.css` 仅对 `.inkade-prose` 写了占位符伪元素，漏了 `.inkade-composer-prose`；③ `className` 挂在外层 wrapper 而非内层表面 div，导致调用方传 `border-0` 失效 | 全站全部 **11 处** `RichMarkdownComposer` 实例（TaskDrawer、AskInkade、AgentComposer、QuickCapture、Inbox、Outline 节点备注、Dispatch 等）；`AskInkadePanel` 与 `AgentComposerPanel` 出现双层嵌套边框 |
| **Track 2** | **P0** | `TaskDetailDrawer` 保存即毁坏 Markdown + 传统大表单 + 显式保存按钮 | `TaskDetailDrawer.tsx:105` 用 `contentText` 初始化单行 `<Input>` 并写回 `contentMarkdown`，编辑任意属性保存都会剥离 `` `code` `` / 粗体 / `[[wikilink]]`；且 7 段表单平铺 + 暴露 `FREQ=WEEKLY` 原生 RRULE + 底部 `Cancel/Save` | `apps/web/src/features/tasks/TaskDetailDrawer.tsx`（影响全站大纲任务与文档 Markdown 任务的详情编辑） |
| **Track 3** | **P1** | 收件箱快编与待归档批注的同类旧交互 | `InboxInlineQuickEditPanel` 使用单行 `<Input>` 编辑长标题；`InboxTriageNoteEditor` 依赖显式「保存」按钮而非防抖自动保存 | `apps/web/src/features/inbox/InboxDocumentDetail.tsx` |
| **Track 4** | **P1** | 悬浮预览卡底部按钮卡在偏中左 + 标题/摘要重复渲染 | `PreviewCardPopup`（`preview-card.tsx:47`）是默认 `flex`（行方向、缺 `flex-col`），且 `DocumentHoverPreviewCard`（`L99`）未设 `w-full`/`flex-1`，导致内容收缩至固有宽度，内部 `justify-end` 对齐在偏左边缘；另未去重 `excerpt === title` | **4 处直接中招**：`WikilinkNodeView.tsx:86`、`DocMentionNode.tsx:117`、`BacklinksPanel.tsx:166` & `L266`；`OutlineHoverPreviewCard` / `CommandPalette` / `TriggerCommandMenu` 同受重复摘要与弹性宽度隐患影响 |
| **Track 5** | **P1** | 阅读态出现两条平行横线 + 冗余「阅读偏好」行 + 模式切换辨识弱 | ① `DocumentHeaderBar.tsx:334` 的 `border-b` 下方 `12px` 紧接 `ArticleReader.tsx:343` 的 `h-[2px] bg-border/30` 空进度条轨道；② `ReaderHeader.tsx:266` 在 `hideTitleHeader=true` 时仍单独渲染一整行 `阅读偏好`（与 `···` 菜单重复）；③ 阅读态未把 `InlineDocumentTitle` / `InlineDocumentMetaStrip` 切为只读展示态；④ 顶栏切换后仅一个裸铅笔小图标 | 全站 **5 处** `ArticleReader` 挂载点：`DocumentDetailView.tsx:357`、`PublicSitePage.tsx:418`（同样双横线！）、`PublicSharePage.tsx:388`、`InboxDocumentDetail.tsx:567,741`、`WorkspaceSplitPane.tsx:421` |
| **Track 6** | **P1** | 全站残留原生浏览器控件与弹窗（`<select>`、`type="date"`/`type="time"` 原生日历/时钟弹窗、散落裸 `<input>`） | 局部绕过 `@inkade/ui` 写裸 `<select>`/`<input>`，且在 `<Input>` 上直接用 `type="date"`/`type="time"` 触发浏览器操作系统级黑灰弹窗；缺乏 ESLint 静态封禁 | **全部 15 处**：7 处 `type="date"`（`TaskSchedulePopover`×2、`TaskDetailDrawer`×2、`InboxTriageMetaControls`、`DailyHeaderBar`、`SchemaTypedFieldControl`）+ 2 处 `type="time"`（`TaskSchedulePopover`、`TaskDetailDrawer`）+ 2 处 `<select>`（`PresentationModal`、`QuickCapturePage`）+ 3 处裸 `<input>` + 1 处 `type="search"` |
| **Track 7** | **P2** | 文档 `···` 菜单内「切换格式工具栏」看似缺失图标 | `DocumentHeaderMenu.tsx:144,150` 将「业务图标列」与「勾选态」混用，关闭态用 `<CheckIcon className="opacity-0" />` 占位，夹在带图标菜单项中间呈视觉空洞 | `apps/web/src/features/docs/DocumentHeaderMenu.tsx`（全站仅此 2 处使用 `CheckIcon + opacity-0`） |
| **Track 8** | **P1** | 表格悬浮工具栏滚动跟随迟钝/卡顿 | `@tiptap/extension-bubble-menu` 将 `scroll` 事件绑定至带 `resizeDelay = 60ms` 尾沿防抖的 `resizeHandler`，持续滚动期间不断 `clearTimeout` 导致工具栏冻结不动，停滚 60ms 后才瞬移补位；且 3 处 `BubbleMenu` 均未设 `resizeDelay={0}` | 编辑器全部 **3 处** TipTap `BubbleMenu`：`TableFloatingToolbar.tsx:140`、`EditorBubbleMenu.tsx:478`、`LinkBubblePopover.tsx:128` |
| **Track 9** | **P1** | 待办「日程」视图底部留出一大块死黑空区 | `TasksAgendaView.tsx:279` 将 FullCalendar 写死为固定像素 `height={isMdUp ? 620 : "auto"}`，且外层 `TasksView.tsx:366` 未在桌面端做 `flex-1 min-h-0` 满屏撑开，导致高屏显示器上左侧待安排池与右侧日程时间轴同时被截断在 `620px` | `TasksAgendaView.tsx:227-279` & `TasksView.tsx:366`（全库 `apps/web/src` 扩散排查确认仅此一处视口主视图写死像素高度） |
| **Track 10** | **P1** | 卡片/提示块左侧粗彩条样式（含圆角拉弧伪影） | 划线卡片残留 `border-l-4 border-l-{color}-400` 旧风格，Track Changes 卡片贴了 `w-[3px] left-0` 彩条，导出 HTML Callout 残留 `border-left: 4px`，另有 3 处引用条用了 `border-primary/40` | 全站共 **3 处卡片粗彩条**（`LibraryHighlightsMode.tsx`、`SuggestionHunkCard.tsx`、`document-export.ts`）+ **3 处彩色引用竖线**（`MarginaliaBindingCard.tsx`、`InspectorActivityThreadsTab.tsx`、`outline-live-preview.ts`） |

---

## 二、分 Track 详细修复设计

### Track 1 (P0)：`RichMarkdownComposer` 底座根治与 CSS Token 永久门禁

#### 1.1 修复幻影圆角 Token 与默认外观
- **文件**：`packages/editor/src/composer/RichMarkdownComposer.tsx`（约 `L1001-1015`）
- **改动**：
  1. 新增 `variant?: "bordered" | "borderless"` 属性（默认 `"bordered"`），并在 props 与导出类型中声明。
  2. `variant === "bordered"` 时，内层编辑表面使用合法规范 Token：`rounded-[var(--radius-control)] border border-input bg-background px-3 py-2 text-sm text-foreground transition-colors focus-within:border-[var(--border-focus)] focus-within:ring-1 focus-within:ring-[var(--border-focus)]/25`（彻底替换失效的 `rounded-[var(--radius-input)]`）。
  3. `variant === "borderless"` 时，内层编辑表面去除边框、背景、圆角与左右内边距（`border-0 bg-transparent p-0 focus-within:ring-0`），供外层自带卡片壳（Ask / Agent）或画布直写区（Task 标题/备注）无双边框嵌入。
  4. 增加可选 `surfaceClassName`（如需微调内层表面样式），保持外层 `className` 仅负责外部布局定位。

#### 1.2 补齐 `.inkade-composer-prose` Placeholder 样式
- **文件**：`packages/ui/src/theme/prose.css`（约 `L626-639`）
- **改动**：
  - 将 Tiptap 空段落 placeholder 规则从仅匹配 `.inkade-prose` 扩展至同时匹配 `.inkade-composer-prose`（覆盖亮色与 `.dark` 模式，使用符合 WCAG AA 对比度的颜色混合比例）。
  - 验证单行 `inline` 与多行 `composer` 两种 preset 下，空态均立即显现清晰的 placeholder，输入首字符或 IME 组合态时平滑消失。

#### 1.3 清除 Ask / Agent 面板嵌套双边框
- **文件**：
  - `apps/web/src/components/ask/AskInkadePanel.tsx:330-345`
  - `apps/web/src/features/agents/AgentComposerPanel.tsx:549-566`
- **改动**：
  - 传入 `variant="borderless"`，移除原来无效地挂在外层的 `className="border-0 bg-transparent shadow-none focus-within:ring-0"`。

#### 1.4 永久防腐门禁：`scripts/check-css-tokens.ts`
- **文件**：`scripts/check-css-tokens.ts`
- **改动**：
  - 扫描 `TSX_SCAN_ROOTS` 下所有 `.ts`/`.tsx`/`.css` 文件中引用的 `var(--radius-*)`、`var(--shadow-*)`、`var(--z-*)`、`var(--duration-*)`、`var(--ease-*)` 与 `var(--inkade-*)`。
  - 对照 `packages/ui/src/theme/tokens.css`（含拆分的子层文件）与 `control-ui.css` 的权威声明集合，**凡引用未声明 Token 直接 `exit(1)` 拦截**（让 `--radius-input` 这类幻影变量在 CI 阶段永远无法通过）。

---

### Track 2 (P0)：`TaskDetailDrawer` 无损化与现代 Side-Peek 重构

#### 2.1 对标与核心设计原则（Linear × Things 3 × Notion Side Peek）
1. **数据绝对无损**：严禁再用 `contentText` 覆盖 `contentMarkdown`。
2. **文档感第一视觉**：抽屉打开最上方直接是无边框可换行的**行内富文本标题** + 紧随其后的无边框**富文本备注区**（像在写卡片，而不是填审批表）。
3. **零显式「保存」按钮**：标题/备注采用防抖（`450ms`）+ 失焦/关闭抽屉立即 flush 自动保存；优先级、日程、耗时、截止日期、重复周期等离散属性**点选即存**；顶部状态栏仅展示克制的 `保存中…` / `已保存` 轻提示。
4. **收起技术噪声**：
   - 删去极客标签 `Markdown 备注`，改为自然文案（如 `备注` / placeholder `添加备注、清单，或输入 @ 引用文档、/ 插入块…`）。
   - `FREQ=WEEKLY` 类原始 RRULE 字符串不再直接平铺暴露，收进重复周期 Popover 内的「自定义规则（高级）」折叠项。
   - 不再平铺 7 级嵌套表单卡片，改为紧凑的一行式**属性胶囊条（Property Pill Strip）**，点击各胶囊原地弹出 Popover 调整。

#### 2.2 结构与布局草图
- **顶栏 Header（单行紧凑）**：
  - 左侧：任务完成状态复选框 + 来源引擎微标（大纲 / 文章 / 剪藏）+ 溯源跳转胶囊（`Daily · 2026-12-04 →`）。
  - 右侧：自动保存轻指示器（`已保存` / `保存中`）+ 更多操作菜单（`转为独立文档`、`复制链接`、`删除任务` 二次确认）+ 关闭 `×`。
- **主画布区（无边框、视觉重心第一）**：
  - **行内富文本标题**：`<RichMarkdownComposer preset="inline" variant="borderless" value={titleMarkdown} ... />`，初始值取 `item.node.contentMarkdown || item.node.contentText || ""`，样式设为 `text-base font-semibold leading-snug`；保留 `` `code` ``、加粗、斜体、链接、`[[wikilink]]`、`@doc`，不开放多级标题/表格/列表（防止待办列表行结构炸裂）；`Enter` 键提交并聚焦备注区或失焦保存，不产生脏换行。
  - **富文本备注区**：紧贴标题下方，`<RichMarkdownComposer preset="composer" variant="borderless" value={noteMarkdown} ... />`，支持清单、引用、代码块、`@` 文档引用与 `/` 块命令；空态仅显示轻盈 placeholder，无沉重边框和极客标题。
- **紧凑属性胶囊条（Property Pill Strip，位于主画布下方、以极淡分割线隔开）**：
  - `优先级` 胶囊（Popover 内选 P1–P4 / 无）
  - `计划安排` 胶囊（Popover 内选今天/明天/下周/日期 + 开始时间 + 耗时 preset `15m..2h`）
  - `截止日期` 胶囊（Popover 内日期选择 + 清除）
  - `重复周期` 胶囊（Popover 内选不重复/每天/工作日/每周/每月 + 折叠态「自定义 RRULE」）
- **关联 ADE 线程区（仅当该任务已派发或支持派发时渲染）**：
  - 展示当前绑定的 ADE 线程 Chip（如 `Codex · 已完成`）与一键打开/重新派发入口，与左侧任务列表状态 100% 对齐。
- **彻底移除底部 `Cancel / Save` Footer**：关闭抽屉（`Esc` / 点遮罩 / 点 `×`）前自动 `flushPendingSave()`，确保零丢稿。

#### 2.3 后端/状态协同核查
- 核对 `useTasksActions` / `onSave` 回调，确认 `TaskDetailDrawer` 调用 `onPatchTask`（增量 patch）时不触发抽屉闪烁重置，同时在 `item.node.id` 切换时先 flush 旧任务未提交文本再切换草稿态。
- 新增针对 `markdown` 引擎与 `outline` 引擎任务的无损回归单测：含 `` `trustedOrigins` ``、`[[wikilink]]`、`**bold**` 的任务仅修改优先级或排期后，`contentMarkdown` 逐字符保持完整。

---

### Track 3 (P1)：收件箱同源问题扩散收口 & 纯文本保留白名单

#### 3.1 收件箱快编与批注升级
- **文件**：`apps/web/src/features/inbox/InboxDocumentDetail.tsx`
- **改动**：
  1. `InboxInlineQuickEditPanel`：将单行 `<Input>` 标题替换为自动换行的无边框标题输入（复用 `InlineDocumentTitle` 或自动增高无边框标题），同步适配已修复圆角与 placeholder 的 `RichMarkdownComposer`。
  2. `InboxTriageNoteEditor`：改为防抖 + 失焦自动保存（带轻态 `已保存` 反馈），移除突兀的手动保存按钮，同时保留显式「转为正文/派发」动作。

#### 3.2 明确保留纯文本的边界（避免过度富文本化）
以下 8 处场景**有意保持纯文本 `<Input>` / `<Textarea>`**，不强上 Tiptap：
- `TasksQuickAddBar.tsx`：单行极速捕获框（含 `!p1` / `@today` NLP 快捷语法解析，需零延迟输入）。
- `ArticleEditor` 源码模式、`MathBlockNodeView`（LaTeX）、`InkadeViewNodeView`（YAML 查询）、`TemplatesSettings`（模板源码/Liquid）、`ContextPackSection`（只读预览）、`BackupImportTab`（原始 JSON/MD 粘贴导入）、`SpaceSchemaEditor`（字段选项每行一项）、`BriefingJobDialog` / `ScopeRulesSettings`（低频系统提示词配置）。

---

### Track 4 (P1)：悬浮预览卡（`PreviewCardPopup` / `DocumentHoverPreviewCard`）对齐根治与扩散清理

#### 4.1 根因与全站波及清单
1. **`packages/ui/src/primitives/preview-card.tsx:47`**：`PreviewCardPrimitive.Popup` 类名为 `"relative flex w-64 ..."`，缺少 `flex-col`，把所有未手写 `flex-col` 的调用方都置于 `flex-direction: row` 容器下。
2. **`packages/editor/src/render/DocumentHoverPreviewCard.tsx:66,99`**：根节点仅写 `flex min-w-0 flex-col gap-2`，缺少 `w-full`（或 `flex-1`），因此在 `flex-row` 父容器中收缩到内部最宽短行的固有宽度（例如 `[文章] [Research] 现在` 仅 ~155px），导致底部 `<div className="flex justify-end">` 把「打开文档」按钮推到容器中间偏左的位置！
3. **波及范围（全量扩散核实）**：
   - `packages/editor/src/article/node-views/WikilinkNodeView.tsx:86`（文章编辑态 `[[wikilink]]` 悬浮卡 — **图 1 现场**）
   - `packages/editor/src/composer/DocMentionNode.tsx:117`（全站 `RichMarkdownComposer` 内 `@文档` 提及悬浮卡 — **完全相同 Bug**）
   - `apps/web/src/features/docs/BacklinksPanel.tsx:166` 与 `L266`（反向链接 & 未链接提及的文档悬浮卡 — **完全相同 Bug**）
   - `packages/editor/src/reader/article-reader/MarkdownComponents.tsx:298,335` 与 `packages/editor/src/core/AdeThreadChip.tsx:194`（此前靠手写 `flex-col` 侥幸避坑）
4. **连带缺陷**：`DocumentHoverPreviewCard.tsx:124` 未对 `doc.excerpt` 与 `displayTitle` 做归一化去重，导致新建或短文档悬浮卡连续打印两行 `Daily · Today`（粗体标题 + 灰色摘要）。

#### 4.2 修复方案
1. **底层原语根治**：`packages/ui/src/primitives/preview-card.tsx:47` 将 `flex` 改为 `flex flex-col`（悬浮卡片的默认主轴天然应为纵向堆叠）。
2. **预览卡防御加固**：`packages/editor/src/render/DocumentHoverPreviewCard.tsx:66,99` 两处根节点均补齐 `w-full`，确保在任何 flex/grid 宿主内撑满可用宽度，底部 `打开文档` 按钮稳稳贴齐右侧边缘。
3. **摘要去重**：在 `DocumentHoverPreviewCard` 内对 `doc.excerpt` 做首尾空白与 Markdown 标题前缀（`# `）剥离后与 `displayTitle` 对比；若完全一致则隐藏重复摘要行（短空文档保持干净 2 层结构，不显示冗余回声）。
4. **顺手核查**：其余 UI 弹窗原语（`inkade-popover.tsx`、`autocomplete.tsx`、`EditorPopoverSurface`）已排查无同类 `flex-row` 收缩陷阱。

---

### Track 5 (P1)：阅读态双横线消除、冗余控件收敛与模式切换体验决策

#### 5.1 图 2 全部视觉缺陷的精确根因（均不符合预期）
1. **两条平行横线（100% Bug）**：
   - 第 1 条：`apps/web/src/features/docs/DocumentHeaderBar.tsx:334` 的 `<header className="flex flex-col gap-2 border-b border-[var(--inkade-divider)] pb-3">`；
   - 第 2 条：相隔 `12px`（`gap-3`）的 `packages/editor/src/reader/ArticleReader.tsx:343-345` 内置阅读进度条容器 `<div className="sticky top-0 z-20 h-[2px] w-full overflow-hidden bg-border/30">`。停留在页顶时（进度 = 0，`scaleX(0)`），灰色空轨道 `bg-border/30` 看起来就是第二条莫名横线。
   - **全站扩散命中**：`apps/web/src/pages/PublicSitePage.tsx:367 + L418`（公开数字花园站点）存在**完全相同的双横线 Bug**；`PublicSharePage.tsx:388`、`InboxDocumentDetail.tsx:567,741`、`WorkspaceSplitPane.tsx:421` 同样在页顶静态露出一根死灰进度轨道。
2. **冗余的「阅读偏好」独占一行**：
   - `packages/editor/src/reader/article-reader/ReaderHeader.tsx:266-291` 在 `hideTitleHeader={true}` 时仍渲染一整行右对齐的 `阅读偏好` 按钮（白占 ~36px 高度），而 `DocumentHeaderMenu`（顶栏 `···`）已有完全相同的 `排版与阅读偏好` 入口。
3. **切入阅读态后头部依然处于编辑态（状态割裂）**：
   - `DocumentHeaderBar.tsx:345,353` 将 token 级 `props.isReadOnly` 传给 `InlineDocumentTitle` 和 `InlineDocumentMetaStrip`，未结合 `!props.editing`，导致切到阅读态后标题仍可编辑、标签栏依然带着下拉箭头 / `#tag ×` 叉号 / `+ 添加标签` 按钮。

#### 5.2 必做基础修复（与模式切换方案解耦，直接消除所有视觉噪音）
1. **根治进度条双横线**：
   - `ArticleReader.tsx:343` 移除静态灰底 `bg-border/30` 改用透明背景 `bg-transparent`，并增加 `showProgressBar?: boolean`（默认在独立长文阅读场景开启，在短预览/收件箱/已自带 Hero 的布局中贴合滚轴最顶边缘）；在 `use-reader-interactions.ts` 中当 `progress <= 0.005`（未滚动或页面不可滚动）时自动 `opacity = 0`，**只有真正向下滚动阅读时，顶部边缘才浮现极细 `2px` 品牌色阅读进度线**。
2. **消除重复 `阅读偏好` 行**：
   - `ReaderHeader.tsx` 新增 `hideTypographyControl?: boolean`（或在 `hideTitleHeader={true}` 且外部提供 `···` 排版入口时默认不渲染该按钮；若此时无剪藏来源条且无 `onEdit` 按钮，则 `ReaderHeader` 直接 `return null`，零空白占位）。`PublicSitePage` / `PublicSharePage` 无 `···` 菜单，可保留或收拢到页面顶栏。
3. **阅读态头部静默只读**：
   - `DocumentHeaderBar.tsx` 计算 `const effectiveHeroReadOnly = props.isReadOnly || (doc.kind !== "outline" && !props.editing)`，传给 `InlineDocumentTitle` 与 `InlineDocumentMetaStrip`，确保阅读态下标题不可误编辑、标签隐藏 `×` 与 `+ 添加标签`、空间徽标隐藏下拉箭头，一眼与编辑态拉开安静清爽的视觉层次。

#### 5.3 已锁定产品决策：方案 A（保留顶栏切换按钮，升级清晰双态与静默只读头）
用户已明确选定 **方案 A**：
1. **编辑态**：顶栏保留一键切入「阅读批注」按钮（`Book2Icon`），工具提示清晰标注作用。
2. **阅读态（`!editing`）**：
   - 顶栏切换按钮升级为带清晰语义的轻胶囊（`Pen2Icon` + 文案 `阅读态 · 返回编辑` / 剪藏为 `剪藏只读 · 解锁编辑`，窄屏下自动退化为紧凑态），一眼明确当前处于阅读锁定态、点击即回到编辑。
   - 配合 `5.2` 的静默只读 Hero（隐藏标题可编辑感、隐藏标签 `×` / `+ 添加标签` 与空间下拉箭头）及零双横线、零重复「阅读偏好」行，让「编辑态 vs 阅读态」呈现清爽且直观的层次区分。

---

### Track 6 (P1)：全站原生浏览器控件与原生弹窗 100% 清零 + ESLint 永久门禁

#### 6.1 根因与全站完整清点（全部 15 处，零遗留）
系统已引入 `@inkade/ui`（Base UI + Control UI + 10 套皮肤），但仍有四类原生浏览器控件/系统级弹窗残留，完全无视当前皮肤与暗色视觉规范：

1. **原生日期选择器 `type="date"`（共 7 处 — 套着 `<Input>` 外衣，一点即炸出浏览器原生黑灰日历弹窗！）**：
   - `apps/web/src/features/tasks/TaskSchedulePopover.tsx:264`（计划自定义日期）
   - `apps/web/src/features/tasks/TaskSchedulePopover.tsx:460`（截止日期 — 实机截图现场）
   - `apps/web/src/features/tasks/TaskDetailDrawer.tsx:288`（待办详情计划日期）
   - `apps/web/src/features/tasks/TaskDetailDrawer.tsx:363`（待办详情截止日期）
   - `apps/web/src/features/inbox/InboxTriageMetaControls.tsx:121`（收件箱稍后处理自定义日期）
   - `apps/web/src/features/daily/DailyHeaderBar.tsx:333`（今日大纲顶栏日期跳转）
   - `apps/web/src/features/docs/inspector/SchemaTypedFieldControl.tsx:208`（右侧属性检查器日期字段）
2. **原生时间选择器 `type="time"`（共 2 处 — 点击时钟图标炸出浏览器原生时间滚轮！）**：
   - `apps/web/src/features/tasks/TaskSchedulePopover.tsx:348`（排期弹层开始时间 `--:--`）
   - `apps/web/src/features/tasks/TaskDetailDrawer.tsx:315`（待办详情开始时间）
3. **原生 `<select>`（共 2 处，100% 替换为 `@inkade/ui` `Select`）**：
   - `apps/web/src/features/docs/PresentationModal.tsx:504-530`（演示模式底部跳页下拉 — **关键**：全屏模式下把 `SelectPopup` Portal 挂载到 `stageRootRef` 内，避免被 Fullscreen API top-layer 遮挡）。
   - `apps/web/src/pages/QuickCapturePage.tsx:708-724`（独立快捕页空间选择器）。
4. **散落的裸 `<input>`（共 3 处）与 `type="search"`（1 处）**：
   - `apps/web/src/features/library/table/cells.tsx:403-410`（表格行内添加标签 Popover 输入框） -> `@inkade/ui` `Input`
   - `apps/web/src/features/agents/AgentComposerPanel.tsx:451-458`（自定义 Host 名称输入框） -> `@inkade/ui` `Input`
   - `apps/web/src/features/docs/inspector/InspectorSchemaPropertiesSection.tsx:126-135`（右侧检查器属性值输入框） -> `@inkade/ui` `Input`
   - `apps/web/src/components/GlobalShortcutsDialog.tsx:152`（`type="search"` 触发 WebKit 原生蓝色 `×` 按钮） -> `type="text"` + 自定义清除按钮
5. **明确保留的白名单（已全库核验：`datetime-local`/`month`/`week`/`color`/`range`/`checkbox`/`radio`/`datalist`/`progress`/`meter`/`window.confirm|alert|prompt` 均为 0 处）**：
   - 7 处 `className="hidden"` 的 `<input type="file">` 文件选择触发器；
   - 2 处文章编辑器画布内的无边框行内原生输入（`ToggleNodeView.tsx:108` 折叠块标题、`ImageNodeView.tsx:193` 图片 `<figcaption>`）；
   - 8 处低频设置项 `<Input type="number">`（无系统级弹窗，仅微调数字输入，必要时后续可统一升级为 Control UI `NumberField`）；
   - `apps/clipper/src/content/*` 注入第三方网页的轻量 Shadow DOM 浮层 `<textarea>`。

#### 6.2 在 `@inkade/ui` 落地统一 `Calendar` / `DatePicker` / `TimePicker`
- **主入口导出（不进入 `@inkade/ui/primitives`，保持 Clipper 轻量）**：
  1. **`Calendar` + `DatePicker`**：接入 Control UI 已内置的 `@ctrl-ui/react/ui/calendar` + `@ctrl-ui/react/styles/recipes/calendar.css`（仅 10.7 KB，依赖 MIT 协议 `react-day-picker@^10.0.2`，自动继承 `INKADE_SKIN_ICONS` 箭头图标与 10 套皮肤配色），封装皮肤化的 `<DatePicker value="YYYY-MM-DD" onChange={...} />`（支持 Popover 弹层、中英本地化月/周标题、底部快捷「今天 / 清除」、点击日期即刻生效——顺带删掉 `TaskSchedulePopover` 和 `InboxTriageMetaControls` 中因原生 `type="date"` 无法单步提交而被迫多放的冗余「确认」按钮！）。
  2. **`TimePicker`**：基于 `@inkade/ui` `Popover` + `Input` 封装 `<TimePicker value="HH:mm" onChange={...} />`（支持键盘直接键入 `HH:mm`，点击弹出皮肤化 30/15 分钟刻度选择面板 + 清除按钮，彻底告别浏览器原生时间滚轮）。

#### 6.3 永久防腐门禁（`eslint.config.mjs`）
- 在 `eslint.config.mjs` 新增架构规则（针对 `apps/web/src/**` 与 `packages/editor/src/**`，排除测试与显式白名单）：
  - **永久禁止原生 `<select>`**（提示改用 `@inkade/ui` `Select`）。
  - **永久禁止非 `type="file"` 的裸 `<input>`**（除 `ToggleNodeView.tsx`、`ImageNodeView.tsx` 白名单外强制用 `@inkade/ui` `Input`）。
  - **永久禁止任何 `type="date"`、`type="time"`、`type="datetime-local"`、`type="color"`**（无论裸 `<input>` 还是 `<Input type="date">`，一律拦截并提示改用 `@inkade/ui` `DatePicker` / `TimePicker`）。

---

### Track 7 (P2)：菜单图标列与勾选态语义分离（修复「切换格式工具栏」空图标）

#### 7.1 根因与扩散核实
- `apps/web/src/features/docs/DocumentHeaderMenu.tsx:144`（`切换格式工具栏`）与 `L150`（`重命名时自动同步 [[双链]]`）均在左侧图标位渲染 `<CheckIcon className={cn("size-3.5 transition-opacity", active ? "opacity-100" : "opacity-0")} />`。当 `showFormatBar === false` 时左侧完全空白，与上下带 `<EyeOffIcon>`、`<Code2Icon>` 的菜单项排在一起，视觉上像是缺漏了图标。
- 全站排查所有 `*Menu*` / `*menu*` 文件，仅 `DocumentHeaderMenu.tsx` 这 2 处存在该反模式。

#### 7.2 修复方案
- **左列恒为语义图标，右列承载开关勾选态**：
  - `切换格式工具栏`：左侧固定渲染语义图标（如 `RulerPenIcon` 或 `TextSelectionIcon` / `TuningIcon`），右侧（`ml-auto`）在 `showFormatBar === true` 时显示主题色 `<CheckIcon />`（或精简状态点）。
  - `重命名时自动同步 [[双链]]`：左侧固定渲染 `<LinkMinimalistic2Icon />`，右侧（`ml-auto`）在 `syncBacklinks === true` 时显示主题色 `<CheckIcon />`。
  - 无论开关处于开启还是关闭态，菜单左侧图标列 100% 整齐饱满，同时勾选态一眼可辨。

---

### Track 8 (P1)：编辑器悬浮工具栏 60/120Hz 实时跟手修复（根治滚动滞后）

#### 8.1 精确根因（已从 `@tiptap/extension-bubble-menu@3.35.0` 源码实证）
- `@tiptap/extension-bubble-menu/src/bubble-menu-plugin.ts:379, 412, 449-457` 将 `scrollTarget` 的 `scroll` 监听直接复用了 `resizeHandler`，而 `resizeHandler` 使用**尾沿防抖（`clearTimeout` + `setTimeout(..., resizeDelay)`，默认 `resizeDelay = 60ms`）**。
- 后果：用户连续滚轮/触控板滚动页面期间，每一帧 `scroll` 都不断清掉并重置 60ms 定时器，导致悬浮工具栏在**整个滚动过程中原地冻结不动**，直到彻底停止滚动 60ms 后才突然「瞬移」追上表格/选区！
- **全站扩散命中（全部 3 处 TipTap `BubbleMenu` 均中招）**：
  1. `packages/editor/src/article/menus/TableFloatingToolbar.tsx:140-149`（表格悬浮栏 — 实机最明显，因为用户常在长表格中滚动）
  2. `packages/editor/src/article/menus/EditorBubbleMenu.tsx:478-486`（划词排版气泡栏）
  3. `packages/editor/src/article/menus/LinkBubblePopover.tsx:128-136`（链接悬浮弹层）
- 附带优化：`TableFloatingToolbar.tsx:90-105` 目前每次 `transaction` 都触发 React `setNumericStats`，应在结果值浅相等时跳过无意义重渲染，同时给 `TableFloatingToolbar` 配置合理的 `hide` 边界策略，避免表格滚到顶栏之下时工具栏悬空压住顶栏或压住上方标题。

#### 8.2 统一根治方案
1. **在 `packages/editor/src/article/menus/floating-menu-helpers.ts` 新增 `useInstantBubbleScrollSync(editor, pluginKey, scrollTarget)`**：
   - 在 `scrollTarget`（以及 `window` 兜底）上注册 `{ passive: true }` 的 `scroll` 监听器；
   - 每次滚屏使用 `requestAnimationFrame`（leading-edge / per-frame 合批，绝不用 trailing debounce！）直接同步调用 `dispatchBubbleMenuMeta(editor, pluginKey, "updatePosition")`，彻底绕开 TipTap 内部 60ms 尾沿防抖冻结；
   - 同时为 3 处 `<BubbleMenu>` 显式传入 `resizeDelay={0}`（并把 `updateDelay` 从 `80` 调优至 `24`），确保缩放窗口、切换单元格与划词选区也立即跟手。
2. **`TableFloatingToolbar` 专项打磨**：
   - 启用 `hide: { strategy: "referenceHidden" }`（或基于滚动容器可视 rect 判断），表格滑出滚动视口顶部时自动隐藏不悬空遮挡顶栏；
   - 略增 `offset`（如 `8px`）并保持轻量 `shift({ padding: 8 })`，减少贴边拥挤感；
   - `syncStats` 增加值相等判断，消除切单元格时多余 React 重渲染。

---

### Track 9 (P1)：待办「日程」视图满高视口自适应（消除底部大块留白）

#### 9.1 根因与全站扩散核实
- `apps/web/src/features/tasks/TasksAgendaView.tsx:279` 将 FullCalendar 高度写死了固定像素：`height={isMdUp ? 620 : "auto"}`，同时宿主 `apps/web/src/features/tasks/TasksView.tsx:366` 仅用了 `overflow-y-auto pb-6`（未像上方 `board` 视图 `L311` 那样用 `flex min-h-0 flex-1 flex-col overflow-hidden` 铺满视口）。
- 结果在大屏/高屏显示器上，右侧日程表固定卡在 `620px` 高，左侧通过 `lg:absolute lg:inset-0` 对齐高度的 `AgendaAnytimeRail`（待安排池）也被一起截断，底部多出一大块无意义的黑空区。
- 全库扩散排查 `apps/web/src` 所有工作区主视图（看板 / 知识库 / 图谱 / 收件箱 / Agent / 今日大纲），**仅 `TasksAgendaView.tsx` 这一处写死了固定像素高度**。

#### 9.2 修复方案
1. `apps/web/src/features/tasks/TasksView.tsx:366`：`agenda` 视图容器改为 `flex min-h-0 flex-1 flex-col overflow-y-auto pb-3 lg:overflow-hidden`（小屏保持纵向自然滚动，桌面 `lg:` 满屏占满剩余视口）。
2. `apps/web/src/features/tasks/TasksAgendaView.tsx`：根节点加 `lg:min-h-0 lg:flex-1`，日历卡片加 `lg:min-h-0`，`.inkade-fc-container` 加 `lg:min-h-0 lg:flex-1`，FullCalendar 改为 `height={isLgUp ? "100%" : isMdUp ? 620 : "auto"}`，让左侧待安排池和右侧时间轴在任何桌面分辨率下都精准撑满至底部、内部顺滑滚动，零死黑空区。

---

### Track 10 (P1)：全站清除「卡片左侧粗彩条」旧样式与静态门禁

#### 10.1 全库扩散清点（零漏网）
编辑器正文 `.inkade-callout`、`InlineCallout` 及 `MarginaliaHighlightCard` 已采用均匀 `1px` 细边框 + 轻量色点；全仓库仅剩以下 **3 处卡片粗彩条** + **3 处彩色引用竖线**：
1. **`apps/web/src/features/library/LibraryHighlightsMode.tsx:60-65, 282-283`（截图现场）**：
   - 现状：`rounded-xl border border-l-4 border-border` + `border-l-{amber|emerald|sky|rose}-400` 粗左彩条（在圆角处形成弯曲弧线）。
   - 修复：彻底删除 `border-l-4` 与 `COLOR_BAR_CLASSES`，卡片统一为干净 `rounded-xl border border-border bg-card`；划线颜色改以克制的 `size-2 rounded-full` 小圆点呈现在正文/来源元信息行（与 `MarginaliaHighlightCard` 和顶部颜色筛选点视觉同源）。
2. **`packages/editor/src/core/track-changes/SuggestionHunkCard.tsx:64-74`（AI 修改审阅卡片）**：
   - 现状：卡片左侧绝对定位 `w-[3px] inset-y-0 left-0` 彩色状态竖条（`bg-success` / `bg-warning/75` / 红色斜纹）。
   - 修复：移除该左侧彩条 `<span>`，改为统一 `border border-border/75` 细框（状态语义已由卡片内 `Badge` 与极淡背景清晰承载）。
3. **`packages/editor/src/core/document-export.ts:498-505`（导出独立 HTML 的 Callout）**：
   - 现状：残留 `border-left: 4px solid var(--accent);`。
   - 修复：对齐编辑器 `prose.css`，改为均匀 `1px` 边框。
4. **3 处彩色小引用竖线顺手去彩（统一为素雅中性 `border-border`）**：
   - `packages/editor/src/core/MarginaliaBindingCard.tsx:42`（`border-primary/40` -> `border-border`）
   - `apps/web/src/features/docs/inspector/InspectorActivityThreadsTab.tsx:266`（`border-primary/40` -> `border-border`）
   - `packages/editor/src/outline/outline-editor/outline-live-preview.ts:357`（`border-primary/45` -> `border-border`）
5. **明确保留（非彩条）**：纯 Markdown `blockquote` 灰色细竖线、大纲/子任务灰色缩进引导线、侧栏/分屏 `1px` 分割线。

#### 10.2 永久防腐门禁
- 在 `scripts/check-css-tokens.ts`（或 `eslint.config.mjs`）增加静态扫描规则：禁止在 `apps/web/src` 与 `packages/editor/src` 出现 `border-l-4` 或彩色左边框类（`border-l-(amber|emerald|sky|blue|rose|red|green|yellow|orange|purple|violet|primary|warning|success|destructive|info)-*`），防止粗彩条风格死灰复燃。

---

## 三、验证与防退化门禁计划

执行完毕后，逐项跑通以下验证并重建刷新本地 `:3456` 预览服：
1. **静态与架构门禁**：
   - `bun run check:css-tokens`（新增未声明 `var(--radius-*)` / `var(--inkade-*)` 断言，并通过注入 `--radius-input` 负例验证门禁必拦）
   - `bun run lint`（含新增的禁止裸 `<select>` / 非白名单裸 `<input>` ESLint 架构门禁，并通过临时负例验证必拦）
   - `bun run check:i18n`（新增/调整的 `zh-CN` & `en-US` 键 100% 对称、0 未使用键）
   - `bun run check:motion`、`bun run check:knip`、`bun run check:deps`、`bun run typecheck`
2. **单元与组件测试**：
   - `RichMarkdownComposer`：默认 `variant="bordered"` 使用 `rounded-[var(--radius-control)]`，`variant="borderless"` 无 `border-input`；placeholder 正确渲染。
   - `TaskDetailDrawer`：含 `` `code` `` / `[[wikilink]]` / `**bold**` 的任务修改优先级或日程后，`contentMarkdown` 逐字符无损保留；失焦/关闭自动 flush 保存；无底部 `Save` 按钮。
   - `DocumentHoverPreviewCard` & `PreviewCardPopup`：`PreviewCardPopup` 含 `flex-col`、`DocumentHoverPreviewCard` 含 `w-full`、标题与摘要相同时自动去重隐藏摘要。
   - `ArticleReader` & `ReaderHeader`：`progress === 0` 时进度条隐藏无灰轨；`hideTitleHeader` 且无剪藏来源时不渲染多余 `阅读偏好` 占位行；`DocumentHeaderBar` 阅读态锁定 Hero 标题与标签并渲染清晰胶囊。
   - `PresentationModal` & `QuickCapturePage`：零原生 `<select>`，使用 `@inkade/ui` `Select` 且全屏容器内 Portal 正常挂载；`DocumentHeaderMenu` 所有菜单项左侧均有可见图标。
   - `floating-menu-helpers`：`useInstantBubbleScrollSync` 滚动事件单帧 `rAF` 触发 `updatePosition`（无 60ms 尾沿防抖卡死），3 处 `BubbleMenu` 均设 `resizeDelay={0}`。
3. **真实浏览器视觉与交互回归（Playwright / `http://127.0.0.1:3456`）**：
   - 核验 `TaskDetailDrawer`、`AskInkadePanel`、`AgentComposerPanel`、`InboxDocumentDetail`；
   - 核验 `WikilinkNodeView` / `DocMentionNode` / `BacklinksPanel` 悬浮卡右对齐与去重；
   - 核验 `Welcome to Inkade` & `PublicSitePage` 阅读态单横线、静默只读头与「阅读态 · 返回编辑」胶囊；
   - 核验 `PresentationModal` 底部 `Select`（含全屏切换）、`DocumentHeaderMenu` 完整图标列、表格滚动时 `TableFloatingToolbar` 实时逐帧跟手无拖影。
