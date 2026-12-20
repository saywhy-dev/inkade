---- MODULE SyncProtocol ----
EXTENDS Naturals

(***************************************************************************
 * Formal model of Inkade Sync V3 Offline Sync Protocol
 *
 * Source-to-model mapping:
 *   Entity registry:   packages/core/src/entity-registry.ts
 *   Client cycle:      packages/sync-engine/src/core/engine-cycle.ts
 *   Two-stage boot:    packages/sync-engine/src/core/engine-bootstrap.ts
 *   Push phase:        packages/sync-engine/src/core/engine-push-phase.ts
 *   Pull + CVR phase:  packages/sync-engine/src/core/engine-pull-phase.ts
 *   Checksum phase:    packages/sync-engine/src/core/engine-checksum-phase.ts
 *   Hydrate + apply:   packages/sync-engine/src/core/engine-pull-apply.ts
 *   Replica helpers:   packages/sync-engine/src/core/engine-helpers.ts
 *   Push rebase:       packages/sync-engine/src/core/rebase-replica.ts
 *   Monotonic guards:  packages/sync-engine/src/core/replica-consistency.ts
 *   Replica store:     packages/sync-engine/src/core/memory-replica-store.ts
 *   Server scope:      apps/server/src/services/sync/pull/scope.ts
 *   Server bootstrap:  apps/server/src/services/sync/pull/bootstrap.ts
 *   Server delta:      apps/server/src/services/sync/pull/delta.ts
 *   Server CVR:        apps/server/src/services/sync/pull/cvr.ts
 *   Server push:       apps/server/src/services/sync/sync-push-service.ts
 ***************************************************************************)

CONSTANTS
  CvrRootTypes,        \* Configured in .cfg from CVR_ROOT_ENTITY_TYPES (built-in 4 roots)
  CustomCvrRootTypes   \* Configured in .cfg from concrete custom:* CVR roots ({"custom:item"})

VARIABLES
  \* --- Server authoritative state (sync_workspace_state + principal scope + registry manifest) ---
  srvEpoch,               \* 1..2: sync_workspace_state.sync_epoch (rotates 1 -> 2 via bumpSyncEpoch / restore)
  srvScope,               \* "wide" | "space_narrow" | "tag_narrow" | "trust_narrow"
  srvSeq,                 \* 1..2: sync_workspace_state.current_seq
  srvGapRevoked,          \* BOOLEAN: an in-scope entity was deleted / tag-revoked in the hot-to-full gap
  srvManifest,            \* 1..2: server entityTypeManifestHash (1 = matches client, 2 = mismatch)
  srvSchemaVersion,       \* 1..3: workspaceSchemaVersion incremented by dynamic custom:* type DDL
  srvDynamicTypeExists,   \* BOOLEAN: representative dynamic custom:* object_type toggled by create/delete

  \* --- Client durable state (LocalReplicaStore + LocalOutboxStore) ---
  pc,                     \* "boot_hot" | "boot_full" | "idle" | "pushing" | "pull_delta" | "pull_cvr_p1" | "pull_cvr_p2" | "checksum"
  cEpoch,                 \* 0..2: meta.syncEpoch (0 = null)
  cScope,                 \* "none" | "wide" | "space_narrow" | "tag_narrow" | "trust_narrow": meta.scopeHash
  cLastSeq,               \* 0..2: meta.lastSeq
  cBootStartSeq,          \* 0..2: meta.bootstrapStartSeq locked by the first bootstrap page
  cBootComplete,          \* BOOLEAN: meta.bootstrapComplete
  cHasE1Phantom,          \* BOOLEAN: replicaStore holds entity e1_phantom (exists ONLY when srvEpoch = 1)
  cScopedReplica,         \* SUBSET ScopedEntities: cached revocable entities across built-in & custom:item roots + cascades
  cHasLowTrustComment,    \* BOOLEAN: independent trust_tier child entity_comment on kept high-trust parent doc
  cHasGapDoc,             \* BOOLEAN: replicaStore holds an in-scope doc revoked during the bootstrap gap
  cSeenManifest,          \* 0..2: manifest version of last accepted server response without self-heal (0 = none)
  cSchemaVersion,         \* 0..3: client meta.workspaceSchemaVersion (never resets replica on advance)
  cOutbox,                \* BOOLEAN: pending offline mutation in outboxStore
  partA,                  \* "empty" | "valid" | "transient" | "oversized" | "dead_letter" | "settled"
  partB,                  \* "empty" | "valid" | "transient" | "settled" (independent inbox partition)
  netHealthy,             \* BOOLEAN: network reachability (transient outage vs recovery)

  \* --- Cycle-local + network/history variables ---
  cvrDone,                \* BOOLEAN: cvrReconciledThisCycle in engine-pull-phase.ts
  everAdoptedE2,          \* BOOLEAN: client adopted cEpoch = 2 since its last selfHealReset()
  wasBootedOnCleanManifest, \* BOOLEAN: client completed bootstrap on ClientManifest without pending forced reset trigger
  staleDelta,             \* "none" | "e1_wide_d2_seq1": delayed pre-CVR / pre-rotation delta response
  cCvrEpoch,              \* 0..2: epoch locked on CVR page 1 until final page commits
  cCvrScope               \* "none" | "wide" | "space_narrow" | "tag_narrow" | "trust_narrow": scopeHash locked on CVR P1

vars == <<
  srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
  pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
  cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
  partA, partB, netHealthy,
  cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope
>>

partVars == <<partA, partB, netHealthy>>
unchangedSrv == <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists>>

ClientManifest == 1
AllExpectedCvrRoots == {"space", "project", "document", "task"}
AllExpectedCustomRoots == {"custom:item"}

\* Revocable scoped entities across ALL 4 built-in CVR root classes + cascade children
\* PLUS concrete custom:item root (e_custom) and its cascade child (e_custom_child).
ScopedEntities == {
  "e_spc2", "e_prj2", "e_doc2", "e_tsk2",
  "e_nod2", "e_ms2", "e_rem2", "e_cmt2",
  "e_custom", "e_custom_child"
}

RootTypeOf(e) ==
  CASE e = "e_spc2"         -> "space"
    [] e = "e_prj2"         -> "project"
    [] e = "e_ms2"          -> "project"
    [] e = "e_doc2"         -> "document"
    [] e = "e_nod2"         -> "document"
    [] e = "e_custom"       -> "custom:item"
    [] e = "e_custom_child" -> "custom:item"
    [] OTHER                -> "task"

Page1CvrRoots == {"space", "project"}
Page2CvrRoots == {"document", "task"}
P1CvrCascadePurgeSet == { e \in cScopedReplica : RootTypeOf(e) \in (CvrRootTypes \cap Page1CvrRoots) }
P2CvrCascadePurgeSet == {
  e \in cScopedReplica : RootTypeOf(e) \in ((CvrRootTypes \cap Page2CvrRoots) \cup CustomCvrRootTypes)
}

ScopeRequiresTrustRebootstrap(targetSrvScope, clientScope) ==
  (targetSrvScope = "trust_narrow") /\ (clientScope /= "none") /\ (clientScope /= "trust_narrow")

Max(a, b) == IF a >= b THEN a ELSE b

Init ==
  /\ srvEpoch = 1
  /\ srvScope = "wide"
  /\ srvSeq = 1
  /\ srvGapRevoked = FALSE
  /\ srvManifest = 1
  /\ srvSchemaVersion = 1
  /\ srvDynamicTypeExists = FALSE
  /\ pc = "boot_hot"
  /\ cEpoch = 0
  /\ cScope = "none"
  /\ cLastSeq = 0
  /\ cBootStartSeq = 0
  /\ cBootComplete = FALSE
  /\ cHasE1Phantom = FALSE
  /\ cScopedReplica = {}
  /\ cHasLowTrustComment = FALSE
  /\ cHasGapDoc = FALSE
  /\ cSeenManifest = 0
  /\ cSchemaVersion = 0
  /\ cOutbox = FALSE
  /\ partA = "empty"
  /\ partB = "empty"
  /\ netHealthy = TRUE
  /\ cvrDone = FALSE
  /\ everAdoptedE2 = FALSE
  /\ wasBootedOnCleanManifest = FALSE
  /\ staleDelta = "none"
  /\ cCvrEpoch = 0
  /\ cCvrScope = "none"

\* Helper: replicaStore.selfHealReset() + restart runTwoStageBootstrap(ctx, 0)
\* Mirrors engine-bootstrap.ts, engine-pull-phase.ts, engine-push-phase.ts, engine-checksum-phase.ts
SelfHealResetToBoot ==
  /\ pc' = "boot_hot"
  /\ cEpoch' = 0
  /\ cScope' = "none"
  /\ cLastSeq' = 0
  /\ cBootStartSeq' = 0
  /\ cBootComplete' = FALSE
  /\ cHasE1Phantom' = FALSE
  /\ cScopedReplica' = {}
  /\ cHasLowTrustComment' = FALSE
  /\ cHasGapDoc' = FALSE
  /\ cSeenManifest' = 0
  /\ cSchemaVersion' = 0
  /\ cvrDone' = FALSE
  /\ everAdoptedE2' = FALSE
  /\ cCvrEpoch' = 0
  /\ cCvrScope' = "none"

\* --- Environment / Server events (can interleave between any client RPCs) ---

ServerRotateEpoch ==
  /\ srvEpoch = 1
  /\ srvEpoch' = 2
  /\ srvSeq' = 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvScope, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq, cCvrEpoch, cCvrScope>>

\* Admin narrows space scope ("wide" -> "space_narrow").
ServerShrinkScope ==
  /\ srvScope = "wide"
  /\ srvScope' = "space_narrow"
  /\ wasBootedOnCleanManifest' =
       IF pc \in {"pull_cvr_p2", "checksum"} THEN FALSE ELSE wasBootedOnCleanManifest
  /\ UNCHANGED <<srvEpoch, srvSeq, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq, cCvrEpoch, cCvrScope>>

\* Admin revokes tagAllowlist scope ("wide" | "space_narrow" -> "tag_narrow").
ServerRevokeTagScope ==
  /\ srvScope \in {"wide", "space_narrow"}
  /\ srvScope' = "tag_narrow"
  /\ wasBootedOnCleanManifest' =
       IF pc \in {"pull_cvr_p2", "checksum"} THEN FALSE ELSE wasBootedOnCleanManifest
  /\ UNCHANGED <<srvEpoch, srvSeq, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq, cCvrEpoch, cCvrScope>>

\* Admin narrows allowedTrustTiers scope (triggers server shouldForceCvrRebootstrapForScope => rebootstrapRequired).
ServerRevokeTrustScope ==
  /\ srvScope \in {"wide", "space_narrow", "tag_narrow"}
  /\ srvScope' = "trust_narrow"
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvSeq, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, staleDelta, srvGapRevoked, cHasGapDoc, cBootStartSeq, cCvrEpoch, cCvrScope>>

\* Dynamic custom:* type DDL increments workspaceSchemaVersion WITHOUT touching srvManifest (ENTITY_TYPE_MANIFEST_HASH).
ServerCreateType ==
  /\ ~srvDynamicTypeExists
  /\ srvSchemaVersion < 3
  /\ srvDynamicTypeExists' = TRUE
  /\ srvSchemaVersion' = srvSchemaVersion + 1
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

ServerDeleteType ==
  /\ srvDynamicTypeExists
  /\ srvSchemaVersion < 3
  /\ srvDynamicTypeExists' = FALSE
  /\ srvSchemaVersion' = srvSchemaVersion + 1
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

ServerBumpManifest ==
  /\ srvManifest = 1
  /\ srvManifest' = 2
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerAlignManifest ==
  /\ srvManifest = 2
  /\ srvManifest' = 1
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

NetworkDegrade ==
  /\ netHealthy
  /\ netHealthy' = FALSE
  /\ UNCHANGED <<unchangedSrv,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partA, partB,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

NetworkRecover ==
  /\ ~netHealthy
  /\ netHealthy' = TRUE
  /\ UNCHANGED <<unchangedSrv,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partA, partB,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

QueuePartAValid ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ partA = "empty"
  /\ partA' = "valid"
  /\ UNCHANGED <<unchangedSrv,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partB, netHealthy,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

QueuePartAOversized ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ partA = "empty"
  /\ partA' = "oversized"
  /\ UNCHANGED <<unchangedSrv,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partB, netHealthy,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

QueuePartBValid ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ partB = "empty"
  /\ partB' = "valid"
  /\ UNCHANGED <<unchangedSrv,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partA, netHealthy,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

ClientQueueOfflineEdit ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ ~cOutbox
  /\ cOutbox' = TRUE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cSeenManifest, cSchemaVersion,
                 partVars,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, srvGapRevoked, cHasGapDoc,
                 cBootStartSeq, cCvrEpoch, cCvrScope>>

CapturePreCvrDeltaPage ==
  /\ srvEpoch = 1
  /\ srvScope = "wide"
  /\ srvManifest = ClientManifest
  /\ staleDelta = "none"
  /\ cBootComplete
  /\ staleDelta' = "e1_wide_d2_seq1"
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, srvGapRevoked, cHasGapDoc,
                 cBootStartSeq, cCvrEpoch, cCvrScope>>

ServerRevokeDocInBootstrapGap ==
  /\ pc = "boot_full"
  /\ srvSeq < 2
  /\ ~srvGapRevoked
  /\ srvGapRevoked' = TRUE
  /\ srvSeq' = srvSeq + 1
  /\ UNCHANGED <<srvEpoch, srvScope, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partVars,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

\* --- Client Two-Stage Bootstrap (engine-bootstrap.ts + pull/bootstrap.ts) ---

BootstrapHotStep ==
  /\ pc = "boot_hot"
  /\ IF srvManifest /= ClientManifest
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE /\ pc' = "boot_full"
          /\ cEpoch' = srvEpoch
          /\ cScope' = srvScope
          /\ cBootComplete' = FALSE
          /\ cBootStartSeq' = srvSeq
          /\ cSeenManifest' = srvManifest
          /\ cSchemaVersion' = srvSchemaVersion
          /\ cHasE1Phantom' = (cHasE1Phantom \/ (srvEpoch = 1))
          /\ cScopedReplica' = IF srvScope = "wide" THEN ScopedEntities ELSE cScopedReplica
          /\ cHasLowTrustComment' = (cHasLowTrustComment \/ (srvScope /= "trust_narrow"))
          /\ cHasGapDoc' = (cHasGapDoc \/ ~srvGapRevoked)
          /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cLastSeq, cOutbox, partVars, cvrDone, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

BootstrapFullStep ==
  /\ pc = "boot_full"
  /\ IF (srvManifest /= ClientManifest)
        \/ (cEpoch /= 0 /\ srvEpoch /= cEpoch)
        \/ (cScope /= "none" /\ srvScope /= cScope)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE /\ pc' = "pushing"
          /\ cEpoch' = srvEpoch
          /\ cScope' = srvScope
          /\ cLastSeq' = cBootStartSeq
          /\ cBootComplete' = TRUE
          /\ cSeenManifest' = srvManifest
          /\ cSchemaVersion' = srvSchemaVersion
          /\ cHasE1Phantom' = (cHasE1Phantom \/ (srvEpoch = 1))
          /\ cScopedReplica' = IF srvScope = "wide" THEN ScopedEntities ELSE cScopedReplica
          /\ cHasLowTrustComment' = (cHasLowTrustComment \/ (srvScope /= "trust_narrow"))
          /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
          /\ wasBootedOnCleanManifest' = TRUE
          /\ cvrDone' = FALSE
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cOutbox, partVars, staleDelta, cHasGapDoc, cBootStartSeq, cCvrEpoch, cCvrScope>>

\* --- Client Sync Cycle: Push -> Pull -> CVR -> Checksum (engine-cycle.ts) ---

StartSyncCycle ==
  /\ pc = "idle"
  /\ cBootComplete
  /\ pc' = "pushing"
  /\ cvrDone' = FALSE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 cEpoch, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                 cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, everAdoptedE2, wasBootedOnCleanManifest,
                 staleDelta, cBootStartSeq, cCvrEpoch, cCvrScope>>

PushPhaseSkipEmpty ==
  /\ pc = "pushing"
  /\ ~cOutbox
  /\ partA \notin {"valid", "transient", "oversized"}
  /\ partB \notin {"valid", "transient"}
  /\ pc' = "pull_delta"
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 cEpoch, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                 cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, cvrDone, everAdoptedE2,
                 wasBootedOnCleanManifest, staleDelta, cBootStartSeq, cCvrEpoch, cCvrScope>>

PushDeadLetterOversizedA ==
  /\ pc = "pushing"
  /\ partA = "oversized"
  /\ partA' = "dead_letter"
  /\ UNCHANGED <<unchangedSrv,
                 pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 partB, netHealthy,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

PushTransientError ==
  /\ pc = "pushing"
  /\ ~netHealthy
  /\ partA /= "oversized"
  /\ (partA = "valid" \/ partB = "valid" \/ cOutbox)
  /\ partA' = IF partA = "valid" THEN "transient" ELSE partA
  /\ partB' = IF partB = "valid" THEN "transient" ELSE partB
  /\ pc' = "idle"
  /\ UNCHANGED <<unchangedSrv,
                 cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox,
                 netHealthy,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

PushSettlePartA ==
  /\ pc = "pushing"
  /\ netHealthy
  /\ partA \in {"valid", "transient"}
  /\ IF srvManifest /= ClientManifest
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<unchangedSrv, cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE /\ srvSeq' = IF srvSeq < 2 THEN srvSeq + 1 ELSE srvSeq
          /\ partA' = "settled"
          /\ cSeenManifest' = srvManifest
          /\ LET nextEpoch == IF cEpoch /= 0 /\ srvEpoch /= cEpoch THEN cEpoch ELSE srvEpoch
             IN /\ cEpoch' = nextEpoch
                /\ everAdoptedE2' = (everAdoptedE2 \/ (nextEpoch = 2))
          /\ UNCHANGED <<srvEpoch, srvScope, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         pc, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                         cHasGapDoc, cSchemaVersion, cOutbox, partB, netHealthy, cvrDone, wasBootedOnCleanManifest,
                         staleDelta, cBootStartSeq, cCvrEpoch, cCvrScope>>

PushSettlePartB ==
  /\ pc = "pushing"
  /\ netHealthy
  /\ partB \in {"valid", "transient"}
  /\ IF srvManifest /= ClientManifest
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<unchangedSrv, cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE /\ srvSeq' = IF srvSeq < 2 THEN srvSeq + 1 ELSE srvSeq
          /\ partB' = "settled"
          /\ cSeenManifest' = srvManifest
          /\ LET nextEpoch == IF cEpoch /= 0 /\ srvEpoch /= cEpoch THEN cEpoch ELSE srvEpoch
             IN /\ cEpoch' = nextEpoch
                /\ everAdoptedE2' = (everAdoptedE2 \/ (nextEpoch = 2))
          /\ UNCHANGED <<srvEpoch, srvScope, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         pc, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                         cHasGapDoc, cSchemaVersion, cOutbox, partA, netHealthy, cvrDone, wasBootedOnCleanManifest,
                         staleDelta, cBootStartSeq, cCvrEpoch, cCvrScope>>

PushPhaseCommit ==
  /\ pc = "pushing"
  /\ netHealthy
  /\ cOutbox
  /\ IF srvManifest /= ClientManifest
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE /\ srvSeq' = IF srvSeq < 2 THEN srvSeq + 1 ELSE srvSeq
          /\ cOutbox' = FALSE
          /\ cSeenManifest' = srvManifest
          /\ LET nextEpoch == IF cEpoch /= 0 /\ srvEpoch /= cEpoch THEN cEpoch ELSE srvEpoch
             IN /\ cEpoch' = nextEpoch
                /\ everAdoptedE2' = (everAdoptedE2 \/ (nextEpoch = 2))
          /\ pc' = IF partA \in {"valid", "transient", "oversized"} \/ partB \in {"valid", "transient"}
                   THEN "pushing"
                   ELSE "pull_delta"
          /\ UNCHANGED <<srvEpoch, srvScope, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                         cHasGapDoc, cSchemaVersion, partVars, cvrDone, wasBootedOnCleanManifest, staleDelta,
                         cBootStartSeq, cCvrEpoch, cCvrScope>>

PullDeltaLive ==
  /\ pc = "pull_delta"
  /\ IF (srvManifest /= ClientManifest)
        \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
        \/ (cLastSeq > srvSeq)
        \/ ScopeRequiresTrustRebootstrap(srvScope, cScope)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE IF cScope /= "none" /\ srvScope /= cScope
          THEN IF ~cvrDone
               THEN /\ cvrDone' = TRUE
                    /\ pc' = "pull_cvr_p1"
                    /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                                   cEpoch, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                                   cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, everAdoptedE2,
                                   wasBootedOnCleanManifest, staleDelta, cBootStartSeq, cCvrEpoch, cCvrScope>>
               ELSE /\ pc' = "idle"
                    /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                                   cEpoch, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                                   cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, cvrDone, everAdoptedE2,
                                   wasBootedOnCleanManifest, staleDelta, cBootStartSeq, cCvrEpoch, cCvrScope>>
          ELSE /\ cEpoch' = srvEpoch
               /\ cScope' = srvScope
               /\ cLastSeq' = Max(cLastSeq, srvSeq)
               /\ cSeenManifest' = srvManifest
               /\ cSchemaVersion' = srvSchemaVersion
               /\ cScopedReplica' = IF srvScope = "wide" THEN ScopedEntities ELSE cScopedReplica
               /\ cHasLowTrustComment' =
                    IF srvScope = "trust_narrow" THEN cHasLowTrustComment ELSE (cHasLowTrustComment \/ TRUE)
               /\ cHasGapDoc' = IF srvGapRevoked /\ cLastSeq < srvSeq THEN FALSE ELSE cHasGapDoc
               /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
               /\ pc' = "checksum"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                              cBootComplete, cHasE1Phantom, cOutbox, partVars, cvrDone, wasBootedOnCleanManifest,
                              staleDelta, cBootStartSeq, cCvrEpoch, cCvrScope>>

PullDeltaReceiveStale ==
  /\ pc = "pull_delta"
  /\ staleDelta = "e1_wide_d2_seq1"
  /\ staleDelta' = "none"
  /\ IF cScope /= "none" /\ "wide" /= cScope
     THEN IF ~cvrDone
          THEN /\ cvrDone' = TRUE
               /\ pc' = "pull_cvr_p1"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                              cEpoch, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                              cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, everAdoptedE2,
                              wasBootedOnCleanManifest, cBootStartSeq, cCvrEpoch, cCvrScope>>
          ELSE /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                              cEpoch, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                              cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, cvrDone, everAdoptedE2,
                              wasBootedOnCleanManifest, cBootStartSeq, cCvrEpoch, cCvrScope>>
     ELSE IF cEpoch /= 0 /\ 1 /= cEpoch
          THEN /\ pc' = "idle"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                              cEpoch, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cScopedReplica, cHasLowTrustComment,
                              cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, cvrDone, everAdoptedE2,
                              wasBootedOnCleanManifest, cBootStartSeq, cCvrEpoch, cCvrScope>>
          ELSE /\ cScopedReplica' = IF 1 <= cLastSeq THEN cScopedReplica ELSE ScopedEntities
               /\ cHasLowTrustComment' = IF 1 <= cLastSeq THEN cHasLowTrustComment ELSE TRUE
               /\ cEpoch' = 1
               /\ cScope' = "wide"
               /\ cLastSeq' = Max(cLastSeq, 1)
               /\ cSeenManifest' = ClientManifest
               /\ wasBootedOnCleanManifest' =
                    IF srvScope /= "wide" THEN FALSE ELSE wasBootedOnCleanManifest
               /\ pc' = "checksum"
               /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                              cBootComplete, cHasE1Phantom, cHasGapDoc, cSchemaVersion, cOutbox, partVars, cvrDone,
                              everAdoptedE2, cBootStartSeq, cCvrEpoch, cCvrScope>>

PullCvrPage1 ==
  /\ pc = "pull_cvr_p1"
  /\ IF (srvManifest /= ClientManifest)
        \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
        \/ ScopeRequiresTrustRebootstrap(srvScope, cScope)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE /\ cScopedReplica' = IF srvScope = "wide"
                               THEN cScopedReplica
                               ELSE cScopedReplica \ P1CvrCascadePurgeSet
          /\ cSeenManifest' = srvManifest
          /\ cSchemaVersion' = srvSchemaVersion
          /\ cCvrEpoch' = srvEpoch
          /\ cCvrScope' = srvScope
          /\ pc' = "pull_cvr_p2"
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cEpoch, cScope, cLastSeq, cBootComplete, cHasE1Phantom, cHasLowTrustComment,
                         cHasGapDoc, cOutbox, partVars, cvrDone, everAdoptedE2, wasBootedOnCleanManifest,
                         staleDelta, cBootStartSeq>>

PullCvrAbortMidway ==
  /\ pc = "pull_cvr_p2"
  /\ ~netHealthy
  /\ pc' = "idle"
  /\ cvrDone' = FALSE
  /\ cCvrEpoch' = 0
  /\ cCvrScope' = "none"
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete, cHasE1Phantom, cScopedReplica,
                 cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, everAdoptedE2,
                 wasBootedOnCleanManifest, staleDelta>>

PullCvrPage2 ==
  /\ pc = "pull_cvr_p2"
  /\ IF (srvManifest /= ClientManifest)
        \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
        \/ (cCvrEpoch /= 0 /\ srvEpoch /= cCvrEpoch)
        \/ (cCvrScope /= "none" /\ srvScope /= cCvrScope)
        \/ ScopeRequiresTrustRebootstrap(srvScope, cScope)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE /\ cScopedReplica' = IF srvScope = "wide"
                               THEN cScopedReplica
                               ELSE cScopedReplica \ P2CvrCascadePurgeSet
          /\ cScope' = srvScope
          /\ cEpoch' = srvEpoch
          /\ cSeenManifest' = srvManifest
          /\ cSchemaVersion' = srvSchemaVersion
          /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
          /\ cCvrEpoch' = 0
          /\ cCvrScope' = "none"
          /\ pc' = "pull_delta"
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cLastSeq, cBootComplete, cHasE1Phantom, cHasLowTrustComment, cHasGapDoc, cOutbox, partVars, cvrDone,
                         wasBootedOnCleanManifest, staleDelta, cBootStartSeq>>

ChecksumProbeStaleSkip ==
  /\ pc = "checksum"
  /\ pc' = "idle"
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete, cHasE1Phantom, cScopedReplica,
                 cHasLowTrustComment, cHasGapDoc, cSeenManifest, cSchemaVersion, cOutbox, partVars, cvrDone, everAdoptedE2,
                 wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

ChecksumProbeEpochReset ==
  /\ pc = "checksum"
  /\ cEpoch /= 0
  /\ cEpoch /= srvEpoch
  /\ SelfHealResetToBoot
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>

ChecksumRepairDriftedBucket ==
  /\ pc = "checksum"
  /\ IF (srvManifest /= ClientManifest)
        \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
        \/ (cScope /= "none" /\ cScope /= srvScope)
     THEN /\ SelfHealResetToBoot
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cOutbox, partVars, wasBootedOnCleanManifest, staleDelta>>
     ELSE /\ cSeenManifest' = srvManifest
          /\ cSchemaVersion' = srvSchemaVersion
          /\ pc' = "idle"
          /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                         cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete, cHasE1Phantom, cScopedReplica,
                         cHasLowTrustComment, cHasGapDoc, cOutbox, partVars, cvrDone, everAdoptedE2,
                         wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

Next ==
  \/ ServerRotateEpoch
  \/ ServerShrinkScope
  \/ ServerRevokeTagScope
  \/ ServerRevokeTrustScope
  \/ ServerCreateType
  \/ ServerDeleteType
  \/ ServerBumpManifest
  \/ ServerAlignManifest
  \/ ServerRevokeDocInBootstrapGap
  \/ NetworkDegrade
  \/ NetworkRecover
  \/ QueuePartAValid
  \/ QueuePartAOversized
  \/ QueuePartBValid
  \/ ClientQueueOfflineEdit
  \/ CapturePreCvrDeltaPage
  \/ BootstrapHotStep
  \/ BootstrapFullStep
  \/ StartSyncCycle
  \/ PushPhaseSkipEmpty
  \/ PushDeadLetterOversizedA
  \/ PushTransientError
  \/ PushSettlePartA
  \/ PushSettlePartB
  \/ PushPhaseCommit
  \/ PullDeltaLive
  \/ PullDeltaReceiveStale
  \/ PullCvrPage1
  \/ PullCvrAbortMidway
  \/ PullCvrPage2
  \/ ChecksumProbeStaleSkip
  \/ ChecksumProbeEpochReset
  \/ ChecksumRepairDriftedBucket

Fairness ==
  /\ WF_vars(BootstrapHotStep)
  /\ WF_vars(BootstrapFullStep)
  /\ WF_vars(StartSyncCycle)
  /\ WF_vars(PushPhaseSkipEmpty)
  /\ WF_vars(PushDeadLetterOversizedA)
  /\ WF_vars(PushSettlePartA)
  /\ WF_vars(PushSettlePartB)
  /\ WF_vars(PushPhaseCommit)
  /\ WF_vars(PullDeltaLive)
  /\ WF_vars(PullCvrPage1)
  /\ WF_vars(PullCvrPage2)
  /\ WF_vars(ChecksumProbeStaleSkip)
  /\ WF_vars(ChecksumProbeEpochReset)
  /\ WF_vars(ChecksumRepairDriftedBucket)
  /\ WF_vars(NetworkRecover)
  /\ WF_vars(ServerAlignManifest)

Spec == Init /\ [][Next]_vars /\ Fairness

\* ==================== 12 Unconditional Safety Invariants ====================

\* INV-1 (Bootstrap epoch consistency): Completing two-stage bootstrap on epoch 2 never retains
\* an epoch-1 phantom entity written during the hot stage.
NoBootstrapEpochSkewLeak ==
  (cBootComplete /\ pc = "pushing" /\ cEpoch = 2) => ~cHasE1Phantom

\* INV-2 (Bootstrap scope consistency): Completing two-stage bootstrap under a narrowed scope
\* never retains revoked scoped entities written during the hot stage.
NoBootstrapScopeSkewLeak ==
  (cBootComplete /\ pc = "pushing" /\ cScope \in {"space_narrow", "tag_narrow", "trust_narrow"}) =>
    (cScopedReplica = {})

\* INV-3 (Push-before-pull epoch safety): Finishing a sync cycle at idle on epoch 2 never
\* retains an epoch-1 phantom entity (push must not mask epoch_mismatch).
NoPushMasksEpochRotation ==
  (pc = "idle" /\ cBootComplete /\ cEpoch = 2) => ~cHasE1Phantom

\* INV-4 (Generalized steady-state CVR & cascade revocation safety):
\* Any revoked scoped entity across built-in & custom:item roots and multi-hop cascades is purged once
\* steady-state pull / CVR completes at idle under narrowed scope.
NoRevokedScopedEntityAfterSteadyPull ==
  (pc = "idle" /\ cBootComplete /\ srvScope /= "wide" /\ cScope = srvScope) =>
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

\* INV-8 (Built-in CVR Root Registry completeness): Omitting ANY built-in root type from CvrRootTypes
\* (= CVR_ROOT_ENTITY_TYPES) leaves that class and its cascade children orphaned after steady pull.
NoCvrRootOmissionLeak ==
  (pc = "idle" /\ cBootComplete /\ srvScope /= "wide" /\ cScope = srvScope /\ cEpoch = srvEpoch) =>
    (\A e \in cScopedReplica : RootTypeOf(e) \notin AllExpectedCvrRoots)

\* INV-9 (Manifest hash mismatch fail-closed safety): Client never accepts push/pull/bootstrap/cvr/checksum
\* responses from a mismatched entityTypeManifestHash without triggering SelfHealResetToBoot.
NoManifestMismatchBypass ==
  (cSeenManifest /= 0) => (cSeenManifest = ClientManifest)

\* INV-10 (Concrete custom:* CVR root & cascade completeness): Omitting custom:item from
\* CustomCvrRootTypes leaves concrete e_custom and its cascade child e_custom_child orphaned after pull.
NoCustomRootOmissionLeak ==
  (pc = "idle" /\ cBootComplete /\ srvScope /= "wide" /\ cScope = srvScope /\ cEpoch = srvEpoch) =>
    (\A e \in cScopedReplica : RootTypeOf(e) \notin AllExpectedCustomRoots)

\* INV-11 (Dynamic custom:* type non-reset safety): Creating or deleting dynamic custom:* object_types
\* (incrementing srvSchemaVersion without changing ENTITY_TYPE_MANIFEST_HASH) never triggers a self-heal reset loop.
NoDynamicTypeResetLoop ==
  wasBootedOnCleanManifest => (cBootComplete /\ cSchemaVersion <= srvSchemaVersion)

\* INV-12 (Tag & trust-tier scope revocation completeness): Narrowing tagAllowlist purges all revoked
\* scoped entities (including custom:item + cascades), and narrowing allowedTrustTiers triggers rebootstrap
\* so independent trust_tier child comments (e_doc_low_cmt) on kept high-trust documents never leak.
NoTagTrustRevocationLeak ==
  (cBootComplete /\ cScope = srvScope /\ pc \in {"idle", "pushing"}) =>
    /\ (srvScope = "tag_narrow" => (cScopedReplica = {}))
    /\ (srvScope = "trust_narrow" => (cScopedReplica = {} /\ ~cHasLowTrustComment))

\* ==================== 3 Liveness / Non-Starvation Temporal Properties ====================

\* LIVENESS-1: Under eventual network recovery and aligned manifest, a valid queued mutation in
\* partition A eventually settles instead of getting stuck permanently.
ValidMutationEventuallySettles ==
  (<>[]netHealthy /\ <>[](srvManifest = ClientManifest)) =>
    []((partA \in {"valid", "transient"}) => <>(partA = "settled"))

\* LIVENESS-2: An oversized / permanently rejected mutation in partition A reaches the terminal
\* dead_letter state rather than entering an infinite retry loop.
OversizedMutationReachesTerminal ==
  (<>[]netHealthy /\ <>[](srvManifest = ClientManifest)) =>
    []((partA = "oversized") => <>(partA = "dead_letter"))

\* LIVENESS-3: Even when partition A is oversized, dead-lettered, or transiently failing,
\* an independent partition B (e.g. inbox) is never starved and eventually settles.
UnrelatedPartitionNotStarved ==
  (<>[]netHealthy /\ <>[](srvManifest = ClientManifest)) =>
    []((partB \in {"valid", "transient"}) => <>(partB = "settled"))
====
