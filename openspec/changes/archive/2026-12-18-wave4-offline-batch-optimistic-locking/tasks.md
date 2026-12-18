# Tasks — Wave 4 · 离线批量版本乐观锁与断点恢复（A3）

> **承接状态**：以下任务项已被外部 OpenSpec 计划 `post-v3-high-value-backlog`（Tasks `2.1–2.3`）吸收承接；后续实施、Contract SSOT 校验与门禁验收以外部计划为准，本仓内草稿不再独立执行。

对照 [design.md](./design.md) 与 [spec.md](./specs/offline-batch-optimistic-locking/spec.md) 执行。严守零 DB DDL、不破 Sync V3 `protocolVersion=3` 契约与 D5 fail-closed 护栏。

## 1. Sync Engine 乐观锁基线守恒与部分冲突隔离

- [x] 1.1 （已由外部计划 `post-v3-high-value-backlog` @ `7d7feb28` 承接验收）核查并加固 `packages/sync-engine/src/core/compactor.ts` 与 `engine-push-phase.ts` / `engine-push-wire.ts`，确保连续 `object.patch` 合并严格保留最早基线 `expectedVersion`，且单批推送中部分文档触发版本冲突时其余无冲突文档正常确认、冲突项精准写入冲突表；补齐单测（含 `bun test packages/sync-engine/`；如改动受 TLA+ 覆盖的核心文件同步跑 `verify-sync-protocol`）。

## 2. SDK 与 Web / Mobile 收件箱批量写入接入

- [x] 2.1 （已由外部计划 `post-v3-high-value-backlog` @ `7d7feb28` 承接验收）在 `packages/sdk/src/controllers/object-replica.ts` 与 `packages/sdk/src/react/sync/` 暴露带 `expectedVersion` 校验与批次追踪的批量文档元数据入队接口，并在 `apps/web/src/features/inbox/{useArchiveClipsMutation.ts,useInboxTriageMutations.ts}` 与 `apps/mobile/src/features/inbox/` 迁入统一通道。
- [x] 2.2 （已由外部计划 `post-v3-high-value-backlog` @ `7d7feb28` 承接验收）补齐跨刷新/断网重连后的断点续推进度与部分冲突反馈文案（`packages/i18n/src/locales/{zh-CN,en-US}/{sync,workspace,mobile}.ts`），确保冲突项在 `ConflictResolutionDialog` 与 `ConflictResolutionSheet` 消解后即时刷新本地副本与收件箱计数。

## 3. 混沌 E2E、变异测试与全门禁验收

- [x] 3.1 （已由外部计划 `post-v3-high-value-backlog` @ `7d7feb28` 承接验收）在 `e2e/offline-sqlite-chaos.spec.ts` 与 `e2e/conflict-overlay-ux.spec.ts` 补齐“150 篇离线批量归档中途断网续推”与“5 篇中 1 篇远端改版触发单篇冲突消解”E2E 回归，执行 `bun run check:static`、uncached `bun run lint`、`bun run typecheck`、`bun run test:mutation --mutate <changed-protected-files>`、`bun run test` 与 `openspec validate wave4-offline-batch-optimistic-locking --strict`。
