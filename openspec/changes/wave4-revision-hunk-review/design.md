# Design — Wave 4 · 文档修订级分段 Diff 接受/拒绝（G2 重新定位）

## Context

Inkade 已在包 A 确立“事前护栏 + 事后原文 Diff”范式，Web 侧已有 `apps/web/src/features/docs/history/DocumentHistoryReviewView.tsx` 与 `packages/editor/src/core/track-changes/InlineTrackChangesViewer.tsx`，Mobile 侧已有 `apps/mobile/src/editor/DocumentRevisionDiffView.tsx` 与 `DocumentRevisionsSheet.tsx`，底层统一共用 `packages/core/src/diff.ts` 的 `computeRevisionDiff`。本设计在现有修订 Diff 基础设施上增加 hunk 级选择性合成与安全落盘，避免重新引入重型线程事前审批工作台。

## Goals / Non-Goals

**Goals:**
- 在 `packages/core/src/diff.ts` 实现确定性、可属性测试（property-based testing）的 hunk 切分与选择性合成纯函数。
- 服务端通过 `CommandPipeline` + `expectedVersion` 将合成结果保存为新修订，严格继承既有 Scope、inline `#tag` 与 inline blob ref 对账。
- Web 与 Mobile 均提供清晰、可撤销的逐块“保留 / 撤回”切换，并保留既有“整版回滚”入口。

**Non-Goals:**
- 不做线程事前审批提案队列，不改动 `AdeThreadBinding` 生命周期或数据库 DDL。
- 不面向 `outline` 节点树做纯文本行 diff 覆写（大纲继续走稳定 `nodeId` 增量操作与既有回滚路径，本 hunk 审阅严格作用于 `article`/`clip` Markdown 修订）。

## Decisions

### D1 · `packages/core/src/diff.ts` 纯函数 Hunk 模型与不变量
- 扩展 `computeRevisionDiff(before, after)`（或新增 `computeRevisionDiffHunks(before, after)`）把连续的 `add`/`remove` 行聚合成带稳定 `hunkId` 与行号范围的 `RevisionDiffHunk[]`。
- `applyRevisionHunkDecisions(before, after, decisions)` 必须通过 `fast-check` 属性测试证明三大数学不变量：
  1. 全部选 `keep` → 输出严格等于 `after`；
  2. 全部选 `revert` → 输出严格等于 `before`；
  3. 仅改变某一个 hunk 的选择，不会污染任何其他 hunk 或上下文行。

### D2 · 服务端安全落盘（复用 `CommandPipeline` 与既有修订/写路径）
- 新增或复用带 `expectedVersion` 的文档分段修订应用写入口（走 `CommandPipeline` 无锁 `prepare` + 单事务 `commit` + `PostCommitQueue`），复用 `validateDocumentUpdateScopes`、inline `#tag` 校验与 V3.2 `prepareInlineBlobRefs` / `reconcileInlineBlobRefsInTx`，仅允许 `article` / `clip`（明确拒绝 `outline` 以防破坏稳定 `nodeId` 树），写入后记录新修订与审计。

### D3 · Web & Mobile 一致的分段审阅体验
- Web 端扩展 `InlineTrackChangesViewer.tsx` 与 `DocumentHistoryReviewView.tsx`：每个 hunk 头部提供 `@inkade/ui` 的 `SegmentedControl` / `Button` 切换“保留 / 撤回”，底部展示已选撤回数量与“应用审阅结果”主按钮（含提交中防重入锁与 409 冲突提示）。
- Mobile 端在 `DocumentRevisionDiffView.tsx` 与 `DocumentRevisionsSheet.tsx` 使用原生 `MobileButton` / `MobileBadge` 呈现同等逐块切换与提交确认，切文档或关 Sheet 严格重置本地决策状态。

## Risks / Trade-offs

- [对 `outline` 文档误走文本分段合成会破坏稳定 `nodeId` 与 `AdeThreadBinding`] → 在核心纯函数、服务端接口及前后端 UI 入口三重限制仅对 `article` / `clip` 启用 Markdown hunk 审阅，并对 `outline` 补充负例测试（返回明确 400/409 错误）。
- [多块撤销可能意外移除当前被其他引用依赖的 inline blob 或引入未授权 `#tag`] → 服务端落盘复用统一 `prepareInlineBlobRefs` + `validateDocumentUpdateScopes`，确保所有安全不变量与普通编辑完全等价。
