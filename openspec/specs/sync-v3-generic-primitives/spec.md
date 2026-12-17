# sync-v3-generic-primitives Specification

## Purpose

Preserves mutation semantics and protects pending local work via a permanent fail-closed protocol-mismatch guard, including open-object reconciliation, protected fields, and formal safety checks.

## Requirements

### Requirement: Type-safe Sync V3 operations with protected-field matrix
Sync V3 SHALL cover every existing operation with typed families or explicit typed domain commands, preserving preconditions, dependency ordering, conflicts, idempotency, authorization and undo. The wire binding SHALL be `object_blob`. The number of families is not an acceptance criterion.

#### Scenario: Built-in and custom objects sync with compile-time and runtime safety
- **WHEN** a client enqueues offline `object.upsert`, `object.patch`, `relation.mutate`, `prose.patch`, and `outline.batch` mutations covering tasks, documents, outlines, and `custom:media_asset` objects
- **THEN** TypeScript enforces exact typed payload contracts for all 27 built-in `CoreEntityType` definitions (`18` Class A + `8` Class B = `26` sync entities + `1` non-sync core type, verified by a negative compile test) while allowing validated open fields for `custom:media_asset`
- **AND** any client attempt to forge `trustTier`, `visibility: "system_hidden"`, `ownerAttestedHash`, `syncSeq`, `sequenceNumber`, or `built_in: true` via generic primitives is rejected fail-closed by the server

#### Scenario: Relation mutation enforces dual-end authorization and post-alias re-authorization
- **WHEN** a client submits `relation.mutate` linking or binding across entities (including after client-ID alias rewrite)
- **THEN** the server re-authorizes both source and target entities (and `assertCanBindExistingAttachment` for `object_blob`) against the resolved canonical IDs before committing

### Requirement: Fail-closed protocol-mismatch guard and lossless offline editing
The sync runtime SHALL fail closed instead of silently dead-lettering unrecognized pending local work on protocol mismatch, and SHALL preserve distinct prose and tree semantics including attachment dependencies, replay, and conflict resolution.

#### Scenario: Protocol mismatch with unpushed local work blocks activation instead of dead-lettering
- **WHEN** a client starts on a new sync protocol while any active or inactive local namespace still contains unrecognized pending mutations, conflicts, drafts, or unuploaded blobs
- **THEN** startup blocks sync activation fail-closed, leaves local storage untouched without converting pending records into non-retryable `LEGACY_OP_DROPPED` dead letters, and exposes a recovery state to sync on the prior version or export an escape bundle
- **AND** once pending work is drained (or explicitly discarded), only the disposable replica zone resets and syncs cleanly on V3

#### Scenario: Divergent offline changes and staged bodies
- **WHEN** inline and staged updates supply a base version, base hash, attachment references and exactly one body representation, or two devices edit the same tree
- **THEN** the same bytes yield equivalent revisions and bindings, missing ancestors surface a conflict, and stable node identities survive edits and replay
- **AND** corrupt content rejects only its independent unit or rolls back the complete atomic group

### Requirement: Concrete custom-object CVR, checksums, and non-drifting workspaceSchemaVersion
Bootstrap (keyset-ordered by `(dependencyTier, entityType, entityId)` with tier-aware resume), paginated delta, Mode C CVR (uncapped root groups, preserving `rebootstrapRequired` on `allowedTrustTiers` scope change to prevent `entity_comment` leaks), and 64-bucket checksum repair SHALL cover static `object_type` and concrete `custom:*` objects without folding dynamic `custom:*` types into `ENTITY_TYPE_MANIFEST_HASH`, using `workspaceSchemaVersion` to prevent reset loops.

#### Scenario: Creating and deleting 100 custom object types passes CVR without manifest reset
- **WHEN** an admin creates and later deletes 100 `custom:*` object types while clients run bootstrap, delta, and CVR sync
- **THEN** `ENTITY_TYPE_MANIFEST_HASH` remains unchanged, `workspaceSchemaVersion` increments cleanly, `syncPullCvrRootsSchema` and `pullCursorSchema` accept all 100+ custom types without hitting a 50-root cap, and synced clients never trigger self-heal resets

#### Scenario: Narrowed scope evicts concrete custom objects and low-trust comments safely
- **WHEN** a scoped token loses access to a space, tag, or `allowedTrustTiers` slice containing `custom:invoice` objects or `agent_authored` comments on high-trust documents
- **THEN** Mode C CVR reconciles `spaceIds`/`tagAllowlist`/`allowedEntityTypes` by concrete `(scopeRootType, scopeRootId)` deleting every revoked `custom:invoice` row and cascade child, and `allowedTrustTiers` scope changes trigger `rebootstrapRequired` so zero low-trust `entity_comment` or `custom:*` rows leak in the local replica

### Requirement: Universal emitter cutover across Web, Mobile, Desktop, and Clipper
All workspace sync emitters—including `packages/sdk`, `apps/web`, `apps/mobile`, `apps/desktop/src/migration/**` (`tiers-{core,work,detail,kernel,class-b}`, `pull`, `push`, `reconcile`, `remap-collisions`), and `apps/clipper/src/core/**`—SHALL emit exclusively Sync V3 primitives while keeping `protocol-lite.ts` zero-Zod and within Clipper's bundle budgets.

#### Scenario: Clipper and Desktop migration operate exclusively on Sync V3 primitives
- **WHEN** Clipper pushes offline clips/highlights and Desktop migrates a workspace containing built-in entities, `object_types`, and `custom:*` objects
- **THEN** both emit only Sync V3 primitives, Clipper stays within its `content-loader.js <= 15KB` budget, and Desktop passes post-migration checksum reconciliation with zero drift

### Requirement: TLA+ and TLC formal proof of 12 Sync V3 safety invariants
`SyncProtocol.tla` SHALL model Sync V3 generic primitives, concrete `custom:*` CVR roots, dynamic type creation/deletion (`workspaceSchemaVersion`), and tag/trust-tier scope revocation, and SHALL pass exhaustive TLC verification with zero invariant violations and zero deadlocks across all 9 existing invariants plus `NoCustomRootOmissionLeak`, `NoDynamicTypeResetLoop`, and `NoTagTrustRevocationLeak`.

#### Scenario: TLC verifies all 12 safety invariants with zero violations and zero deadlocks
- **WHEN** TLC executes via `/statechart` against the updated `SyncProtocol.tla` and `SyncProtocol.cfg`
- **THEN** all 12 unconditional safety invariants hold across every reachable state with zero deadlocks

### Requirement: Protected Token Ownership Field and Sync V3 Delegation Parity
`created_by_token_id` and `createdByTokenId` SHALL be enforced as protected server-managed fields rejected fail-closed by Sync V3 validation, and Sync V3 `thread_binding` mutations transitioning a delegated task binding into `running` SHALL execute the shared atomic task-promotion and `cancelRevertStatusId` update in the same transaction.

#### Scenario: Sync client attempts to forge token ownership on thread_binding
- **WHEN** a sync client pushes an `object.upsert`, `object.patch`, or `relation.mutate` (`thread_binding`) payload containing `created_by_token_id` or `createdByTokenId`
- **THEN** Sync V3 validation rejects the mutation fail-closed as a protected server-managed field

#### Scenario: Sync V3 pushes a running thread_binding update for a delegated task
- **WHEN** an authorized sync push updates or upserts a task's delegated `thread_binding` into `status = "running"` from `queued`
- **THEN** the server invokes the shared transactional task-promotion helper inside the sync transaction, atomically advancing an eligible task to `started` and recording `cancelRevertStatusId`
