# headless-sdk-lifecycle Delta Specification

## MODIFIED Requirements

### Requirement: Reactive ObjectReplicaController and clean `@inkade/sdk/offline` retirement
`@inkade/sdk` SHALL slim `ObjectReplicaController` into a zero-DOM pending/conflict telemetry controller (removing unread optimistic/overlay APIs, coordinator `settleOptimisticAliases`, `pendingOverlayCount`, and retired type exports) while keeping `@inkade/sdk/offline` retired and `object-replica.ts` at its `>=85%` mutation floor.

#### Scenario: Legacy `@inkade/sdk/offline` is retired with all callsites migrated and ratchets green
- **WHEN** Clipper, Web, and Mobile build and run unit/mutation/ratchet checks after retiring `packages/sdk/src/offline-queue.ts`
- **THEN** Clipper offline queue policy/tests, Web `document-draft-persistence.ts` (`isRetryableOfflineStatus`), and Web `new-doc-offline-queue.ts` pass all tests without importing `@inkade/sdk/offline`, `scripts/run-mutation-tests.ts` preserves retired entries and `object-replica.ts`'s `>=85%` floor under `check:ratchet-lock`, and `check:knip` reports `0` dead exports

#### Scenario: Optimistic mutations operate without dead overlay writes
- **WHEN** Web and Mobile execute local-first mutations and save lifecycles
- **THEN** zero production code calls unread `optimisticCreate`, `applyPendingOverlay`, `readEntityWithOverlay`, `settleCanonicalId`, or `rollbackOptimistic`, and Mobile document saving leaves zero orphaned memory overlays on error

### Requirement: Unified Cross-Platform Sync Runtime Coordination Without Hydration Drift
Web and Mobile SHALL share a single headless runtime coordinator in `@inkade/sdk` that owns bootstrapping invalidation suppression, outbox refresh coalescing, and write-fence checks via explicit typed wrappers delegating all required and optional store methods rather than runtime prototype mutation (`Object.setPrototypeOf`).

#### Scenario: Bootstrapping on Web and Mobile suppresses redundant coarse invalidations identically
- **WHEN** a fresh or reset replica runs multi-page bootstrap sync on either Web or Mobile
- **THEN** per-page replica writes during bootstrapping do not trigger coarse `sync_engine_state` or per-page full-cache refetch storms, and exactly one coalesced hydration runs once the sync cycle settles

#### Scenario: Stale session generation or revoked namespace blocks coordinator writes
- **WHEN** a delayed sync callback or outbox refresh fires after workspace switch, sign-out, or token revocation on Web or Mobile
- **THEN** the coordinator rejects stale-generation writes and skips mutating the new session's query cache

#### Scenario: Outbox writes coalesce cleanly via explicit typed wrappers without prototype mutation
- **WHEN** Web or Mobile enqueues outbox mutations or invokes optional replica methods (`hasAnyEntities`, `queryEntitiesByAst`, `getEntitiesByKeys`) through the shared sync runtime coordinator
- **THEN** store interception operates through explicit typed delegation with zero `Object.setPrototypeOf` calls while preserving pending/conflict telemetry and full store behavior

## ADDED Requirements

### Requirement: Leader-Scoped Realtime Storm Suppression During Burst Mutations
Realtime SSE storm suppression SHALL check that SyncEngine is bootstrapped, online, unblocked, acting as leader (`isLeader === true`), and in a healthy writable `SyncEnginePhase` (`idle` or `syncing`) independently of `pendingCatchupPull`, while Follower, `bootstrapping`, `offline`, `paused_session_expired`, `revoked`, and `degraded_quota` states keep receiving query cache updates.

#### Scenario: Leader tab coalesces burst entity changes while Follower, paused, and quota-degraded tabs never stall
- **WHEN** five `entity.changed` events for Sync V3 covered entities arrive within 50ms on a Leader tab in `idle` or `syncing` phase, or arrive on a Follower tab (`isLeader === false`) or a tab in `bootstrapping`/`paused_session_expired`/`revoked`/`degraded_quota` phase
- **THEN** the Leader tab coalesces all five events into a single debounced `triggerPoke()` pull without coarse invalidation storms (keeping `isRealtimeReplicaFresh` false until pull settles), while Follower and non-coalescing phase tabs never drop updates silently
