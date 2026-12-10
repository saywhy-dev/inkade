---- MODULE SyncProtocol ----
EXTENDS Naturals

(***************************************************************************
 * Formal model of Inkade Offline Sync Protocol (Client <-> Server)
 *
 * Source-to-model mapping:
 *   Client cycle:      packages/sync-engine/src/core/engine-cycle.ts
 *   Two-stage boot:    packages/sync-engine/src/core/engine-bootstrap.ts
 *   Push phase:        packages/sync-engine/src/core/engine-push-phase.ts
 *   Pull + CVR phase:  packages/sync-engine/src/core/engine-pull-phase.ts
 *   Hydrate + apply:   packages/sync-engine/src/core/engine-pull-apply.ts
 *   Monotonic guards:  packages/sync-engine/src/core/replica-consistency.ts
 *   Replica store:     packages/sync-engine/src/core/memory-replica-store.ts
 *   Server bootstrap:  apps/server/src/services/sync/pull/bootstrap.ts
 *   Server delta:      apps/server/src/services/sync/pull/delta.ts
 *   Server CVR:        apps/server/src/services/sync/pull/cvr.ts
 *   Server push:       apps/server/src/services/sync/sync-push-service.ts
 ***************************************************************************)

VARIABLES
  \* --- Server authoritative state (sync_workspace_state + principal scope) ---
  srvEpoch,       \* 1..2: sync_workspace_state.sync_epoch (rotates 1 -> 2 via bumpSyncEpoch / restore)
  srvScope,       \* "wide" (spaces {s1,s2}) or "narrow" (space {1}, s2 revoked)
  srvSeq,         \* 1..2: sync_workspace_state.current_seq
  srvGapRevoked,  \* BOOLEAN: a doc was deleted / tag-kind-revoked in the hot-to-full gap

  \* --- Client durable state (LocalReplicaStore + LocalOutboxStore) ---
  pc,             \* "boot_hot" | "boot_full" | "idle" | "pushing" | "pull_delta" | "pull_cvr"
  cEpoch,         \* 0..2: meta.syncEpoch (0 = null)
  cScope,         \* "none" | "wide" | "narrow": meta.scopeHash
  cLastSeq,       \* 0..2: meta.lastSeq
  cBootStartSeq,  \* 0..2: meta.bootstrapStartSeq locked by the first bootstrap page
  cBootComplete,  \* BOOLEAN: meta.bootstrapComplete
  cHasE1Phantom,  \* BOOLEAN: replicaStore holds doc_e1_phantom (exists on server ONLY when srvEpoch = 1)
  cHasD2,         \* BOOLEAN: replicaStore holds doc_d2 (in space s2; visible ONLY when srvScope = "wide")
  cHasGapDoc,     \* BOOLEAN: replicaStore holds an in-scope doc revoked during the bootstrap gap
  cOutbox,        \* BOOLEAN: pending offline mutation in outboxStore

  \* --- Cycle-local + network/history variables ---
  cvrDone,        \* BOOLEAN: cvrReconciledThisCycle in engine-pull-phase.ts:102
  everAdoptedE2,  \* BOOLEAN: client adopted cEpoch = 2 since its last selfHealReset()
  staleDelta      \* "none" | "e1_wide_d2_seq1": delayed pre-CVR / pre-rotation delta response

vars == <<
  srvEpoch, srvScope, srvSeq, srvGapRevoked,
  pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
  cHasE1Phantom, cHasD2, cHasGapDoc, cOutbox,
  cvrDone, everAdoptedE2, staleDelta
>>

Max(a, b) == IF a >= b THEN a ELSE b

Init ==
  /\ srvEpoch = 1
  /\ srvScope = "wide"
  /\ srvSeq = 1
  /\ srvGapRevoked = FALSE
  /\ pc = "boot_hot"
  /\ cEpoch = 0
  /\ cScope = "none"
  /\ cLastSeq = 0
  /\ cBootStartSeq = 0
  /\ cBootComplete = FALSE
  /\ cHasE1Phantom = FALSE
  /\ cHasD2 = FALSE
  /\ cHasGapDoc = FALSE
  /\ cOutbox = FALSE
  /\ cvrDone = FALSE
  /\ everAdoptedE2 = FALSE
  /\ staleDelta = "none"

\* Helper: replicaStore.selfHealReset() + restart runTwoStageBootstrap(ctx, 0)
\* Mirrors engine-bootstrap.ts:11-23, engine-pull-phase.ts:69-71, 156-158, memory-replica-store.ts:232-237
SelfHealResetToBoot ==
  /\ pc' = "boot_hot"
  /\ cEpoch' = 0
  /\ cScope' = "none"
  /\ cLastSeq' = 0
  /\ cBootStartSeq' = 0
  /\ cBootComplete' = FALSE
  /\ cHasE1Phantom' = FALSE
  /\ cHasD2' = FALSE
  /\ cHasGapDoc' = FALSE
  /\ cvrDone' = FALSE
  /\ everAdoptedE2' = FALSE

\* --- Environment / Server events (can interleave between any client RPCs) ---

\* Server rotates sync_epoch 1 -> 2 (syncRepo.bumpSyncEpoch / backup restore).
\* doc_e1_phantom is absent in epoch 2; server current_seq starts at 1.
ServerRotateEpoch ==
  /\ srvEpoch = 1
  /\ srvEpoch' = 2
  /\ srvSeq' = 1
  /\ UNCHANGED <<srvScope, pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cHasD2, cOutbox, cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* Admin revokes space s2 from principal scope ("wide" -> "narrow"), changing scopeHash.
ServerShrinkScope ==
  /\ srvScope = "wide"
  /\ srvScope' = "narrow"
  /\ UNCHANGED <<srvEpoch, srvSeq, pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cHasD2, cOutbox, cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* Client queues an offline mutation into outboxStore while idle.
ClientQueueOfflineEdit ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ ~cOutbox
  /\ cOutbox' = TRUE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cHasD2, cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* Network delays an in-flight delta response built before epoch rotation / CVR shrink
\* (epoch=1, scope="wide", entry: put d2 @ seq=1, appliedSeq=1).
CapturePreCvrDeltaPage ==
  /\ srvEpoch = 1
  /\ srvScope = "wide"
  /\ staleDelta = "none"
  /\ cBootComplete
  /\ staleDelta' = "e1_wide_d2_seq1"
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cHasD2, cOutbox, cvrDone, everAdoptedE2, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* Deletes and tag/kind revocations do not move scopeHash, so no CVR reset happens. The full
\* snapshot omits the doc, but only the trailing delta from the hot watermark can purge the
\* hot-stage replica copy. This models both the unrestricted trash path and the scoped path.
ServerRevokeDocInBootstrapGap ==
  /\ pc = "boot_full"
  /\ srvSeq < 2
  /\ ~srvGapRevoked
  /\ srvGapRevoked' = TRUE
  /\ srvSeq' = srvSeq + 1
  /\ UNCHANGED <<srvEpoch, srvScope, pc, cEpoch, cScope, cLastSeq, cBootStartSeq,
                 cBootComplete, cHasE1Phantom, cHasD2, cHasGapDoc, cOutbox,
                 cvrDone, everAdoptedE2, staleDelta>>

\* --- Client Two-Stage Bootstrap (engine-bootstrap.ts + pull/bootstrap.ts) ---

\* runHotBootstrapStage (engine-bootstrap.ts:25-88): fetches mode="bootstrap_hot" (cursor=null),
\* merges hot entities, writes meta(syncEpoch, scopeHash, bootstrapPhase="full", bootstrapComplete=FALSE).
BootstrapHotStep ==
  /\ pc = "boot_hot"
  /\ pc' = "boot_full"
  /\ cEpoch' = srvEpoch
  /\ cScope' = srvScope
  /\ cBootComplete' = FALSE
  /\ cBootStartSeq' = srvSeq
  /\ cHasE1Phantom' = (cHasE1Phantom \/ (srvEpoch = 1))
  /\ cHasD2' = (cHasD2 \/ (srvScope = "wide"))
  /\ cHasGapDoc' = (cHasGapDoc \/ ~srvGapRevoked)
  /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cLastSeq, cOutbox, cvrDone, staleDelta, srvGapRevoked>>

\* runFullBootstrapStage (engine-bootstrap.ts:90-159): fetches mode="bootstrap_full" (cursor=null),
\* checks res.syncEpoch = metaBeforeFull.syncEpoch and res.scopeHash = metaBeforeFull.scopeHash;
\* if either drifted since hot stage, calls resetReplicaForBootstrapRetry (selfHealReset) and restarts.
BootstrapFullStep ==
  /\ pc = "boot_full"
  /\ IF (cEpoch /= 0 /\ srvEpoch /= cEpoch) \/ (cScope /= "none" /\ srvScope /= cScope)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cOutbox, staleDelta, srvGapRevoked>>
     ELSE /\ pc' = "pushing"
          /\ cEpoch' = srvEpoch
          /\ cScope' = srvScope
          /\ cLastSeq' = cBootStartSeq
          /\ cBootComplete' = TRUE
          /\ cHasE1Phantom' = (cHasE1Phantom \/ (srvEpoch = 1))
          /\ cHasD2' = (cHasD2 \/ (srvScope = "wide"))
          /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
          /\ cvrDone' = FALSE
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cOutbox, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* --- Client Sync Cycle: Push -> Pull -> CVR (engine-cycle.ts) ---

\* executeSingleSyncCycle (engine-cycle.ts:17-38): starts a new cycle from idle.
StartSyncCycle ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ pc' = "pushing"
  /\ cvrDone' = FALSE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cHasD2, cOutbox, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* runPushPhase (engine-push-phase.ts:246-253): outbox empty -> proceed to runPullPhase.
PushPhaseSkipEmpty ==
  /\ pc = "pushing"
  /\ ~cOutbox
  /\ pc' = "pull_delta"
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cHasD2, cOutbox, cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* runPushPhase (engine-push-phase.ts:255-302) + SyncPushService.push (sync-push-service.ts:404-455):
\* Server commits mutation and returns finalState.syncEpoch. If meta.syncEpoch is already set
\* to a different epoch, client preserves local meta.syncEpoch so runPullPhase triggers
\* epoch_mismatch rebootstrap instead of silently adopting the new epoch with stale entities.
PushPhaseCommit ==
  /\ pc = "pushing"
  /\ cOutbox
  /\ srvSeq' = IF srvSeq < 2 THEN srvSeq + 1 ELSE srvSeq
  /\ cOutbox' = FALSE
  /\ LET nextEpoch == IF cEpoch /= 0 /\ srvEpoch /= cEpoch THEN cEpoch ELSE srvEpoch
     IN /\ cEpoch' = nextEpoch
        /\ everAdoptedE2' = (everAdoptedE2 \/ (nextEpoch = 2))
  /\ pc' = "pull_delta"
  /\ UNCHANGED <<srvEpoch, srvScope, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cHasD2,
                 cvrDone, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* runPullPhase (engine-pull-phase.ts:130-206) + pullDeltaCore (pull/delta.ts:31-189)
\* receiving a live server response.
\*
\* `pullDeltaCore` turns an un-hydratable `put` document row into a content-free `del` tombstone
\* when the token's `allowedKinds` / `tagAllowlist` no longer matches; a normal trash does the same
\* for unrestricted tokens. Neither moves `scopeHash`, so CVR never runs. `ServerRevokeDocInBootstrapGap`
\* models both paths as one in-scope document revoked between the hot and full snapshots; the
\* trailing delta from the locked hot watermark must deliver its tombstone.
PullDeltaLive ==
  /\ pc = "pull_delta"
  /\ IF (cEpoch /= 0 /\ cEpoch /= srvEpoch) \/ (cLastSeq > srvSeq)
     THEN \* delta.ts:35-36 -> rebootstrapRequired ("epoch_mismatch" | "seq_ahead_of_server")
          /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cOutbox, staleDelta, srvGapRevoked>>
     ELSE IF cScope /= "none" /\ srvScope /= cScope
          THEN \* engine-pull-phase.ts:164-176 -> scopeHash changed, discard delta page
               IF ~cvrDone
               THEN /\ cvrDone' = TRUE
                    /\ pc' = "pull_cvr"
                    /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cEpoch, cScope, cLastSeq,
                                   cBootComplete, cHasE1Phantom, cHasD2, cOutbox,
                                   everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>
               ELSE \* already ran CVR this cycle -> fail closed, exit pull until next cycle
                    /\ pc' = "idle"
                    /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cEpoch, cScope, cLastSeq,
                                   cBootComplete, cHasE1Phantom, cHasD2, cOutbox,
                                   cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>
          ELSE \* Healthy delta page in matching epoch + scope -> apply & advance lastSeq
               /\ cEpoch' = srvEpoch
               /\ cScope' = srvScope
               /\ cLastSeq' = Max(cLastSeq, srvSeq)
               /\ cHasD2' = IF srvScope = "wide" THEN TRUE ELSE cHasD2
               /\ cHasGapDoc' = IF srvGapRevoked /\ cLastSeq < srvSeq THEN FALSE ELSE cHasGapDoc
               /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
               /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cBootComplete, cHasE1Phantom,
                              cOutbox, cvrDone, staleDelta, srvGapRevoked, cBootStartSeq>>

\* runPullPhase (engine-pull-phase.ts:164-196) receiving a delayed/stale pre-CVR delta response
\* (epoch=1, scope="wide", entry: put d2 @ seq=1, appliedSeq=1).
PullDeltaReceiveStale ==
  /\ pc = "pull_delta"
  /\ staleDelta = "e1_wide_d2_seq1"
  /\ staleDelta' = "none"
  /\ IF cScope /= "none" /\ "wide" /= cScope
     THEN \* Guard 1 (engine-pull-phase.ts:164): scopeHash mismatch -> discard, never apply
          IF ~cvrDone
          THEN /\ cvrDone' = TRUE
               /\ pc' = "pull_cvr"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cEpoch, cScope, cLastSeq,
                              cBootComplete, cHasE1Phantom, cHasD2, cOutbox, everAdoptedE2, srvGapRevoked, cHasGapDoc, cBootStartSeq>>
          ELSE /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cEpoch, cScope, cLastSeq,
                              cBootComplete, cHasE1Phantom, cHasD2, cOutbox, cvrDone, everAdoptedE2, srvGapRevoked, cHasGapDoc, cBootStartSeq>>
     ELSE IF cEpoch /= 0 /\ 1 /= cEpoch
          THEN \* Guard 2 (engine-pull-phase.ts:181): foreign syncEpoch -> discard, never regress epoch
               /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cEpoch, cScope, cLastSeq,
                              cBootComplete, cHasE1Phantom, cHasD2, cOutbox, cvrDone, everAdoptedE2, srvGapRevoked, cHasGapDoc, cBootStartSeq>>
          ELSE \* Guard 3 (engine-pull-phase.ts:186 + replica-consistency.ts:74):
               \* isReplicaEntrySupersededByPullWatermark(entry.syncSeq=1, appliedSeqFloor=cLastSeq)
               /\ cHasD2' = IF 1 <= cLastSeq THEN cHasD2 ELSE TRUE
               /\ cEpoch' = 1
               /\ cScope' = "wide"
               /\ cLastSeq' = Max(cLastSeq, 1)
               /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cBootComplete, cHasE1Phantom,
                              cOutbox, cvrDone, everAdoptedE2, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* runCvrReconcile (engine-pull-phase.ts:30-98) + pullCvrReconcileCore (pull/cvr.ts:172-245):
\* Checks lastSyncEpoch /= srvEpoch -> rebootstrap; otherwise deletes revoked roots (d2 when narrow),
\* updates scopeHash & syncEpoch, preserves lastSeq (cvr.ts:243), restarts delta pull.
PullCvrStep ==
  /\ pc = "pull_cvr"
  /\ IF cEpoch /= 0 /\ cEpoch /= srvEpoch
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cOutbox, staleDelta, srvGapRevoked>>
     ELSE /\ cHasD2' = (srvScope = "wide")
          /\ cScope' = srvScope
          /\ cEpoch' = srvEpoch
          /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
          /\ pc' = "pull_delta"
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, cLastSeq, cBootComplete,
                         cHasE1Phantom, cOutbox, cvrDone, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

Next ==
  \/ ServerRotateEpoch
  \/ ServerShrinkScope
  \/ ServerRevokeDocInBootstrapGap
  \/ ClientQueueOfflineEdit
  \/ CapturePreCvrDeltaPage
  \/ BootstrapHotStep
  \/ BootstrapFullStep
  \/ StartSyncCycle
  \/ PushPhaseSkipEmpty
  \/ PushPhaseCommit
  \/ PullDeltaLive
  \/ PullDeltaReceiveStale
  \/ PullCvrStep

\* ==================== Safety Invariants (All Unconditional) ====================

\* INV-1 (Bootstrap epoch consistency): Completing two-stage bootstrap on epoch 2 never retains
\* an epoch-1 phantom document written during the hot stage.
NoBootstrapEpochSkewLeak ==
  (cBootComplete /\ pc = "pushing" /\ cEpoch = 2) => ~cHasE1Phantom

\* INV-2 (Bootstrap scope consistency): Completing two-stage bootstrap under a narrowed scope
\* never retains a revoked-space document written during the hot stage.
NoBootstrapScopeSkewLeak ==
  (cBootComplete /\ pc = "pushing" /\ cScope = "narrow") => ~cHasD2

\* INV-3 (Push-before-pull epoch safety): Finishing a sync cycle at idle on epoch 2 never
\* retains an epoch-1 phantom document (push must not mask epoch_mismatch).
NoPushMasksEpochRotation ==
  (pc = "idle" /\ cBootComplete /\ cEpoch = 2) => ~cHasE1Phantom

\* INV-4 (Steady-state CVR & stale-page revocation safety): Finishing a pull cycle at idle
\* under the narrowed scope never leaves or resurrects a revoked-space document.
NoRevokedDocAfterSteadyPull ==
  (pc = "idle" /\ cBootComplete /\ srvScope = "narrow" /\ cScope = "narrow") => ~cHasD2

\* INV-5 (Monotonic syncEpoch): Once the client adopts epoch 2 (without selfHealReset),
\* a delayed epoch-1 delta page can never regress meta.syncEpoch back to epoch 1.
NoEpochRegression ==
  everAdoptedE2 => (cEpoch = 2)

\* INV-6 (Watermark bound): When synced on the server's current epoch, the durable client
\* watermark never exceeds the server's sequence counter.
WatermarkNeverExceedsServer ==
  (cBootComplete /\ cEpoch = srvEpoch) => (cLastSeq <= srvSeq)

\* INV-7 (Bootstrap-gap tombstone): Once the durable watermark has passed the sequence of a
\* delete / tag-kind revocation committed in the hot-to-full gap, its local phantom must be gone.
\* Adopting the full stage's newer bootstrapStartSeq as lastSeq breaks this invariant.
NoBootstrapGapDocLeak ==
  (cEpoch = srvEpoch /\ srvGapRevoked /\ cLastSeq >= srvSeq) => ~cHasGapDoc
====
