# Proposal

## Why

当前人机协同链路存在三类底层真值失配：① UI 侧（Web 派发弹层、独立快捕回执、Mobile AI 面板）私造无 Wake 占位 `PENDING_THREAD_PREFIX` 且丢失 `suggestionMode` 开关；② 服务端 `delegateToAgentOp` 在无外部进程认领的 `queued` 阶段即强推任务至 `started`，而真实 `claimBinding`/`updateBinding`/Sync V3 迁入 `running` 时却未原子推进任务状态与 `cancelRevertStatusId`；③ 前端用浏览者 `whoami` 假冒外部 Agent 权限盾牌（`M5 P0-10` 还将 Token admin 误判为 `"owner"`），且离线评论携带失效 `mentionBindingId` 会在 Sync 回放时抛 409 死信。必须在 Phase 2 大规模拆除 `/threads` 与重组收件箱之前，先将上述契约与能力判定以单测和变异测试锁死。

## What Changes

- **严格分层清理 UI 3 处 `PENDING_THREAD_PREFIX` 假占位与 `suggestionMode` 丢失（B1）**：
  - 移除 Web `dispatch-ade-helpers.ts:138`、`quick-capture-commit-receipt.ts:86` 与 Mobile `DocumentAiAdeSheet.tsx:289` 私造无唤醒 `PENDING_THREAD_PREFIX` 占位绑定的逻辑；
  - 修复 `dispatch-ade-helpers.ts:175-180` 丢失 `payload.suggestionMode` 的缺陷，将其真正写入 `fullPrompt`；独立运行态诚实分流为「Embed/在线 Bridge 直连派发」与「复制结构化上下文给外部 AI」；
  - 完整保留后端 `PENDING_THREAD_PREFIX`（`packages/core/src/ids-pure.ts:121`）与 `claimThreadBinding` CAS 原子协议，确保全部 40 个 MCP 工具零破坏。
- **补全「委派 → 认领/运行 → 任务 `started` + `cancelRevertStatusId`」服务端闭环（B1）**：
  - `apps/server/src/services/task/delegation.ts` 新建无 `externalThreadId` 的 `queued` 绑定时使用 `PENDING_THREAD_PREFIX`（保持与 `claimThreadBinding` CAS 协议一致，或同步支持认领 `status="queued"`），不再在 `queued` 态过早把任务推进至 `started`；仅当附加已 `running` 的 `bindingId` 时当场推进；
  - 抽取共享事务 helper（计算 `shouldMoveToStartedState` 并原子写入 `tasks.status_id` 与 `cancelRevertStatusId`），接入 `claimBinding`（`status === "running"`）、`updateBinding`（首次从 `queued` 迁入 `running`）与 Sync V3 `thread_binding` 推送处理器（`sync-push-entity-kernel.ts`）的同一数据库事务中，确保 `cancel_delegate` 与超时扫描（`sweep.ts`）完整回退状态。
- **统一会话能力 Hook + 解耦 `isOperatorReadOnly` 与假权限盾牌 + `created_by_token_id` 保护字段（B5 / M3 / `M5 P0-10`）**：
  - 新增共享会话能力 Hook（严格区分 `principalKind === "user"` 的 `workspaceRole` 与 API Token 的 `scope.permission`），统一替代 `WorkspaceSettings.tsx`、`useConnectAiWorkspaceState.ts`、`useInboxSources.ts` 与 Mobile `ThreadDetailSheet.tsx` 四套各自判定，并修复 Token admin 误判 `"owner"`；
  - 保留 `isOperatorReadOnly` 门控当前操作者读写动作，仅移除拿人类 `whoami` 冒充外部 Agent 作用域的假权限盾牌；
  - 在 `ade_thread_bindings` 新增 `created_by_token_id` 与脱敏 `tokenScopeSummary` 投影（仅服务端针对 `principal.kind === "token"` 自动写入，走 `bun run db:reset` 刷新单一 Drizzle 基线），并将 `created_by_token_id` / `createdByTokenId` 加入 Sync V3 `SYNC_PROTECTED_SERVER_FIELDS` 禁止客户端伪造覆盖。
- **打通离线/失效 `bindingId` 评论降级与 `bridgeSessionId` 传参（B5）**：
  - `entity-comment-service.ts` 在创建评论（及离线 Sync 回放）遇到已释放/失效/不存在的 `mentionBindingId` 时，降级保留评论正文并清空失效绑定字段，不抛 `409 CONFLICT` 卡成 Sync 死信；同时补通 `createComment` 透传 `bridgeSessionId` 给 `emitMentionWake`。

### Wave Dependencies & Boundaries

- **前置依赖**：依赖 Phase 0 完成后的清洁基线（需先完成 Phase 0 工作树前置清理并保持无未决底层类型冲突）。
- **下游阻塞**：Phase 2（IA 大减法与收件箱/Inspector 活胶囊）、Phase 3（任务双轨在线 Bridge 委派与 `@agent` 状态校验）、Phase 4（设置页 12 处面板权限门控）直接消费本波产出的统一会话能力 Hook 与委派/评论状态机契约。
- **禁止越界范围（Non-Goals）**：不删除 `/threads` 路由、`features/threads/` 目录或 `ConnectAiPage.tsx`（归属 Phase 2），不改动设置页分组重组（归属 Phase 4），不弱化 MCP 40 工具或 6 口 SQL Scope 边界，不引入 Phase 5 延后的 `G1/G2/G3` 原生能力。

## Capabilities

### New Capabilities

- `agent-session-capabilities`: 跨端统一操作者会话能力判定（严格隔离人类成员角色与受限 Token 权限、`isOperatorReadOnly` 与外部会话真实 `created_by_token_id` 脱敏范围投影）。

### Modified Capabilities

- `fullstack-wiring-and-security`: 清理 UI 3 处无唤醒 `PENDING_THREAD_PREFIX` 假派发并修复 `suggestionMode` 透传、补全任务委派 `claim`/`running` 原子状态机闭环与失效 `bindingId` 评论离线降级 + `bridgeSessionId` 透传。
- `sync-v3-generic-primitives`: 将 `created_by_token_id`/`createdByTokenId` 纳入 Sync V3 `SYNC_PROTECTED_SERVER_FIELDS` 防伪造矩阵，并使 Sync V3 `thread_binding` 推送接入共享任务推进事务 helper。

## Impact

- **受影响代码**：`packages/core/src/{sync/protected-fields,types/thread}.ts`、`packages/db/src/schema/sqlite/agent-collab.ts`、`packages/db/drizzle/0000_enterprise_kernel.sql`、`packages/db/src/migrations-inline.ts`、`packages/db/src/repositories/sqlite/stores/object/thread-binding.ts`；`packages/sdk/src/react/`（共享会话能力 Hook）；`apps/server/src/services/{task/delegation,thread-binding-service,entity-comment-service,wake/sweep}.ts`、`apps/server/src/services/sync/sync-push-entity-kernel.ts`；`apps/web/src/features/shell/dispatch-ade/dispatch-ade-helpers.ts`、`apps/web/src/components/quick-capture/quick-capture-commit-receipt.ts`、`apps/web/src/pages/{settings/WorkspaceSettings,connect-ai/useConnectAiWorkspaceState}.ts*`、`apps/web/src/features/{inbox/useInboxSources,threads/thread-projections}.ts`；`apps/mobile/src/editor/DocumentAiAdeSheet.tsx`、`apps/mobile/src/features/threads/{ThreadDetailSheet,threads-helpers}.ts*`。
- **受影响门禁与测试**：`tasks-calendar-workflows.test.ts`、`wake-routing.test.ts`、`permission-matrix.test.ts`、`thread-binding-wake-ownership.test.ts`、`sync-v3-contracts.test.ts`、`test:mutation`（`delegation.ts`、`entity-comment-service.ts`、`thread-binding-service.ts`、`sync-push-entity-kernel.ts`、`protected-fields.ts`）、`check:mcp-ssot`、`check:orphans`、`check:static`。
