---
name: verify-sync-protocol
description: "Formally verify Inkade's Sync V4 offline sync protocol (two-stage bootstrap, push-before-pull cycle, delta pagination, multi-page Mode C CVR scope reconciliation, post-cooldown checksum repair, manifest hash compatibility guards, D5 fail-closed protocol mismatch and schema regression guards, HTTP 413/GROUP_ABORTED handling, bounded pull-cycle restarts, and monotonic replica cascade closure) using TLA+ and TLC. Use whenever editing packages/sync-engine/src/core/{engine-cycle,engine-bootstrap,engine-push-phase,engine-pull-phase,engine-checksum-phase,engine-pull-apply,rebase-replica,replica-consistency,memory-replica-store}.ts or apps/server/src/services/sync/{sync-push-service,pull/bootstrap,pull/delta,pull/cvr}.ts."
---

# Verify Inkade Offline Sync Protocol (Sync V4)

Formally model-checks reachable interleavings of Inkade's Sync V4 offline sync state machine—two-stage bootstrap (`bootstrap_hot` → `bootstrap_full` with a locked hot-stage watermark), `push` → `pull` → `checksum` sync cycles, multi-page Mode C CVR reconciliation across all `CVR_ROOT_ENTITY_TYPES` (`space`, `project`, `document`, `task`) plus concrete `custom:*` roots (`custom:item`) with final-page commit semantics and `ENTITY_REGISTRY`-driven cascade deletion closure, `entityTypeManifestHash` / `syncEpoch` / `UnknownSyncEntityTypeError` fail-closed self-heal resets, D5 permanent fail-closed `protocolVersion` mismatch (`3`/`5` vs client `4`) and `workspaceSchemaVersion` regression guards across all 4 client phases, `<16 KiB` single-mutation HTTP 413 retry retention, atomic `GROUP_ABORTED` rollback re-queueing without starving independent partitions, bounded `MAX_PULL_CYCLE_RESTARTS = 3` restarts, delayed pre-CVR delta responses, server `syncEpoch` rotation, and token scope revocation (`space_narrow`, `tag_narrow`, `trust_narrow`)—against 15 unconditional safety invariants, deadlock freedom, and 3 liveness properties using TLA+ (`SyncProtocol.tla`).

## Sync Wire & Covered Code

- **Wire protocol**: Sync V4 (`SYNC_MIN_PROTOCOL_VERSION = SYNC_MAX_PROTOCOL_VERSION = SYNC_SCHEMA_VERSION = PROTOCOL_LITE_SYNC_PROTOCOL_VERSION = 4`; local storage version is `LOCAL_SYNC_STORAGE_VERSION = 4`, with `LEGACY_LOCAL_SYNC_STORAGE_VERSION = 3` and `LEGACY_WIRE_PROTOCOL_VERSION = 3` retained for legacy compatibility/D5 guards).
- **CI gate**: `.github/workflows/ci.yml` job `tlc-sync-protocol` runs `tla2tools.jar` (v1.7.4, SHA-256 verified) with deadlock checking enabled (never pass `-deadlock`).
- **Spec files**:
  - Model: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla`
  - Config: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg`
  - Plain-language statechart view: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs`

### Covered Files & Functions

| Layer | File | Covered Functions / Guards |
| :--- | :--- | :--- |
| Registry & wire SSOT | `packages/core/src/entity-registry.ts`, `packages/core/src/types/sync.ts` | `ENTITY_REGISTRY`, `CVR_ROOT_ENTITY_TYPES`, `ENTITY_TYPE_MANIFEST_HASH`, `SYNC_MIN_PROTOCOL_VERSION`, `SYNC_MAX_PROTOCOL_VERSION`, `LEGACY_WIRE_PROTOCOL_VERSION` |
| Transport Layer 2 validation | `packages/sync-engine/src/core/sdk-transport.ts` | `createSdkSyncTransport` validates Sync V4 push/pull/checksums responses via `@inkade/core` Zod schemas while passing mismatched `protocolVersion` through to Layer 1 D5 guards |
| Client cycle | `packages/sync-engine/src/core/engine-cycle.ts` | `executeSingleSyncCycle` (`bootstrap` → `push` → `pull` ordering; post-bootstrap checksum skip) |
| Client bootstrap | `packages/sync-engine/src/core/engine-bootstrap.ts` | `runHotBootstrapStage`, `runFullBootstrapStage`, `runTwoStageBootstrap` (D5 bidirectional `protocolVersion` + `workspaceSchemaVersion` regression + `manifest_mismatch` + `unknown_entity`) |
| Client push | `packages/sync-engine/src/core/engine-push-phase.ts`, `rebase-replica.ts` | `runPushPhase`, `settlePushBatchResults` (D5 guard, `epochRotatedDuringPush`, `<16 KiB` HTTP 413 retry retention, atomic `GROUP_ABORTED` rollback re-queue) |
| Client pull & CVR | `packages/sync-engine/src/core/engine-pull-phase.ts` | `runCvrReconcile` (`CVR_ROOT_ENTITY_TYPES`, cross-page epoch/scope/D5 checks, final-page commit), `runPullPhase` (`MAX_PULL_CYCLE_RESTARTS = 3`, `cvrReconciledThisCycle`, `scopeHash`, `stale_sync_epoch`, `appliedSeqFloor`) |
| Client checksum repair | `packages/sync-engine/src/core/engine-checksum-phase.ts` | `repairDriftedEntityTypeBuckets`, `runChecksumRepairPhase` (D5 `protocolVersion` + `workspaceSchemaVersion` regression + stale exit + epoch/scope/manifest drift resets) |
| Client hydrate/apply | `packages/sync-engine/src/core/engine-pull-apply.ts` | `hydratePullEntries`, `applyHydratedPullBatch` |
| Client monotonic & cascade | `packages/sync-engine/src/core/replica-consistency.ts` | `shouldApplyIncomingReplicaEntity`, `isReplicaEntrySupersededByPullWatermark`, `collectCascadeDeleteKeys` |
| Client store | `packages/sync-engine/src/core/memory-replica-store.ts` | `listEntities`, `applyEntriesMonotonic`, `deleteByRoot`, `selfHealReset` |
| Server scope/bootstrap/delta/CVR/push | `apps/server/src/services/sync/{sync-push-service,pull/scope,pull/bootstrap,pull/delta,pull/cvr}.ts` | `shouldForceCvrRebootstrapForScope` (`tagAllowlist` / `allowedTrustTiers` forced CVR rebootstrap), `pullBootstrapCore`, `pullDeltaCore`, `pullCvrReconcileCore`, `SyncPushService.push` (Sync V4 discriminated unions, explicit `null` fields, D5 version gate) |

## Step 1: Check Whether Covered Code Changed

Inspect diffs across covered files when sync protocol code changes:

```sh
git status --short -- \
  packages/core/src/entity-registry.ts \
  packages/core/src/types/sync.ts \
  packages/sync-engine/src/core/sdk-transport.ts \
  packages/sync-engine/src/core/engine-cycle.ts \
  packages/sync-engine/src/core/engine-bootstrap.ts \
  packages/sync-engine/src/core/engine-push-phase.ts \
  packages/sync-engine/src/core/engine-pull-phase.ts \
  packages/sync-engine/src/core/engine-checksum-phase.ts \
  packages/sync-engine/src/core/engine-pull-apply.ts \
  packages/sync-engine/src/core/rebase-replica.ts \
  packages/sync-engine/src/core/replica-consistency.ts \
  packages/sync-engine/src/core/memory-replica-store.ts \
  apps/server/src/services/sync/pull/bootstrap.ts \
  apps/server/src/services/sync/pull/delta.ts \
  apps/server/src/services/sync/pull/cvr.ts \
  apps/server/src/services/sync/sync-push-service.ts
```

Never weaken an invariant or add `-deadlock` to make a changed protocol pass.

## Step 2: Run the Model Checker

Run with the **`/statechart`** script (output outside the repository so generated artifacts never pollute the working tree):

```sh
<statechart-skill>/scripts/statechart \
  .agents/skills/verify-sync-protocol/spec/SyncProtocol.tla \
  --config .agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg \
  --view .agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs \
  --out /tmp/inkade-tlc-v4
```

Or run TLC directly (deadlock checking stays enabled by default; never pass `-deadlock`):

```sh
java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC \
  -workers auto \
  -config .agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg \
  .agents/skills/verify-sync-protocol/spec/SyncProtocol.tla
```

## Properties Verified (15 Invariants + Deadlock Freedom + 3 Liveness)

### Safety Invariants

| Invariant | Promise | Status |
| :--- | :--- | :--- |
| `NoBootstrapEpochSkewLeak` | Finishing two-stage bootstrap on a new server epoch never leaves behind a hot-stage epoch-1 phantom. | **HOLDS** |
| `NoBootstrapScopeSkewLeak` | Finishing two-stage bootstrap under a narrowed scope (`space_narrow`, `tag_narrow`, `trust_narrow`) never leaves revoked scoped entities. | **HOLDS** |
| `NoPushMasksEpochRotation` | Pushing offline edits after a server epoch rotation never masks `epoch_mismatch` from pull. | **HOLDS** |
| `NoRevokedScopedEntityAfterSteadyPull` | Steady-state pull under a narrowed scope never leaves or resurrects revoked `ScopedEntities`. | **HOLDS** |
| `NoEpochRegression` | Once epoch 2 is adopted (without `selfHealReset`), a delayed epoch-1 delta never regresses `cEpoch`. | **HOLDS** |
| `WatermarkNeverExceedsServer` | While synced on the active epoch, `cLastSeq <= srvSeq`. | **HOLDS** |
| `NoBootstrapGapDocLeak` | Passing a gap revocation watermark purges the revoked gap document phantom. | **HOLDS** |
| `NoCvrRootOmissionLeak` | Every built-in CVR root (`space`, `project`, `document`, `task`) is reconciled and purged on narrowing. | **HOLDS** |
| `NoManifestMismatchBypass` | Any response with mismatched `entityTypeManifestHash` fails closed without persisting `cSeenManifest`. | **HOLDS** |
| `NoCustomRootOmissionLeak` | Concrete `custom:*` roots (`custom:item`) and cascade children are reconciled on narrowing. | **HOLDS** |
| `NoDynamicTypeResetLoop` | Advancing `workspaceSchemaVersion` from dynamic `custom:*` DDL never triggers a reset loop (`cSchemaVersion <= srvSchemaVersion`). | **HOLDS** |
| `NoTagTrustRevocationLeak` | Narrowing `tagAllowlist` or `allowedTrustTiers` clears revoked entities and low-trust child comments. | **HOLDS** |
| `NoProtocolMismatchWriteOrWipe` | Once D5 engages on wire `protocolVersion` mismatch (`3`/`5`) or `workspaceSchemaVersion` regression in any of the 4 phases, the client never pushes, advances `cLastSeq`, clears `cOutbox`, or wipes local replica data. | **HOLDS** |
| `NoTiny413DeadLetter` | A `<16 KiB` single-mutation HTTP 413 remains queued for retry and is never dead-lettered. | **HOLDS** |
| `PullRestartsBounded` | CVR completion and stale-page pull restarts never exceed `MAX_PULL_CYCLE_RESTARTS = 3`. | **HOLDS** |

### Liveness & Deadlock Freedom

| Property | Promise | Status |
| :--- | :--- | :--- |
| `NoDeadlock` | Every non-blocked and blocked reachable state preserves progress (deadlock checking enabled; `BlockedIdle` models permanent fail-closed halt). | **HOLDS** |
| `ValidMutationEventuallySettles` | Assuming eventual network recovery, aligned manifest, and `NoPermanentProtocolBlock`, valid/transient/`GROUP_ABORTED` partition A mutations eventually reach `"settled"`. | **HOLDS** |
| `OversizedMutationReachesTerminal` | Under the same fairness assumptions, oversized partition A mutations eventually reach `"dead_letter"`. | **HOLDS** |
| `UnrelatedPartitionNotStarved` | Under the same fairness assumptions, independent partition B mutations eventually reach `"settled"`. | **HOLDS** |

## Latest Verified Run

- **Spec commit baseline**: Sync V4 / Slice 2.1b (`ScopeForcesCvrRebootstrap` and `ScopeRequiresCvrRebootstrap` aligned with `shouldForceCvrRebootstrapForScope` for both `tag_narrow` and `trust_narrow`; `MaxFaults = 2`, pairwise concurrent server/network/stale fault injections with un-gated recoveries and client queues)
- **TLC version**: `TLC2 Version 2.19` (`-workers 1 -fp 0 -lncheck final` via `/statechart`, deadlock checking enabled)
- **Result**: `241,304` states generated, `88,155` distinct states found, `0` states left on queue, depth `34`, `11s` (temporal checking across 3 branches finished in `01s`)
- **Verdict**: `0` invariant violations, `0` temporal property violations, `0` deadlocks

## Telling a Real Bug From a Modeling Error

Whenever `/statechart` or TLC reports a broken invariant:

1. Read the shortest counterexample trace step by step.
2. Replay those exact steps against the real TypeScript code (`SyncEngine` with `MemoryReplicaStore`, `MemoryOutboxStore`, and a transport reproducing the exact server responses) in `packages/sync-engine/src/core/engine-protocol-invariants.test.ts` or `engine-v2.pbt.test.ts`.
3. **If the replay reproduces the invariant break**: fix the product code and add a permanent regression test.
4. **If the replay does NOT reproduce the break**: align `SyncProtocol.tla` with the real code and rerun `/statechart`.

## Scope, Bounds, and Exclusions

- **Verified bounds**: 1 client, 1 workspace, 2 server epochs (`{1, 2}`), 4 scopes (`"wide"`, `"space_narrow"`, `"tag_narrow"`, `"trust_narrow"`), 2 manifest versions (`{1, 2}`), `srvProtocolVersion \in {3, 4, 5}` (client expects `4`), `srvSchemaVersion \in 0..3` with once-only regression fault, `srvSeq \in 1..2`, `MaxFaults = 2` (bounding concurrent server/network/stale fault injections while keeping recoveries and client queues un-gated), 4 built-in CVR roots + `custom:item` across 2 CVR pages with mid-CVR disconnect and `MAX_PULL_CYCLE_RESTARTS = 3`, `<16 KiB` tiny HTTP 413 retry retention, and atomic `GROUP_ABORTED` rollback re-queue.
- **Explicitly excluded**: CVR keyset cursor pagination details (plan-cache miss resumption by `(phase, tier, entityType, entityId)` anchor and legacy offset-only cursor rescan from `0`), multi-mutation push batch bisection (`handleOversizedFrozenBatch` halving; the model represents a single push unit for `oversized` dead-letter and `<16 KiB` tiny HTTP 413 retry retention), restricted `allowedEntityTypes` scope forcing in `shouldForceCvrRebootstrapForScope` (only `tag_narrow` and `trust_narrow` are modeled among forced-rebootstrap scopes), IndexedDB transaction durability, `BrowserTabRpcHost` shutdown drain, Service Worker `namespaceEpoch` cache isolation, `v3->v4` local storage migration, multi-client concurrent conflict auto-merge (`rebase-merge.ts`), multi-page pagination within a single delta stage, attachment blob uploads/GC, multi-tab leader election, and mid-transaction storage crashes.
