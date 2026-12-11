---- MODULE SyncProtocol ----
EXTENDS Naturals

(***************************************************************************
 * Formal model of Inkade Enterprise Kernel V2 Offline Sync Protocol
 *
 * Source-to-model mapping:
 *   Entity registry:   packages/core/src/entity-registry.ts
 *   Client cycle:      packages/sync-engine/src/core/engine-cycle.ts
 *   Two-stage boot:    packages/sync-engine/src/core/engine-bootstrap.ts
 *   Push phase:        packages/sync-engine/src/core/engine-push-phase.ts
 *   Pull + CVR phase:  packages/sync-engine/src/core/engine-pull-phase.ts
 *   Hydrate + apply:   packages/sync-engine/src/core/engine-pull-apply.ts
 *   Replica helpers:   packages/sync-engine/src/core/engine-helpers.ts
 *   Monotonic guards:  packages/sync-engine/src/core/replica-consistency.ts
 *   Replica store:     packages/sync-engine/src/core/memory-replica-store.ts
 *   Server bootstrap:  apps/server/src/services/sync/pull/bootstrap.ts
 *   Server delta:      apps/server/src/services/sync/pull/delta.ts
 *   Server CVR:        apps/server/src/services/sync/pull/cvr.ts
 *   Server push:       apps/server/src/services/sync/sync-push-service.ts
 ***************************************************************************)

CONSTANT CvrRootTypes  \* Configured in .cfg from CVR_ROOT_ENTITY_TYPES

VARIABLES
  \* --- Server authoritative state (sync_workspace_state + principal scope + registry manifest) ---
  srvEpoch,            \* 1..2: sync_workspace_state.sync_epoch (rotates 1 -> 2 via bumpSyncEpoch / restore)
  srvScope,            \* "wide" (all scoped roots visible) or "narrow" (revocable roots + children revoked)
  srvSeq,              \* 1..2: sync_workspace_state.current_seq
  srvGapRevoked,       \* BOOLEAN: an in-scope entity was deleted / tag-revoked in the hot-to-full gap
  srvManifest,         \* 1..2: server entityTypeManifestHash (1 = matches client, 2 = mismatch)

  \* --- Client durable state (LocalReplicaStore + LocalOutboxStore) ---
  pc,                  \* "boot_hot" | "boot_full" | "idle" | "pushing" | "pull_delta" | "pull_cvr"
  cEpoch,              \* 0..2: meta.syncEpoch (0 = null)
  cScope,              \* "none" | "wide" | "narrow": meta.scopeHash
  cLastSeq,            \* 0..2: meta.lastSeq
  cBootStartSeq,       \* 0..2: meta.bootstrapStartSeq locked by the first bootstrap page
  cBootComplete,       \* BOOLEAN: meta.bootstrapComplete
  cHasE1Phantom,       \* BOOLEAN: replicaStore holds entity e1_phantom (exists ONLY when srvEpoch = 1)
  cScopedReplica,      \* SUBSET ScopedEntities: cached revocable entities across Class A roots & cascades
  cHasGapDoc,          \* BOOLEAN: replicaStore holds an in-scope doc revoked during the bootstrap gap
  cSeenManifest,       \* 0..2: manifest version of last accepted pull response without self-heal (0 = none)
  cOutbox,             \* BOOLEAN: pending offline mutation in outboxStore

  \* --- Cycle-local + network/history variables ---
  cvrDone,             \* BOOLEAN: cvrReconciledThisCycle in engine-pull-phase.ts:126
  everAdoptedE2,       \* BOOLEAN: client adopted cEpoch = 2 since its last selfHealReset()
  staleDelta           \* "none" | "e1_wide_d2_seq1": delayed pre-CVR / pre-rotation delta response

vars == <<
  srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest,
  pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
  cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest, cOutbox,
  cvrDone, everAdoptedE2, staleDelta
>>

ClientManifest == 1
AllExpectedCvrRoots == {"space", "project", "document", "task"}

\* Generic revocable scoped entities across ALL 4 CVR root classes plus multi-hop cascade children
\* (outline_node under document, project_milestone under project, task_reminder + entity_comment under task).
ScopedEntities == {"e_spc2", "e_prj2", "e_doc2", "e_tsk2", "e_nod2", "e_ms2", "e_rem2", "e_cmt2"}

RootTypeOf(e) ==
  CASE e = "e_spc2" -> "space"
    [] e = "e_prj2" -> "project"
    [] e = "e_ms2"  -> "project"
    [] e = "e_doc2" -> "document"
    [] e = "e_nod2" -> "document"
    [] OTHER        -> "task"

\* Client-driven CVR request sends roots derived solely from CvrRootTypes (CVR_ROOT_ENTITY_TYPES),
\* and client replica cascade cleanup purges all children belonging to deleted roots in CvrRootTypes.
CvrCascadePurgeSet == { e \in cScopedReplica : RootTypeOf(e) \in CvrRootTypes }

Max(a, b) == IF a >= b THEN a ELSE b

Init ==
  /\ srvEpoch = 1
  /\ srvScope = "wide"
  /\ srvSeq = 1
  /\ srvGapRevoked = FALSE
  /\ srvManifest = 1
  /\ pc = "boot_hot"
  /\ cEpoch = 0
  /\ cScope = "none"
  /\ cLastSeq = 0
  /\ cBootStartSeq = 0
  /\ cBootComplete = FALSE
  /\ cHasE1Phantom = FALSE
  /\ cScopedReplica = {}
  /\ cHasGapDoc = FALSE
  /\ cSeenManifest = 0
  /\ cOutbox = FALSE
  /\ cvrDone = FALSE
  /\ everAdoptedE2 = FALSE
  /\ staleDelta = "none"

\* Helper: replicaStore.selfHealReset() + restart runTwoStageBootstrap(ctx, 0)
\* Mirrors engine-bootstrap.ts:31-42, engine-pull-phase.ts:43-52, memory-replica-store.ts:235
SelfHealResetToBoot ==
  /\ pc' = "boot_hot"
  /\ cEpoch' = 0
  /\ cScope' = "none"
  /\ cLastSeq' = 0
  /\ cBootStartSeq' = 0
  /\ cBootComplete' = FALSE
  /\ cHasE1Phantom' = FALSE
  /\ cScopedReplica' = {}
  /\ cHasGapDoc' = FALSE
  /\ cSeenManifest' = 0
  /\ cvrDone' = FALSE
  /\ everAdoptedE2' = FALSE

\* --- Environment / Server events (can interleave between any client RPCs) ---

\* Server rotates sync_epoch 1 -> 2 (syncRepo.bumpSyncEpoch / backup restore).
ServerRotateEpoch ==
  /\ srvEpoch = 1
  /\ srvEpoch' = 2
  /\ srvSeq' = 1
  /\ UNCHANGED <<srvScope, srvManifest, pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cSeenManifest, cOutbox, cvrDone, everAdoptedE2,
                 staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* Admin revokes scoped access across Class A roots & cascade subtrees ("wide" -> "narrow"),
\* changing scopeHash.
ServerShrinkScope ==
  /\ srvScope = "wide"
  /\ srvScope' = "narrow"
  /\ UNCHANGED <<srvEpoch, srvSeq, srvManifest, pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cSeenManifest, cOutbox, cvrDone, everAdoptedE2,
                 staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* Server schema/registry evolves so entityTypeManifestHash differs from client build
\* (also models rolling back / client catching up to restored manifest = 1).
ServerBumpManifest ==
  /\ srvManifest = 1
  /\ srvManifest' = 2
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, pc, cEpoch, cScope, cLastSeq,
                 cBootStartSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc,
                 cSeenManifest, cOutbox, cvrDone, everAdoptedE2, staleDelta>>

ServerAlignManifest ==
  /\ srvManifest = 2
  /\ srvManifest' = 1
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, pc, cEpoch, cScope, cLastSeq,
                 cBootStartSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc,
                 cSeenManifest, cOutbox, cvrDone, everAdoptedE2, staleDelta>>

\* Client queues an offline mutation into outboxStore while idle.
ClientQueueOfflineEdit ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ ~cOutbox
  /\ cOutbox' = TRUE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvManifest, pc, cEpoch, cScope, cLastSeq,
                 cBootComplete, cHasE1Phantom, cScopedReplica, cSeenManifest, cvrDone, everAdoptedE2,
                 staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* Network delays an in-flight delta response built before epoch rotation / CVR shrink
\* (epoch=1, scope="wide", entry: put scoped entities @ seq=1, appliedSeq=1).
CapturePreCvrDeltaPage ==
  /\ srvEpoch = 1
  /\ srvScope = "wide"
  /\ srvManifest = ClientManifest
  /\ staleDelta = "none"
  /\ cBootComplete
  /\ staleDelta' = "e1_wide_d2_seq1"
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvManifest, pc, cEpoch, cScope, cLastSeq,
                 cBootComplete, cHasE1Phantom, cScopedReplica, cSeenManifest, cOutbox, cvrDone,
                 everAdoptedE2, srvGapRevoked, cHasGapDoc, cBootStartSeq>>

\* Deletes and tag revocations in the hot-to-full gap advance seq without changing scopeHash.
ServerRevokeDocInBootstrapGap ==
  /\ pc = "boot_full"
  /\ srvSeq < 2
  /\ ~srvGapRevoked
  /\ srvGapRevoked' = TRUE
  /\ srvSeq' = srvSeq + 1
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvManifest, pc, cEpoch, cScope, cBootStartSeq,
                 cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest, cOutbox,
                 cvrDone, everAdoptedE2, staleDelta>>

\* --- Client Two-Stage Bootstrap (engine-bootstrap.ts + pull/bootstrap.ts) ---

\* runHotBootstrapStage (engine-bootstrap.ts:45-123):
\* Rejects manifest_mismatch / incompatible protocolVersion via resetReplicaForBootstrapRetry
\* (SelfHealResetToBoot); otherwise merges hot entities and enters boot_full.
BootstrapHotStep ==
  /\ pc = "boot_hot"
  /\ IF srvManifest /= ClientManifest
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cOutbox, staleDelta>>
     ELSE /\ pc' = "boot_full"
          /\ cEpoch' = srvEpoch
          /\ cScope' = srvScope
          /\ cBootComplete' = FALSE
          /\ cBootStartSeq' = srvSeq
          /\ cSeenManifest' = srvManifest
          /\ cHasE1Phantom' = (cHasE1Phantom \/ (srvEpoch = 1))
          /\ cScopedReplica' = IF srvScope = "wide" THEN ScopedEntities ELSE cScopedReplica
          /\ cHasGapDoc' = (cHasGapDoc \/ ~srvGapRevoked)
          /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cLastSeq, cOutbox, cvrDone, staleDelta>>

\* runFullBootstrapStage (engine-bootstrap.ts:125-212):
\* Checks entityTypeManifestHash = ClientManifest, res.syncEpoch = metaBeforeFull.syncEpoch,
\* and res.scopeHash = metaBeforeFull.scopeHash; on any mismatch calls selfHealReset & restarts.
BootstrapFullStep ==
  /\ pc = "boot_full"
  /\ IF (srvManifest /= ClientManifest)
        \/ (cEpoch /= 0 /\ srvEpoch /= cEpoch)
        \/ (cScope /= "none" /\ srvScope /= cScope)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cOutbox, staleDelta>>
     ELSE /\ pc' = "pushing"
          /\ cEpoch' = srvEpoch
          /\ cScope' = srvScope
          /\ cLastSeq' = cBootStartSeq
          /\ cBootComplete' = TRUE
          /\ cSeenManifest' = srvManifest
          /\ cHasE1Phantom' = (cHasE1Phantom \/ (srvEpoch = 1))
          /\ cScopedReplica' = IF srvScope = "wide" THEN ScopedEntities ELSE cScopedReplica
          /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
          /\ cvrDone' = FALSE
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cOutbox, staleDelta, cHasGapDoc, cBootStartSeq>>

\* --- Client Sync Cycle: Push -> Pull -> CVR (engine-cycle.ts) ---

\* executeSingleSyncCycle (engine-cycle.ts:17-42)
StartSyncCycle ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ pc' = "pushing"
  /\ cvrDone' = FALSE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cEpoch, cScope, cLastSeq,
                 cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest, cOutbox,
                 everAdoptedE2, staleDelta, cBootStartSeq>>

\* runPushPhase (engine-push-phase.ts:243-253): outbox empty -> proceed to runPullPhase.
PushPhaseSkipEmpty ==
  /\ pc = "pushing"
  /\ ~cOutbox
  /\ pc' = "pull_delta"
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cEpoch, cScope, cLastSeq,
                 cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest, cOutbox,
                 cvrDone, everAdoptedE2, staleDelta, cBootStartSeq>>

\* runPushPhase (engine-push-phase.ts:255-305) + SyncPushService.push:
\* Preserves local meta.syncEpoch on epoch rotation so runPullPhase triggers epoch_mismatch rebootstrap.
PushPhaseCommit ==
  /\ pc = "pushing"
  /\ cOutbox
  /\ srvSeq' = IF srvSeq < 2 THEN srvSeq + 1 ELSE srvSeq
  /\ cOutbox' = FALSE
  /\ LET nextEpoch == IF cEpoch /= 0 /\ srvEpoch /= cEpoch THEN cEpoch ELSE srvEpoch
     IN /\ cEpoch' = nextEpoch
        /\ everAdoptedE2' = (everAdoptedE2 \/ (nextEpoch = 2))
  /\ pc' = "pull_delta"
  /\ UNCHANGED <<srvEpoch, srvScope, srvGapRevoked, srvManifest, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest, cvrDone, staleDelta, cBootStartSeq>>

\* runPullPhase (engine-pull-phase.ts:124-237) + pullDeltaCore:
\* First checks compatibility (engine-pull-phase.ts:32-41): rebootstrapRequired, protocolVersion < 2,
\* or entityTypeManifestHash /= ENTITY_TYPE_MANIFEST_HASH triggers fail-closed SelfHealResetToBoot.
\* Also models UnknownSyncEntityTypeError inside hydratePullEntries (engine-pull-apply.ts:100)
\* which triggers resetAndRebootstrapFromPull (engine-pull-phase.ts:210-213) before lastSeq advances.
PullDeltaLive ==
  /\ pc = "pull_delta"
  /\ IF (srvManifest /= ClientManifest) \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch) \/ (cLastSeq > srvSeq)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cOutbox, staleDelta>>
     ELSE IF cScope /= "none" /\ srvScope /= cScope
          THEN IF ~cvrDone
               THEN /\ cvrDone' = TRUE
                    /\ pc' = "pull_cvr"
                    /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cEpoch, cScope, cLastSeq,
                                   cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest,
                                   cOutbox, everAdoptedE2, staleDelta, cBootStartSeq>>
               ELSE /\ pc' = "idle"
                    /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cEpoch, cScope, cLastSeq,
                                   cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest,
                                   cOutbox, cvrDone, everAdoptedE2, staleDelta, cBootStartSeq>>
          ELSE /\ cEpoch' = srvEpoch
               /\ cScope' = srvScope
               /\ cLastSeq' = Max(cLastSeq, srvSeq)
               /\ cSeenManifest' = srvManifest
               /\ cScopedReplica' = IF srvScope = "wide" THEN ScopedEntities ELSE cScopedReplica
               /\ cHasGapDoc' = IF srvGapRevoked /\ cLastSeq < srvSeq THEN FALSE ELSE cHasGapDoc
               /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
               /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cBootComplete,
                              cHasE1Phantom, cOutbox, cvrDone, staleDelta, cBootStartSeq>>

\* runPullPhase receiving delayed pre-CVR delta response (epoch=1, scope="wide", seq=1).
PullDeltaReceiveStale ==
  /\ pc = "pull_delta"
  /\ staleDelta = "e1_wide_d2_seq1"
  /\ staleDelta' = "none"
  /\ IF cScope /= "none" /\ "wide" /= cScope
     THEN IF ~cvrDone
          THEN /\ cvrDone' = TRUE
               /\ pc' = "pull_cvr"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cEpoch, cScope, cLastSeq,
                              cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest,
                              cOutbox, everAdoptedE2, cBootStartSeq>>
          ELSE /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cEpoch, cScope, cLastSeq,
                              cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest,
                              cOutbox, cvrDone, everAdoptedE2, cBootStartSeq>>
     ELSE IF cEpoch /= 0 /\ 1 /= cEpoch
          THEN /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cEpoch, cScope, cLastSeq,
                              cBootComplete, cHasE1Phantom, cScopedReplica, cHasGapDoc, cSeenManifest,
                              cOutbox, cvrDone, everAdoptedE2, cBootStartSeq>>
          ELSE /\ cScopedReplica' = IF 1 <= cLastSeq THEN cScopedReplica ELSE ScopedEntities
               /\ cEpoch' = 1
               /\ cScope' = "wide"
               /\ cLastSeq' = Max(cLastSeq, 1)
               /\ cSeenManifest' = ClientManifest
               /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cBootComplete,
                              cHasE1Phantom, cHasGapDoc, cOutbox, cvrDone, everAdoptedE2, cBootStartSeq>>

\* runCvrReconcile (engine-pull-phase.ts:54-121):
\* Sends roots strictly from CvrRootTypes (= CVR_ROOT_ENTITY_TYPES), checks compatibility
\* (manifest_mismatch / epoch_mismatch -> SelfHealResetToBoot), then deletes revoked roots
\* plus all cascade children via collectCascadeDeleteKeys (replica-consistency.ts:224).
PullCvrStep ==
  /\ pc = "pull_cvr"
  /\ IF (srvManifest /= ClientManifest) \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cOutbox, staleDelta>>
     ELSE /\ cScopedReplica' = IF srvScope = "wide"
                               THEN cScopedReplica
                               ELSE cScopedReplica \ CvrCascadePurgeSet
          /\ cScope' = srvScope
          /\ cEpoch' = srvEpoch
          /\ cSeenManifest' = srvManifest
          /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
          /\ pc' = "pull_delta"
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, cLastSeq, cBootComplete,
                         cHasE1Phantom, cHasGapDoc, cOutbox, cvrDone, staleDelta, cBootStartSeq>>

Next ==
  \/ ServerRotateEpoch
  \/ ServerShrinkScope
  \/ ServerBumpManifest
  \/ ServerAlignManifest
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
\* an epoch-1 phantom entity written during the hot stage.
NoBootstrapEpochSkewLeak ==
  (cBootComplete /\ pc = "pushing" /\ cEpoch = 2) => ~cHasE1Phantom

\* INV-2 (Bootstrap scope consistency): Completing two-stage bootstrap under a narrowed scope
\* never retains revoked scoped entities written during the hot stage.
NoBootstrapScopeSkewLeak ==
  (cBootComplete /\ pc = "pushing" /\ cScope = "narrow") => (cScopedReplica = {})

\* INV-3 (Push-before-pull epoch safety): Finishing a sync cycle at idle on epoch 2 never
\* retains an epoch-1 phantom entity (push must not mask epoch_mismatch).
NoPushMasksEpochRotation ==
  (pc = "idle" /\ cBootComplete /\ cEpoch = 2) => ~cHasE1Phantom

\* INV-4 (Generalized steady-state CVR & cascade revocation safety):
\* Any revoked scoped entity across all Class A roots and multi-hop cascades is purged once
\* steady-state pull / CVR completes at idle under narrowed scope.
NoRevokedScopedEntityAfterSteadyPull ==
  (pc = "idle" /\ cBootComplete /\ srvScope = "narrow" /\ cScope = "narrow") =>
    (cScopedReplica = {})

\* INV-5 (Monotonic syncEpoch): Once the client adopts epoch 2 (without selfHealReset),
\* a delayed epoch-1 delta page can never regress meta.syncEpoch back to epoch 1.
NoEpochRegression ==
  everAdoptedE2 => (cEpoch = 2)

\* INV-6 (Watermark bound): When synced on the server's current epoch, the durable client
\* watermark never exceeds the server's sequence counter.
WatermarkNeverExceedsServer ==
  (cBootComplete /\ cEpoch = srvEpoch) => (cLastSeq <= srvSeq)

\* INV-7 (Bootstrap-gap tombstone): Once the durable watermark has passed the sequence of a
\* delete / tag revocation committed in the hot-to-full gap, its local phantom must be gone.
NoBootstrapGapDocLeak ==
  (cEpoch = srvEpoch /\ srvGapRevoked /\ cLastSeq >= srvSeq) => ~cHasGapDoc

\* INV-8 (CVR Root Registry completeness): Omitting ANY root type from CvrRootTypes (=
\* CVR_ROOT_ENTITY_TYPES) leaves that class and its cascade children orphaned in local replica
\* after steady narrow-scope pull, breaking this invariant.
NoCvrRootOmissionLeak ==
  (pc = "idle" /\ cBootComplete /\ srvScope = "narrow" /\ cScope = "narrow" /\ cEpoch = srvEpoch) =>
    (\A e \in cScopedReplica : RootTypeOf(e) \notin AllExpectedCvrRoots)

\* INV-9 (Manifest hash mismatch fail-closed safety): Client never accepts pull/bootstrap state
\* from a mismatched entityTypeManifestHash without triggering SelfHealResetToBoot.
NoManifestMismatchBypass ==
  (cSeenManifest /= 0) => (cSeenManifest = ClientManifest)
====
