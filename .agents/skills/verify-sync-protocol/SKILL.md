---
name: verify-sync-protocol
description: "Formally verify Inkade's offline sync protocol (two-stage bootstrap, push-before-pull cycle, delta pagination, Mode C CVR scope reconciliation, and monotonic replica guards) using TLA+ and TLC. Use whenever editing packages/sync-engine/src/core/{engine-cycle,engine-bootstrap,engine-push-phase,engine-pull-phase,engine-pull-apply,replica-consistency,memory-replica-store}.ts or apps/server/src/services/sync/{sync-push-service,pull/bootstrap,pull/delta,pull/cvr}.ts."
---

# Verify Inkade Offline Sync Protocol

Formally model-checks every reachable interleaving of Inkade's offline sync state machine—two-stage bootstrap (`bootstrap_hot` → `bootstrap_full` with a locked hot-stage watermark), `push` → `pull` sync cycles, Mode C CVR root reconciliation, delayed pre-CVR delta responses, server `syncEpoch` rotation, and token scope revocation—against seven unconditional safety invariants using TLA+ (`SyncProtocol.tla`).

## Sync Commit & Covered Code

- **Last confirmed sync commit**: `3e8b8aa13d06005d0e37b9fe24f48a85dd5c35a0`
- **Spec files**:
  - Model: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla`
  - Config: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg`
  - Plain-language statechart view: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs`

### Covered Files & Functions

| Layer | File | Covered Functions / Guards |
| :--- | :--- | :--- |
| Client cycle | `packages/sync-engine/src/core/engine-cycle.ts` | `executeSingleSyncCycle` (`bootstrap` → `push` → `pull` ordering; post-bootstrap checksum skip) |
| Client bootstrap | `packages/sync-engine/src/core/engine-bootstrap.ts` | `runTwoStageBootstrap`, `runHotBootstrapStage`, `runFullBootstrapStage` (epoch/scope drift reset; hot-stage `bootstrapStartSeq` preserved and clamped to `serverCurrentSeq`) |
| Client push | `packages/sync-engine/src/core/engine-push-phase.ts` | `runPushPhase` (preserves existing local `meta.syncEpoch` when `pushRes.syncEpoch` differs so `runPullPhase` triggers `epoch_mismatch` rebootstrap) |
| Client pull & CVR | `packages/sync-engine/src/core/engine-pull-phase.ts` | `runPullPhase`, `runCvrReconcile` (`rebootstrapRequired` reset, `scopeHash` mismatch CVR trigger, foreign `syncEpoch` discard, `cvrReconciledThisCycle` bound) |
| Client hydrate/apply | `packages/sync-engine/src/core/engine-pull-apply.ts` | `hydratePullEntries` (`appliedSeqFloor`), `applyHydratedPullBatch` |
| Client monotonic guards | `packages/sync-engine/src/core/replica-consistency.ts` | `isReplicaEntrySupersededByPullWatermark`, `shouldApplyIncomingReplicaEntity` |
| Client store | `packages/sync-engine/src/core/memory-replica-store.ts` | `applyEntriesMonotonic`, `selfHealReset` |
| Server bootstrap | `apps/server/src/services/sync/pull/bootstrap.ts` | `pullBootstrapCore`, `resolveBootstrapSnapshot` |
| Server delta | `apps/server/src/services/sync/pull/delta.ts` | `pullDeltaCore`, `resolveStartStateChecks` (`epoch_mismatch`, `seq_ahead_of_server`) |
| Server CVR | `apps/server/src/services/sync/pull/cvr.ts` | `pullCvrReconcileCore`, `buildCvrPlanItemsCore` (`appliedSeq: req.lastSyncSeq`) |
| Server push | `apps/server/src/services/sync/sync-push-service.ts` | `SyncPushService.push` (returns `finalState.syncEpoch`) |

## Step 1: Check Whether Covered Code Changed

Run this command from the repository root to see if any covered file changed since the last confirmed sync commit:

```sh
git diff --stat 3e8b8aa13d06005d0e37b9fe24f48a85dd5c35a0 -- \
  packages/sync-engine/src/core/engine-cycle.ts \
  packages/sync-engine/src/core/engine-bootstrap.ts \
  packages/sync-engine/src/core/engine-push-phase.ts \
  packages/sync-engine/src/core/engine-pull-phase.ts \
  packages/sync-engine/src/core/engine-pull-apply.ts \
  packages/sync-engine/src/core/replica-consistency.ts \
  packages/sync-engine/src/core/memory-replica-store.ts \
  apps/server/src/services/sync/pull/bootstrap.ts \
  apps/server/src/services/sync/pull/delta.ts \
  apps/server/src/services/sync/pull/cvr.ts \
  apps/server/src/services/sync/sync-push-service.ts
```

- If the diff is **empty** and the working tree has no edits to those files, the model already matches the code at `3e8b8aa13d06005d0e37b9fe24f48a85dd5c35a0`.
- If any covered file changed, inspect the diff against the **Code-to-Model Mapping** below and update `SyncProtocol.tla` so every action stays true to the code before running the check. Never weaken an invariant to make a changed protocol pass.

## Step 2: Run the Model Checker

Always run and read results with the **`/statechart`** skill against:

- Spec: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla`
- Config: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.cfg`
- View: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.view.mjs`

Write `/statechart` output to a scratch folder outside the repository so generated reports and diagrams never pollute the working tree.

## Properties Verified (Plain-Language Promises & Harm)

| Invariant | Promise | Harm If Broken | Status at current head |
| :--- | :--- | :--- | :--- |
| `NoBootstrapEpochSkewLeak` | Finishing two-stage bootstrap on a new server epoch never leaves behind a phantom document written during the hot stage from an older epoch. | Restored/reset workspaces keep deleted phantom documents locally while claiming `bootstrapComplete = true`. | **HOLDS** |
| `NoBootstrapScopeSkewLeak` | Finishing two-stage bootstrap under a narrowed token scope never leaves behind a revoked-space document written during the hot stage. | A scoped token retains readable documents from a space revoked mid-bootstrap, bypassing CVR and post-bootstrap checksums. | **HOLDS** |
| `NoPushMasksEpochRotation` | Pushing a queued offline edit after a server epoch rotation never masks `epoch_mismatch` from the subsequent pull phase. | A client with any pending offline edit silently adopts the new epoch without rebootstrapping, keeping stale epoch-1 phantoms. | **HOLDS** |
| `NoRevokedDocAfterSteadyPull` | Completing a steady-state pull under a narrowed scope never leaves or resurrects a revoked-space document (even if a delayed pre-CVR delta page arrives). | Revoked-space data leaks back into local replica and search index. | **HOLDS** |
| `NoEpochRegression` | Once a client adopts epoch 2 (without `selfHealReset`), a delayed epoch-1 delta page can never regress `meta.syncEpoch` back to epoch 1. | Client corrupts its epoch cursor and triggers spurious resets or stale replays. | **HOLDS** |
| `WatermarkNeverExceedsServer` | While synced on the server's active epoch, durable `meta.lastSeq` never exceeds the server's `currentSeq`. | Client permanently skips future server mutations whose `sync_seq <= lastSeq`. | **HOLDS** |
| `NoBootstrapGapDocLeak` | Once the durable watermark passes a delete / tag-kind revocation committed between bootstrap stages, its local phantom is gone. | Full stage adopts a newer `bootstrapStartSeq`, skipping the gap tombstone and leaving a zombie doc in replica/FTS. | **HOLDS** |

## Code-to-Model Mapping

| TLA+ Action | Real Code Site |
| :--- | :--- |
| `BootstrapHotStep` | `engine-bootstrap.ts` (`runHotBootstrapStage`, locks `meta.bootstrapStartSeq` from the first page) + `pull/bootstrap.ts` |
| `BootstrapFullStep` | `engine-bootstrap.ts` (`runFullBootstrapStage`, preserves the hot watermark and clamps to `serverCurrentSeq`) + `pull/bootstrap.ts` |
| `ServerRevokeDocInBootstrapGap` | `pull/delta.ts` content-free `del` tombstones for trash / tag / kind revocation without `scopeHash` change |
| `StartSyncCycle` | `engine-cycle.ts` (`executeSingleSyncCycle`) |
| `PushPhaseSkipEmpty` | `engine-push-phase.ts` (`runPushPhase`, empty outbox exit) |
| `PushPhaseCommit` | `engine-push-phase.ts` (`runPushPhase`, `epochRotatedDuringPush` guard) + `sync-push-service.ts` (`push`) |
| `PullDeltaLive` | `engine-pull-phase.ts` (`runPullPhase`) + `pull/delta.ts` (`pullDeltaCore`) |
| `PullDeltaReceiveStale` | `engine-pull-phase.ts` (`runPullPhase` guards for `scopeHash`, `syncEpoch`, and `appliedSeqFloor`) + `replica-consistency.ts` (`isReplicaEntrySupersededByPullWatermark`) |
| `PullCvrStep` | `engine-pull-phase.ts` (`runCvrReconcile`) + `pull/cvr.ts` (`pullCvrReconcileCore`) |
| `SelfHealResetToBoot` | `memory-replica-store.ts` (`selfHealReset`) + `engine-bootstrap.ts` (`resetReplicaForBootstrapRetry`) + `engine-pull-phase.ts` |

## Telling a Real Bug From a Modeling Error

Whenever `/statechart` reports a broken invariant:

1. Read the shortest numbered path in `/statechart`'s `report.md` step by step.
2. Replay those exact steps against the real TypeScript code (`SyncEngine` / `runTwoStageBootstrap` / `runPullPhase` with `MemoryReplicaStore`, `MemoryOutboxStore`, and a transport reproducing the exact server responses from `pull/{bootstrap,delta,cvr}.ts` and `sync-push-service.ts`) in `packages/sync-engine/src/core/engine-protocol-invariants.test.ts` or a scratch script.
3. **If the replay reproduces the invariant break**: it is a real product bug—fix the product code and add a permanent regression test.
4. **If the replay does NOT reproduce the break**: identify which precondition or state transition in `SyncProtocol.tla` diverges from the real code, fix the model so it matches the code, and rerun `/statechart`.

## Historical Findings Closed by This Model (`f94337ea`)

The initial run against `67a0ec4d` surfaced and live-reproduced 3 real cross-stage bugs, all fixed in `f94337ea` with permanent regression tests in `packages/sync-engine/src/core/engine-protocol-invariants.test.ts`:

1. `NoBootstrapEpochSkewLeak` — fixed in `engine-bootstrap.ts` (`runHotBootstrapStage` / `runFullBootstrapStage` reset on epoch change).
2. `NoBootstrapScopeSkewLeak` — fixed in `engine-bootstrap.ts` (`runHotBootstrapStage` / `runFullBootstrapStage` reset on `scopeHash` change).
3. `NoPushMasksEpochRotation` — fixed in `engine-push-phase.ts` (`epochRotatedDuringPush` preserves local `meta.syncEpoch` so `runPullPhase` triggers `epoch_mismatch`).

## Updating the Verification After an Intended Change

When you intentionally change covered sync code:

1. Update the corresponding action(s) in `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla` (and `SyncProtocol.view.mjs` if new phases/labels appear) so every step matches the new code one-for-one.
2. Rerun `/statechart` and confirm all 6 invariants and `NoDeadlock` hold.
3. Update **Last confirmed sync commit** (and the `git diff` SHA in Step 1) **only after** confirming the model describes the committed code and `/statechart` passes.

## Scope, Bounds, and Exclusions

- **Verified bounds**: 1 client, 1 workspace, 2 server epochs (`{1, 2}`), 2 scopes (`"wide"` = `{s1, s2}`, `"narrow"` = `{s1}`), 2 representative documents (`doc_e1_phantom` in `s1`, `doc_d2` in `s2`), `srvSeq \in 1..2`, 1 pending offline edit slot, and 1 delayed pre-CVR delta response plus 1 in-gap document revocation (`764` distinct states at the current head; model checking is green even though the chart is above the 500-state drawing budget).
- **Explicitly excluded**: Multi-client concurrent conflict auto-merge (`rebase-merge.ts`), multi-page pagination within a single delta/CVR stage, post-cooldown bucket checksum repair (`engine-checksum-phase.ts`), attachment blob uploads/GC, multi-tab leader election, and mid-transaction storage crashes.
