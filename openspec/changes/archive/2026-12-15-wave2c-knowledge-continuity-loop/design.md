# Design — 包 C：知识闭环轻甜点

## Context

动机与范围见 [proposal.md](./proposal.md)。本设计完全吸收源码红队报告（独立只读审计）的五项 Critical 核实结果，尤其守住 `check:health:strict`（全仓高 CC 函数现已 `31/32` 棘轮红线）、禁裸 `localStorage`、强制撤权零残留与 V3.2/V3.4a 隔离边界。

## Goals / Non-Goals

**Goals:**
- 根除 R1 页边批注与右侧检查器的双开编辑框、切卡覆写草稿、切 Tab 卸载丢草稿与过滤口径不一致。
- 用零云端同步、全撤权清理的受控本机模块落地 E，并在不修改编辑器光标内核的前提下实现可靠滚动高亮定位。
- 复用现役纯 Markdown 回链语法与 `document.patch_section` 落地 F，零新增 Tiptap 扩展，并顺手消除现役摘录重复追加。
- 先降 `useDocumentInspectorQueries`（CC=44）圈复杂度，再落地 K3 默认一跳与引用/相似边证据。

**Non-Goals:**
- 不为 E 修改 `ProseMirrorOutlineEditor` 增加 `focusNodeById` 光标 API（先只承诺滚动高亮定位）；不复用会同步上云的 `usePreferencesStore`。
- 不修改 `apps/server/src/services/document/patch-section.ts`（避免与主分支 V3.2 冲突），不新增 Tiptap Markdown 扩展，不做 X5 外部网页回查。
- 零数据库 DDL 改动、零 Sync 协议改动。

## Decisions

### D1 · R1 批注状态提升与单一互斥编辑网关
- **红队实证**：`MarginaliaOverlay.tsx:124-125` 与 `InspectorAnnotationsTab.tsx:155-156` 各自持有独立状态，渲染器 `useMarginaliaCardRenderer.tsx:42-43` 只有单 `bodyDraft` 槽，`DocumentInspectorPanel.tsx:162` 切 Tab 会卸载组件丢草稿，且 rail 用未过滤列表（`MarginaliaOverlay.tsx:129`）而 Inspector 用过滤后列表（`InspectorAnnotationsTab.tsx:172`）。
- **决策**：
  1. 在文档详情层创建共享 `DocumentAnnotationUiStore`（或提升至 `DocumentDetailView` 共享上下文），统一托管 `activeCommentId`、`editingSurface: "rail" | "inspector" | null`、`editingCommentId`、`expandedIds` 及按 `commentId` 分桶的 `bodyDraftsById` / `replyDraftsById`，彻底消除单槽覆写与切 Tab 卸载丢草稿。
  2. 打开检查器编辑时自动收敛页边编辑面（反之亦然），且在编辑态点击 `onSelectComment` 同步更新 `activeCommentId`；rail 与 Inspector 消费同一过滤集与第 1 批已落地的双单位计数显示。
  3. 同步修正 `docs/UX-DESIGN-SYSTEM.md:53` 的 `anchorKind` 描述为现役真实枚举 `"entity" | "text_quote" | "pdf_region"`（`packages/core/src/types/entity-comment.ts:21`）。

### D2 · E 受控本机存储与全路径撤权清理（兼容 V3.4a）
- **红队实证**：`inkade-arch/no-raw-storage-or-undo` 仅放行 `apps/web/src/lib/storage.ts` 与 `preferences-store.ts`；但 `preferences-store.ts:70-90` 会经 `PreferencesServerSyncWorker` 同步至服务端，不能用来存仅本机的 E；`USER_SCOPED_DRAFT_STORAGE_PREFIXES` 会触发 `inspectLocalDraftRisk` 拦住登出，也不能塞进去；而强制撤权路径 `session-exit-guard.ts:319-324` 目前只清 IndexedDB 不清 localStorage。
- **决策**：
  1. 新建 `apps/web/src/lib/continue-last-storage.ts`，仅调用 `storage.ts:62-84` helper，按 `(instanceOrigin, userId, workspaceId)` 命名空间存储最小载荷 `{ docId, nodeId, updatedAt, dismissedDate? }`（不存正文副本）。
  2. 基于 V3.4a 统一清理通道：将 `inkade:continue-last:v1:` 纳入 `user-scoped-storage.ts` 的 `USER_SCOPED_CACHE_STORAGE_PREFIXES`（不计入 `inspectLocalDraftRisk` 草稿风险、不阻断登出），由 `clearUserScopedLocalStorage()` 在登出/切号与 `sync-runtime/web-session-fence.ts` 的 `clearWebRevokedCredentialsAndDraftCaches()` 强制撤权路径统一清除；不改动已废弃思路的 `auth-offline-helpers.ts` 非撤权 403 路径，也不自建第二套全局 purger，并在 `session-isolation.test.ts` 与 `session-exit-guard.test.tsx` 验证登出/切号/强制撤权零残留且不拦登出。
  3. 今日页入口点击后走既有 `daily/types.ts:16` `focusNodeId` → `useDailyPreferencesAndUi.ts:65-67` → `useOutlineSyncCoordinator.ts` 滚动高亮定位，并自动展开折叠祖先（节点移除或不可访问时安全降级打开文档或提示失效）。

### D3 · F 纯 Markdown 回链与无冲突防重写入
- **红队实证**：`reader-utils.ts:84-95` 的 `formatReaderBlockquoteExcerpt` 已输出 `> 原句 ([[标题#slug]])`；`document.patch_section`（`apps/server/src/routes/v1/documents.ts:148-161,485-499`）自带 `expectedVersion` 与 before/after revision 审计；现役 `useDocumentDetailMutations.ts:271-279` 与 `useLibraryExtrasMutations.ts:84-116` 摘录至今日均缺少去重。
- **决策**：
  1. 在 `packages/editor/src/core/marginalia-helpers.ts` 旁新增独立导出函数 `formatCommentsSourcedMarkdown`（复用 `> 原句 ([[标题#slug]])` 语法，保留原 `formatCommentsReviewMarkdown` 不变），经 `packages/editor/src/core/index.ts` 导出，不新增 Tiptap 扩展，通过 `article-markdown-roundtrip.test.ts` 验证。
  2. 在 `LibraryHighlightsMode.tsx` 增加“插入到指定文章”选择器，调用现役 `documents.patchSection`（传目标文档 `expectedVersion` + 在客户端按 `(targetDocId, sortedCommentIds)` 维护 in-flight 与本会话已插入去重锁，零改动服务端 `patch-section.ts`）；同时为 `useLibraryExtrasMutations.ts` 与 `useDocumentDetailMutations.ts` 的摘录至今日大纲补齐同等防重守卫。

### D4 · K3 先降 CC 再补默认一跳与边证据
- **红队实证**：全仓高 CC 函数现已 `31/32`（`scripts/check-code-health.ts`），`apps/web/src/features/docs/inspector/useDocumentInspectorQueries.ts:20` 本身 `CC=44`；`apps/web/src/features/graph/` 不存在，全图在 `apps/web/src/pages/graph/`；`DocumentGraphEdge`（`packages/core/src/types/document.ts:234-239`）缺 `kind`/`direction`，且 `graph-service.ts:312-350` 文档图谱未合并 semantic 边。
- **决策**：
  1. **首要前置**：先将 `useDocumentInspectorQueries.ts` 内的查询装配与过滤逻辑拆成纯函数（将函数 CC 降到 `< 30`），通过 `check:health:strict` 留出安全余量后再改功能。
  2. 将 `useDocumentInspectorData.ts:106` 局部图谱默认 `depth` 从 `2` 改为 `1`（保留 2 跳/全图/列表切换）。
  3. 扩展 `DocumentGraphEdge` 补充 `kind: "link" | "semantic"`、`relationKind?`、`direction: "out" | "in"` 与 `evidenceQuote?`（兼容原 `anchorText`），在 `apps/server/src/services/graph-service.ts:312-350` 投影合并获准 scope 内的语义边（零 DDL，建议待 V3.2 合入 `main` 后实施此子步），经 SDK 透传；为 `LocalGraphCanvas.tsx:92-112` 的 SVG 连线加点击/Popover 依据展示，并在 `apps/web/src/pages/graph/GraphPage.tsx:36-63` 与 `GraphNodeDrawer.tsx:59-104` 保留边方向与原句摘录。

## Risks / Trade-offs

- [高 CC 函数棘轮仅剩 1 槽位（31/32）] → 将降 CC 设为任务 4.1 硬前置，确保任何新逻辑只减分支不增分支。
- [K3 后端 `graph-service.ts` 若在 V3.2 合入前改动可能面临对象表联查合并] → 任务 4 拆分为前端降 CC + 默认一跳（立即可做）与后端边证据投影（推荐 V3.2 合入后执行）两小步。
- [E 滚动定位在折叠子树下找不到 DOM 节点] → `useOutlineSyncCoordinator` 先检测节点是否在折叠祖先下，必要时自动展开祖先或安全提示节点已隐藏/删除。

## Migration Plan

1. 零 DB 迁移；R1（组 1）→ E（组 2）→ F（组 3）可不依赖 V3.2 直接推进；K3 后端子步（4.2）建议在主分支 V3.2 合入并 rebase 后实施，再统一通过全量门禁。
