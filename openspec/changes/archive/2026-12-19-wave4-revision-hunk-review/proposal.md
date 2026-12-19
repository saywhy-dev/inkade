# Wave 4 · 事后文档修订级分段 Diff 接受/拒绝（G2）

> **已拆分替代说明（2026-12-19）**：经对照 `main @ 753c1b42` 核查，Web 端已基于 `packages/core/src/track-changes/diff-model.ts`（`buildInlineReviewModel` / `reconstructMarkdownFromSuggestions`）与既有 `UPDATE_DOCUMENT_ENDPOINT` 具备分段接受/拒绝能力；为避免重复造第二套 diff 引擎与写端点，本草案已拆分为两份独立零冲突变更：`revision-hunk-diff-pbt-and-web-guard`（Core PBT + Web 409/outline 验证）与 `mobile-revision-hunk-review`（Mobile 端复用现有 SSOT 补齐分段审阅）。本旧草案待确认后归档清理，不再直接执行。

## Why

在确立“**事前护栏（Scoped Token + 6-mouth SQL Scope Pushdown）+ 事后原文 Diff 审阅与一键回滚**”的轻量 AI 协作范式后，我们已经取消了 Web 打开文档即静默标已读的行为，并补齐了移动端修订 Diff 查看与整版回滚。但目前当 Agent 或协作者在一次修订中同时修改了文档的多处段落时，用户只能“整版接受”或“整版回滚”，缺少按变更块（hunk）粒度选择性保留或撤销的能力。本变更以轻量化事后审阅方式落地修订级分段 Diff 接受/拒绝（重新定位后的 G2），绝不回退为重型线程事前逐项审批台。

## What Changes

- **确定性分段 Diff 模型与合成引擎**：扩展 `packages/core/src/diff.ts` 的 `computeRevisionDiff`，为每个相邻变更块生成稳定 `hunkId` 与前后文定位，并提供纯函数 `applyRevisionHunkDecisions` 根据用户对各块的“保留 / 回滚”决定合成目标 Markdown（保留未触及段落并验证无损往返）。
- **服务端经 `CommandPipeline` 留修订应用分段决策**：在 `apps/server/src/services/document/revisions.ts` 与 `apps/server/src/routes/v1/documents.ts` 复用统一 `CommandPipeline` 与 `expectedVersion` 乐观锁，将用户确认的分段审阅结果落库为可追溯的新修订（同步校验 6-mouth Scope、inline `#tag` 范围与 inline blob refs，零 DB DDL）。
- **Web 历史审阅与 Mobile 修订面板分段操作**：升级 `packages/editor/src/core/track-changes/InlineTrackChangesViewer.tsx`、`apps/web/src/features/docs/history/DocumentHistoryReviewView.tsx` 与 `apps/mobile/src/editor/{DocumentRevisionDiffView.tsx,DocumentRevisionsSheet.tsx}`，支持逐块切换“保留此改 / 撤回此改”、实时预览合并结果、一键应用或取消，并保留整版回滚快捷入口。

## Capabilities

### New Capabilities

- `document-revision-hunk-review`: 面向事后文档修订的分段（hunk 级）Diff 审阅、选择性接受/回滚合成，以及跨 Web 与 Mobile 的带版本校验留修订落盘能力。

### Modified Capabilities

<!-- None: 增强现役文档修订审阅能力，保持 post-hoc-agent-review 既有整版回滚与显式已阅契约不变。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/core`：`src/diff.ts`（新增 hunk 切分与纯函数合成，零 IO、可属性测试）
  - `apps/server`：`src/services/document/revisions.ts`、`src/routes/v1/documents.ts`、`src/mcp/coverage-routes.ts`（经 `CommandPipeline` 写入口与 6-mouth Scope + 权限矩阵单测）
  - `packages/sdk`：`src/resources/documents.ts` & `src/react/`
  - `packages/editor`：`src/core/track-changes/{DiffViewer.tsx,InlineTrackChangesViewer.tsx}`
  - `apps/web`：`src/features/docs/history/{DocumentHistoryReviewView.tsx,useHistoryReviewMutations.ts}`
  - `apps/mobile`：`src/editor/{DocumentRevisionDiffView.tsx,DocumentRevisionsSheet.tsx}`（严守 `apps/mobile/app/** <= 220L`）
  - `packages/i18n`：`locales/{zh-CN,en-US}/{workspace,mobile}.ts`
- **零 DB DDL / 零新第三方依赖 / 不恢复重型线程事前审批流**。
