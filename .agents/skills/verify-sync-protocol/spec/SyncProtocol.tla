---- MODULE SyncProtocol ----
EXTENDS Naturals

(***************************************************************************
 * Formal model of Inkade Sync V4 Offline Sync Protocol
 *
 * Source-to-model mapping:
 *   Entity registry:   packages/core/src/entity-registry.ts
 *   Protocol constants: packages/core/src/types/sync.ts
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
  CustomCvrRootTypes,  \* Configured in .cfg from concrete custom:* CVR roots ({"custom:item"})
  MaxFaults            \* Bounds concurrent server/network/stale fault injections (never gates recovery or client queues)

VARIABLES
  \* --- Server authoritative state ---
  srvEpoch,               \* 1..2: sync_workspace_state.sync_epoch (rotates 1 -> 2)
  srvScope,               \* "wide" | "space_narrow" | "tag_narrow" | "trust_narrow"
  srvSeq,                 \* 1..2: sync_workspace_state.current_seq
  srvGapRevoked,          \* BOOLEAN: entity deleted / tag-revoked in hot-to-full bootstrap gap
  srvManifest,            \* 1..2: server entityTypeManifestHash (1 = matches client, 2 = mismatch)
  srvSchemaVersion,       \* 0..3: workspaceSchemaVersion (dynamic custom:* DDL; regression modeled)
  srvDynamicTypeExists,   \* BOOLEAN: representative dynamic custom:* object_type
  srvProtocolVersion,     \* 3..5: server wire protocolVersion (client expects 4)
  srvSchemaRegressed,     \* BOOLEAN: bounds schema regression fault injection to once
  faultsLeft,             \* 0..MaxFaults: remaining concurrent fault injections (recovery/queues un-gated)

  \* --- Client durable state (LocalReplicaStore + LocalOutboxStore) ---
  pc,                     \* "boot_hot" | "boot_full" | "idle" | "pushing" | "pull_delta" | "pull_cvr_p1" | "pull_cvr_p2" | "checksum"
  cEpoch,                 \* 0..2: meta.syncEpoch (0 = null)
  cScope,                 \* "none" | "wide" | "space_narrow" | "tag_narrow" | "trust_narrow"
  cLastSeq,               \* 0..2: meta.lastSeq
  cBootStartSeq,          \* 0..2: meta.bootstrapStartSeq locked by first bootstrap page
  cBootComplete,          \* BOOLEAN: meta.bootstrapComplete
  cHasE1Phantom,          \* BOOLEAN: replicaStore holds entity e1_phantom (epoch 1 only)
  cScopedReplica,         \* SUBSET ScopedEntities: cached revocable entities
  cHasLowTrustComment,    \* BOOLEAN: independent trust_tier child entity_comment on kept doc
  cHasGapDoc,             \* BOOLEAN: replicaStore holds gap-revoked entity
  cSeenManifest,          \* 0..2: manifest version of last accepted response (0 = none)
  cSchemaVersion,         \* 0..3: client meta.workspaceSchemaVersion
  cOutbox,                \* BOOLEAN: pending offline mutation in outboxStore
  partA,                  \* "empty" | "valid" | "transient" | "tiny_413" | "oversized" | "group_aborted" | "dead_letter" | "settled"
  partB,                  \* "empty" | "valid" | "transient" | "settled" (independent partition)
  partATiny413,           \* BOOLEAN: true iff partA encountered a <16 KiB HTTP 413 response
  groupAbortsLeft,        \* 0..1: bounds atomic GROUP_ABORTED retry injection
  netHealthy,             \* BOOLEAN: network reachability

  \* --- D5 fail-closed protocol mismatch / schema regression guard state ---
  cProtocolBlocked,             \* BOOLEAN: permanent fail-closed block latch
  blockedOutboxSnapshot,        \* BOOLEAN: cOutbox captured when D5 engaged
  blockedBootCompleteSnapshot,  \* BOOLEAN: cBootComplete captured when D5 engaged
  blockedLastSeqSnapshot,       \* 0..2: cLastSeq captured when D5 engaged
  blockedReplicaNonEmpty,       \* BOOLEAN: whether replica held data when D5 engaged
  cWroteWhileBlocked,           \* BOOLEAN: set true if any push commit occurs while blocked

  \* --- Cycle-local + network/history variables ---
  pullRestarts,           \* 0..3: MAX_PULL_CYCLE_RESTARTS in engine-pull-phase.ts
  cvrDone,                \* BOOLEAN: cvrReconciledThisCycle in engine-pull-phase.ts
  everAdoptedE2,          \* BOOLEAN: client adopted cEpoch = 2 since last selfHealReset()
  wasBootedOnCleanManifest, \* BOOLEAN: bootstrap completed without pending reset/fault trigger
  staleDelta,             \* "none" | "e1_wide_d2_seq1": delayed pre-CVR / pre-rotation delta page
  cCvrEpoch,              \* 0..2: epoch locked on CVR page 1 until final page commits
  cCvrScope               \* scopeHash locked on CVR page 1 until final page commits

srvVars == <<
  srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion,
  srvDynamicTypeExists, srvProtocolVersion, srvSchemaRegressed, faultsLeft
>>
srvNoFault == <<
  srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion,
  srvDynamicTypeExists, srvProtocolVersion, srvSchemaRegressed
>>
srvNoSeq == <<
  srvEpoch, srvScope, srvGapRevoked, srvManifest, srvSchemaVersion,
  srvDynamicTypeExists, srvProtocolVersion, srvSchemaRegressed, faultsLeft
>>
srvNoGapSeq == <<
  srvEpoch, srvScope, srvManifest, srvSchemaVersion,
  srvDynamicTypeExists, srvProtocolVersion, srvSchemaRegressed
>>
partVars == <<partA, partB, partATiny413, groupAbortsLeft, netHealthy>>
blockVars == <<
  cProtocolBlocked, blockedOutboxSnapshot, blockedBootCompleteSnapshot,
  blockedLastSeqSnapshot, blockedReplicaNonEmpty, cWroteWhileBlocked
>>
clientCoreVars == <<
  pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
  cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
  cSeenManifest, cSchemaVersion, cOutbox
>>
cycleVars == <<
  pullRestarts, cvrDone, everAdoptedE2, wasBootedOnCleanManifest,
  staleDelta, cCvrEpoch, cCvrScope
>>

vars == <<
  srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion,
  srvDynamicTypeExists, srvProtocolVersion, srvSchemaRegressed, faultsLeft,
  pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
  cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
  cSeenManifest, cSchemaVersion, cOutbox,
  partA, partB, partATiny413, groupAbortsLeft, netHealthy,
  cProtocolBlocked, blockedOutboxSnapshot, blockedBootCompleteSnapshot,
  blockedLastSeqSnapshot, blockedReplicaNonEmpty, cWroteWhileBlocked,
  pullRestarts, cvrDone, everAdoptedE2, wasBootedOnCleanManifest,
  staleDelta, cCvrEpoch, cCvrScope
>>

ClientProtocolVersion == 4
ClientManifest == 1
MaxPullCycleRestarts == 3
AllExpectedCvrRoots == {"space", "project", "document", "task"}
AllExpectedCustomRoots == {"custom:item"}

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

\* Mirrors apps/server/src/services/sync/pull/scope.ts shouldForceCvrRebootstrapForScope(scope)
\* and W1-B nr: prefix check in pull/cvr.ts: forces rebootstrap when either the target server
\* scope or the client's previous scope is non-root restricted (tag_narrow / trust_narrow),
\* while preserving incremental Mode C CVR for pure space_narrow <-> wide transitions.
ScopeForcesCvrRebootstrap(targetSrvScope) ==
  targetSrvScope \in {"tag_narrow", "trust_narrow"}

ScopeRequiresCvrRebootstrap(targetSrvScope, clientScope) ==
  /\ clientScope /= "none"
  /\ clientScope /= targetSrvScope
  /\ (ScopeForcesCvrRebootstrap(targetSrvScope) \/ ScopeForcesCvrRebootstrap(clientScope))

ProtocolOrSchemaMismatch ==
  (srvProtocolVersion /= ClientProtocolVersion) \/ (srvSchemaVersion < cSchemaVersion)

HasLocalReplicaData ==
  cHasE1Phantom \/ (cScopedReplica /= {}) \/ cHasGapDoc \/ cHasLowTrustComment

Max(a, b) == IF a >= b THEN a ELSE b

Init ==
  /\ srvEpoch = 1
  /\ srvScope = "wide"
  /\ srvSeq = 1
  /\ srvGapRevoked = FALSE
  /\ srvManifest = 1
  /\ srvSchemaVersion = 1
  /\ srvDynamicTypeExists = FALSE
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ srvSchemaRegressed = FALSE
  /\ faultsLeft = MaxFaults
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
  /\ partATiny413 = FALSE
  /\ groupAbortsLeft = 1
  /\ netHealthy = TRUE
  /\ cProtocolBlocked = FALSE
  /\ blockedOutboxSnapshot = FALSE
  /\ blockedBootCompleteSnapshot = FALSE
  /\ blockedLastSeqSnapshot = 0
  /\ blockedReplicaNonEmpty = FALSE
  /\ cWroteWhileBlocked = FALSE
  /\ pullRestarts = 0
  /\ cvrDone = FALSE
  /\ everAdoptedE2 = FALSE
  /\ wasBootedOnCleanManifest = FALSE
  /\ staleDelta = "none"
  /\ cCvrEpoch = 0
  /\ cCvrScope = "none"

\* Helper: D5 permanent fail-closed latch (never wipes outbox/replica or advances watermarks)
EnterProtocolBlocked ==
  /\ cProtocolBlocked' = TRUE
  /\ blockedOutboxSnapshot' = cOutbox
  /\ blockedBootCompleteSnapshot' = cBootComplete
  /\ blockedLastSeqSnapshot' = cLastSeq
  /\ blockedReplicaNonEmpty' = HasLocalReplicaData
  /\ cWroteWhileBlocked' = FALSE
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvVars, clientCoreVars, partVars, pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

\* Helper: replicaStore.selfHealReset() + restart runTwoStageBootstrap(ctx, 0)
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
  /\ pullRestarts' = 0
  /\ cvrDone' = FALSE
  /\ everAdoptedE2' = FALSE
  /\ cCvrEpoch' = 0
  /\ cCvrScope' = "none"

\* Bounded pull-cycle restart (engine-pull-phase.ts MAX_PULL_CYCLE_RESTARTS = 3)
RestartPullOrStop ==
  IF pullRestarts < MaxPullCycleRestarts
  THEN /\ pullRestarts' = pullRestarts + 1
       /\ pc' = "pull_delta"
  ELSE /\ pullRestarts' = 0
       /\ pc' = "idle"

\* --- Environment / Server events ---

ServerRotateEpoch ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ srvEpoch = 1
  /\ srvEpoch' = 2
  /\ srvSeq' = 1
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvScope, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerShrinkScope ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ srvScope = "wide"
  /\ srvScope' = "space_narrow"
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' =
       IF pc \in {"pull_cvr_p2", "checksum"} THEN FALSE ELSE wasBootedOnCleanManifest
  /\ UNCHANGED <<srvEpoch, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerRevokeTagScope ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ srvScope \in {"wide", "space_narrow"}
  /\ srvScope' = "tag_narrow"
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerRevokeTrustScope ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ srvScope \in {"wide", "space_narrow", "tag_narrow"}
  /\ srvScope' = "trust_narrow"
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerExpandScope ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ srvScope \in {"space_narrow", "tag_narrow", "trust_narrow"}
  /\ srvScope' = "wide"
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion, srvDynamicTypeExists,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerCreateType ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ ~srvDynamicTypeExists
  /\ srvSchemaVersion < 3
  /\ srvDynamicTypeExists' = TRUE
  /\ srvSchemaVersion' = srvSchemaVersion + 1
  /\ faultsLeft' = faultsLeft - 1
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars, cycleVars>>

ServerDeleteType ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ srvDynamicTypeExists
  /\ srvSchemaVersion < 3
  /\ srvDynamicTypeExists' = FALSE
  /\ srvSchemaVersion' = srvSchemaVersion + 1
  /\ faultsLeft' = faultsLeft - 1
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars, cycleVars>>

ServerRegressSchema ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ ~srvSchemaRegressed
  /\ cSchemaVersion > 0
  /\ srvSchemaVersion > 0
  /\ srvSchemaRegressed' = TRUE
  /\ srvSchemaVersion' = cSchemaVersion - 1
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvDynamicTypeExists,
                 srvProtocolVersion,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerSwitchProtocolTo3 ==
  /\ ~cProtocolBlocked
  /\ faultsLeft > 0
  /\ srvProtocolVersion = 4
  /\ srvProtocolVersion' = 3
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion,
                 srvDynamicTypeExists, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerSwitchProtocolTo5 ==
  /\ ~cProtocolBlocked
  /\ faultsLeft > 0
  /\ srvProtocolVersion = 4
  /\ srvProtocolVersion' = 5
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion,
                 srvDynamicTypeExists, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerAlignProtocolTo4 ==
  /\ srvProtocolVersion \in {3, 5}
  /\ srvProtocolVersion' = 4
  /\ UNCHANGED <<faultsLeft, srvEpoch, srvScope, srvSeq, srvGapRevoked, srvManifest, srvSchemaVersion,
                 srvDynamicTypeExists, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars, cycleVars>>

ServerBumpManifest ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ srvManifest = 1
  /\ srvManifest' = 2
  /\ faultsLeft' = faultsLeft - 1
  /\ wasBootedOnCleanManifest' = FALSE
  /\ UNCHANGED <<srvEpoch, srvScope, srvSeq, srvGapRevoked, srvSchemaVersion, srvDynamicTypeExists,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, staleDelta, cCvrEpoch, cCvrScope>>

ServerAlignManifest ==
  /\ srvManifest = 2
  /\ srvManifest' = 1
  /\ UNCHANGED <<faultsLeft, srvEpoch, srvScope, srvSeq, srvGapRevoked, srvSchemaVersion, srvDynamicTypeExists,
                 srvProtocolVersion, srvSchemaRegressed,
                 clientCoreVars, partVars, blockVars, cycleVars>>

NetworkDegrade ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ netHealthy
  /\ netHealthy' = FALSE
  /\ faultsLeft' = faultsLeft - 1
  /\ UNCHANGED <<srvNoFault, clientCoreVars, partA, partB, partATiny413, groupAbortsLeft, blockVars, cycleVars>>

NetworkRecover ==
  /\ ~netHealthy
  /\ netHealthy' = TRUE
  /\ UNCHANGED <<srvVars, clientCoreVars, partA, partB, partATiny413, groupAbortsLeft, blockVars, cycleVars>>

QueuePartAValid ==
  /\ ~cProtocolBlocked
  /\ pc = "idle"
  /\ cBootComplete
  /\ partA = "empty"
  /\ partA' = "valid"
  /\ partATiny413' = FALSE
  /\ UNCHANGED <<srvVars, clientCoreVars, partB, groupAbortsLeft, netHealthy, blockVars, cycleVars>>

QueuePartAOversized ==
  /\ ~cProtocolBlocked
  /\ pc = "idle"
  /\ cBootComplete
  /\ partA = "empty"
  /\ partA' = "oversized"
  /\ partATiny413' = FALSE
  /\ UNCHANGED <<srvVars, clientCoreVars, partB, groupAbortsLeft, netHealthy, blockVars, cycleVars>>

QueuePartATiny413 ==
  /\ ~cProtocolBlocked
  /\ pc = "idle"
  /\ cBootComplete
  /\ partA = "empty"
  /\ partA' = "tiny_413"
  /\ partATiny413' = TRUE
  /\ UNCHANGED <<srvVars, clientCoreVars, partB, groupAbortsLeft, netHealthy, blockVars, cycleVars>>

QueuePartBValid ==
  /\ ~cProtocolBlocked
  /\ pc = "idle"
  /\ cBootComplete
  /\ partB = "empty"
  /\ partB' = "valid"
  /\ UNCHANGED <<srvVars, clientCoreVars, partA, partATiny413, groupAbortsLeft, netHealthy, blockVars, cycleVars>>

ClientQueueOfflineEdit ==
  /\ ~cProtocolBlocked
  /\ pc = "idle"
  /\ cBootComplete
  /\ ~cOutbox
  /\ cOutbox' = TRUE
  /\ UNCHANGED <<srvVars, pc, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                 cSeenManifest, cSchemaVersion, partVars, blockVars, cycleVars>>

CapturePreCvrDeltaPage ==
  /\ ~cProtocolBlocked
  /\ faultsLeft > 0
  /\ srvEpoch = 1
  /\ srvScope = "wide"
  /\ srvManifest = ClientManifest
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ staleDelta = "none"
  /\ cBootComplete
  /\ staleDelta' = "e1_wide_d2_seq1"
  /\ faultsLeft' = faultsLeft - 1
  /\ UNCHANGED <<srvNoFault, clientCoreVars, partVars, blockVars,
                 pullRestarts, cvrDone, everAdoptedE2, wasBootedOnCleanManifest, cCvrEpoch, cCvrScope>>

ServerRevokeDocInBootstrapGap ==
  /\ ~cProtocolBlocked
  /\ srvProtocolVersion = ClientProtocolVersion
  /\ faultsLeft > 0
  /\ pc = "boot_full"
  /\ srvSeq < 2
  /\ ~srvGapRevoked
  /\ srvGapRevoked' = TRUE
  /\ srvSeq' = srvSeq + 1
  /\ faultsLeft' = faultsLeft - 1
  /\ UNCHANGED <<srvNoGapSeq, clientCoreVars, partVars, blockVars, cycleVars>>

\* --- Client Two-Stage Bootstrap (engine-bootstrap.ts) ---

BootstrapHotStep ==
  /\ ~cProtocolBlocked
  /\ pc = "boot_hot"
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF srvManifest /= ClientManifest
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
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
               /\ UNCHANGED <<srvVars, cLastSeq, cOutbox, partVars, blockVars,
                              pullRestarts, cvrDone, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

BootstrapFullStep ==
  /\ ~cProtocolBlocked
  /\ pc = "boot_full"
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF (srvManifest /= ClientManifest)
             \/ (cEpoch /= 0 /\ srvEpoch /= cEpoch)
             \/ (cScope /= "none" /\ srvScope /= cScope)
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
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
               /\ pullRestarts' = 0
               /\ cvrDone' = FALSE
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, staleDelta, cHasGapDoc, cBootStartSeq, cCvrEpoch, cCvrScope>>

\* --- Client Sync Cycle: Push -> Pull -> CVR -> Checksum (engine-cycle.ts) ---

StartSyncCycle ==
  /\ ~cProtocolBlocked
  /\ pc = "idle"
  /\ cBootComplete
  /\ pc' = "pushing"
  /\ pullRestarts' = 0
  /\ cvrDone' = FALSE
  /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                 cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars,
                 everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

PushPhaseSkipEmpty ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ ~cOutbox
  /\ partA \notin {"valid", "transient", "tiny_413", "oversized", "group_aborted"}
  /\ partB \notin {"valid", "transient"}
  /\ pc' = "pull_delta"
  /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                 cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars, cycleVars>>

PushDeadLetterOversizedA ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ partA = "oversized"
  /\ partA' = "dead_letter"
  /\ UNCHANGED <<srvVars, clientCoreVars, partB, partATiny413, groupAbortsLeft, netHealthy, blockVars, cycleVars>>

\* HTTP 413 on a <16 KiB single-mutation request retains the mutation pending for retry (never dead-letters).
PushRetainTiny413A ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ partA = "tiny_413"
  /\ partA' = "transient"
  /\ pc' = "idle"
  /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                 cSeenManifest, cSchemaVersion, cOutbox,
                 partB, partATiny413, groupAbortsLeft, netHealthy, blockVars, cycleVars>>

\* Atomic group sibling rolled back with GROUP_ABORTED re-queues without starving partB or looping infinitely.
PushGroupAbortedA ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ netHealthy
  /\ partA = "valid"
  /\ groupAbortsLeft > 0
  /\ ~ProtocolOrSchemaMismatch
  /\ srvManifest = ClientManifest
  /\ groupAbortsLeft' = groupAbortsLeft - 1
  /\ partA' = "group_aborted"
  /\ UNCHANGED <<srvVars, clientCoreVars, partB, partATiny413, netHealthy, blockVars, cycleVars>>

PushRequeueGroupAbortedA ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ partA = "group_aborted"
  /\ partA' = "valid"
  /\ UNCHANGED <<srvVars, clientCoreVars, partB, partATiny413, groupAbortsLeft, netHealthy, blockVars, cycleVars>>

PushTransientError ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ ~netHealthy
  /\ partA /= "oversized"
  /\ partA /= "tiny_413"
  /\ partA /= "group_aborted"
  /\ (partA = "valid" \/ partB = "valid" \/ cOutbox)
  /\ partA' = IF partA = "valid" THEN "transient" ELSE partA
  /\ partB' = IF partB = "valid" THEN "transient" ELSE partB
  /\ pc' = "idle"
  /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                 cSeenManifest, cSchemaVersion, cOutbox,
                 partATiny413, groupAbortsLeft, netHealthy, blockVars, cycleVars>>

PushSettlePartA ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ netHealthy
  /\ partA \in {"valid", "transient"}
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF srvManifest /= ClientManifest
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
          ELSE /\ srvSeq' = IF srvSeq < 2 THEN srvSeq + 1 ELSE srvSeq
               /\ partA' = "settled"
               /\ partATiny413' = FALSE
               /\ cSeenManifest' = srvManifest
               /\ cSchemaVersion' = srvSchemaVersion
               /\ LET nextEpoch == IF cEpoch /= 0 /\ srvEpoch /= cEpoch THEN cEpoch ELSE srvEpoch
                  IN /\ cEpoch' = nextEpoch
                     /\ everAdoptedE2' = (everAdoptedE2 \/ (nextEpoch = 2))
               /\ UNCHANGED <<srvNoSeq, pc, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                              cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                              cOutbox, partB, groupAbortsLeft, netHealthy, blockVars,
                              pullRestarts, cvrDone, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

PushSettlePartB ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ netHealthy
  /\ partB \in {"valid", "transient"}
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF srvManifest /= ClientManifest
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
          ELSE /\ srvSeq' = IF srvSeq < 2 THEN srvSeq + 1 ELSE srvSeq
               /\ partB' = "settled"
               /\ cSeenManifest' = srvManifest
               /\ cSchemaVersion' = srvSchemaVersion
               /\ LET nextEpoch == IF cEpoch /= 0 /\ srvEpoch /= cEpoch THEN cEpoch ELSE srvEpoch
                  IN /\ cEpoch' = nextEpoch
                     /\ everAdoptedE2' = (everAdoptedE2 \/ (nextEpoch = 2))
               /\ UNCHANGED <<srvNoSeq, pc, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                              cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                              cOutbox, partA, partATiny413, groupAbortsLeft, netHealthy, blockVars,
                              pullRestarts, cvrDone, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

PushPhaseCommit ==
  /\ ~cProtocolBlocked
  /\ pc = "pushing"
  /\ netHealthy
  /\ cOutbox
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF srvManifest /= ClientManifest
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
          ELSE /\ srvSeq' = IF srvSeq < 2 THEN srvSeq + 1 ELSE srvSeq
               /\ cOutbox' = FALSE
               /\ cSeenManifest' = srvManifest
               /\ cSchemaVersion' = srvSchemaVersion
               /\ LET nextEpoch == IF cEpoch /= 0 /\ srvEpoch /= cEpoch THEN cEpoch ELSE srvEpoch
                  IN /\ cEpoch' = nextEpoch
                     /\ everAdoptedE2' = (everAdoptedE2 \/ (nextEpoch = 2))
               /\ pc' = IF partA \in {"valid", "transient", "tiny_413", "oversized", "group_aborted"}
                           \/ partB \in {"valid", "transient"}
                        THEN "pushing"
                        ELSE "pull_delta"
               /\ UNCHANGED <<srvNoSeq, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                              cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                              partVars, blockVars, pullRestarts, cvrDone, wasBootedOnCleanManifest,
                              staleDelta, cCvrEpoch, cCvrScope>>

PullDeltaLive ==
  /\ ~cProtocolBlocked
  /\ pc = "pull_delta"
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF (srvManifest /= ClientManifest)
             \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
             \/ (cLastSeq > srvSeq)
             \/ ScopeRequiresCvrRebootstrap(srvScope, cScope)
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
          ELSE IF cScope /= "none" /\ srvScope /= cScope
               THEN IF ~cvrDone
                    THEN /\ cvrDone' = TRUE
                         /\ pc' = "pull_cvr_p1"
                         /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                                        cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                                        cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars,
                                        pullRestarts, everAdoptedE2, wasBootedOnCleanManifest, staleDelta,
                                        cCvrEpoch, cCvrScope>>
                    ELSE /\ RestartPullOrStop
                         /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                                        cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                                        cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars,
                                        cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta,
                                        cCvrEpoch, cCvrScope>>
               ELSE /\ cEpoch' = srvEpoch
                    /\ cScope' = srvScope
                    /\ cLastSeq' = Max(cLastSeq, srvSeq)
                    /\ cSeenManifest' = srvManifest
                    /\ cSchemaVersion' = srvSchemaVersion
                    /\ cScopedReplica' = IF srvScope = "wide" /\ cLastSeq < srvSeq THEN ScopedEntities ELSE cScopedReplica
                    /\ cHasLowTrustComment' =
                         IF srvScope = "trust_narrow"
                         THEN cHasLowTrustComment
                         ELSE IF cLastSeq < srvSeq THEN (cHasLowTrustComment \/ TRUE) ELSE cHasLowTrustComment
                    /\ cHasGapDoc' = IF srvGapRevoked /\ cLastSeq < srvSeq THEN FALSE ELSE cHasGapDoc
                    /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
                    /\ pc' = "checksum"
                    /\ UNCHANGED <<srvVars, cBootStartSeq, cBootComplete, cHasE1Phantom, cOutbox,
                                   partVars, blockVars, pullRestarts, cvrDone, wasBootedOnCleanManifest,
                                   staleDelta, cCvrEpoch, cCvrScope>>

PullDeltaReceiveStale ==
  /\ ~cProtocolBlocked
  /\ pc = "pull_delta"
  /\ staleDelta = "e1_wide_d2_seq1"
  /\ staleDelta' = "none"
  /\ IF cScope /= "none" /\ "wide" /= cScope
     THEN IF ~cvrDone
          THEN /\ cvrDone' = TRUE
               /\ pc' = "pull_cvr_p1"
               /\ wasBootedOnCleanManifest' =
                    IF ScopeForcesCvrRebootstrap(srvScope) THEN FALSE ELSE wasBootedOnCleanManifest
               /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                              cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                              cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars,
                              pullRestarts, everAdoptedE2, cCvrEpoch, cCvrScope>>
          ELSE /\ RestartPullOrStop
               /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                              cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                              cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars,
                              cvrDone, everAdoptedE2, wasBootedOnCleanManifest, cCvrEpoch, cCvrScope>>
     ELSE IF cEpoch /= 0 /\ 1 /= cEpoch
          THEN /\ RestartPullOrStop
               /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                              cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                              cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars,
                              cvrDone, everAdoptedE2, wasBootedOnCleanManifest, cCvrEpoch, cCvrScope>>
          ELSE /\ cScopedReplica' = IF 1 <= cLastSeq THEN cScopedReplica ELSE ScopedEntities
               /\ cHasLowTrustComment' = IF 1 <= cLastSeq THEN cHasLowTrustComment ELSE TRUE
               /\ cEpoch' = 1
               /\ cScope' = "wide"
               /\ cLastSeq' = Max(cLastSeq, 1)
               /\ cSeenManifest' = ClientManifest
               /\ wasBootedOnCleanManifest' =
                    IF srvScope /= "wide" THEN FALSE ELSE wasBootedOnCleanManifest
               /\ pc' = "checksum"
               /\ UNCHANGED <<srvVars, cBootStartSeq, cBootComplete, cHasE1Phantom, cHasGapDoc,
                              cSchemaVersion, cOutbox, partVars, blockVars,
                              pullRestarts, cvrDone, everAdoptedE2, cCvrEpoch, cCvrScope>>

PullCvrPage1 ==
  /\ ~cProtocolBlocked
  /\ pc = "pull_cvr_p1"
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF (srvManifest /= ClientManifest)
             \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
             \/ ScopeForcesCvrRebootstrap(srvScope)
             \/ ScopeForcesCvrRebootstrap(cScope)
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
          ELSE /\ cScopedReplica' = IF srvScope = "wide"
                                    THEN cScopedReplica
                                    ELSE cScopedReplica \ P1CvrCascadePurgeSet
               /\ cSeenManifest' = srvManifest
               /\ cSchemaVersion' = srvSchemaVersion
               /\ cCvrEpoch' = srvEpoch
               /\ cCvrScope' = srvScope
               /\ pc' = "pull_cvr_p2"
               /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                              cHasE1Phantom, cHasLowTrustComment, cHasGapDoc, cOutbox,
                              partVars, blockVars, pullRestarts, cvrDone, everAdoptedE2,
                              wasBootedOnCleanManifest, staleDelta>>

PullCvrAbortMidway ==
  /\ ~cProtocolBlocked
  /\ pc = "pull_cvr_p2"
  /\ ~netHealthy
  /\ pc' = "idle"
  /\ pullRestarts' = 0
  /\ cvrDone' = FALSE
  /\ cCvrEpoch' = 0
  /\ cCvrScope' = "none"
  /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                 cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars,
                 everAdoptedE2, wasBootedOnCleanManifest, staleDelta>>

PullCvrPage2 ==
  /\ ~cProtocolBlocked
  /\ pc = "pull_cvr_p2"
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF (srvManifest /= ClientManifest)
             \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
             \/ (cCvrEpoch /= 0 /\ srvEpoch /= cCvrEpoch)
             \/ (cCvrScope /= "none" /\ srvScope /= cCvrScope)
             \/ ScopeForcesCvrRebootstrap(srvScope)
             \/ ScopeForcesCvrRebootstrap(cScope)
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
          ELSE /\ cScopedReplica' = IF srvScope = "wide"
                                    THEN ScopedEntities
                                    ELSE cScopedReplica \ P2CvrCascadePurgeSet
               /\ cScope' = srvScope
               /\ cEpoch' = srvEpoch
               /\ cSeenManifest' = srvManifest
               /\ cSchemaVersion' = srvSchemaVersion
               /\ everAdoptedE2' = (everAdoptedE2 \/ (srvEpoch = 2))
               /\ cCvrEpoch' = 0
               /\ cCvrScope' = "none"
               \* Mirrors engine-pull-phase.ts:276-282 restartFromAuthoritativeWatermark("cvr_reconcile_completed")
               /\ RestartPullOrStop
               /\ UNCHANGED <<srvVars, cLastSeq, cBootStartSeq, cBootComplete, cHasE1Phantom,
                              cHasLowTrustComment, cHasGapDoc, cOutbox, partVars, blockVars,
                              cvrDone, wasBootedOnCleanManifest, staleDelta>>

ChecksumProbeStaleSkip ==
  /\ ~cProtocolBlocked
  /\ pc = "checksum"
  /\ pc' = "idle"
  /\ pullRestarts' = 0
  /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                 cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                 cSeenManifest, cSchemaVersion, cOutbox, partVars, blockVars,
                 cvrDone, everAdoptedE2, wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

ChecksumProbeEpochReset ==
  /\ ~cProtocolBlocked
  /\ pc = "checksum"
  /\ cEpoch /= 0
  /\ cEpoch /= srvEpoch
  /\ SelfHealResetToBoot
  /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>

ChecksumRepairDriftedBucket ==
  /\ ~cProtocolBlocked
  /\ pc = "checksum"
  /\ IF ProtocolOrSchemaMismatch
     THEN EnterProtocolBlocked
     ELSE IF (srvManifest /= ClientManifest)
             \/ (cEpoch /= 0 /\ cEpoch /= srvEpoch)
             \/ (cScope /= "none" /\ cScope /= srvScope)
          THEN /\ SelfHealResetToBoot
               /\ UNCHANGED <<srvVars, cOutbox, partVars, blockVars, wasBootedOnCleanManifest, staleDelta>>
          ELSE /\ cSeenManifest' = srvManifest
               /\ cSchemaVersion' = srvSchemaVersion
               /\ pc' = "idle"
               /\ pullRestarts' = 0
               /\ UNCHANGED <<srvVars, cEpoch, cScope, cLastSeq, cBootStartSeq, cBootComplete,
                              cHasE1Phantom, cScopedReplica, cHasLowTrustComment, cHasGapDoc,
                              cOutbox, partVars, blockVars, cvrDone, everAdoptedE2,
                              wasBootedOnCleanManifest, staleDelta, cCvrEpoch, cCvrScope>>

BlockedIdle ==
  /\ cProtocolBlocked
  /\ UNCHANGED vars

Next ==
  \/ BlockedIdle
  \/ ServerRotateEpoch
  \/ ServerShrinkScope
  \/ ServerRevokeTagScope
  \/ ServerRevokeTrustScope
  \/ ServerExpandScope
  \/ ServerCreateType
  \/ ServerDeleteType
  \/ ServerRegressSchema
  \/ ServerSwitchProtocolTo3
  \/ ServerSwitchProtocolTo5
  \/ ServerAlignProtocolTo4
  \/ ServerBumpManifest
  \/ ServerAlignManifest
  \/ ServerRevokeDocInBootstrapGap
  \/ NetworkDegrade
  \/ NetworkRecover
  \/ QueuePartAValid
  \/ QueuePartAOversized
  \/ QueuePartATiny413
  \/ QueuePartBValid
  \/ ClientQueueOfflineEdit
  \/ CapturePreCvrDeltaPage
  \/ BootstrapHotStep
  \/ BootstrapFullStep
  \/ StartSyncCycle
  \/ PushPhaseSkipEmpty
  \/ PushDeadLetterOversizedA
  \/ PushRetainTiny413A
  \/ PushGroupAbortedA
  \/ PushRequeueGroupAbortedA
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
  /\ WF_vars(PushRetainTiny413A)
  /\ WF_vars(PushRequeueGroupAbortedA)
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

\* ==================== 15 Unconditional Safety Invariants ====================

NoBootstrapEpochSkewLeak ==
  (cBootComplete /\ pc = "pushing" /\ cEpoch = 2) => ~cHasE1Phantom

NoBootstrapScopeSkewLeak ==
  (cBootComplete /\ pc = "pushing" /\ cScope \in {"space_narrow", "tag_narrow", "trust_narrow"}) =>
    (cScopedReplica = {})

NoPushMasksEpochRotation ==
  (pc = "idle" /\ cBootComplete /\ cEpoch = 2) => ~cHasE1Phantom

NoRevokedScopedEntityAfterSteadyPull ==
  (pc = "idle" /\ cBootComplete /\ srvScope /= "wide" /\ cScope = srvScope) =>
    (cScopedReplica = {})

NoEpochRegression ==
  everAdoptedE2 => (cEpoch = 2)

WatermarkNeverExceedsServer ==
  (cBootComplete /\ cEpoch = srvEpoch) => (cLastSeq <= srvSeq)

NoBootstrapGapDocLeak ==
  (cEpoch = srvEpoch /\ srvGapRevoked /\ cLastSeq >= srvSeq) => ~cHasGapDoc

NoCvrRootOmissionLeak ==
  (pc = "idle" /\ cBootComplete /\ srvScope /= "wide" /\ cScope = srvScope /\ cEpoch = srvEpoch) =>
    (\A e \in cScopedReplica : RootTypeOf(e) \notin AllExpectedCvrRoots)

NoManifestMismatchBypass ==
  (cSeenManifest /= 0) => (cSeenManifest = ClientManifest)

NoCustomRootOmissionLeak ==
  (pc = "idle" /\ cBootComplete /\ srvScope /= "wide" /\ cScope = srvScope /\ cEpoch = srvEpoch) =>
    (\A e \in cScopedReplica : RootTypeOf(e) \notin AllExpectedCustomRoots)

NoDynamicTypeResetLoop ==
  wasBootedOnCleanManifest => (cBootComplete /\ cSchemaVersion <= srvSchemaVersion)

NoTagTrustRevocationLeak ==
  (cBootComplete /\ cScope = srvScope /\ pc \in {"idle", "pushing"}) =>
    /\ (srvScope = "tag_narrow" => (cScopedReplica = {}))
    /\ (srvScope = "trust_narrow" => (cScopedReplica = {} /\ ~cHasLowTrustComment))

\* INV-13 (D5 permanent fail-closed protocol mismatch & schema regression guard):
\* Once D5 engages on v3/v5 wire mismatch or workspaceSchemaVersion regression in any phase,
\* the client never pushes, never advances watermarks, never clears outbox, and never wipes replica.
NoProtocolMismatchWriteOrWipe ==
  cProtocolBlocked =>
    /\ ~cWroteWhileBlocked
    /\ cOutbox = blockedOutboxSnapshot
    /\ cBootComplete = blockedBootCompleteSnapshot
    /\ cLastSeq = blockedLastSeqSnapshot
    /\ (~blockedReplicaNonEmpty \/ HasLocalReplicaData)

\* INV-14 (HTTP 413 tiny single-mutation guard):
\* A <16 KiB single-mutation HTTP 413 stays queued for retry and is never dead-lettered.
NoTiny413DeadLetter ==
  partATiny413 => (partA /= "dead_letter")

\* INV-15 (Bounded pull-cycle restart guard):
\* CVR completion and stale-page restarts never exceed MAX_PULL_CYCLE_RESTARTS (3).
PullRestartsBounded ==
  pullRestarts <= MaxPullCycleRestarts

\* INV-16 (Non-root scope expansion convergence):
\* Expanding from a non-root restricted scope (tag_narrow / trust_narrow) to wide must
\* rebootstrap so non-root child entities (e.g. low-trust comments) converge, while pure
\* space_narrow -> wide transitions still reconcile roots via incremental Mode C CVR.
NoNonRootExpansionLoss ==
  (pc = "idle" /\ cBootComplete /\ srvScope = "wide" /\ cScope = "wide" /\ cEpoch = srvEpoch) =>
    (cHasLowTrustComment /\ cScopedReplica = ScopedEntities)

\* ==================== 3 Liveness / Non-Starvation Temporal Properties ====================

NoPermanentProtocolBlock ==
  [](srvProtocolVersion = ClientProtocolVersion /\ ~srvSchemaRegressed)

ValidMutationEventuallySettles ==
  (<>[]netHealthy /\ <>[](srvManifest = ClientManifest) /\ NoPermanentProtocolBlock) =>
    []((partA \in {"valid", "transient", "group_aborted"}) => <>(partA = "settled"))

OversizedMutationReachesTerminal ==
  (<>[]netHealthy /\ <>[](srvManifest = ClientManifest) /\ NoPermanentProtocolBlock) =>
    []((partA = "oversized") => <>(partA = "dead_letter"))

UnrelatedPartitionNotStarved ==
  (<>[]netHealthy /\ <>[](srvManifest = ClientManifest) /\ NoPermanentProtocolBlock) =>
    []((partB \in {"valid", "transient"}) => <>(partB = "settled"))
====
