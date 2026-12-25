# Inkade v1.1 产品口碑与跨端体验打磨施工主计划（可执行终版）

> **权威口径**：本文档为 Inkade v1.1 口碑打磨专项（覆盖 Web `apps/web`、共享编辑器 `packages/editor`、共享 UI `packages/ui`、剪藏扩展 `apps/clipper`、移动端局部视图 `apps/mobile` 与对称多语言 `packages/i18n`）的**唯一权威可执行施工计划**。
> **核验基线**：基于 `dev @ 95ae3c973`（已同步复核至最新 `dev @ bb7b64997`）完成两组独立双盲审计交叉对账、逐文件源码实证与独立只读交叉终审；待内存优化 Phase 3 合流后，仅需按需刷新局部行号偏移即可直接启动施工。
> **零迁移与零服务端改动承诺**：全计划 **0 Drizzle SQL 变更、0 Sync V4 协议变更、0 新增 MCP 工具（严守 `check:mcp-ssot` `40 / 42` 硬配额）、0 触碰 `apps/server/**` 与 `packages/db/**`**。
> **关联文档**：继承 [AGENTS.md](../AGENTS.md)、[apps/mobile/AGENTS.md](../apps/mobile/AGENTS.md)、[UX-DESIGN-SYSTEM.md](./UX-DESIGN-SYSTEM.md) 与 [UI-UX-MASTER-REMEDIATION-PLAN.md](./UI-UX-MASTER-REMEDIATION-PLAN.md)；移动端零服务端闭环与小组件专项见姊妹计划 [INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN.md](./INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN.md)。

---

## 一、跨计划唯一归属边界与双盲审计源码裁决

### 1.1 与《Mobile 零服务端首屏 + 小组件主计划》的零撞车边界契约

为确保两份 v1.1 专项计划无论是**前后串行推进**还是**多工作树并行施工**均不发生任何业务文件写冲突，针对口碑清单中存在交集的 **P0-2** 与 **P1-4** 锁定以下**文件级唯一归属边界**：

| 交叉领域 | 唯一归属计划 | 精确文件归属边界 | 防撞车硬约束 |
| :--- | :--- | :--- | :--- |
| **P0-2 全项**<br>（Mobile `local_only` 四大 Tab 适配器闭环、首绑 `merge_existing`、ZIP 导入导出、Android AppWidget V2 原地勾选、Desktop Tauri 托盘 Popover） | **[INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN.md](./INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN.md)** | `apps/mobile/src/{store,providers,api,storage,capture}/**`、`apps/mobile/src/features/{daily,inbox,tasks,connect,settings}/**`、`apps/mobile/plugins/**`、`apps/mobile/modules/inkade-offline-shell/**`、`apps/desktop/**`、`apps/web/src/pages/{TrayPopoverPage.tsx,QuickCapturePageContent.tsx}` | **本计划零排工**，仅保留跨文档引用指针 |
| **P1-4 Web 端**<br>（Web 顶栏 `SyncStatusPill` 健康语义点、断连掩蔽修复、冲突掩蔽死信修复、同步进行中计数透出、待上传文案直白化） | **本计划（Wave 1）** | `apps/web/src/features/sync/{SyncStatusPill.tsx,sync-presenters.ts}`、`packages/i18n/src/locales/{zh-CN,en-US}/sync.ts` | 《Mobile 计划》严禁触碰 `apps/web/src/features/sync/**` 与 `locales/*/sync.ts` |
| **P1-4 Mobile 端**<br>（Mobile `local_only` 顶栏假绿点与飞行模式假离线横幅、`SyncHealthContent` 在线待传误亮绿字、3 处残留 `CloudOffIcon` 替换、登出弹窗内嵌备份导出） | **[INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN.md](./INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN.md)（Wave 1）** | `apps/mobile/src/features/inbox/TabsStatusBanners.tsx`、`apps/mobile/src/features/settings/{SyncHealthContent.tsx,SettingsHubContent.tsx}`、`apps/mobile/src/components/OfflineStatusBar.tsx`、`apps/mobile/src/features/capture/CaptureComposerBody.tsx`、`apps/mobile/src/features/search/SearchResultsBody.tsx` | **本计划零触碰上述 6 个文件**，避免与 `local_only` Inbox/Settings 改造撞车 |
| **本计划保留的 3 处移动端体验打磨**<br>（P0-3 Library 行元数据、P1-5 `/` 面板搜索框、P1-6 底部毛玻璃胶囊对比度与 `sepia` 暖纸底色） | **本计划（Wave 1 & Wave 2）** | `apps/mobile/src/features/library/{library-helpers.ts,LibraryDocumentRow.tsx}`、`apps/mobile/src/editor/DocumentTriggerSheet.tsx`、`apps/mobile/src/shell/{FloatingCapsuleTabBar.tsx,floating-tab-bar-motion.ts}`、`apps/mobile/src/theme/token-palettes.ts`、`apps/mobile/modules/inkade-glass/**` | 与《Mobile 计划》文件集 **100% 正交无交集**（《Mobile 计划》仅改 `inkade-offline-shell` 与 `DocumentSheets*`，不碰 `inkade-glass`、`DocumentTriggerSheet` 或 `library`） |
| **共享 `@inkade/i18n` 字典分片** | 按子文件与键前缀严格隔离 | 本计划 Wave 1 改 `locales/*/{editor,sync,common,settings,agent,clipper}.ts` 及 `mobile.ts:872-876` 既有 3 键，Wave 2 独占改 `locales/*/workspace.ts`；《Mobile 计划》Wave 1–2 仅追加 `mobile.{localVault,connect,shell.widget}*`，Wave 3 独占改 `locales/*/desktop.ts` | `Wave 1 ∥ Wave 2` 100% 零文件交集；跨计划除 `mobile.ts` 尾部追加外全部字典文件物理隔离 |

---

### 1.2 双盲审计分歧点源码级核验裁决表（100% 实证定案）

| 口碑项 | 分歧 / 待核焦点 | `dev @ 95ae3c973` 源码实证真相 | 终审定案 |
| :--- | :--- | :--- | :--- |
| **P0-1** | 服务端 `search-exec.ts` 的 `matchSource = "hybrid"` 是否把纯语义结果混入 Tier 3 造成异步插队？ | 实查 `apps/server/src/services/semantic/search-exec.ts:439-445`：`if (kw && sem) matchSource = "hybrid" else if (sem) matchSource = "semantic"`。仅当 FTS5 关键词 `ftsMap`（`kw`）**同时命中**时才标 `"hybrid"`（理应归入 `bodyOrKeyword` Tier 3）；纯向量命中（`!kw && sem`）严格标为 `"semantic"` 并被 `packages/core/src/projections/search-merge.ts:277-325` 压入 Tier 4 垫底。 | **剔除服务端假阳性（零改 `apps/server`）**；仅在客户端 `CommandPalette.tsx:242-248` 锁定首轮已有命中时的焦点项，并让 `useCommandPaletteState.ts:45` 尊重 `showAiShortcuts` 与用户上次选择的 `searchMode`。 |
| **P0-1** | 阅读态划词与全局 `showAiShortcuts` 逃逸范围有多大？ | ① `packages/editor/src/reader/article-reader/ReaderSelectionToolbar.tsx:214-249` 将 `onAskAgent` 设为全条唯一实心主按钮 `variant="default"`，排在 `onExcerptToDaily` 与 `onCopyQuote` 之前，且无 `showAiShortcuts` 入参；② `apps/web/src/features/docs/DocumentDetailStage.tsx:462` 无条件传 `onAskAgent: ctx.askForAnchor`（而同文件 L345 给编辑态传了 `showAiShortcuts`）；③ `packages/editor/src/article/article-editor/useArticleEditorInstance.ts` 中 `Mod+J` 快捷键与 `apps/web/src/features/docs/DocumentHeaderMenu.tsx:163-196` `ai-sub` 均未受 `showAiShortcuts` 门控。 | **全部实锤纳入 Wave 1**：重排阅读划词条并降级 `AskAgent` 为尾部 `ghost` 按钮，打通阅读态、`Mod+J` 与文档头菜单对 `showAiShortcuts` 的统一门控。 |
| **P0-3** | 高亮流「纯引用 vs 带想法」是否已闭环？是否要新增 `bookshelf` 第 6 视图？ | ① `HighlightFeedCard.tsx:145-215` 虽已拆出 `highlight-quote-layer-*` 与 `highlight-note-layer-*` 双层 DOM，但 Web 引文层仅有一颗 `size-2` 小圆点，无柔和语义色底衬（弱于 Mobile `LibraryHighlightsFeed.tsx`），且 `HighlightsToolbar.tsx` 缺「全部 / 带想法 / 纯引用」快速过滤；② `LibraryGridCard.tsx:207,343` 将剪藏来源域锁死在默认 `false` 的 `showProperties` 下，且封面仅限 `kind === "clip"`（即便 `typed-properties.ts:258-266` 已提取 `article` 的 `properties.coverImageUrl`）。 | **否决新增 `bookshelf` 第 6 视图与 `coverBlobId` DB 迁移**；直接在 `LibraryGridCard` 解锁剪藏默认来源域与 `article + clip` 通用封面展示，扩散 `readingMinutes` 至 List/Board/Inbox/Mobile 行，并补齐 Web 高亮色卡微底衬与三态筛选（Wave 2）。 |
| **P1-4** | Web `SyncStatusPill` 除空闲态过暗外，是否存在状态掩蔽 Bug？ | 实查 `SyncStatusPill.tsx:323-339,369,414` 与 `sync-presenters.ts:81-145` 全部实锤：① 空闲态 `quiet: true` 仅渲染无字灰勾；② 当 `queuedCount > 0` 时 `basePresentation.quiet` 为 `false`，导致 `if (basePresentation.quiet && isConnectionIssue)` 被跳过，**连不上自托管服务端时仍显示普通「待同步 N」而掩盖断连告警**；③ `sync-presenters.ts:116-123` 在 `conflictCount > 0` 时提前 `return`，**彻底掩蔽 `deadLetterCount > 0` 死信告警**；④ `tone === "syncing"` 将计数标签设为 `sr-only`，上传过程中看不到剩余待传条数。 | **4 项 Web 同步灯缺陷合并入 Wave 1 一次性根治**；Mobile 侧同步灯归入《Mobile 计划》Wave 1。 |
| **P1-5** | `/` 中文筛选漏点与顿号 `、` 真实行为是什么？ | ① Article/Outline `/` 仅有简拼无全拼，且 **QuickCapture / Composer**（`packages/editor/src/composer/useComposerTriggers.ts:154-182`）、**Web `⌘K` 导航命令**（`command-action-builders.tsx`）与 **Mobile `/` 块面板**（`apps/mobile/src/editor/DocumentTriggerSheet.tsx:266-310` 显式隐藏搜索框）均缺中文/拼音过滤；② `trigger-detection.ts:39` 与 `outline-helpers.ts:153` 严格仅认 ASCII `/`（正文敲 `、` 绝不误触），但若已输入 `/` 打开菜单后在中文输入法非合成态敲入 `、`（U+3001），`、` 会被吞入 `query` 导致悬挂空白菜单；③ `preferences-pure.ts:264-283` 默认个人 Prompt、`template-catalog.ts:115-122` 变量示例及 `zh-CN/*.ts` 多处产品词残留英文混排，`zh-CN/common.ts:546` 含个人名示例。 | **严禁引入第三方拼音库**；静态字典补全全拼+简拼，打通 Composer / `⌘K` / Mobile `/` 三处断点；保持正文 `、` 零误触并在 `/query` 遇 `、` / 全角标点时干净收起菜单；清零全部实锤漏译（Wave 1 & Wave 3）。 |
| **P1-6** | 日历窄并行块与 Mobile `FloatingCapsuleTabBar` `sepia` 暖纸失配是否属实？ | ① `AgendaEventCard.tsx:118-192` 仅按事件时长切 `compact`/`roomy`，未感知并行列宽，3 并发窄列下时间戳挤爆标题；② 实查 `apps/mobile/app/(tabs)/daily.tsx:110` 使用 `<MobileScreen surface="paper">`，而 `FloatingCapsuleTabBar.tsx:245-247,296` 仅从 `groupedCanvas` / `canvas` 取 `edgeColor`（**完全忽略 `Daily` 页在 `sepia` 模式下的 `theme.colors.paper.background`**，形成冷白渐变压暖纸正文的色差断层），同时主胶囊未传 `strong` 且 `solidBackdropHeight` 仅遮 58%。 | **两席发现互补合流（Wave 2）**：Web 日历加 `@container/fc-card` 窄列折叠 + Single Rim 虚线拖拽框；Mobile 底栏补齐 `Daily` 页 `paper.background` 联动 + 主胶囊 `strong` + 78% 托底与对比度校准。 |
| **P1-7** | 三个克制 AI 微交互如何兼顾 DAG 边界与 `check:mcp-ssot` `40/42` 红线？ | ① 实查 `scripts/check-mcp-ssot.ts:44` `MAX_MCP_TOOL_COUNT = 42`（现已占 40 槽）；② `.dependency-cruiser.cjs:196-250` 强制 `editor-dag-core-boundary`（`core` 禁导 `render/composer/article`）、`editor-dag-reader-boundary`（`reader` 禁导 `article/outline/composer`）与 `core-zero-cross-package-i18n`（`packages/core` 禁导 `packages/i18n`）。 | **0 新增 MCP 工具、0 服务端改动（Wave 3）**：将无 Tiptap 依赖的 `ReadOnlyLookupPopover` 下沉至 `packages/editor/src/core/` 赋能阅读态原位释义；在 `packages/editor/src/core/` 做 `builtInKey` UI 层默认模板中文化；打磨纯本地 `DocumentCardSplitDialog` 三步引导、标题微调与结果直达链接。 |

---

## 二、锁定架构与产品决策表（含明确不做清单 Non-Goals）

### 2.1 六大锁定架构与体验决策

| 编号 | 决策主题 | 锁定工程方案与不可退让护栏 |
| :--- | :--- | :--- |
| **D1** | **划词与检索「零 AI 劫持」及 `showAiShortcuts` 统一总闸** | 1. **阅读态划词条重排**：`ReaderSelectionToolbar` 固定顺序为 `[复制引用 (ghost)] \| [高亮色点] [添加批注 (ghost)] \| [摘录至今日 (ghost)] \| (showAiShortcuts ? [原位释义 (ghost)] [追问 Agent (ghost)] : null)`，彻底取消 `AskAgent` 的 `variant="default"` 实心主色特权。<br>2. **全入口服从 `showAiShortcuts`**：补齐 `ArticleReader`、`useArticleEditorInstance`（`Mod+J` 快捷键）与 `DocumentHeaderMenu`（`ai-sub` 派发动作）对 `preferences.layout.showAiShortcuts` 的门控；将 100% 纯本地确定性工具「长文拆卡…」从 `ai-sub` 移至常规整理动作区，关闭 AI 开关时绝不误藏本地工具。<br>3. **`⌘K` 模式尊重偏好与防异步跳变**：`useCommandPaletteState` 记忆用户选择的 `searchMode`（当 `showAiShortcuts === false` 时默认 `"keyword"`）；`CommandPalette` 在用户未手动移动光标但 Stage 1 本地检索已产出首项时，锁定 `highlightedEntryId` 不被 150ms 后到达的 Stage 2 异步结果静默顶替。 |
| **D2** | **跨页卡片视觉身份统一（Grid 增强替代新建视图）** | 1. **剪藏来源域默认可见**：`LibraryGridCard` 与 `LibraryListRowItem` 中对 `doc.kind === "clip"` 的 `sourceDomain + ClipFavicon` **解耦 `displayOptions.showProperties`**，消除「Inbox 有来源域、归档进 Library 后来源域消失」的割裂。<br>2. **通用封面与阅读时长跨页透出**：`LibraryGridCard` 封面渲染条件放宽为 `(doc.kind === "clip" \|\| doc.kind === "article") && Boolean(propsInfo.coverImageUrl)`（直接复用 `typed-properties.ts:258-266` 既有提取能力）；将 `DocumentSummary.readingMinutes` 扩散至 `LibraryListRowItem`（宽容器尾槽）、`LibraryBoardColumn`、`InboxQueueRowItem`（剪藏行）与 Mobile `LibraryDocumentRow`。<br>3. **高亮流引文色卡与三态筛选**：Web `HighlightFeedCard` 复用 `COMMENT_COLOR_SPECS` 为引文块注入极轻柔和色底（对齐 Mobile 视觉层次，区分轻盈「纯引用色卡」与「引文微底 + 独立想法框」），并在 `HighlightsToolbar` / `LibraryHighlightsMode` 增加零 API 改动的客户端分段筛选：`全部 / 带想法 / 纯引用`。 |
| **D3** | **Web 顶栏同步状态灯「诚实、清晰、零掩蔽」** | 1. **健康空闲态可辨识**：`SyncStatusPill` 空闲已同步态以 6px 语义翠绿圆点（`bg-success`）替代灰色无字对勾，宽屏（`xl:inline`）附极简「已同步」文案，窄屏保持紧凑圆点 + `aria-label`/Tooltip。<br>2. **消除三处状态失明**：① `resolveEffectiveSyncPillState` 去掉 `basePresentation.quiet` 前置限制，当 `isServerUnreachable` 或 `isReconnecting` 且存在本地待传项时，明确呈现「服务不可达 · N 条未上传 / 重连中 · N 条未上传」；② `resolveSyncPillPresentation` 在 `conflictCount > 0 && deadLetterCount > 0` 时联合呈现双告警计数（拒绝冲突掩蔽死信）；③ `tone === "syncing"` 且 `totalPending > 0` 时保留紧凑剩余条数显示，不再塞入 `sr-only`。 |
| **D4** | **静态轻量全拼/中文检索 + `、` 防误触 + 全汉化收口** | 1. **零依赖全拼与跨入口对齐**：在 `@inkade/i18n` `slashKeywords*` 与 `outline-slash-registry.tsx` 补齐 19 条 Slash 命令全拼词根（~0.8 KB 静态文本，0 运行时拼音库）；为 `useComposerTriggers.ts`（QuickCapture `/`）与 `command-action-builders.tsx` / `useCommandPaletteActions.tsx`（`⌘K` 命令）统一接入 `scoreCommandMatch` + 对称 `cmdk.keyword*`；放开 Mobile `DocumentTriggerSheet.tsx` Slash 模式下的 `MobileSearchInput` 并接入关键词过滤。<br>2. **顿号 `、` 与全角 `／` 双向守卫**：维持正文输入 `、`（U+3001）与 `／`（U+FF0F）**永不触发** Slash 菜单并补齐独立单测；同时在 `detectEditorTrigger` 与 `extractSlashTrigger` 的 `/query` 字符集中排除 `、` 及中文全角句读符，使已开启 `/` 菜单后误敲 `、` 时立即退出触发态而非残留空列表。<br>3. **漏译与隐私占位清零**：清零 `zh-CN/{editor,settings,common,mobile,agent,clipper}.ts` 残余中英混杂产品词、`template-catalog.ts` 英文变量预览示例、`agent-mention.tsx` 硬编码兜底，并将 `zh-CN/common.ts:546` 个人名示例改为中性泛称。 |
| **D5** | **日历 Single Rim 窄块保护 + 移动底栏毛玻璃与暖纸对齐** | 1. **FullCalendar 窄并行块与拖放预览**：为 `.inkade-fc-event-card` 开启 CSS Container Query（`@container/fc-card`），容器宽 `< 88px` 时自动折叠 `compact` 态后缀时间戳，优先保障并行任务标题可读；为 `model.isMirror === true` 节点标记 `data-agenda-mirror="true"`，在 `fullcalendar.css` 应用虚线主色外框 + 18% 主色微底 + 轻抬升阴影（**严守 Single Rim 铁律，零左竖彩条**）。<br>2. **Mobile `FloatingCapsuleTabBar` 对比度与 `sepia` 修复**：当 `activeTab === "daily"` 时 `edgeColor` 消费 `theme.colors.paper.background`（彻底消灭暖纸模式底栏冷白渐隐断层）；主 4-Tab `<NativeGlassSurface>` 启用 `strong`；`solidBackdropHeight` 从 `0.58 * H` 提升至 `0.78 * H`（`FADE_ABOVE_DOCK_HEIGHT` `28 -> 34`）；未选中标签改用 `theme.colors.recessedForeground`，同步微调 `scrimStrong` 与原生 `inkade-glass` `strong` 不透明度。 |
| **D6** | **克制 Opt-in AI 三微交互（严守 DAG 锁与零新 MCP 槽位）** | 1. **阅读态原位释义（`Quick Lookup`）**：将无 Tiptap 依赖的纯只读浮层抽为 `packages/editor/src/core/ReadOnlyLookupPopover.tsx`（仅依赖 `@inkade/ui`、`@inkade/i18n`、`@inkade/core/pure` 与 `core/` 同层定位工具，100% 符合 `editor-dag-core-boundary`）；`article/menus/InlineLookupPopover.tsx` 瘦身为薄适配壳复用该组件，`reader/article-reader/ArticleReader.tsx` 在 `showAiShortcuts && onAiLookupStream` 下提供只读原位释义（默认严格 `selectionOnly` 出站保护，关闭后零正文污染、零滚动跳变）。<br>2. **个人 Prompt 内置模板本地化**：保持 `packages/core/src/preferences-pure.ts` 零 `i18n` 依赖（守 `core-zero-cross-package-i18n`），新增 `packages/editor/src/core/personal-prompt-localize.ts`，当 `tpl.builtInKey` 对应标题/指令仍等于内置英文原值时自动映射为 `zh-CN`/`en-US` 对称文案（用户一旦自定义编辑即保留用户原文），并在 `AdeInlineActionMenu` 增加「管理模板」直达入口。<br>3. **长文三步拆卡精修**：保持 `document-card-split.ts` 100% 确定性本地 Markdown + FTS5 查重架构（零强制 LLM），为 `DocumentCardSplitDialog` 补齐三步视觉进度条、候选卡标题行内微调与 `CardSplitResultBanner` 新建/合并卡片点击直达回调 `onOpenDocument(docId)`。 |

---

### 2.2 明确不做清单（Non-Goals & Anti-Scope-Creep）

- **不新增第 6 种 `bookshelf` 资料库视图枚举，也不新增 `coverBlobId` 数据库列**：避免污染 `packages/core` Preferences Schema、Sync 偏好合并与全套路由状态，零迁移在现有 Grid 视图内达成封面书架观感。
- **不引入 `pinyin-pro` 或任何第三方运行时拼音词典依赖**：避免撑爆 `apps/mobile/assets/web-dist`（`7.00 MiB` 软线）与 `apps/clipper` 内容脚本体积预算（`<= 650 KB`），亦零新增 `check:licenses` 审计负担。
- **不在日历事件卡上添加左竖彩色边框**：`packages/ui/src/theme/fullcalendar.css:19` 与 Tier G1 `check:css-tokens` 明确封禁左竖彩条。
- **不新增任何 MCP 工具、不修改 `apps/server/**` 或 `packages/db/**`**：死守 `check:mcp-ssot`（`40 / 42`）余量与服务端零碰撞红线（服务端 `ask-service.ts` 等内部 SSE 提示字符串留归后续服务端专项，不在本前端/编辑器计划越界触碰）。
- **不修改任何 Tier G1 / Tier G2 受保护文件，不新增 `.eslint-suppressions/*.json` 抑制项，不触碰 `apps/mobile/app/**` 路由壳文件（死守 `<= 220L`）**。
- **不重复纳入 Mobile `local_only` 适配器/状态灯或 Android/Desktop 小组件施工**：全部唯一归口于 [INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN.md](./INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN.md)。

---

## 三、可执行波次拓扑与自然模块切片详表

### 3.1 波次依赖与并行/串行调度图

```mermaid
flowchart LR
  subgraph Plan1["计划 1：INKADE-V1.1-UX-POLISH-PLAN（零改 server/db）"]
    W1["Wave 1（P0 · ~26 文件）\n零 AI 劫持 + Web 同步真相灯\n+ / 与 ⌘K 中文全拼及漏译清零"]
    W2["Wave 2（P0/P1 · ~16 文件）\n跨页卡片身份与封面 + 引文/想法色卡\n+ 日历窄块/拖放框 + Mobile 毛玻璃与暖纸"]
    W3["Wave 3（P1 · ~11 文件）\n阅读态 ReadOnlyLookupPopover DAG 下沉\n+ 个人模板中文化 + 三步拆卡打磨"]
    W1 -->|"串行依赖（同改 ReaderSelectionToolbar /\nArticleReader / DocumentDetailStage /\nDocumentHeaderActionRow / editor.ts）"| W3
  end

  subgraph Plan2["计划 2：INKADE-MOBILE-LOCAL-FIRST-AND-WIDGET-PLAN"]
    P2["Wave 1–3（Mobile local_only +\nAndroid AppWidget V2 + Desktop Tray）"]
  end

  W1 <-.->|"生产文件 100% 正交\n（单树推荐 W1→W2→W3；多树可 W1 ∥ W2）"| W2
  Plan1 <-.->|"业务组件 100% 零交集\n（仅共享 i18n 按命名空间隔离）"| Plan2
```

- **串行硬约束**：**Wave 3 必须在 Wave 1 合流之后执行**（两者共享 `ReaderSelectionToolbar.tsx`、`ArticleReader.tsx`、`DocumentDetailStage.tsx`、`DocumentHeaderMenu.tsx` 及 `packages/i18n/src/locales/*/editor.ts`）。
- **正交可并行对**：**Wave 1 与 Wave 2 生产文件零交集**。默认推荐在单一工作树（`WIP=1`）按 `Wave 1 → Wave 2 → Wave 3` 顺序快速提交；若开启双工作树并发通道，Wave 1 与 Wave 2 可安全并行开发后合流，再进入 Wave 3。

---

### 3.2 Wave 1：零 AI 劫持 + Web 同步真相灯 + `/` 与 `⌘K` 中文全拼及漏译清零（P0 · ~26 个生产文件）

#### 1) 精确文件清单（基于 `dev @ 95ae3c973` / `bb7b64997` 行号）
- **阅读/编辑划词与 `⌘K` 零劫持（12 文件）**：
  - `packages/editor/src/reader/article-reader/ReaderSelectionToolbar.tsx`（L26-49, L173-250）
  - `packages/editor/src/reader/ArticleReader.tsx`（L180-185 透传 `showAiShortcuts?: boolean`，并确保在只读且 `showAiShortcuts === false` 时依然挂载 `ReaderSelectionToolbar` 保留「复制引用」能力）& `packages/editor/src/reader/index.ts`
  - `packages/editor/src/article/article-editor/useArticleEditorController.ts`（L140-175 将 `showAiShortcuts` 透传进入 `useArticleEditorInstance`）
  - `packages/editor/src/article/article-editor/useArticleEditorInstance.ts`（L174, L240-245 `Mod+J` 快捷键遵守 `showAiShortcuts`）
  - `packages/editor/src/article/article-editor/ArticleEditorOverlays.tsx`（L167-182 `showAiShortcuts === false` 时拦截 `<AdeInlineActionMenu>` 挂载）
  - `apps/web/src/features/docs/DocumentDetailStage.tsx`（L345, L457-468 读取并透传 `preferences.layout.showAiShortcuts` 给 `<ArticleReader>`）
  - `apps/web/src/features/docs/{document-detail-view-props.ts,DocumentHeaderBar.tsx,DocumentHeaderActionRow.tsx,DocumentHeaderMenu.tsx}`（透传可选 `showAiShortcuts = true` 避免无 `PreferencesProvider` 的独立组件单测崩溃：当 `showAiShortcuts === false` 时在 `DocumentHeaderMenu.tsx:163-196` 隐藏 `dispatch-ade` / 纯 AI 子项，并将纯本地工具 `split-into-cards` 收归文件/整理子菜单以维持顶层菜单项 `<= 10`）
  - `apps/web/src/components/command-palette/useCommandPaletteState.ts`（L45 `searchMode` 记忆与 `showAiShortcuts === false` 回落 `"keyword"`）
  - `apps/web/src/components/command-palette/CommandPalette.tsx`（L241-248 首轮命中焦点稳定锁）
- **Web 顶栏同步状态灯除盲（3 文件）**：
  - `apps/web/src/features/sync/SyncStatusPill.tsx`（L35-39 解锁 `PILL_TONE_CLASS.quiet` 在 `xl:` 宽屏下的 `size-7 px-0` 固定宽度限制与 `.syncing` 有待传计数时的紧凑胶囊宽度；修复 L307-345, L369, L410-416）
  - `apps/web/src/features/sync/sync-presenters.ts`（L81-156）
  - `packages/i18n/src/locales/{zh-CN,en-US}/sync.ts`（对称更新待上传、断连待上传、冲突+死信联合告警词条）
- **`/` 与 `⌘K` 中文全拼覆盖、`、` 收起守卫与全汉化清零（11+ 对称字典文件，**不触碰 `workspace.ts` 以保 W1 ∥ W2 正交**）**：
  - `packages/core/src/triggers/trigger-detection.ts`（L39）& `packages/core/src/outline/outline-helpers.ts`（L153）
  - `packages/editor/src/outline/outline-editor/outline-slash-registry.tsx`（L30-175 补齐 19 项全拼词根）
  - `packages/editor/src/composer/useComposerTriggers.ts`（L154-182 为 `todo`/`h2`/`quote`/`highlight` 接入 `keywords` 与 `scoreCommandMatch`）
  - `apps/web/src/components/command-palette/{command-keywords.ts,command-action-builders.tsx,useCommandPaletteActions.tsx}`（全量导航与快捷动作接入 `cmdk.keyword*` 中文+全拼+简拼）
  - `apps/mobile/src/editor/DocumentTriggerSheet.tsx`（L266-310 放开 Slash 搜索框并按 `query` + `slashKeywords*` 实时过滤 `SLASH_BLOCK_OPTIONS`）
  - `packages/editor/src/template/{template-catalog.ts,LiquidInlineVariableMenu.tsx,LiquidTemplateToolbar.tsx,TemplateTokenDecorationExtension.ts,useLiquidTemplateEditor.ts}`（`template-catalog.ts:94-122` 约 20 处模块级常量英文 `sample` 升级为 `sampleKey`，并在 4 处消费端统一走 `t(item.sampleKey)`）& `packages/editor/src/article/extensions/agent-mention.tsx`（L104-125）
  - `packages/i18n/src/locales/{zh-CN,en-US}/{editor,common,settings,mobile,agent,clipper}.ts`（19 条 `slashKeywords*` 全拼补全 + 模板变量 `sampleKey` + 残余中英混排词与 `common.ts:546` 隐私示例名清零）

#### 2) 核心契约与代码形态
- **`ReaderSelectionToolbar` 零劫持契约**：
  ```tsx
  // 顺序：[复制引用] | [颜色圆点 + 添加批注] | [摘录至今日] | (showAiShortcuts && onAskAgent ? [追问 Agent (ghost)] : null)
  <Button className="rounded-full" onClick={() => onCopyQuote(overlayState.anchor)} size="xs" variant="ghost">
    <CopyIcon />{t("reader.copyQuote")}
  </Button>
  {/* ColorSwatchPicker + addNote + excerptToDaily ... */}
  {showAiShortcuts !== false && onAskAgent ? (
    <Button className="rounded-full" onClick={() => { onAskAgent(overlayState.anchor); onClose(); }} size="xs" variant="ghost">
      <ChatPlusIcon />{t("reader.askAgent")}
    </Button>
  ) : null}
  ```
- **`SyncStatusPill` 断连与死信不掩蔽契约**：
  - `sync-presenters.ts`：当 `state.conflictCount > 0 && state.deadLetterCount > 0` 时使用新增对称键 `sync.statusConflictAndDeadLetter`（如 `{{conflicts}} 处冲突 · {{deadLetters}} 条需处理`）；
  - `SyncStatusPill.tsx`：将 `if (basePresentation.quiet && isConnectionIssue)` 修正为在 `presentation.tone !== "destructive" && isConnectionIssue` 时均上浮连接异常态（若 `totalPending > 0` 则使用 `sync.statusUnreachablePending` / `sync.statusReconnectingPending`，绝不把断连伪装成正常排队）；
  - `tone === "syncing"`：当 `state.pendingCount + state.inFlightCount + state.pendingBlobCount > 0` 时展示紧凑计数胶囊而非 `sr-only`。
- **Slash `/query` 遇中文顿号 `、` 干净收起契约**：
  - 正文独立敲 `、` 或 `／` 保持返回 `null`；当紧跟 ASCII `/` 之后出现 `、`（如 `/、` 或 `/bg、`）时，触发匹配正则不将其视为合法命令查询字符（`/(?:^|\s)(\/([^\s、，。！？；：／]*))$/`），使误敲顿号瞬间自动关闭空浮层。

#### 3) 边界陷阱防线
- **DAG 边界**：`ReaderSelectionToolbar.tsx` 仅从 `@inkade/ui`、`@inkade/i18n` 与 `../../core/*` 导入，**严禁导入 `../../article/*` 或 `../../composer/*`**（守 `editor-dag-reader-boundary`）。
- **测试锁定同步（必改既有断言清单）**：
  - `apps/web/src/features/sync/sync-ui.test.tsx:205-210`：旧测试锁死了空闲态 `textContent === ""`、`.bg-success === null`、`span.rounded-full === null` 与 `svg !== null`，须同步更新为「6px `bg-success` 语义绿点 + `xl:inline` 极简已同步标签」新契约；
  - `apps/web/src/features/docs/document-ui-craft.test.tsx:456,464`：旧测试锁死了 `editItems.length <= 10`（现已满 10 项）与 `"Hand off to AI"` 文本，将 `split-into-cards` 收归 `File` 子菜单（保持 `testId="document-split-cards-item"` 不变且顶层 `<= 10` 项）并补充 `showAiShortcuts=false` 隐藏 AI 菜单的测试分支。
- **移动离线编辑器同步**：因修改了 `packages/editor` 与 `apps/mobile/src/editor/DocumentTriggerSheet.tsx`，Wave 1 收尾**必跑 `bun run prepare:mobile-editor`**。

#### 4) 波次门禁与必过单测
```bash
bun run check:i18n && bun run check:deps && bun run check:privacy-hygiene && bun run check:health:strict && bun run prepare:mobile-editor
bun run lint:changed && bun run typecheck && bun run test
```
- 新增/更新回归单测：
  1. `ReaderSelectionToolbar.test.tsx` / `ArticleReader.behavior.test.tsx`：断言 `showAiShortcuts=false` 时不渲染 `AskAgent` 且 `Mod+J` 不弹面板；`showAiShortcuts=true` 时 `copyQuote` 位于首位且 `AskAgent` 为 `ghost`。
  2. `sync-ui.test.tsx`：断言① 健康态渲染语义绿点；② `pendingCount=2` + `connectivityPhase="server_unreachable"` 时上浮不可达告警而非仅显示 `2 条本地未上传`；③ `conflictCount=1` + `deadLetterCount=2` 时同时暴露两项告警；④ `phase="syncing"` + `pendingCount=3` 时可见剩余计数。
  3. `trigger-detection.test.ts` & `outline-helpers.test.ts` & `useComposerTriggers.test.ts`：断言 `甲、`、`、table`、`／table` 均返回 `null`；`/、` 收起触发器；`/biaoge`、`/daiban` 在 Article / Outline / Composer / Mobile TriggerSheet 均精准命中。
  4. `command-action-builders.test.tsx`：断言 `⌘K` 输入 `shezhi`、`daiban`、`shoujianxiang`、`riji` 命中对应主导航与动作。

---

### 3.3 Wave 2：跨页卡片视觉身份 + 引文/想法色卡 + 日历窄块/拖放框 + Mobile 毛玻璃与暖纸校准（P0/P1 · ~16 个生产文件）

#### 1) 精确文件清单（基于 `dev @ 95ae3c973` / `bb7b64997` 行号，与 Wave 1 100% 零文件交集）
- **跨页卡片身份、封面、读时与高亮色卡（10 文件）**：
  - `apps/web/src/features/library/components/LibraryGridCard.tsx`（L207, L240-245, L343）
  - `apps/web/src/features/library/components/LibraryListRowItem.tsx`（L70-98 剪藏默认 `ClipFavicon`+紧凑域名 + 宽容器尾槽 `readingMinutes`）
  - `apps/web/src/features/library/components/LibraryBoardColumn.tsx`（剪藏卡紧凑来源域与 `readingMinutes`）
  - `apps/web/src/features/inbox/InboxQueueRowItem.tsx`（L330-345 剪藏行补齐 `readingMinutes`）
  - `apps/web/src/features/library/components/HighlightFeedCard.tsx`（L145-215 引文层柔和语义色底衬 + 带想法卡独立分层标识）
  - `apps/web/src/features/library/components/HighlightsToolbar.tsx` & `apps/web/src/features/library/LibraryHighlightsMode.tsx`（新增 `all | with_note | quote_only` 客户端筛选）
  - `packages/i18n/src/locales/{zh-CN,en-US}/workspace.ts`（在 `library.*` 命名空间下新增高亮三态筛选对称词条，与 Wave 1 的 `{editor,sync,common,settings,mobile,agent,clipper}.ts` 完全隔离）
  - `apps/mobile/src/features/library/{library-helpers.ts,LibraryDocumentRow.tsx}`（`buildDocumentMetaSignals` 为 `clip` 注入 `extractSourceDomain(doc.sourceUrl)`，为正整数 `doc.readingMinutes` 注入紧凑读时）
- **Web 日历窄并行块自适应与拖放色框（2 文件）**：
  - `apps/web/src/features/tasks/agenda/AgendaEventCard.tsx`（L133-195 标记 `data-agenda-mirror` 与 `@container/fc-card` 窄态自适应）
  - `packages/ui/src/theme/fullcalendar.css`（L74-95, L230-265 窄容器隐藏紧凑时间后缀 + Mirror 虚线主色外框与 18% 柔底）
- **Mobile `FloatingCapsuleTabBar` 对比度与 `sepia` 暖纸底色（4 文件）**：
  - `apps/mobile/src/shell/FloatingCapsuleTabBar.tsx`（L244-315 `Daily` 页 `paper.background` `edgeColor` + 主胶囊 `strong` + `0.78 * H` 托底 + 未选中 `recessedForeground`）
  - `apps/mobile/src/shell/floating-tab-bar-motion.ts`（`FADE_ABOVE_DOCK_HEIGHT` 由 `28` 调至 `34`）
  - `apps/mobile/src/theme/token-palettes.ts`（L90-109, L158-161 微调 `scrimStrong` 亮 `0.38` / 暗 `0.42`）
  - `apps/mobile/modules/inkade-glass/index.ts`（微调 `GLASS_TINT_PALETTE.*.strong.a` 亮 `0.40` / 暗 `0.48`）

#### 2) 核心契约与代码形态
- **`LibraryGridCard` 剪藏来源域常驻与通用封面契约**：
  ```tsx
  // 1) 来源域：clip 默认常驻展示；非 clip 仍服从 displayOptions.showProperties
  {(doc.kind === DOCUMENT_KINDS.byKey.Clip || displayOptions.showProperties) && propsInfo.sourceDomain ? (
    <span className="inline-flex min-w-0 max-w-36 items-center gap-1.5 text-[11px] text-muted-foreground" ...>
      <ClipFavicon className="size-3.5" domain={propsInfo.sourceDomain} faviconUrl={propsInfo.faviconUrl} />
      <span className="truncate">{propsInfo.sourceDomain}</span>
    </span>
  ) : null}
  // 2) 封面：同时放开 clip 与带 coverImageUrl 属性的 article
  {(doc.kind === DOCUMENT_KINDS.byKey.Clip || doc.kind === DOCUMENT_KINDS.byKey.Article) && propsInfo.coverImageUrl ? (
    <ClipCoverThumbnail coverImageUrl={propsInfo.coverImageUrl} />
  ) : null}
  ```
- **Mobile `FloatingCapsuleTabBar` `sepia` 暖纸底色对齐契约**：
  ```tsx
  const edgeColor =
    activeTab === PRIMARY_NAV_ITEM_IDS.byKey.Daily
      ? theme.colors.paper.background
      : activeTab === PRIMARY_NAV_ITEM_IDS.byKey.Library
        ? theme.colors.groupedCanvas
        : theme.colors.canvas;
  const solidBackdropHeight = dockBottomOffset + Math.round(FLOATING_DOCK_HEIGHT * 0.78);
  ```

#### 3) 边界陷阱防线
- **Single Rim 铁律（Tier G1 `check:css-tokens` 守护）**：`fullcalendar.css` 与 `HighlightFeedCard.tsx` **严禁使用 `border-l-4` / `border-left-width` 左竖彩条或硬编码 Tailwind 调色板类名**；一律采用 `color-mix(in srgb, var(--primary) ...)` 与 `COMMENT_COLOR_SPECS` 语义令牌均匀描边/微底衬。
- **既有单测同步**：改 `LibraryListRowItem.tsx` 与 `token-palettes.ts` / `inkade-glass` 时，必须同步核对并更新 `apps/web/src/features/library/components/LibraryListRowItem.test.tsx`、`apps/mobile/src/theme/tokens.test.ts`、`apps/mobile/src/components/native/native-primitives-polish.test.ts`（L224-236 旧 `scrimStrong` 断言）与 `apps/mobile/src/components/native/inkade-glass-module.test.ts` 中的精确数值断言。
- **UI 基线刷新**：按 `AGENTS.md` 规定同步刷新受影响的 `docs/ui-baseline/` 截图/基线说明（Library Grid/Highlights、Agenda、Mobile Tabs）。

#### 4) 波次门禁与必过单测
```bash
bun run check:css-tokens && bun run check:i18n && bun run check:deps && bun run prepare:mobile-editor
bun run lint:changed && bun run typecheck && bun run test
```
- 新增/更新回归单测：
  1. `library-views.test.tsx` & `LibraryListRowItem.test.tsx`：默认 `showProperties=false` 时 `clip` 仍渲染来源域角标；带 `properties.coverImageUrl` 的 `article` 渲染 `ClipCoverThumbnail`；`readingMinutes=5` 在 Grid/List/Board/Inbox/Mobile 均正确输出。
  2. **新建单测** `apps/web/src/features/library/components/HighlightFeedCard.test.tsx` & `apps/web/src/features/library/LibraryHighlightsMode.test.tsx`：验证纯引用色卡与带想法卡样式分层，切换 `with_note` / `quote_only` 过滤计数与列表精确匹配。
  3. `agenda-kernel.test.tsx`：拖拽预览节点携带 `data-agenda-mirror="true"`，窄容器下标题优先保留。
  4. `native-primitives-polish.test.ts` & `inkade-glass-module.test.ts`：验证 `Daily` Tab + `paperMode="sepia"` 时底栏遮罩色等于 `PAPER_SEPIA_*.background`、主胶囊 `strong === true`、`solidBackdropHeight` 为 `0.78` 比例。

---

### 3.4 Wave 3：克制 Opt-in AI 三微交互终态收口（P1 · ~11 个生产文件，须在 Wave 1 后串行执行）

#### 1) 精确文件清单（基于 `dev @ 95ae3c973` 行号）
- **阅读态 `Quick Lookup` 原位释义 DAG 下沉（6 文件）**：
  - **新建** `packages/editor/src/core/ReadOnlyLookupPopover.tsx`（零 Tiptap 依赖纯只读流式释义浮层）
  - `packages/editor/src/article/menus/InlineLookupPopover.tsx`（改为复用 `ReadOnlyLookupPopover` 的 Tiptap 选区/滚动恢复薄壳）
  - `packages/editor/src/reader/article-reader/ReaderSelectionToolbar.tsx`（在 `showAiShortcuts !== false && onAiLookupStream` 时于尾部渲染 `ghost`「原位释义」按钮）
  - `packages/editor/src/reader/ArticleReader.tsx` & `packages/editor/src/reader/index.ts`（接入 `onAiLookupStream` 状态与 `ReadOnlyLookupPopover`）
  - `apps/web/src/features/docs/DocumentDetailStage.tsx`（L167-185 抽离共享 `buildLookupStreamHandler`，同时供编辑态与阅读态消费，严格保持默认 `selectionOnly` 出站上下文保护）
- **个人 Prompt 内置模板中文化与快捷管理（4 文件）**：
  - **新建** `packages/editor/src/core/personal-prompt-localize.ts`（基于 `@inkade/core/pure` 的 `PERSONAL_PROMPT_BUILT_IN_KEYS` 与 `DEFAULT_PERSONAL_PROMPT_TEMPLATES` 做未改写内置模板的 i18n 解析）
  - `packages/editor/src/article/menus/AdeInlineActionMenu.tsx`（L210-228 消费本地化标题/指令，右侧增设「管理模板」快捷跳转按钮）
  - `apps/web/src/pages/settings/PersonalPromptTemplatesSection.tsx`（展示本地化默认模板占位与标题，用户编辑保存后写入自定义文本）
  - `packages/i18n/src/locales/{zh-CN,en-US}/editor.ts`（新增对称 `personalPromptBuiltIn{Proofread,Outline,Quiz}{Title,Prompt}` 及拆卡引导词条）
- **长文三步拆卡交互打磨（2 文件，其中 `DocumentHeaderActionRow` 透传导航）**：
  - `apps/web/src/features/docs/DocumentCardSplitDialog.tsx`（顶部三步进度指示条、候选卡标题行内编辑、`CardSplitResultBanner` 新建/合并项点击跳转 `onOpenDocument`）
  - `apps/web/src/features/docs/DocumentHeaderActionRow.tsx`（L140-149 向 `<DocumentCardSplitDialog>` 透传 `onOpenDocument={navActions.onNavigateDocument}`）

#### 2) 边界陷阱防线（三大硬架构锁）
1. **死守 `editor-dag-core-boundary` 与 `editor-dag-reader-boundary`**：
   - `packages/editor/src/core/ReadOnlyLookupPopover.tsx` 与 `personal-prompt-localize.ts` **严禁**导入 `@tiptap/*` 或 `../{render,composer,article,reader,outline}/*`；
   - **严禁**从 `@inkade/core` 根入口做运行时值导入（须从 `@inkade/core/pure` 导入 `PERSONAL_PROMPT_BUILT_IN_KEYS` / `DEFAULT_PERSONAL_PROMPT_TEMPLATES`，遵守 `editor-host-and-editor-no-core-root-value-import`）。
2. **死守 `core-zero-cross-package-i18n`**：`packages/core/src/preferences-pure.ts` **一行不改**，所有内置模板多语言映射均在 `packages/editor/src/core/personal-prompt-localize.ts` 完成。
3. **死守 `check:mcp-ssot`（`40 / 42`）**：零新增 MCP 工具，100% 复用既有 `/api/v1/ai/rewrite/stream`（`mode: "lookup"`）REST SSE 接口与 `TokenBudgetLedger` / SQL Scope Pushdown。

#### 3) 波次门禁与必过单测
```bash
bun run check:deps && bun run check:i18n && bun run check:mcp-ssot && bun run check:knip && bun run check:health:strict && bun run prepare:mobile-editor
bun run lint && bun run typecheck && bun run test && bun run check:static
```
- 新增/更新回归单测：
  1. `ArticleReader.behavior.test.tsx`：阅读态划词点「原位释义」流式渲染内容，按 `Escape` 或点击外部关闭后文档正文与滚动偏移量 `0` 变化；`showAiShortcuts=false` 时按钮彻底隐藏。
  2. `PersonalPromptTemplatesSection.test.tsx` & `inline-rewrite-transaction.test.tsx`：`zh-CN` 下未修改的内置模板渲染为「校对 / 提纲 / 出题」及中文 Prompt；用户自定义修改标题或内容后，100% 保留用户自定义值不被覆盖；`en-US` 下保持英文对称。
  3. `document-card-split.test.tsx`：验证三步引导渲染、修改候选卡标题后按新标题落库回链、点击结果横幅中的新建卡片触发 `onOpenDocument(docId)`，且原文档 Markdown 全程未受损。

---

## 四、全计划完成定义（DoD）与四端实机验收清单

### 4.1 自动化门禁总闸（三波收官必全绿）
- [ ] **全量 Lint / 类型 / 静态 20 项门禁**：`bun run lint && bun run typecheck && bun run check:static`（确认 `check:domain-literals` `0/0`、`check:privacy-hygiene` 0 违规、`check:protected-paths` 0 Tier G1/G2 触碰、`.eslint-suppressions/*.json` 0 新增）。
- [ ] **结构健康与包边界**：`bun run check:deps && bun run check:health:strict && bun run check:knip`（所有逻辑文件 `<= 1000L`、单函数 `CC <= 35`、`apps/mobile/app/** <= 220L`）。
- [ ] **移动离线编辑器产物对等**：`bun run prepare:mobile-editor`（`packages/editor-host/dist` 与 `apps/mobile/assets/web-dist` SHA-256 一致，体积 `<= 7.00 MiB` 软线）。
- [ ] **E2E 与独占性能基准**：
  - `e2e/calendar-ai-preferences.spec.ts`、`e2e/a11y-contrast-gates.spec.ts`、`e2e/document-module-comprehensive.spec.ts` 全绿；
  - **独占运行**（无并发构建/E2E）`bun test apps/web/src/__tests__/perf-1000-docs.test.ts` 零预算回归。

### 4.2 四端实机交互验收清单
- [ ] **Web SPA（经 `verify-inkade` 独立隔离实例验真）**：
  1. **阅读/编辑划词与 `showAiShortcuts`**：在默认开启态下，阅读页划词首位为「复制引用 / 高亮 / 摘录」，「原位释义 / 追问 Agent」居末且为轻量 `ghost`；进入设置关闭 `showAiShortcuts` 后，阅读页划词条、编辑页气泡栏、`Mod+J`、文档右上菜单 AI 派发全部干净消失，而「长文拆卡…」依然正常可用且支持改标题与结果直达；`⌘K` 自动切为纯关键词模式且异步加载不跳首项。
  2. **`/` 与 `⌘K` 中文全拼与顿号防误触**：在正文连续输入 `第一、第二、第三` 与全角 `／` 零弹窗闪烁；输入 `/biaoge`、`/daima`、`/daiban` 在文章、大纲与 QuickCapture 均即时命中；输入 `/、` 自动干净收起浮层；`⌘K` 输入 `shezhi`、`shoujianxiang` 直达目标页；中文界面无 `Proofread`/`Callout 提示框`/`Local` 等生硬残留英文。
  3. **跨页卡片与日历**：剪藏归档进 Library 后在默认 `showProperties=false` 下仍清晰显示 Favicon + 来源域名 + 阅读时长；带 `coverImageUrl` 的文章与剪藏在 Grid 呈现封面；Highlights 切换「带想法 / 纯引用」准确且色卡层次分明；周视图 3 个 30 分钟并行日程块标题清晰可读，外部拖入时呈现均匀虚线主色落点框（无左竖彩条）。
  4. **顶栏同步状态灯**：正常态显示克制翠绿圆点；模拟停掉本地 Hono 服务制造待传断连时，胶囊准确警告「服务不可达 · N 条未上传」而非误导为普通待同步。
- [ ] **Mobile（独立模拟器 `emulator-5588`，严禁触碰真机）**：
  1. 打开 `Daily` 页并切换浅色 / 深色 / `sepia` 暖纸模式，滚动长列表经过底部 `FloatingCapsuleTabBar`：确认暖纸模式下底栏渐隐遮罩与纸面背景严丝合缝无冷白断层，主胶囊 `strong` 毛玻璃上 4 个 Tab 图标与未选中标签在粗体正文滚过时对比度清晰达标（`>= 4.5:1`）。
  2. 在移动文档编辑器输入 `/` 唤起 `DocumentTriggerSheet`，顶部搜索框输入 `表格` 或 `biaoge` / `bg` 即时筛出表格块；Library 列表剪藏行展示来源域名与阅读时长。
- [ ] **Desktop Tauri & Clipper 扩展**：
  1. Desktop 主窗口复用 Web SPA 验证顶栏同步灯、`⌘K` / `Ctrl+K` 拼音命令与阅读态原位释义浮层定位无裁切。
  2. Clipper 网页划词条维持 `[复制引用]` 首位与 `showAiAction` 默认关闭；`zh-CN` 扩展设置页中 `Scoped API Token` / `今日 Daily` 等残余混排词已完全对齐中文术语。
