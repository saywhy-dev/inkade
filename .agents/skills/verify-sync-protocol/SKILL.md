---
name: verify-sync-protocol
description: "Formally verify Inkade's offline sync protocol (two-stage bootstrap, push-before-pull cycle, delta pagination, multi-page Mode C CVR scope reconciliation, post-cooldown checksum repair, manifest hash compatibility guards, and monotonic replica cascade closure) using TLA+ and TLC. Use whenever editing packages/sync-engine/src/core/{engine-cycle,engine-bootstrap,engine-push-phase,engine-pull-phase,engine-checksum-phase,engine-pull-apply,rebase-replica,replica-consistency,memory-replica-store}.ts or apps/server/src/services/sync/{sync-push-service,pull/bootstrap,pull/delta,pull/cvr}.ts."
---

# Verify Inkade Offline Sync Protocol

Formally model-checks every reachable interleaving of Inkade's V2 offline sync state machine—two-stage bootstrap (`bootstrap_hot` → `bootstrap_full` with a locked hot-stage watermark), `push` → `pull` → `checksum` sync cycles, multi-page Mode C CVR reconciliation across all `CVR_ROOT_ENTITY_TYPES` (`space`, `project`, `document`, `task`) with final-page commit semantics + `ENTITY_REGISTRY`-driven cascade deletion closure, `entityTypeManifestHash` / `syncEpoch` / `UnknownSyncEntityTypeError` fail-closed self-heal resets across push/pull/CVR/checksum, delayed pre-CVR delta responses, server `syncEpoch` rotation, and token scope revocation—against nine unconditional safety invariants using TLA+ (`SyncProtocol.tla`).

## Sync Commit & Covered Code

- **Kernel V2 baseline**: `arch/enterprise-kernel-v2` (client M3 sync-engine synchronized; server `apps/server/src/services/sync/**` tracks parallel M4 alignment on `CVR_ROOT_ENTITY_TYPES`)
- **Spec files**:
  - Model: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla`
  - Config: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg`
  - Plain-language statechart view: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs`

### Covered Files & Functions

| Layer | File | Covered Functions / Guards |
| :--- | :--- | :--- |
| Registry SSOT | `packages/core/src/entity-registry.ts` | `ENTITY_REGISTRY`, `CVR_ROOT_ENTITY_TYPES`, `ENTITY_TYPE_MANIFEST_HASH` |
| Client cycle | `packages/sync-engine/src/core/engine-cycle.ts` | `executeSingleSyncCycle` (`bootstrap` → `push` → `pull` ordering; post-bootstrap checksum skip; `L17`) |
| Client bootstrap | `packages/sync-engine/src/core/engine-bootstrap.ts` | `resetReplicaForBootstrapRetry` (`L31`), `runHotBootstrapStage` (`L45`, `manifest_mismatch` `L81`, `unknown_entity` `L102`), `runFullBootstrapStage` (`L125`, `manifest_mismatch` `L162`, `unknown_entity` `L184`), `runTwoStageBootstrap` (`L214`) |
| Client push | `packages/sync-engine/src/core/engine-push-phase.ts`, `rebase-replica.ts` | `resetAndRebootstrapFromPush` (`L159`), `settlePushBatchResults` (`L174`, `UnknownSyncEntityTypeError` `L219`), `runPushPhase` (`L295`, manifest/protocol guard `L350-367`, `epochRotatedDuringPush` `L371-383` preserves local `meta.syncEpoch`), `applySettledEntityToReplica` (`rebase-replica.ts:207`, `KNOWN_ENTITY_TYPES` check `L216-227`) |
| Client pull & CVR | `packages/sync-engine/src/core/engine-pull-phase.ts` | `checkPullResponseCompatibility` (`L30-41`, `manifest_mismatch` `L37-39`), `resetAndRebootstrapFromPull` (`L43`), `runCvrReconcile` (`L54`, iterates `CVR_ROOT_ENTITY_TYPES` `L59`, compat reset `L88-91`, cross-page epoch/scope check `L92-99`, `UnknownSyncEntityTypeError` `L105-107`, final-page-only `scopeHash`/`lastSeq`/`syncEpoch` commit `L111-125`), `runPullPhase` (`L139`, `cvrReconciledThisCycle` `L141,L198-208`, `scopeHash` mismatch `L197`, `stale_sync_epoch` `L214`, `appliedSeqFloor` `L222`, unknown entity reset `L225-227`) |
| Client checksum repair | `packages/sync-engine/src/core/engine-checksum-phase.ts` | `removePhantomBucketEntities` (`L32`), `resetAndRebootstrapFromChecksum` (`L58`), `repairDriftedEntityTypeBuckets` (`L69`, `rebootstrapRequired`/epoch/scope/manifest guard `L98-107`, `UnknownSyncEntityTypeError` `L120-122`), `runChecksumRepairPhase` (`L142`, stale early exit `L193-205`, epoch drift reset `L207-212`, outer loop abort on rebootstrap `L219-231`) |
| Client hydrate/apply | `packages/sync-engine/src/core/engine-pull-apply.ts` | `hydratePullEntries` (`L87`, fail-closed `UnknownSyncEntityTypeError` at `L100`, `isReplicaEntrySupersededByPullWatermark` at `L102`), `applyHydratedPullBatch` (`L216`) |
| Client monotonic & cascade | `packages/sync-engine/src/core/replica-consistency.ts` | `shouldApplyIncomingReplicaEntity` (`L27`), `isReplicaEntrySupersededByPullWatermark` (`L76`), `buildCascadeCandidateFilters` (`L131`), `collectCascadeDeleteKeys` (`L218`, BFS cycle-safe registry closure), `resolveCascadeDeleteKeysWithLoader` (`L303`) |
| Client store | `packages/sync-engine/src/core/memory-replica-store.ts` | `listEntities` (`L75`), `applyEntriesMonotonic` (`L100`), `deleteByRoot` (`L144`), `selfHealReset` (`L235`) |
| Server bootstrap | `apps/server/src/services/sync/pull/bootstrap.ts` | `pullBootstrapCore`, `resolveBootstrapSnapshot` |
| Server delta | `apps/server/src/services/sync/pull/delta.ts` | `pullDeltaCore`, `resolveStartStateChecks` (`epoch_mismatch`, `seq_ahead_of_server`) |
| Server CVR | `apps/server/src/services/sync/pull/cvr.ts` | `pullCvrReconcileCore`, `buildCvrPlanItemsCore` (`appliedSeq: req.lastSyncSeq`) |
| Server push | `apps/server/src/services/sync/sync-push-service.ts` | `SyncPushService.push` (returns `finalState.syncEpoch`) |

## Step 1: Check Whether Covered Code Changed

Inspect diffs across covered files when sync protocol code changes:

```sh
git status --short -- \
  packages/core/src/entity-registry.ts \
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

Never weaken an invariant to make a changed protocol pass.

## Step 2: Run the Model Checker

Always run and read results with the **`/statechart`** script against:

- Spec: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla`
- Config: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg`
- View: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs`

Write `/statechart` output to a scratch folder outside the repository so generated reports and diagrams never pollute the working tree:

```sh
/Users/euanguo/.bb/runtime/global-skills/8be358b06c1ef85d51629a9533cc20b1129dc0a9fb888eeecf3b71620e063391/skills/statechart/scripts/statechart \
  .agents/skills/verify-sync-protocol/spec/SyncProtocol.tla \
  --config .agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg \
  --view .agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs \
  --out /Users/euanguo/.bb/thread-storage/thr_3ihg34viav/tlc-m3-run
```

## Properties Verified (Plain-Language Promises & Harm)

| Invariant | Promise | Harm If Broken | Status at current head |
| :--- | :--- | :--- | :--- |
| `NoBootstrapEpochSkewLeak` | Finishing two-stage bootstrap on a new server epoch never leaves behind a phantom entity written during the hot stage from an older epoch. | Restored/reset workspaces keep deleted phantom entities locally while claiming `bootstrapComplete = true`. | **HOLDS** |
| `NoBootstrapScopeSkewLeak` | Finishing two-stage bootstrap under a narrowed token scope never leaves behind revoked scoped entities written during the hot stage. | A scoped token retains readable entities from a revoked root mid-bootstrap, bypassing CVR and post-bootstrap checksums. | **HOLDS** |
| `NoPushMasksEpochRotation` | Pushing a queued offline edit after a server epoch rotation never masks `epoch_mismatch` from the subsequent pull phase. | A client with pending offline edits silently adopts the new epoch without rebootstrapping, keeping stale epoch-1 phantoms. | **HOLDS** |
| `NoRevokedScopedEntityAfterSteadyPull` | Completing a steady-state pull under a narrowed scope never leaves or resurrects any revoked `ScopedEntity` across all Class A roots & multi-hop cascades (even if a delayed pre-CVR delta arrives). | Revoked-scope data or cascade children leak back into local replica and search index. | **HOLDS** |
| `NoEpochRegression` | Once a client adopts epoch 2 (without `selfHealReset`), a delayed epoch-1 delta page can never regress `meta.syncEpoch` back to epoch 1. | Client corrupts its epoch cursor and triggers spurious resets or stale replays. | **HOLDS** |
| `WatermarkNeverExceedsServer` | While synced on the server's active epoch, durable `meta.lastSeq` never exceeds the server's `currentSeq`. | Client permanently skips future server mutations whose `sync_seq <= lastSeq`. | **HOLDS** |
| `NoBootstrapGapDocLeak` | Once the durable watermark passes a delete / tag revocation committed between bootstrap stages, its local phantom is gone. | Full stage adopts a newer `bootstrapStartSeq`, skipping the gap tombstone and leaving a zombie entity in replica/FTS. | **HOLDS** |
| `NoCvrRootOmissionLeak` | Every Class A root in `AllExpectedCvrRoots` (`{"space", "project", "document", "task"}`) is reconciled via `CvrRootTypes` (`CVR_ROOT_ENTITY_TYPES`); omitting any root leaks that entity class and its cascade subtree. | Scoped tokens retain revoked projects, tasks, reminders, or comments inside kept spaces. | **HOLDS** |
| `NoManifestMismatchBypass` | Any server response (`bootstrap_hot`/`bootstrap_full`/`push`/`pull_delta`/`pull_cvr`/`checksum`) whose `entityTypeManifestHash` diverges from the client registry (or surfaces `UnknownSyncEntityTypeError`) fails closed into `SelfHealResetToBoot` without persisting accepted response state (`cSeenManifest` is assigned on every phase's non-reset accept path). | Stale clients silently ignore manifest/entity incompatibilities or settle partial mutations and advance watermarks, permanently losing data. | **HOLDS** |

## Code-to-Model Mapping

| TLA+ Action | Real Code Site |
| :--- | :--- |
| `BootstrapHotStep` | `engine-bootstrap.ts` (`runHotBootstrapStage` L45; `manifest_mismatch` L81; `unknown_entity` L102) + `pull/bootstrap.ts` |
| `BootstrapFullStep` | `engine-bootstrap.ts` (`runFullBootstrapStage` L125; `manifest_mismatch` L162; `unknown_entity` L184) + `pull/bootstrap.ts` |
| `ServerRevokeDocInBootstrapGap` | `pull/delta.ts` content-free `del` tombstones for trash / tag / scope revocation without `scopeHash` change |
| `ServerBumpManifest` / `ServerAlignManifest` | Server schema upgrade changing `ENTITY_TYPE_MANIFEST_HASH` (`entity-registry.ts`) |
| `StartSyncCycle` | `engine-cycle.ts` (`executeSingleSyncCycle` L17) |
| `PushPhaseSkipEmpty` | `engine-push-phase.ts` (`runPushPhase` L295, empty outbox exit) |
| `PushPhaseCommit` | `engine-push-phase.ts` (`runPushPhase` L295, manifest/protocol guard `L350-367`, `epochRotatedDuringPush` `L371-383`) + `rebase-replica.ts` (`applySettledEntityToReplica` L207) + `sync-push-service.ts` (`push`) |
| `PullDeltaLive` | `engine-pull-phase.ts` (`runPullPhase` L139, `checkPullResponseCompatibility` L30-41) + `engine-pull-apply.ts` (`hydratePullEntries` L87, `UnknownSyncEntityTypeError` L100) + `pull/delta.ts` |
| `PullDeltaReceiveStale` | `engine-pull-phase.ts` (`scopeHash` L197, foreign `syncEpoch` L214, `appliedSeqFloor` L222) + `replica-consistency.ts` (`isReplicaEntrySupersededByPullWatermark` L76) |
| `PullCvrPage1` / `PullCvrAbortMidway` / `PullCvrPage2` | `engine-pull-phase.ts` (`runCvrReconcile` L54, `CVR_ROOT_ENTITY_TYPES` L59, cross-page epoch/scope guard `L92-99`, final-page-only commit `L111-125`) + `replica-consistency.ts` (`collectCascadeDeleteKeys` L218) + `pull/cvr.ts` |
| `ChecksumProbeStaleSkip` | `engine-checksum-phase.ts` (`runChecksumRepairPhase` L182-205: `/sync/checksums` returns `stale: true` or 0 drifted buckets without manifest/scope fields and returns to `idle` untouched) |
| `ChecksumProbeEpochReset` | `engine-checksum-phase.ts` (`runChecksumRepairPhase` L207-212: non-stale `/sync/checksums` with changed `syncEpoch` triggers `resetAndRebootstrapFromChecksum`) |
| `ChecksumRepairDriftedBucket` | `engine-checksum-phase.ts` (`repairDriftedEntityTypeBuckets` L69-140 & L219-231: bucket-filtered `pull` checks `rebootstrapRequired`/epoch/scope/manifest `L98-107`, `UnknownSyncEntityTypeError` `L120-122`, resets and aborts outer loop on drift) |
| `SelfHealResetToBoot` | `memory-replica-store.ts` (`selfHealReset` L235) + `engine-bootstrap.ts` (`resetReplicaForBootstrapRetry` L31) + `engine-pull-phase.ts` (`resetAndRebootstrapFromPull` L43) + `engine-push-phase.ts` (`resetAndRebootstrapFromPush` L159) + `engine-checksum-phase.ts` (`resetAndRebootstrapFromChecksum` L58) |

## Telling a Real Bug From a Modeling Error

Whenever `/statechart` reports a broken invariant:

1. Read the shortest numbered path in `/statechart`'s `report.md` step by step.
2. Replay those exact steps against the real TypeScript code (`SyncEngine` / `runTwoStageBootstrap` / `runPullPhase` with `MemoryReplicaStore`, `MemoryOutboxStore`, and a transport reproducing the exact server responses) in `packages/sync-engine/src/core/engine-protocol-invariants.test.ts` or `engine-v2.pbt.test.ts`.
3. **If the replay reproduces the invariant break**: fix the product code and add a permanent regression test.
4. **If the replay does NOT reproduce the break**: align `SyncProtocol.tla` with the real code and rerun `/statechart`.

## Scope, Bounds, and Exclusions

- **Verified bounds**: 1 client, 1 workspace, 2 server epochs (`{1, 2}`), 2 scopes (`"wide"`, `"narrow"`), 2 registry manifest versions (`{1, 2}`), 4 Class A CVR root classes split across 2 CVR pages (`Page1CvrRoots = {"space", "project"}`, `Page2CvrRoots = {"document", "task"}`) with mid-CVR disconnect + cross-page epoch/scope/manifest guards + 4 cascade child representatives (`ScopedEntities = {"e_spc2", "e_prj2", "e_doc2", "e_tsk2", "e_nod2", "e_ms2", "e_rem2", "e_cmt2"}`), two-step post-pull checksum probe & drifted-bucket repair (`ChecksumProbeStaleSkip` / `ChecksumProbeEpochReset` / `ChecksumRepairDriftedBucket`), `srvSeq \in 1..2`, 1 pending offline edit slot, 1 delayed pre-CVR delta response, and 1 in-gap revocation (`3,342` distinct states verified with 0 invariant violations and 0 deadlocks).
- **Explicitly excluded**: Multi-client concurrent conflict auto-merge (`rebase-merge.ts`), multi-page pagination within a single delta stage, attachment blob uploads/GC, multi-tab leader election, and mid-transaction storage crashes.
