# Inkade V8.2 文档极净画布、统一 3-Tab 可编辑 Inspector 与栏头归栏改造计划

> **状态**：待 V8.1（`@thread:thr_38sr52ivnj`）全部收口后串行开工（Unified Execution Blueprint）  
> **范围**：文档属性 / 标签 / 正向关系迁入右栏 + 统一 3-Tab 可编辑 `DocumentInspectorPanel`（`属性` · `关联` · `动态`）+ 正文页头物理净化与纯图标文档栏头 + 自适应 3/4 栏调度 + Library 栏头归栏与列表减噪 + E2E 迁移与视觉门禁。

---

## 第 0 章：不可违背的宪法红线

1. **宽松开源许可红线（`AGENTS.md` #1）**：严禁引入任何 AGPL / GPL / BSL 代码或依赖；所有视觉、布局与交互力学均在 Inkade 现有 `@base-ui/react` + Tailwind v4 + TanStack Router / Query 栈上干净室原生实现，每次新增依赖后必跑 `bun run check:licenses`。
2. **包依赖方向与开放宿主嵌入兼容红线（`AGENTS.md` #6 + `docs/INTEGRATION-GUIDE.md`）**：
   - `DocumentInspectorPanel` 必须下沉归属于 `packages/views`（不得反向依赖 `apps/web`）；
   - 在 `apps/web` 内通过 `RightRailManager` / `WorkspaceRightRailSlot` 统一挂载于互斥右栏；
   - 在无 `AppShell` 的 Mode B/C 嵌入宿主或独立渲染态（`!hostActions.toggleInspector` / `!environment.rightRailSlotElement`）下，点击文档属性/检视器触发器必须自动降级为 `DocumentDetailView` 内部 Base UI 右滑 `<Drawer>`，确保功能零丢失。
3. **完整保护 `0fb475b` Wheelhouse 人机协同资产**：严禁删减或弱化活跃 `AdeThreadBinding` 审批卡（`1–6` / `a` / `d`）、Audit 批次“有据完成”与“Agent 自称完成”的视觉区隔、人类可读 `ScopeSentence` 与一键 `Undo Batch` 能力。
4. **强制国际化红线（`AGENTS.md` #7）**：`packages/ui`、`packages/views`、`apps/web` 中所有新增、替换或废弃的可见文案、`aria-label`、`title`、Tooltip 与占位符必须通过 `@inkade/i18n`（`useInkadeTranslation` / `t(...)`），保持 `packages/i18n/src/locales/zh-CN.ts` 与 `en-US.ts` 100% 键对称与插值一致。
5. **严格保卫 V8.1 核心验收门禁**：绝不破坏 `Zero-Shift Switcher Gate`（切换视图时 `LibraryViewSwitcher` 外框 `|dx| <= 1 && |dy| <= 1`）、全高泳道视口管道（`<main className="flex min-h-0 flex-1 flex-col overflow-hidden">`）、以及 `[data-slot="app-right-rail"]` 全局严格互斥不变量（任意时刻可见右栏数量 `<= 1`）。

---

## 1. 与 V8.1（`@thread:thr_38sr52ivnj`）的冲突审计与依赖边界

### 1.1 工作区并行执行硬约束

`@thread:thr_38sr52ivnj` 当前仍在同一工作区（`/Users/euanguo/Documents/projects/personal/inkade`，分支 `main`）处于 `active` 执行状态：已完成 V8.1 Phase 1（commit `52d7332`：`AppShell.tsx`、`AuthGate.tsx`、`WorkspaceTabStrip.tsx`、`packages/i18n`），当前正并行推进 Phase 2–5（涉及 `TasksView.tsx`、`TasksBoardView.tsx`、`DocumentListView.tsx`、`DocumentHeaderBar.tsx`、`e2e/v8-ux-craft-gates.spec.ts` 与 `packages/i18n`）。

- **撰写本规划文档零冲突**：仅新增本 Markdown 计划文件，不修改任何现有源码、测试或 V8.1 计划文件。
- **V8.2 代码施工必须串行排期**：严禁在 `@thread:thr_38sr52ivnj` 尚未收口前直接改动 `DocumentListView.tsx`、`DocumentHeaderBar.tsx`、`AppShell.tsx` 或 `packages/i18n`；必须等待 V8.1 Phase 1–5 全部合入并通过全量回归后，基于干净的 `main` 基线启动 V8.2 Phase 1。

### 1.2 设计与代码 4 处交集裁决表

| 交集模块 / 契约 | V8.1 当前规划（`@thread:thr_38sr52ivnj`） | V8.2 目标演进 | 冲突判定 | V8.2 显式调和裁决 |
| :--- | :--- | :--- | :--- | :--- |
| **1. `DocumentListView.tsx`<br>顶栏与 `LibraryViewSwitcher`** | Phase 4A 合并 Studio 与 Split List 分支为唯一持久全宽 `<PageHeaderSlot testId="library-header">`，锁死 `LibraryViewSwitcher` 在 4 视图间 `|dx| <= 1 && |dy| <= 1`（`Zero-Shift Switcher Gate`）。 | 消除 `list` 分栏态“全宽 `TopHeaderBar` + 内嵌 `DocumentHeaderBar` `h-10` 副顶栏”双头叠层，实现「栏头归栏」。 | **真冲突（须显式调和）** | **两级渐进栏头归栏**：<br>① **Phase 3A（基线必达）**：保持唯一 `44px` `TopHeaderBar` 及 `LibraryViewSwitcher` 绝对位置 `0px` 偏移；彻底拆除 `embeddedInList` 文档区内部第二条 `h-10` 副顶栏，下方左右两栏各自对齐同一基准线、竖向 `1px` 分割线直通；<br>② **Phase 3B（进阶栏头归栏）**：在确保 `Zero-Shift Switcher Gate` 100% 通过前提下，让 `TopHeaderBar` 在 `list` 态按 `listPane.width` 对齐左/右竖线，把列表头与文档头收归为真正的单层 `44px` 栏头。 |
| **2. `DocumentHeaderBar.tsx`<br>右侧主动作集群** | Phase 4D 将右侧主动作（`Aa` / `编辑·完成` / `•••`）锚定在最右，把编辑态辅助按钮放到独立前置集群以免自移位。 | 进一步将文档栏头降维为等高 `28×28`（`size="icon-sm"`）纯图标仪器条，把 `阅读锁定` 等低频文字按钮收进 `•••` 菜单。 | **顺序演进（零破坏）** | V8.2 直接继承 V8.1 Phase 4D 的“右端锚定 + 前置辅助集群”零跳动骨架，只做控件形态减噪（文字混排 → 等高单色线框图标），不重新引入位移。 |
| **3. `AppShell.tsx`<br>全高视口通道 & 三大看板** | Phase 1 打通 `<main className="flex min-h-0 flex-1 flex-col overflow-hidden">`，视图自行托管 `<ScrollArea>`；Phase 2–3 重构 Tasks / Library / Daily 三大看板。 | `/library?view=list` 的列表栏、正文画布与右栏各自独立垂直滚动，竖向分隔线从顶栏贯通到底。 | **完全互补（直接受益）** | V8.1 Phase 1 的确定高度 `<main>` 管道直接支撑 V8.2 的独立多栏滚动；三大看板泳道改造与 V8.2 零代码重叠。 |
| **4. `WorkspaceTabStrip` &<br>侧栏/右栏 E2E 契约** | `52d7332` 已将 `<WorkspaceTabStrip>` 上移至 `<TopHeaderBar>` 上方并保持 `enableWorkspaceTabs` 默认 `false`；侧栏宽度守卫在 `210px–248px`（默认 `244px`）。 | 维持 `enableWorkspaceTabs: false` 默认关闭以免常驻吃掉 `44px` 顶部预算；保留 `244px` 侧栏与 `[data-slot="app-right-rail"]` 全局互斥锁定。 | **契约续保（直接兼容）** | V8.2 不改 `WorkspaceTabStrip` 层级与默认值，不改动侧栏宽度下限保护；所有 V8.1 新增几何门禁在 V8.2 Phase 5 继续作为 CI 硬检查保留。 |

---

## 2. 现状根因与目标信息架构（Content vs Meta 物理分离）

### 2.1 当前代码级结构割裂定位

1. **正文区被元信息与可展开属性表单截断**：
   - [`packages/views/src/views/document-detail/DocumentHeaderBar.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/document-detail/DocumentHeaderBar.tsx#L574-L736) 在 `InlineDocumentTitle`（H1）下方依次堆叠了：
     - `Space / 类型 / 更新时间 / 已置顶` 元数据行（L590–612）；
     - `Tags + 添加标签 + 属性 (N) ⌄` 行（L614–716）；
     - 展开后直接在标题与正文之间向下撑开 `200–350px` 的双列带框表单 [`DocumentPropertiesPanel.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/document-detail/DocumentPropertiesPanel.tsx#L354-L562)（Space Typed Schema 字段、自定义 KV、预设胶囊与新增表单）。
   - 结果：即便是纯阅读态，只要文档带有标签或属性，正文第一段就被往下推离首屏焦点；且正向文档关联 `relation_doc`（L232–303）被迫留在正文面板中。
2. **右栏 `InspectorPanel` 跨包割裂且呈“只读 4-Tab 后台表单”**：
   - [`apps/web/src/components/InspectorPanel.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/InspectorPanel.tsx#L324-L506) 位于 `apps/web` 而非 `packages/views`，只能通过 `syncInspectorTarget` 读取只读 `DocumentRecord` 快照（L77–78），无法直接驱动 `packages/views` 的属性与标签修改；
   - 顶部（L339–363）又**只读抄写**了一遍标题、Space 和 Tags；
   - 中间在 `300–340px` 窄栏里硬塞 4 个带图标 Tab（`threads | backlinks | revisions | activity`），其中 `threads` 无绑定时首屏大面积空置（[`InspectorThreadsTab.tsx:64-76`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/inspector/InspectorThreadsTab.tsx#L64-L76)），正向关联与反向 [`InspectorBacklinksTab.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/inspector/InspectorBacklinksTab.tsx) 物理分离；
   - 底部 [`InspectorDocumentExtras.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/inspector/InspectorDocumentExtras.tsx#L69-L250) 两个折叠区在 4 个 Tab 下无差别重复挂着，并与底栏 [`document-status-bar`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/DocumentDetailView.tsx#L811-L862) 各自散落一部分文档信息，缺少首屏直达、可直接编辑的元信息体验。
3. **Library 分栏列表态“双头套娃 + 高噪列表头”**：
   - [`DocumentListView.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/DocumentListView.tsx#L532-L727) 在 `list` 模式下，外层已有 `44px` `TopHeaderBar`，左栏列表顶部又堆叠搜索框 + 排序 + `SegmentedControl` 四段类型切换（约 `92px`），右栏嵌入 `<DocumentDetailView embeddedInList />` 又在 [`DocumentHeaderBar.tsx:532-552`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/document-detail/DocumentHeaderBar.tsx#L532-L552) 渲染出第二条 `h-10 (40px)` 内嵌顶栏。

### 2.2 V8.2 目标信息架构核心原则

1. **Content vs Meta 物理二元分离**：
   - 文档中间画布严格归属「内容本身」：栏头（面包屑 + 纯图标仪器条）→ `InlineDocumentTitle`（H1）→ `1px` 极细呼吸分隔线 → 正文（`ArticleReader` / `ArticleEditor` / `ProseMirrorOutlineEditor` / `PdfStudyViewer`）。
   - 仅当存在高信号 **Tier 2 异常态**（`doc.unreadAgentUpdate === true` 待审阅 Diff，或 Space Schema 存在缺失的 `requiredByAgent` 必填字段）时，才在 H1 下方浮出克制单行提示条，点击查看 Diff 或一键定位到右栏对应属性。
2. **Unified 3-Tab Editable `DocumentInspectorPanel`（`属性` · `关联 N` · `动态 •`）**：
   - 将检视器下沉至 `packages/views/src/components/DocumentInspectorPanel.tsx`，直接复用 `@inkade/sdk/react` hooks 与 `useInkadeViewsContext()`，统一读写同一份领域状态；
   - `apps/web/src/components/InspectorPanel.tsx` 瘦身为约 40 行薄适配壳；Mode B/C 无宿主右栏时自动在 `DocumentDetailView` 内降级为右滑 `<Drawer>`；
   - **为什么不采用“无 Tab 单流长列”？**：Inkade 右栏除了基础属性，还承载 `LocalGraph SVG（~280px）`、行级 `DiffViewer（~400px）`、`ApprovalCard` 审批与分享/附件管理，全铺成无导航长流总高会达 **1,500–2,500px（2–3.5 屏）**，造成首屏以下能力“失明”以及 SVG 缩放/Diff 展开与外层滚动打架。
   - **重构为 3 个正交、无图标纯文字极简 Tab（`2px` 底线激活指示器，自带微计数 / 状态点，完美适配 `300–340px` 窄栏）**：
     1. **Tab 1 · `属性`（默认落点，永不空屏，约 `540px` 一屏装完）**：
        - 上段 **Properties**：Space 切换器、文档类型（Kind）、行内 Tags 增删改、单列无框 Space Typed Schema 编辑器（保留 `data-testid="schema-prop-${field.key}"`）、`relation_doc` 快速编辑、自定义 KV、预设快捷芯片与 `+ 添加属性`；
        - 中段（`1px` 发丝线分隔）**Info**：字数、字符数、阅读时长、创建于、修改于、当前版本 `vN`；
        - 下段（`1px` 发丝线分隔）**单行紧凑折叠**：`只读分享链接 (N)` 与 `文档附件 (N)`（彻底消除两者在其他 Tab 底部的冗余常驻）。
     2. **Tab 2 · `关联 N`（知识网络专属视口）**：
        - 顶部轻切换 `链接 | 局部图谱`，使 `LocalGraphPanel` SVG 独享完整垂直视口而无滚动劫持；
        - 内容分段呈现正向出链汇总（`relation_doc` 字段关联与文中 `[[双链]]`）、`← 反向引用 Backlinks`、`未链接提及 Unlinked Mentions`（一键转双链）与 `语义相关推荐`。
     3. **Tab 3 · `动态 •`（人机协作与修订证据闭环）**：
        - 当存在运行中 / 待审批 / 未读 `AdeThreadBinding` 或未读修订时，Tab 标题自动点亮 `6px` 状态点一眼提示；
        - 顶部置顶 **活跃 ADE 会话**（含 `0fb475b` 审批交互；无活跃绑定时不渲染 312px 大扇形空态，仅展示一行静音 `+ 派发给 Agent`）；
        - 下方（`1px` 发丝线分隔）是带轻量筛选（`全部 · 版本 · 审计`）的 **合并时间线**，彻底消除旧版 `版本` 与 `动态` 语义重叠；点击任意版本行原地展开 `DiffViewer` 与一键恢复，保留“有据完成”Audit Batch 徽标。
3. **宽窄屏自适应 3/4 栏调度**：
   - 复用 [`packages/ui/src/lib/breakpoints.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/ui/src/lib/breakpoints.ts#L19) 中既有的 `INKADE_MEDIA_QUERIES["2xl"]`（`min-width: 1536px`）：
     - **`>= 1536px`（`2xl` 宽屏桌面）**：在 `/library?view=list` 允许 **`Sidebar (244px) + List (280–300px) + Document (flex-1) + Inspector/RightRail (300–320px)` 真四栏共存**，同时在文档栏头提供快捷键/图标可手动收折中栏列表；
     - **`1280px–1535px`（笔记本/1440px 标准桌面）**：保持“同一视口最多三栏”，当用户打开 `activeRightRail`（Properties / TOC / Ask）时，`/library?view=list` 的中栏列表自动柔和折叠让位（并在文档栏头左侧露出轻量「返回列表 / 展开列表」按钮），保证正文净宽始终 `>= 58%` 视口；关闭右栏后自动恢复中栏列表。

---

## 3. 分阶段施工方案（Phase 1 → Phase 5，逐 Phase 独立 Commit）

> 每完成一个 Phase 必须跑通仓内基础验证（`check:licenses`、`check:i18n`、`check:motion`、`lint`、`typecheck`、`bun test`）并独立提交，禁止跨 Phase 积攒大杂烩改动。

### Phase 1：构建 `packages/views` 统一 3-Tab 可编辑 `DocumentInspectorPanel`

- **目标文件**：
  - `[NEW]` `packages/views/src/components/DocumentInspectorPanel.tsx`
  - `[NEW]` `packages/views/src/components/inspector/InspectorPropertiesTab.tsx`
  - `[NEW]` `packages/views/src/components/inspector/InspectorRelationsTab.tsx`
  - `[NEW]` `packages/views/src/components/inspector/InspectorActivityThreadsTab.tsx`
  - `packages/views/src/context.tsx`（L80–145）
  - `packages/views/src/index.ts`
  - `apps/web/src/hooks/use-inspector.tsx`（L1–94）
  - `apps/web/src/components/InspectorPanel.tsx`（L1–508 → 瘦身为薄壳）
  - 清理迁出后的冗余：`apps/web/src/components/inspector/InspectorActivityTab.tsx`、`InspectorBacklinksTab.tsx`、`InspectorDocumentExtras.tsx`、`InspectorRevisionsTab.tsx`、`InspectorThreadsTab.tsx`、`helpers.ts`
- **具体改造规格**：
  1. **构建精炼顶部 3-Tab 导航 + 3 个正交内容面板（Zero-Card-Nesting，`1px` 发丝线分段）**：
     - 顶部 Tab 栏采用纯文字无图标轻量底线 Tab（`属性` / `关联` + 微计数 `N` / `动态` + 按需 `6px` 活跃微点），彻底删除旧版顶部只读抄写文档标题/Space/Tags 的冗余区块。
     - **`InspectorPropertiesTab`**（默认 Tab，Value = `"properties"`）：
       - 上段 **Properties**：单列对齐键值行（左侧固定标签宽 `88px`–`104px` 淡灰文本，右侧全宽无冗余外框控件），包含 `Space` 切换下拉、`Kind` 只读类型标识、`Tags` 行内标签组 + `+ 添加标签`（保留中文 IME `isComposing || keyCode === 229` 防护）、`Space Typed Schema` 字段（复用并改造 `SchemaTypedFieldControl`，**保留 `data-testid="schema-prop-${field.key}"`** 与 `requiredByAgent` 标记）、自定义 KV 编辑、预设快捷芯片与 `+ 添加属性` 表单；*只读保护*：当 `isReadOnly === true` 时降级为纯文本展示。
       - 中段（`1px` 分割）**Info**：字数/字符数、阅读时长、创建于、更新于、当前版本 `vN`。
       - 下段（`1px` 分割）**单行紧凑折叠**：`只读分享链接`、`文档附件`（保持既有 `aria-label` / 按钮名称兼容 `search-links-graph.spec.ts` 与 `v3-studio-upgrade.spec.ts`，仅在此 Tab 出现，不再污染其他 Tab）；**附件下载兼容处理**：在 `packages/views` 中，当 `onDownloadAttachment` 未由宿主注入时，统一通过 `client.attachments.download(att.id)` 获取二进制并触发 Blob 下载，避免 Bearer Token 模式下裸连 401。
     - **`InspectorRelationsTab`**（Value = `"relations"`）：
       - 顶部轻切换 `链接 | 局部图谱`（保留 `局部图谱` 文案按钮与 `LocalGraphPanel` SVG、`depth 1|2` 深度切换）；
       - 链接视图自上而下呈现 **正向出链**（`relation_doc` 字段关联及文中 `[[双链]]`，支持点击跳转）→ **`← 反向引用 Backlinks`** → `未链接提及 Unlinked Mentions`（一键转双链）→ `语义相关推荐`。
     - **`InspectorActivityThreadsTab`**（Value = `"activity"`）：
       - **顶部活跃 ADE 会话置顶**：当存在绑定或活跃/待审批 `AdeThreadBinding` 时自动置顶展示（`AdeThreadChip`、审批操作、复制 ID、打开宿主、标为已读、解绑）；无绑定时不渲染 312px 空扇形，仅呈一行静音 `+ 派发给 Agent`（调用 `onDispatchAde`）；
       - **合并时间线（`全部 · 版本 · 审计` 轻筛选）**：合并版本快照、线程执行与审计日志；切换到 `版本` 或点击任意版本行可原地展开行级 `DiffViewer` 与「恢复到此版本」按钮，保留 `0fb475b` Audit Batch“有据完成”徽标。
  2. **兼容扩展 `openInspectorTab` 映射协议（`context.tsx` + `use-inspector.tsx`）**：
     - `InspectorTab` 类型向下兼容保留 `"threads" | "backlinks" | "revisions" | "activity"` 并扩展 `"properties" | "info"`；
     - 在 `use-inspector.tsx` 与 `DocumentInspectorPanel` 内部执行无损路由映射：
       - `"properties"` / `"info"` → 激活 `属性` Tab（若通过 `focusSection="share"` 触发则自动展开分享折叠区）；
       - `"backlinks"` → 激活 `关联` Tab；
       - `"threads"` → 激活 `动态` Tab（聚焦顶部会话区）；
       - `"revisions"` → 激活 `动态` Tab 并自动切至 `版本` 子筛选；
       - `"activity"` → 激活 `动态` Tab（默认 `全部` 子筛选）。
     - 通过自增 `focusSeq` 状态确保重复点击外部入口（如 `document-status-bar` `vN` 或 `DocumentShareDialog`）每次都能准确切换并展开目标区段。
  3. **保留关键测试与无障碍锚点**：
     - 外层容器保留 `data-slot="app-inspector"`；
     - 3 个 Tab 使用标准 `role="tab"`，并添加稳定锚点 `data-inspector-tab="properties|relations|activity"` 及区段锚点 `data-inspector-section="..."`；
     - 右上关闭按钮保留 `aria-label={t("inspector.closeAria")}`（中文 `"关闭 Inspector"`）；
     - 分享链接 `buildPublicShareUrl` 通过 `environment.documentBaseUrl` 或可选回调构造，确保宿主/独立站点路径前缀一致。
- **阶段提交**：`feat(v8.2-p1): build unified editable 3-tab DocumentInspectorPanel in packages/views`

---

### Phase 2：净化文档正文页头与文档顶栏仪器化

- **目标文件**：
  - `packages/views/src/views/document-detail/DocumentHeaderBar.tsx`
  - `packages/views/src/views/document-detail/DocumentPropertiesPanel.tsx`（将可复用的 `SchemaTypedFieldControl` 移至 `components/inspector/` 后删除或重构为纯粹字段原语导出，杜绝死代码）
  - `packages/views/src/views/document-detail/useDocumentDetailState.ts`
  - `packages/views/src/views/DocumentDetailView.tsx`
  - `apps/web/src/components/TopHeaderBar.tsx`
- **具体改造规格**：
  1. **正文 H1 物理净化（`DocumentHeaderBar.tsx` L574–749）**：
     - 在 `heroSection` 中**彻底移除**：
       - `Space / 类型 / 更新时间 / 已置顶` 元信息行（L590–612）；
       - `Tags + 添加标签 + 属性 (N)` 行（L614–716）；
       - 正文内联展开的 `<DocumentPropertiesPanel />`（L718–735）。
     - H1（`InlineDocumentTitle`）下方仅保留极细呼吸分隔线（`border-b border-border/50 pb-3`），直接衔接正文容器。
  2. **Tier 2 异常态保底提示**：
     - `DocumentReviewPanels.tsx` 保留 `unreadAgentUpdate` 修订审阅条与写入冲突提示；
     - 若 `spaceSchemaFields` 中存在 `requiredByAgent === true` 且当前值为空的必填字段，在 H1 下方紧挨分隔线渲染一条极轻单行琥珀提示（`存在 N 项 Agent 必填属性待补充 [前往右栏填写]`），点击直接调用 `openInspectorTab("properties")` 打开右栏 `属性` Tab。
  3. **文档栏头降维为等高纯图标仪器条（继承 V8.1 Phase 4D 零跳动锚定）**：
     - 在 `DocumentHeaderBar.tsx` 保持最右端稳定锚定集群：
       - 前置按需集群（编辑态出现）：`Aa` 格式化开关（改为标准 14px Lucide `TypeIcon` / `PilcrowIcon` 等高 `h-7` 按钮，彻底消除衬线字母混搭）、`保存`（仅脏且无冲突时）；
       - 最右端恒定纯图标集群（全部统一 `size="icon-sm"`，`h-7 w-7` / `28×28`，配 Tooltip 与快捷键说明）：
         - `PinIcon`（置顶状态，已置顶时微亮琥珀）；
         - `Code2Icon`（富文本 / Markdown 源码切换）；
         - `ListTreeIcon`（文档大纲 TOC，点击切换右栏 `"toc"`，保留 `aria-label` `"文档大纲"` 兼容既有 E2E）；
         - `SparklesIcon` / `SendIcon`（派发给 Agent / AI）；
         - `PanelRightIcon` / `SlidersHorizontalIcon`（属性与检视器，点击切换右栏 `"inspector"`）；
         - `MoreHorizontalIcon`（`•••` 更多菜单：收纳 `阅读锁定模式`、`排版设置`、页内查找、演示模式、共享视角、`分屏对比`、分享、移动空间、导出 MD/HTML/Docx/PDF、移至废纸篓）。
     - `TopHeaderBar.tsx`：当当前路由由 `PageHeaderSlot` 接管文档栏头（`/docs/:id` 或 `/library` 分栏态）时，避免在顶栏最右侧再重复堆砌 `+ 快记` 或第二颗 `文档大纲` 图标，确保全顶栏只有一套等高单色仪器图标组。
  4. **Mode B/C 嵌入降级闭环**：
     - 在 `DocumentDetailView.tsx` 中，当 `!hostActions.toggleInspector`（外部无 `AppShell` 宿主挂载）时，维护本地 `localInspectorOpen` 状态，点击文档栏头属性图标或 `document-status-bar` 的 `vN` 按钮时，原地拉起 Base UI 右滑 `<Drawer>` 渲染 `<DocumentInspectorPanel isDrawer documentId={doc.id} ... />`。
  5. **`document-status-bar` 与分享弹窗协同联动**：
     - 保留 [`DocumentDetailView.tsx:811-862`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/DocumentDetailView.tsx#L811-L862) 的轻量化底栏（字数/字符数、阅读时长、Yjs 本地同步点、`vN` 按钮），点击 `vN` 调用 `openInspectorTab("revisions")`，自动切至右栏 `动态` Tab 并激活 `版本` 筛选；
     - [`DocumentShareDialog`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/document-detail/DocumentShareAndTocDrawers.tsx#L115) 内的「在 Inspector 中管理」按钮改为调用 `openInspectorTab("properties")` 并展开 `属性` Tab 底部的 `只读分享链接` 折叠区。
- **阶段提交**：`feat(v8.2-p2): purify document hero canvas and simplify document header to icon instrumentation`

---

### Phase 3：自适应 3/4 栏调度 + Library 栏头归栏与列表栏减噪（严格守卫 V8.1 Zero-Shift）

- **目标文件**：
  - `packages/views/src/views/DocumentListView.tsx`
  - `packages/views/src/views/library/LibraryListMode.tsx`
  - `packages/views/src/views/library/useLibraryWorkspace.ts`
  - `packages/views/src/views/document-detail/DocumentHeaderBar.tsx`
  - `apps/web/src/components/AppShell.tsx`
  - `apps/web/src/components/TopHeaderBar.tsx`
- **具体改造规格**：
  1. **自适应 3/4 栏调度（利用 `INKADE_MEDIA_QUERIES["2xl"]` = `1536px`）**：
     - 在 `useLibraryWorkspace.ts` / `DocumentListView.tsx` 中监听 `is2xlUp = useMediaQuery(INKADE_MEDIA_QUERIES["2xl"])` 与 `environment.activeRightRail`；
     - 增加用户手动收折中栏列表状态 `listPaneCollapsed`（支持快捷键或栏头小按钮切换）；
     - **自动避让规则**（`viewMode === "list"` 且非移动端）：
       - 当 `!is2xlUp && environment.activeRightRail !== null` 时，自动视觉折叠中栏列表（隐藏 `<section>` 与 `<ResizeHandle>`），并在右侧 `DocumentDetailView` 栏头最左侧渲染一枚紧凑的「展开列表」按钮（点击即关闭当前阻挡的右栏或切换回列表）；
       - 当 `environment.activeRightRail === null` 时，若非用户手动锁定折叠，自动恢复中栏列表；
       - 当 `is2xlUp === true`（`>= 1536px`）时，允许 `Sidebar (244px) + List (280–300px) + Document (flex-1) + RightRail (300–320px)` 真四栏平滑共存，且默认 `listPane.defaultWidth` 从 `336` 收紧为 `288`（范围 `248–420`），为正文保留充足宽度（`>= 640px`）。
  2. **两级渐进消除 `list` 分栏态“双头套娃”（守卫 V8.1 Zero-Shift Gate）**：
     - **3A（必达基线）**：
       - 在 `DocumentListView.tsx` 保持唯一持久 `<PageHeaderSlot testId="library-header">`，确保 `LibraryViewSwitcher` 跨 `list / grid / table / board` 切换时屏幕坐标 `|dx| <= 1 && |dy| <= 1`；
       - 删除 `DocumentHeaderBar.tsx` 在 `embeddedInList` 态下自建的第二条 `h-10` 粘性副顶栏（L532–552），改为将当前选中文档的面包屑与纯图标动作集成在统一的文档顶部行（或者仅当无宿主 `TopHeaderBar` 嵌入时回退 `h-10` 单行头），彻底消灭“通栏顶栏下面又多一条 40px 副顶栏”的嵌套感。
     - **3B（进阶栏头归栏，视 Playwright Zero-Shift 实测结果合入）**：
       - 在 `TopHeaderBar` / `Library` 分栏布局中，让左、中列表、右文档之间的 `1px` 竖向分割线从顶部 `0px` 贯通至底边，列表栏头（`Space/Library 名 + 计数 + 搜索/排序/筛选图标`）与文档栏头（`面包屑 + 纯图标仪器条`）处于同一 `44px` 顶部水平线，同时保证 `LibraryViewSwitcher` 自身挂载槽位坐标零位移。
  3. **列表栏（Col 2）顶部减噪与卡片左齐化**：
     - **列表栏顶部收口**：将 [`DocumentListView.tsx:597-657`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/views/DocumentListView.tsx#L597-L657) 约 `92px` 高的常驻双行控制区（搜索框 + 排序 + 4 段式 `SegmentedControl`）重构为紧凑单行（`40px`）+ 按需展开轻量搜索条（点击放大镜图标或 `/` 聚焦展开；排序与类型筛选改为轻量图标弹出，或与 `Display` 协同，列表底部保留极轻状态胶囊）；
     - **列表卡片左齐化（`LibraryListMode.tsx`）**：将原本占在标题左侧的 `DocumentKindIcon` 移至卡片标题右上角（hover / 选中态替换为复选框），让标题、2 行摘要与底部 `时间 / 空间` 在左侧形成刀切般的垂直齐平参考线，默认态零额外边框胶囊。
- **阶段提交**：`feat(v8.2-p3): add adaptive 3-4 column layout, column-scoped library headers, and de-cluttered list pane`

---

### Phase 4：左栏 `Spaces` 类型化视觉抛光与静默 AI 上下文入口

- **目标文件**：
  - `apps/web/src/components/WorkspaceSidebar.tsx`
  - `packages/views/src/views/SpaceTreeView.tsx`（仅调整视觉行高、图标色调与计数呈现，不动树语义）
  - `packages/views/src/views/DocumentDetailView.tsx`
  - `packages/i18n/src/locales/zh-CN.ts`
  - `packages/i18n/src/locales/en-US.ts`
- **具体改造规格**：
  1. **左栏 `Spaces` 类型化目录感升级**：保持 `Spaces` 作为 `SpacePropertySchema` 与 Agent `Scoped Token` 权限边界的领域定位完全不变；优化行高（`28px` 紧凑单行）、彩色细线 `SpaceIcon` 与右对齐淡灰 `tabular-nums` 文档计数，呈现如截图 `TYPES` 般的清晰分类扫读秩序。
  2. **静默 AI 上下文入口（可按配置开关）**：在桌面非嵌入态长文阅读/编辑画布右下角评估挂载 1 枚克制轻薄的 AI 伴随触发钮（打开互斥右栏 `"ask"` 或当前文档 `Dispatch` 弹层），与顶部纯图标栏头形成默契分工。
  3. **清理与对齐 `@inkade/i18n`**：补全所有新增/变更的 `zh-CN` / `en-US` 键位（如 `inspector.tabProperties`、`inspector.tabRelations`、`inspector.tabActivity`、`inspector.activityFilterAll`、`inspector.activityFilterRevisions`、`inspector.activityFilterAudit`、`inspector.outboundRelations`、`inspector.requiredMissingBanner`、`library.expandListPane` 等），删除已彻底下线的废弃键，`bun run check:i18n` 必须 0 错误。
- **阶段提交**：`feat(v8.2-p4): refine sidebar space taxonomy visual rhythm and subtle contextual AI trigger`

---

### Phase 5：测试迁移、V8.2 自动化门禁、8 项校验与多轮视觉自循环

- **必迁既有单元测试与 E2E 测试（严禁为迁就旧测试而恢复旧页头属性表单）**：
  1. [`packages/views/src/phase42-views.test.tsx`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/views/src/phase42-views.test.tsx#L151-L198)：将 `DocumentPropertiesPanel` 独立渲染测试迁移为验证 `InspectorPropertiesTab` / `DocumentInspectorPanel` 渲染 `schema-prop-status`、`Agent Required`、`schema-prop-budget`、`schema-prop-approved`、`schema-prop-relatedDoc` 与自定义 KV。
  2. [`e2e/v3-studio-upgrade.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/v3-studio-upgrade.spec.ts#L744-L772)：将点击 `document-status-bar` `v1` 后断言 `role="tab"` `"版本"` 及点击 `role="tab"` `"双链"` 的步骤，迁移为：点击 `v1` 后断言 `role="tab"` `"动态"` 处于选中态且 `版本` 子筛选可见；点击 `role="tab"` `"关联"` 验证 `相关语义推荐`；点击 `role="tab"` `"属性"` 展开并验证 `文档附件`。
  3. [`e2e/search-links-graph.spec.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/e2e/search-links-graph.spec.ts#L144-L162)：将打开 Inspector → 点击 `"双链"` Tab 的路径迁移为切换至 `"关联"` Tab 点击 `"局部图谱"`；随后切换至 `"属性"` Tab 展开 `"只读分享链接"` 并创建分享。
- **在 `e2e/v8-ux-craft-gates.spec.ts` 新增 V8.2 专项自动化几何与交互门禁**：
  1. **Pure Document Hero Gate**：在 `/docs/:id` 下，验证正文 H1 下方不再存在 `[data-testid^="schema-prop-"]` 与重复 `Space / Kind / 更新时间` 行，H1 底边与首段正文的垂直间距处于克制范围（`<= 48px`）。
  2. **Unified Editable Inspector Gate**：点击文档栏头开启右栏 Inspector，断言顶部严格仅存在 3 个极简 Tab（`属性` / `关联` / `动态`），默认选中 `属性` 且首屏无需滚两屏即可见 Properties + Info + 分享/附件折叠条目；直接在 `属性` Tab 编辑 Space Schema 字段（如 `select` / `number`）与新增 Tag，刷新页面后重新打开右栏断言持久化成功；切换至 `关联` Tab 断言正向 `relation_doc` 与反向 `Backlinks` 同区可见；切换至 `动态` Tab 验证活跃会话与版本/审计合并时间线。
  3. **Adaptive 3/4-Column & Zero-Shift Regression Gate**：
     - 在 `1600×900` 视口访问 `/library?view=list`，选中文档并打开右栏 Inspector，断言 `Sidebar`、`List`、`Document`、`RightRail` 四栏同时可见且正文宽度 `>= 600px`；
     - 在 `1280×800` 视口打开右栏 Inspector，断言中栏列表自动收折退让且正文宽度保持 `>= 58%` 视口、水平溢出为 `0`；
     - 复测 V8.1 `Zero-Shift Switcher Gate`（`list ↔ grid ↔ table ↔ board` 连续切换 `|dx| <= 1 && |dy| <= 1`）完全绿灯。
- **同步仓内规范文档**：
  - 更新 [`docs/UX-DESIGN-SYSTEM.md`](file:///Users/euanguo/Documents/projects/personal/inkade/docs/UX-DESIGN-SYSTEM.md) 第 2.1 节与第 3.2 节（记录 Content vs Meta 二元分离、统一 3-Tab 右栏 `属性 / 关联 / 动态` 结构、纯图标文档栏头与 `>=1536px` / `<1536px` 自适应 3/4 栏规则）；
  - 更新 [`docs/ARCHITECTURE.md`](file:///Users/euanguo/Documents/projects/personal/inkade/docs/ARCHITECTURE.md)（记录 `DocumentInspectorPanel` 归属 `packages/views` 及 `openInspectorTab` 映射定位语义）。
- **终极全量工程门禁与多断点视觉审计**：
  ```bash
  bun run check:licenses
  bun run check:i18n
  bun run check:motion
  bun run lint
  bun run typecheck
  bun run build:web
  bun test
  bun run test:e2e
  ```
  全量采集 `1600×900`（四栏共存态）、`1440×900`、`1280×800`、`390×844` 在亮色与暗色双主题下的真实浏览器截图，交由独立只读视觉审计至 `VERDICT: PASS`。
- **阶段提交**：`test(v8.2-p5): migrate inspector tests, add V8.2 layout gates, and sync architecture docs`

---

## 4. 改造前后结构对照总表

| 维度 | V8 / V8.1 现状 | V8.2 目标终态 |
| :--- | :--- | :--- |
| **文档正文页头（Hero）** | H1 下含 `Space / 类型 / 时间 / 置顶` + `Tags` + `属性 (N)` + 展开双列带框表单（截断正文 200–350px） | 仅 `H1` + `1px` 细线 + 正文（仅 `unreadAgentUpdate` 或缺失必填属性时才显单行 Tier 2 提示） |
| **文档栏头控件形态** | 文字按钮（`阅读锁定`、`派发 ADE`）、衬线字母 `Aa` 与纯图标混排，且 Library 存在双头套娃 | 统一 `28×28` 等高单色线框纯图标仪器条，低频操作收进 `•••`，消除 `list` 态重复 `h-10` 副顶栏 |
| **右栏 Inspector 架构** | 长在 `apps/web`，顶部只读抄写标题/Space/Tags，内部 4 Tab 拥挤、默认落空态、属性与反链割裂 | 下沉至 `packages/views`，重构为 3 个正交极简纯文字 Tab：`属性`（Properties+Info+分享/附件） · `关联 N`（出链+反链+图谱） · `动态 •`（活跃会话+版本 Diff+审计） |
| **Library 列表栏（Col 2）** | 顶部常驻搜索框 + 4 段 `SegmentedControl`（约 `92px`），左图标挤压标题左缘 | 单行 `40px` 栏头 + 按需展开搜索过滤；类型图标右置，卡片标题/摘要/时间左侧垂直齐平 |
| **多栏视口适应策略** | `list` 模式开右栏直接硬挤四栏，窄屏容易压迫正文 | `>= 1536px`（`2xl`）支持真四栏共存；`1280–1535px` 开右栏自动柔和折叠列表栏保底正文 `>= 58%` |
| **外部宿主嵌入兼容** | 正文属性可改但右侧 Inspector 在 `apps/web` 内，无壳宿主缺少完整检视器闭环 | `DocumentInspectorPanel` 属于 `@inkade/views`，无宿主右栏时自动降级为右滑 `<Drawer>` |

---

## 5. 跨线程接力与防跑偏自检卡（执行前必核对）

1. **开工前先核对 V8.1 收口状态**：运行 `git status --short` 与 `git log -n 8 --oneline`，确认 `@thread:thr_38sr52ivnj` 已合入 V8.1 全量提交且工作区干净，再开写 V8.2 Phase 1。
2. **禁止破坏 V8.1 硬契约**：任何时候修改 `DocumentListView.tsx` 或 `DocumentHeaderBar.tsx`，立即确认 `LibraryViewSwitcher` 无跳动、`Tasks` / `Library` / `Daily` 看板全高泳道无断裂。
3. **禁止回到旧习惯或走极端**：严禁把标签、Space、更新时间、自定义属性加回正文 H1 下方；既严禁重新引入旧版 4 个重叠拥挤的带图标 Tab 或 3 卡大扇形空插画，也严禁把全部重交互模块退化成 2000px 无导航单流长列（必须坚守 `属性 · 关联 · 动态` 3 个正交极简 Tab 边界）。
4. **验证全绿才 Commit**：每个 Phase 结束必须跑完 `check:licenses`、`check:i18n`、`check:motion`、`lint`、`typecheck`、`bun test`，Phase 5 必须补齐 `build:web` + 全量 `test:e2e`。
