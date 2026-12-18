# Wave 4 · 离线批量版本乐观锁与断点恢复（A3）

> **归档状态（2026-12-18）**：本变更已由 `7d7feb28`（`post-v3-high-value-backlog`）全部验收交付并归档。

> **承接状态（2026-12-18）**：本草案保留为历史设计参考，其全部剩余工程交付项（Web 与 Mobile 收件箱批量/单条分拣全量透传 `expectedVersion`、SQLite Outbox `>100` 篇断点续推与冲突隔离及回归测试）已由外部 OpenSpec 计划 `post-v3-high-value-backlog`（改造项 A / Tasks `2.1–2.3`）正式吸收并按 post-`b58ee334` Contract SSOT 基准推进实施。

## Why

Foundation V3.3（Sync V3 `protocolVersion=3`）、V3.4a（零 DOM `ObjectReplicaController` / `DraftSafetyController`）与 V3.4b（Web/Mobile 统一 SQLite 双区引擎与 `local_rpc_dedup`）均已合入 `main`。此前收件箱批量归档/分拣在离线模式下缺少逐项 `expectedVersion` 乐观锁保护，且在线 >100 条分块写入或中途断网后仍需依赖前端临时内存重放，无法原生享受 SQLite Outbox 持久化断点续推与统一冲突消解。本变更将批量分拣/元数据改写全面接入 Sync V3 乐观锁与断点恢复底座。

## What Changes

- **离线批量写入携带基线 `expectedVersion`**：Web 与 Mobile 的收件箱批量归档、移空间与元数据批改在离线或 Local-First 路径统一经 Sync V3 `object.patch` 入队，为每篇文档绑定本地副本的 `expectedVersion` 与共享批次关联 ID，禁止无版本盲覆盖远端更新。
- **持久化断点恢复与分块续推**：基于 Web/Mobile 统一 SQLite Outbox 与 `local_rpc_dedup`，大批量改写在中途断网、切后台或刷新页面后自动持久化未推剩余项，恢复联网后从断点续推且保证已确认项零重复执行。
- **逐项冲突精准回显与统一消解**：当批次中部分文档在远端已被修改导致版本冲突时，其余无冲突文档正常落库，冲突文档进入既有 `ConflictResolutionDialog`（Web）与 `ConflictResolutionSheet`（Mobile）逐项对比保留或覆盖，并保留清晰的部分完成摘要与可撤销反馈。

## Capabilities

### New Capabilities

- `offline-batch-optimistic-locking`: 跨 Web 与 Mobile 的离线批量元数据改写乐观锁校验、基于统一 SQLite Outbox 的持久化断点恢复，以及部分版本冲突隔离与统一消解体验。

### Modified Capabilities

<!-- None: 复用现役 Sync V3 protocolVersion=3 与 object.patch 契约，零 DB DDL、不破坏 D5 fail-closed 护栏与 12 条 TLA+ 不变量。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/core`：`src/sync/{schemas-ops.ts,protocol.ts}`（核对并复用 `object.patch` 批次元数据与 `expectedVersion` 约束，不破线协议兼容）
  - `packages/sync-engine`：`src/core/{engine.ts,engine-push-phase.ts,engine-push-wire.ts,compactor.ts}`（确保批量 `object.patch` 合并与部分冲突隔离保留基线 `expectedVersion`，若涉及 `engine-push-phase.ts` 等核心同步文件需同步运行 `verify-sync-protocol` TLA+/TLC 核验）
  - `packages/sdk`：`src/controllers/{object-replica.ts,draft-safety.ts}`、`src/react/sync/`
  - `apps/web`：`src/features/inbox/{useArchiveClipsMutation.ts,useInboxTriageMutations.ts}`、`src/features/sync/ConflictResolutionDialog.tsx`
  - `apps/mobile`：`src/features/inbox/`、`src/features/settings/ConflictResolutionSheet.tsx`
  - `packages/i18n`：`locales/{zh-CN,en-US}/{sync,workspace,mobile}.ts`
- **零 DB DDL 改动 / 零新第三方依赖**。
