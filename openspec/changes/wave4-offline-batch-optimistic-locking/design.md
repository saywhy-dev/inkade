# Design — Wave 4 · 离线批量版本乐观锁与断点恢复（A3）

## Context

V3.3 已上线 Sync V3（`protocolVersion=3` + `object.patch` + 12 条 TLC 形式化不变量），V3.4a 沉淀了零 DOM `ObjectReplicaController` / `DraftSafetyController`，V3.4b 将 Web 与 Mobile 统一到双区 SQLite Outbox/Replica（含 `local_rpc_dedup`）。当前 Web 收件箱 `useArchiveClipsMutation.ts` 在离线分支仍逐条调用无版本约束的 `patchDocMeta`，在线 >100 篇分块中断也缺乏持久化续推。本设计将批量分拣彻底收口到统一 Sync V3 Outbox 乐观锁机制。

## Goals / Non-Goals

**Goals:**
- 所有离线批量文档分拣（归档、移空间、留句）统一携带每篇文档的 `expectedVersion` 进入 Sync V3 `object.patch`。
- `compactor.ts` 合并同一文档的连续离线元数据补丁时，严格保留最早未确认基线 `expectedVersion`，绝不吞掉冲突检测。
- 利用 SQLite Outbox 持久化实现断网/刷新/重连后的自动断点续推与幂等去重。
- 冲突文档精准路由到既有 `ConflictResolutionDialog`（Web）与 `ConflictResolutionSheet`（Mobile），无冲突文档不受牵连。

**Non-Goals:**
- 不修改服务端 SQLite DDL，不引入 Sync V4 协议或破坏 `protocolVersion=3`。
- 不弱化或绕过 D5 fail-closed 协议失配护栏与 6-mouth SQL Scope Pushdown。
- 不自建第二套独立于 `packages/sync-engine` 的离线批处理队列。

## Decisions

### D1 · 逐项 `expectedVersion` 注入与 Compactor 基线守恒
- 在 `packages/sdk/src/react/sync/` 与 Web/Mobile 收件箱批量写入入口读取本地副本或查询缓存中的当前 `doc.version`，作为 `object.patch` 的 `expectedVersion` 入队（缺失版本时显式阻断或仅在在线强查后提交，拒绝无版本盲写）。
- 审计并加固 `packages/sync-engine/src/core/compactor.ts`：同一 `entityId` 的多次连续 `object.patch` 合并时，payload 字段增量合并，但 `expectedVersion` 永远取第一条未确认变更的基线值。

### D2 · 基于统一 SQLite Outbox 的持久化断点续推
- 离线或网络抖动降级路径将完整批次以事务方式写入 SQLite Outbox，并赋予稳定 `batchId` 元数据用于 UI 聚合进度与部分结果反馈；每次推送按单批上限（100）切片，借助既有 `local_rpc_dedup` 与服务端幂等机制确保重连续推零重复执行。

### D3 · 部分冲突隔离与统一 UI 消解
- 服务端对批量/同步 `object.patch` 返回逐项版本冲突状态时，`engine-push-phase.ts` 仅将冲突项转入冲突表并保留非冲突项的成功回执；Web `ConflictResolutionDialog` 与 Mobile `ConflictResolutionSheet` 复用既有差异视图完成逐项解决并在解决后触发 `ObjectReplicaController.refreshFromStores()`。
- 若本变更修改了 `engine-push-phase.ts` 等受形式化验证覆盖的核心同步文件，必须运行 `verify-sync-protocol`（TLA+ / TLC）证明 12 条协议不变量无回退。

## Risks / Trade-offs

- [修改 `compactor.ts` / `engine-push-phase.ts` 属于受保护核心同步模块] → 必须维持 `DEFAULT_MUTATION_TARGETS` 变异击杀率不低于既有棘轮，并在触碰同步核心状态机时执行 TLA+/TLC 验证与 `e2e/offline-sqlite-chaos.spec.ts` / `e2e/conflict-overlay-ux.spec.ts` 全套混沌回归。
