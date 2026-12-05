# Inkade 通用知识原语（G1–G6）架构契约与分阶段落地执行计划

> **文档状态**：`ARCHITECTURE_PLAN_V1.1_CHROME_HARDENED`（已合入 Wave 0 全站主体防杂乱瘦身、轻量左栏自定义与 Chrome 控件预算门禁）  
> **关联功能设计规范**：[`docs/UNIVERSAL-PRIMITIVES-UX-SPEC.md`](./UNIVERSAL-PRIMITIVES-UX-SPEC.md)  
> **前置战略基线**：[`docs/PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md`](./PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md)  
> **前置施工基线**：本计划已对齐 `@thread:thr_p72xtn2zwd` 最终提交 `51aaaac`（`feat/unified-ux-overhaul`）：保留 V9 `InlineDocumentMetaStrip` 稳态门禁（`<=36px`）、复用于 `workspace-shell-store` 扩展 `askPrefill` 与 `0004_universal_primitives.sql` 单增量迁移，所有模块接口均与该基线对齐，零返工、零冲突。

---

## 1. 与现有重构分支的零冲突协同边界

| 共享原语 / 模块 | `@thread:thr_p72xtn2zwd` 已交付基线 | 本计划（G1–G6）在其上的纯增量扩展 |
| :--- | :--- | :--- |
| **零弹窗新建 `/docs/new` 与起始芯片** | 已落地懒草稿画布与 5 个起始芯片 | G3 增补「语音记录」芯片；G6 接通全画布文件拖放直接落库，不改写懒落库状态机 |
| **`@inkade/editor/composer` 统一输入** | 已覆盖 QuickCapture / Ask / Marginalia / Tasks | G1 批注回复框、G2A Ask 抽屉、G3 录音速记骨架直接复用同一套 Composer |
| **`<InkadeRichText>` 全站渲染对称** | 已覆盖 Ask 回答 / 批注 / 任务 / 摘要 | G2B Highlights Feed 卡片批注、G4 关联摘录直接复用 `<InkadeInlineMarkdown>` / `<InkadeRichText>` |
| **`AskInkadePanel` SSE 阶段轨** | 已具备阶段流与文档芯片挂载 | G2A 仅新增 `strictGrounded` + `depth` 参数、`LibraryBulkActionBar` 入口接通与 4 个模板芯片 |
| **单一右轨互斥 & `Escape` 消费栈** | `RightRailManager` + `hasActiveOverlayInDom` | G1/G2A/G4 全部注册进同一右轨槽与 `data-inkade-ui-overlay="true"`，零越界浮层 |
| **动态体积预算（`AGENTS.md`）** | 软告警基线 + 硬防爆天花板 | 保持按需懒加载与 Workbox `CacheFirst`，纯路由重型库不静态泄漏；必要时随 Wave 同步更新软基线 |

---

## 2. 全栈架构契约改动清单（单源演进，严守分层铁律）

所有类型与 Zod Schema 严格收敛在 `packages/core`；`apps/server/src/routes/**` 与 `services/**` 严禁直接导入 `drizzle-orm`；所有多文档/全局查询必须做 SQL 级 Scope Pushdown。

### 2.1 `@inkade/core`（契约与纯算法单一真相源）
1. **G1 批量批注协议**（`packages/core/src/types/highlight.ts` 或对应域文件）：
   - `batchSendHighlightsInputSchema`：`{ documentId, highlightIds: HighlightId[], mode: "ai_rewrite" | "agent_dispatch", bridgeSessionId?, bindingId?, instruction? }`
   - 纯函数 `formatHighlightsReviewMarkdown(docTitle, items)`：按原文偏移排序，输出带 Heading 路径、原文摘录、前后上下文锚点与批注意见的干净 Markdown（前后端及单测共用）。
2. **G2 闭卷综合 & 全局划线查询**（`packages/core/src/types/ai.ts`, `highlight.ts`）：
   - `askRequestInputSchema` 扩展可选字段：`strictGrounded?: boolean`（默认在 `contextMode === "documents"` 时推荐开启）、`depth?: "concise" | "detailed"`、`highlightIds?: HighlightId[]`（允许连同划线原文语境一起送入综合）。
   - `listWorkspaceHighlightsQuerySchema`：`{ spaceId?, tag?, color?, status?: "open" | "resolved", kind?, query?, limit?, offset? }`（严格返回携带 `documentTitle` / `documentKind` / `spaceId` 的 `WorkspaceHighlightItem`）。
3. **G3 语音速记融合契约**（`packages/core/src/types/ingest.ts`）：
   - `audioTranscribeInputSchema` 扩展：`mode?: "raw_only" | "merge_notes"`、`userNotesMarkdown?: string`、`languageHint?: "auto" | "zh-en" | "zh" | "en"`、`targetDocumentId?: DocumentId`（支持直接回写当前正在编辑的草稿或指定文档，而不总是新建独立文档）。
4. **G4 写作期静默关联契约**（`packages/core/src/types/search.ts`）：
   - `contextualRelatedInputSchema`：`{ text: string, title?: string, excludeDocumentId?: DocumentId, excludeLinkedIds?: DocumentId[], limit?: number /* max 3 */, minScore?: number }`
   - 返回项含：`documentId`, `title`, `spaceId`, `kind`, `matchedExcerpt`, `matchReason: "keyword" | "highlight" | "semantic"`, `score`。
5. **G5 透明 ContextPack & 知识体检契约**（`packages/core/src/types/context-pack.ts`, `briefing.ts`）：
   - `RenderedContextPack` 扩展 `breakdown: readonly ContextPackDocBreakdownItem[]`（`documentId`, `title`, `tokens`, `trustTier`, `inclusionReason`, `status: "included" | "summary_only" | "truncated"`）与 `truncatedCount`。
   - `ContextPack` 扩展可选 `summaryOnlyDocIds?: readonly DocumentId[]`、`excludedDocIds?: readonly DocumentId[]`。
   - `workspaceHealthAuditSchema`：定义三类体检项（`duplicate_docs` / `broken_links_or_stale` / `topic_cluster_toc`）及可回滚应用输入。
6. **G6 图片检索文本与统一吸入契约**：
   - 附件表/文档元数据扩展 `extractedText?: string | null` 与 `extractionStatus?: "pending" | "ready" | "failed"`，供 `search_fts` 与 Orama 索引而不污染正文 Markdown。

### 2.2 `@inkade/db`（Schema 与窄接口 Ports）
- **新增 Drizzle 增量迁移**（遵循单源 SQLite 基线约束，仅增不破）：
  1. `document_highlights` 增加复合索引 `(workspace_id, status, updated_at DESC)` 与 `(workspace_id, color, updated_at DESC)`，支撑 G2B 全局划线毫秒级分页与 SQL Scope Pushdown；
  2. `context_packs` 扩展 `summary_only_doc_ids_json` / `excluded_doc_ids_json` 列（默认 `'[]'`，零破坏向后兼容）；
  3. `attachments` 增加 `extracted_text TEXT`、`extraction_status TEXT NOT NULL DEFAULT 'none'` 列，同步入 `search_fts` 索引视图（保证搜图片文字即可命中所属文档）。
- **窄接口扩展**：
  - `RevisionLinkRepo.listWorkspaceHighlights(scope, query)`（位于 `packages/db/src/repositories/sqlite/revision-link.repo.ts`，强制在 SQL 层拼接 `spaceIds` / `allowedKinds` / `tagAllowlist` Scope 下推）；
  - `AttachmentRepo.updateExtractionText(id, text, status)`（位于 `packages/db/src/repositories/sqlite/attachment.repo.ts`）。

### 2.3 `apps/server`（Transport + Service + MCP）
1. **G1**：
   - `routes/v1/highlights.ts` 新增 `POST /documents/:id/highlights/batch-send`；
   - `HighlightService.batchSendToAgent`：校验全部 `highlightIds` 同属该文档且满足写/审阅权限；
     - `mode === "agent_dispatch"`：按原文位置排序打包为单条结构化批次指令发往目标 `bridgeSession` / `binding`；
     - `mode === "ai_rewrite"`：复用 `AiRewriteService` 流式生成带锚点限制的修订草案，生成单次 `batchId` 修订快照供 `InlineTrackChangesViewer` 逐块审阅，并记录 `highlightId ↔ hunk` 映射。
2. **G2**：
   - `routes/v1/highlights.ts` 新增 `GET /highlights`（走 `RevisionLinkRepo.listWorkspaceHighlights` 强制 SQL Scope Pushdown），同时同步暴露标准 MCP Tool `list_highlights`；
   - `AskService.prepareAsk` 支持 `strictGrounded` 严格闭卷系统指令、`depth` 深度控制与 `highlightIds`（提取划线及其前后 1–2 段原文语境合并注入，避免仅看孤立金句丢背景）。
3. **G3**：
   - 升级 `IngestAudioService.transcribe`：支持 `mode: "merge_notes"`（将 `userNotesMarkdown` 作为不可破坏主骨架，仅融合补充录音细节；将原音频与完整逐字稿拼装入底部标准 `<Toggle>` 块；同时以 `document_revisions` 保存融合前快照支持 1 键回滚）；支持指定 `targetDocumentId` 就地落盘。
4. **G4**：
   - `routes/v1/search.ts` 新增 `POST /search/contextual-related`：复用 `SemanticSearchService` 混合检索 + 严格阈值过滤 + 剔除自身与已双链文档 + 返回命中的真实摘录与原因标签（目标 P95 `<150ms`）。
5. **G5**：
   - 升级 `apps/server/src/lib/context-pack-assembler.ts` 与 `ContextPackService`：逐篇返回精确 BPE Token 占用、信任层级、入选原因与截断清单，支持 `summaryOnlyDocIds`（仅拼摘要+高亮）与 `excludedDocIds`；
   - 新增 `WorkspaceHealthService` + `routes/v1/admin.ts`（或独立 `routes/v1/maintenance.ts`）：按需扫描指定 Space 的重复文档、断链/积压、专题聚类，执行清理/合并/生成索引页均强制走 `TransactionRunner` + 统一 `batchId` 审计记录，天然支持 `AuditRollbackService.rollbackBatch`。
6. **G6**：
   - 升级 `AttachmentService` / `IngestPdfService`：PDF 上传后在后台异步提取页文本写入检索索引（不改写原 PDF 渲染）；图片上传后在开启 OCR/视觉能力时后台异步提取文字写入 `attachments.extracted_text` 并同步 `search_fts`（未配置视觉模型时优雅跳过且零报错）。

### 2.4 `@inkade/sdk` & `@inkade/editor` & `apps/web`
- **`@inkade/sdk`**：补充 `highlights.listAll()`、`highlights.batchSend()`、`search.contextualRelated()`、`maintenance.scanHealth()`、`maintenance.applyHealthAction()`，扩展 `ask` 与 `ingestAudio` 类型定义。
- **`@inkade/editor`**：
  - `packages/editor/src/core/MarginaliaOverlay.tsx` 增加多选批注状态、底部 `MarginaliaBatchActionBar`、`formatHighlightsReviewMarkdown` 一键复制、与 `InlineTrackChangesViewer` 的 `[批注 #N]` 联动标号及接受即 resolve 回调；
  - 新增纯前端轻量录音 Hook 与音频电平条组件（`useVoiceRecorder.ts` + IndexedDB 5s 分片防丢缓存，零第三方重依赖，直接使用浏览器标准 `MediaRecorder` + Web Audio API `AnalyserNode`）。
- **`apps/web`**：
  - `LibraryBulkActionBar.tsx` 接入 `综合 / 提问 (N)`（直开右轨 `AskInkadePanel`）与 `存为上下文包`；
  - `apps/web/src/features/library/` 新增 `LibraryHighlightsMode.tsx`（G2B 全局划线索引视图）与按需体检抽屉 `LibraryHealthAuditDrawer.tsx`（G5B）；
  - `AskScopeControls.tsx` / `AskInkadePanel.tsx` 增加「严格闭卷」开关、`精简 / 详尽` 分段控制与 4 个深度模板芯片；
  - `apps/web/src/features/docs/` 新增静默关联 Hook `useContextualResurfacing.ts`（≥1800ms 防抖 + ≥20 字增量门控）与状态条微标组件；
  - `ContextPackSection.tsx` 升级为透明 Token 占比与双出口工作台，并打通 `⌘K` 与 Library 多选直达；
  - 全局 `UniversalDropzoneProvider.tsx`（G6 全画布拖放路由 + 非阻塞右下角进度微标）+ `QuickCapturePage.tsx` 首屏零阻断轻量化改造（`<300ms` 目标）。

---

## 3. 分阶段实施路线图（Wave 0 先做减法瘦身 + Wave 1–4 渐进交付）

按 **“先给全站顶栏/列表做减法立规矩（防止新能力叠加变驾驶舱）→ 再按现有底座复用度从高到低交付 G1–G6”** 排序，每个 Wave 结束均达到独立可发布、全量门禁全绿状态：

### Wave 0 · 前置减法与防杂乱基座：顶栏 ≤5 槽瘦身 + 列表降噪 + 轻量左栏自定义
- **核心价值**：在引入任何新交互前先把现有界面高危过载点清理干净，确立「Chrome 控件预算」与「正文字宽保护」自动化护栏。
- **交付范围**：
  1. **Daily & 文档页顶栏瘦身**（`DailyHeaderBar.tsx`、`DocumentHeaderBar.tsx`、`TopHeaderBar.tsx`）：
     - Daily 顶栏合并重复的「专注右轨」与全局「Inspector」双胞胎图标，中频「标记复盘」移入纸面日期行尾或 `···`；
     - 文档页顶栏压缩至 **≤ 5 个常驻核心槽位**（`Pin`、`Aa 格式条开关` 收进 `···`；`TOC` 并入右轨或复用 `OutlineTickScrubber`；抽象操作如 `派发` 不再裸奔纸飞机纯图标，宽屏带短文字或归并进 `···`/`⌘K`）；
     - 标题下 `InlineDocumentMetaStrip` 坚守“有值轻显、无值隐身、悬停标题区才淡入 `+ 标签 / + 属性`”。
  2. **高密度列表降噪 & 阅读列宽保护**：
     - `ThreadsView.tsx` 340px 窄栏将顶部 5 段状态 + 第 2 行 Host 切换收敛为 **3 项核心状态（`需处理 | 运行中 | 全部`）+ 1 枚紧凑筛选 Popover**，消灭中文截断并释放列表垂直空间；
     - `TaskItemCard.tsx` 实现 Things 3 级默认降噪（默认仅显 ≤3 项核心元信号，去掉多余“文章·/大纲·”文字前缀只留图标，扩展字段接通 `ViewDisplayPopover` 按需点亮）；
     - `LibraryGridMode.tsx` 默认属性克制（聚焦标题+摘要+空间/时间，附加属性默认由 `Display` 开关控制）；
     - 建立 `MarginaliaOverlay` ↔ `RightRailManager` 宽度让位协议：当右轨展开且可用宽 `<960px` 时，边注流自动收为行边气泡，死保正文列宽 `>= 620px`。
  3. **轻量左栏自定义**（`WorkspaceSidebar.tsx`、`preferences-store.ts`、`packages/core/src/types/preferences.ts`）：
     - 新增轻量「自定义侧栏」Popover：支持勾选隐藏不常用主导航（如 `Threads` / `Tasks` 收进 `更多`）与拖拽调序、持久化 `Pinned / Spaces / SavedViews / Tags` 折叠态、未读角标可选「数字 / 极简圆点 / 静音」。
  4. **自动化防杂乱门禁**（`e2e/layout-craft-gates.spec.ts`）：
     - 新增「核心页顶栏常驻动作槽 ≤ 5 组」「无同屏双胞胎右轨图标」「右轨展开时正文列宽 >= 620px」硬断言。
- **Wave 0 验收标准**：
  - `1440×900` 与 `1280×800` 下 Daily、文档页、Library、Tasks、Inbox、Threads 顶栏均通过 ≤5 槽密度门禁，零文字截断、零相似重复图标；
  - 关闭 `Threads` 导航项并折叠 `Tags` 后刷新页面，左栏自定义偏好 100% 持久生效且 `Threads` 可从 `更多` 随时访问；
  - `TaskItemCard` 默认视图单行视觉干净，勾选 `Display` 扩展字段后即时显示全部高级元数据。

### Wave 1 · 高杠杆快胜：多文档闭卷综合（G2A）+ 批量划词批注修订（G1）
- **核心价值**：复用现有 85% 底座，两周内直接让 Inkade 的「阅读研究」与「长文精修」跨上一大台阶。
- **交付范围**：
  1. `AskInkadePanel` 新增 `strictGrounded` 开关、`concise/detailed` 深度切换、4 个深度模板芯片；
  2. `LibraryBulkActionBar` 与 Space/View 页头接通 `综合 / 提问 (N 篇)` 直开右轨抽屉；
  3. `MarginaliaOverlay` 升级批量勾选队列 + 底部汇总条 + `一键复制带锚点批注 Markdown` + `POST /documents/:id/highlights/batch-send`（内置 AI 批量修订进 `InlineTrackChangesViewer` + 外部线程批量派发）+ 接受修改自动 resolve 对应批注。
- **Wave 1 验收标准**：
  - 在 Library 跨 2 个 Space 勾选 4 篇文档点「综合/提问」，右轨抽屉自动锁定 4 篇并开启严格闭卷；提问无关主题时拒绝瞎编；一键存为新文章带 4 篇 `[[双链]]`；
  - 在一篇长文划 3 处批注并填写修改意见：点击「复制批注清单」产出含章节路径与原文引用的结构化文本；点击「批量修订」进入行内 Diff 逐块审阅，单块接受后对应批注自动 `resolved`，点击整批撤销可完整还原且批注重开；
  - 正文被改导致某条批注锚点漂移时，界面标黄提示并阻止盲目派发。

### Wave 2 · 知识盘活与透明上下文：跨文档划线索引（G2B）+ 写作期静默浮现（G4）+ 透明 ContextPack（G5A）
- **核心价值**：彻底治好“收藏吃灰”和“喂 AI 上下文黑盒截断”，让每一次阅读划线与历史沉淀在写作瞬间自动产生复利。
- **交付范围**：
  1. DB 索引迁移 + `GET /highlights`（含 SQL Scope Pushdown）+ MCP `list_highlights` + Library 现有 48px 顶栏标题旁极轻切换（`文档 | 划线`，绝不新增第二行导航条，支持就地编辑、跨文档多选引用到 Daily、或连同原文语境送进 G2A 综合）；
  2. `POST /search/contextual-related` + `useContextualResurfacing`（1800ms 防抖 + 严格置信阈值 + 最多 3 条）+ 画布右下角极淡悬浮微标（与字数共处，无命中彻底隐形，绝不新增整行硬边框状态栏）+ 展开一键插 `[[双链]]` / 分屏对照 / 忽略；同步升级 `DailyReviewCard` 优先关联近期主题；
  3. `context-pack-assembler` 输出 `breakdown` 明细与截断清单 + `summaryOnlyDocIds` / `excludedDocIds` + 透明 Token 占比工作台 + `复制完整 Markdown` / `复制 MCP 地址` 双出口 + Library 多选「存为上下文包」。
- **Wave 2 验收标准**：
  - Scoped Token 调用 `GET /highlights` 严格遵守 Space / Tag / Kind 边界，越权文档划线 0 泄漏（补齐 Fail-Closed 权限单测）；
  - 写作打字过程中主编辑区 0 跳动、0 弹窗、0 帧率下降；无高置信匹配时微标完全隐形；点击微标插双链不丢失光标；
  - ContextPack 超预算时，截断文档显式标灰可见；将肥大剪藏切为「仅摘要纳入」后，原本被挤出的核心文档实时恢复纳入且 Token 总量即时回落。

### Wave 3 · 全模态零摩擦捕获：语音原生闭环（G3）+ 万能拖放与图片可检索（G6A）
- **核心价值**：彻底打破打字与格式壁垒，补齐“键盘 + 剪藏 + 语音 + 文件/截图”全模态捕获。
- **交付范围**：
  1. 浏览器原生 `MediaRecorder` + `AnalyserNode` 实时电平条 + 5 秒 IndexedDB 本地分片防丢恢复 + 语言偏好锁定芯片；
  2. QuickCapture / Daily 大纲输入行（绝不塞进 Daily 顶栏）/ `/docs/new` 起始芯片与悬停标题轻动作接入非模态录音状态条；
  3. 后端 `IngestAudioService` 支持 `merge_notes` 三段式透明融合（人写速记骨架神圣保留 + 原音频/逐字稿折叠进 `<Toggle>` + 融合前 `document_revisions` 1 键回滚 + 温和待办建议条 + 人工编辑锁定防二次覆盖）；
  4. 全局 `UniversalDropzoneProvider`（PDF / 图片 / 音频 / Markdown 自动路由 + 右下角非阻塞进度微标）+ 正文粘贴 URL 3 秒非阻断转换轻气泡 + PDF 全文静默索引 + 图片异步文字提取入 `search_fts`（不污染正文）。
- **Wave 3 验收标准**：
  - 录制语音中途模拟刷新页面，重开后弹出「恢复本地未上传录音」并成功续传转录；
  - 边录边敲 3 条速记，完成后用户速记骨架 100% 保留、逐字稿折叠于底部 `<Toggle>`、点击撤回融合完整还原；手工修改纪要后不再被静默覆盖；
  - 拖入 PDF 不破坏原生渲染且全文关键词可被 FTS5/Ask 命中；粘入含文字截图后，正文仅见原图但全局搜索图内关键词能直接找到该文档。

### Wave 4 · 按需知识体检（G5B）+ 极速秒开轻捕壳（G6B）
- **核心价值**：在零维护骚扰前提下保持长期知识库健康，并以 `<300ms` 秒开体验锁住移动端与桌面端日常灵感捕获率。
- **交付范围**：
  1. `WorkspaceHealthService`（按 Space 扫描重复文档、失效双链/积压、专题聚类）+ `LibraryHealthAuditDrawer` + 所有整理动作统一走 `batchId` 审计与 `rollbackBatch` 一键回滚；
  2. `/quick-capture`（含 Tauri `?chromeless=1` 与移动端 PWA 快捷入口）轻量化首屏拆分：首屏跳过全量 Workspace 树水合，读取本地缓存 Space + `@inkade/sdk/offline` 离线队列先行落盘 + 后台静默同步；补齐性能门禁测试。
- **Wave 4 验收标准**：
  - 知识库体检仅在用户主动触发时运行，合并重复文档后点击 Toast「整批撤销」完整恢复原文档、标签与划线；
  - Playwright 模拟冷启动与离线状态打开 `/quick-capture`，首屏可交互时间 `<300ms`，离线提交文字/语音后立即进入队列并在恢复网络后自动无损同步。

---

## 4. 质量门禁、许可合规与风险控制

1. **零新增 AGPL/GPL/BSL 依赖**：录音（原生 `MediaRecorder` / `AnalyserNode`）、离线分片（原生 IndexedDB）、批注序列化与 Token 可视化均用标准 Web API 与现有依赖实现，全量通过 `bun run check:licenses`。
2. **权限与安全红线**：
   - `GET /highlights`、`POST /search/contextual-related`、`POST /documents/:id/highlights/batch-send`、`WorkspaceHealthService` 全部复用既有 `scope-guard.ts` 与 SQL Scope Pushdown，严禁仅靠前端过滤；
   - 语音与图片 OCR 严格尊重用户配置的自托管/本地模型端点，绝不隐式上传第三方未授权云端服务；
   - 新增批量修订与体检操作全部接入 `AuditService` 与 `rollbackBatch`。
3. **动态体积预算（遵循 `AGENTS.md`）**：
   - 录音/OCR/体检等低频 UI 组件与重型依赖保持路由/点击级按需懒加载，确保硬防爆守卫（`vendor-pdf`/`mermaid`/`katex`/`graph`/`shiki` 零静态泄漏）100% 通过；
   - 仅在有真实高价值交互增益且触达软基线 `[WARN]` 时同步记录并微调软基线，不为保历史地板阉割体验。
4. **全链路自动化门禁（每 Wave 结束必跑）**：
   - `bun run check:licenses` · `bun run check:i18n`（`zh-CN` / `en-US` 100% 键对称）· `bun run check:motion` · `bun run check:css-tokens` · `bun run lint` · `bun run typecheck` · `bun test` · `bun run scripts/check-web-bundle-budget.ts` · Playwright 真浏览器 E2E 回归（覆盖窄屏 `390×844`、桌面 `1440×900` 与 `?embed=1`）。
