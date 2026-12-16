# Tasks — Wave 4 · 文档修订级分段 Diff 接受/拒绝（G2 重新定位）

对照 [design.md](./design.md) 与 [spec.md](./specs/document-revision-hunk-review/spec.md) 执行。严守零 DB DDL、仅作用于 `article`/`clip`（禁整篇文本覆写 `outline`）、全部写入走 `CommandPipeline` 与 `expectedVersion`。

## 1. Core 分段 Diff 与选择性合成（含 PBT）

- [ ] 1.1 在 `packages/core/src/diff.ts` 实现 `computeRevisionDiffHunks` 与 `applyRevisionHunkDecisions` 纯函数，并编写 `fast-check` 属性测试证明“全保留 === after”、“全撤回 === before”及跨块无污染不变量。

## 2. 服务端安全写入与 SDK 透传

- [ ] 2.1 在 `apps/server/src/services/document/revisions.ts`、`apps/server/src/routes/v1/documents.ts`、`apps/server/src/mcp/coverage-routes.ts` 与 `packages/sdk/src/resources/documents.ts` 接入带 `expectedVersion` 的分段审阅应用接口（经 `CommandPipeline`、6-mouth Scope、inline `#tag` 与 `reconcileInlineBlobRefsInTx` 校验，明确拒绝 `outline` 文档）；补齐服务端单测与权限矩阵测试（含 409 冲突与 `outline` 拒写负例）。

## 3. Web 历史审阅与 Mobile 修订面板接入

- [ ] 3.1 升级 `packages/editor/src/core/track-changes/InlineTrackChangesViewer.tsx` 与 `apps/web/src/features/docs/history/{DocumentHistoryReviewView.tsx,useHistoryReviewMutations.ts}`，提供逐块“保留 / 撤回”切换、合并预览、提交防重与 409 冲突保护，保留既有整版回滚入口；补齐双语文案与单测。
- [ ] 3.2 升级 `apps/mobile/src/editor/{DocumentRevisionDiffView.tsx,DocumentRevisionsSheet.tsx}` 支持同等逐块保留/撤回与提交确认（切文档/关闭 Sheet 严格重置状态，严守 `apps/mobile/app/** <= 220L`）；补齐移动端单测。

## 4. 全门禁验证

- [ ] 4.1 执行 `bun run check:static`（14/14 PASS）、uncached `bun run lint`、`bun run typecheck`、受影响包单测（`packages/core/`、`packages/editor/`、`apps/server/`、`apps/web/`、`apps/mobile/`）、`bun run test:e2e -- e2e/document-module-comprehensive.spec.ts` 与 `openspec validate wave4-revision-hunk-review --strict`。
