# Proposal

## Why

Inkade 的核心差异化闭环在于“阅读批注 → 带出处摘录 → 第二天接续大纲 → 查清文档关系”，但当前存在四处具体断层：页边批注与右侧检查器各自持有独立编辑态与草稿槽，导致同屏可双开编辑框、切卡覆写草稿、切 Tab 卸载丢草稿且筛选计数不一致；用户中断大纲编辑后缺乏轻量同设备定位恢复；高亮列表仅支持无回链复核清单且无法直接插入指定文章、现役摘录至今日也缺少重复点击防重；局部图谱默认深度为 2 且文档图谱边缺少“引用 vs 语义相似”与方向字段，连线无法点击查证据。本变更将这四项高价值轻甜点收口为统一知识闭环。

## What Changes

- **R1 · 阅读批注单编辑面与共享草稿态**：
  - 将页边批注与右侧检查器的 `editingCommentId`、`expandedIds`、`activeCommentId` 与未发正文/回复草稿提升为文档级共享状态，同一时刻仅允许一个完整讨论编辑面，切至检查器或切换评论不丢失未发草稿与原文锚点。
  - 统一页边与检查器消费同一状态筛选集合（复用第 1 批已落地的讨论数/消息数双单位标注），并修正 `docs/UX-DESIGN-SYSTEM.md:53` 的 `anchorKind` 文档枚举漂移。
- **E · 本机继续上次（滚动定位极简版）**：
  - 基于受控存储工具新建独立模块记录当前账号/工作区最后一次真实编辑的大纲 `(docId, nodeId, updatedAt)`（**不使用自动上云的 `usePreferencesStore`，也不入未同步草稿前缀**），并完整接入登出、切号与强制撤权清理防跨账号串漏。
  - 在今日页提供可忽略、可清除的轻量入口，一键滚动高亮定位到上次编辑的大纲节点（不修改大纲编辑器光标内核）。
- **F · 带出处的摘录与去重插入**：
  - 在保留现役复核清单的同时，新增带原句回链的纯 Markdown 复制格式（复用现役 `> 原句 ([[标题#slug]])` 语法，不新增 Tiptap 扩展）。
  - 在高亮多选栏提供“插入到指定文章”，经 `document.patch_section` + `expectedVersion` 自动保留文章修订快照并加防重提交守卫，同时为现役“摘录至今日大纲”补齐重复点击去重。
- **K3 · 图谱默认一跳与边证据（含先降 CC）**：
  - 先抽取纯函数降低 `useDocumentInspectorQueries`（当前 CC=44，全仓高 CC 棘轮已 31/32）的圈复杂度，守住静态健康棘轮。
  - 将文档局部图谱默认深度由 2 调整为 1（保留 2 跳、全图与列表切换）；扩展文档图谱边结构补充 `kind`（引用 vs 语义相似）、方向与引文依据，为局部图谱连线增加点击查依据，并修复全图邻居抽屉丢弃方向的问题。

## Capabilities

### New Capabilities

- `reading-marginalia-continuity`: 页边批注与右侧检查器的单一互斥编辑面、共享未发草稿与原文锚点，以及统一筛选计数口径。
- `local-resume-outline`: 受账号与工作区隔离且随强制撤权清除的同设备大纲续写定位入口，支持忽略、清除与滚动高亮定位。
- `sourced-highlight-excerpts`: 保留原句回链的纯 Markdown 摘录格式、向指定文章留修订去重插入，以及摘录至今日大纲防重。
- `graph-one-hop-evidence`: 文档图谱默认一跳展示、明确区分引用与语义相似及方向的边证据查询与交互展示。

### Modified Capabilities

<!-- None: 零数据库 DDL 改动、零 Sync 协议改动、不修改既有主规格契约。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/core`：`types/document.ts`（扩展 `DocumentGraphEdge` 补充 `kind`/`relationKind`/`direction`/`evidenceQuote`）。
  - `packages/editor`：`src/core/{marginalia-helpers,useMarginaliaCardRenderer,index}`（共享草稿注入与新增带回链格式化函数，不增 Tiptap 扩展）。
  - `packages/sdk`：`src/react/queries/documents.ts`（透传图谱边扩展字段）。
  - `apps/server`：`services/graph-service.ts`（文档图谱补齐语义边与边方向/证据投影，零 DDL；建议等主分支 V3.2 合入后再执行 K3 服务端切片）。
  - `apps/web`：`features/docs/{DocumentDetailView,MarginaliaOverlay,document-marginalia-bridge,inspector/*}`、`lib/{continue-last-storage,user-scoped-storage,auth-offline-helpers,sync-runtime/session-exit-guard}`、`features/daily/`、`features/library/{LibraryHighlightsMode,useLibraryExtrasMutations}`、`pages/graph/{GraphPage,GraphNodeDrawer,graph-scope}` 与 `LocalGraph{Panel,Canvas}`。
  - `packages/i18n` & `docs/UX-DESIGN-SYSTEM.md`。
- **与主分支 V3.2 并发边界**：R1 / E / F 全部为前端与 editor 改动（F 不改 `apps/server/src/services/document/patch-section.ts`，靠前端防重锁 + `expectedVersion`），**无需等 V3.2**；仅 K3 的 `graph-service.ts` 建议排在本包最后、待 V3.2 合入 `main` 后收口。
