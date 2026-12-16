# Tasks — 包 C：知识闭环轻甜点

对照 [design.md](./design.md) 与 `specs/` 下 4 份规格执行。严守红队红线：零 DB DDL、不碰 `patch-section.ts`、E 禁用 `usePreferencesStore` 且必接强制撤权清理、K3 动手前先降 `useDocumentInspectorQueries`（CC=44）圈复杂度以守住 `31/32` 棘轮。

## 1. 阅读批注单编辑面与共享草稿（R1）

- [x] 1.1 在文档详情层抽出共享批注 UI 状态（托管 `activeCommentId`、`editingSurface`、`editingCommentId`、`expandedIds` 及按 `commentId` 分桶的 `bodyDraftsById` / `replyDraftsById`），替换 `MarginaliaOverlay.tsx`、`InspectorAnnotationsTab.tsx` 与 `useMarginaliaCardRenderer.tsx` 的本地独立状态，确保同一时刻仅一个完整编辑面、切换评论或切离 Inspector Tab 不丢失草稿与原文锚点。
- [x] 1.2 统一页边批注轨与检查器消费同一状态筛选集合（与第 1 批落地的讨论数/消息数双单位保持一致），同步修正 `docs/UX-DESIGN-SYSTEM.md:53` 的 `anchorKind` 枚举为 `"entity" | "text_quote" | "pdf_region"`；运行 `MarginaliaOverlay.test.ts`、`document-inspector.test.tsx` 与 `docs-comments-and-tasks.test.tsx` 通过。

## 2. 本机继续上次极简版（E）

- [x] 2.1 新建受控存储模块 `apps/web/src/lib/continue-last-storage.ts`（仅调用 `storage.ts:62-84`，禁止引入 `preferences-store.ts`，不纳入 `USER_SCOPED_DRAFT_STORAGE_PREFIXES`），按账号/工作区记录真实大纲编辑的 `(docId, nodeId, updatedAt, dismissedDate?)`，并将清理纳入 `user-scoped-storage.ts` 的 `USER_SCOPED_CACHE_STORAGE_PREFIXES`（由 `clearUserScopedLocalStorage()` 覆盖登出/切号与 V3.4a `web-session-fence.ts` 强制撤权路径，不修改已废弃思路的 `auth-offline-helpers.ts` 非撤权 403 路径）；在 `session-isolation.test.ts` 与 `session-exit-guard.test.tsx` 验证登出/切号/强制撤权零残留且不拦登出。
- [x] 2.2 在今日页接入可忽略、可清除的“继续上次”轻量入口（只读浏览与远端同步不抢占），激活后走既有 `focusNodeId` 与 `useOutlineSyncCoordinator.ts` 滚动高亮定位到原节点（自动展开折叠祖先；节点移除或无权时安全降级且不泄旧标题）；补充双语文案与单测并通过 `bun run check:i18n`。

## 3. 带出处摘录与去重插入（F）

- [x] 3.1 在 `packages/editor/src/core/marginalia-helpers.ts` 旁新增独立导出 `formatCommentsSourcedMarkdown`（复用 `reader-utils.ts` 的 `> 原句 ([[标题#slug]])` 纯 Markdown 语法，保留原 `formatCommentsReviewMarkdown`，不新增 Tiptap 扩展），经 `packages/editor/src/core/index.ts` 导出并验证 `article-markdown-roundtrip.test.ts` 通过。
- [x] 3.2 在 `apps/web/src/features/library/LibraryHighlightsMode.tsx` 增加“复制带出处引文”与“插入到指定文章”（调用现役 `documents.patchSection` + `expectedVersion` 自动留修订快照，配前端提交去重锁，不改动服务端 `patch-section.ts`），同时为 `useLibraryExtrasMutations.ts` 与 `useDocumentDetailMutations.ts` 的“摘录至今日大纲”补齐防重复提交守卫；运行 `library-comments-and-schemas.test.tsx` 与相关单测通过。

## 4. 图谱默认一跳与边证据（K3）

- [x] 4.1 **棘轮前置重构**：将 `apps/web/src/features/docs/inspector/useDocumentInspectorQueries.ts`（当前 CC=44）拆出纯函数辅助模块，降低函数圈复杂度并把 `useDocumentInspectorData.ts:106` 局部图谱默认 `depth` 改为 `1`（保留 2 跳、全图与列表切换）；运行 `bun run check:health:strict` 与 `bun run check:ratchet-lock` 确认高 CC 计数只降不升。
- [x] 4.2 （已基于 V3.2 新对象底座实施）扩展 `packages/core/src/types/document.ts` 的 `DocumentGraphEdge` 补充 `kind`（引用 vs 语义相似）、`relationKind?`、`direction` 与 `evidenceQuote?`，在 `apps/server/src/services/graph-service.ts` 投影合并授权范围语义边并经 SDK 透传；为 `LocalGraphCanvas.tsx` 连线增加点击查依据交互，修复 `apps/web/src/pages/graph/GraphPage.tsx` 与 `GraphNodeDrawer.tsx` 的边方向与引用原句展示；运行 `graph-wave3.test.tsx`、`graph-scope.test.ts` 与 `bun run check:mcp-ssot` 通过。

## 5. 全门禁收口验证

- [x] 5.1 运行 `bun run check:static`、`bun run lint`、`bun run typecheck`、受影响包单测、Playwright E2E（含 `layout-craft-gates.spec.ts`、`search-links-graph.spec.ts`、`document-module-comprehensive.spec.ts`）与 `openspec validate wave2c-knowledge-continuity-loop --strict`，确认零死导出、零 CC 棘轮回退、零跨账号残留。

## Workflow follow-up

- 验收通过并经人工确认后再执行 `openspec verify` 与 `openspec archive`。
