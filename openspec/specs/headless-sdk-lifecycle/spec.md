# headless-sdk-lifecycle Specification

## Purpose

Centralizes cross-platform session exit protection, fenced forced-revocation physical wipes, draft crash safety, and reactive local replica state machines into zero-DOM headless controllers inside `@inkade/sdk`, eliminating Web-versus-Mobile safety divergence and retiring legacy `@inkade/sdk/offline`.

## Requirements

### Requirement: Single fail-closed SessionLifecycleController with fenced physical revocation wipes
Web and Mobile SHALL share a zero-DOM session controller that freezes new writes before flushing and inspecting all namespaces. Only an explicit current-session revocation SHALL trigger forced cleanup, including at cold start. A failed inspection SHALL block destructive exit even if a discard was previously confirmed.

#### Scenario: Expiry, denial and stale responses do not destroy unsent work
- **WHEN** a client encounters a plain 401, a single-resource 403 or a delayed response from a prior account
- **THEN** it respectively pauses sync until reauthentication, enforces the resource denial, or ignores the stale event without clearing unrelated storage or replaying work under a different identity

#### Scenario: Unsynced local mutation or inspection failure blocks voluntary sign-out identically on Web and Mobile
- **WHEN** a user initiates sign-out on either Web or Mobile while any local namespace holds pending mutations, conflicts, dead letters, staged attachments, or unresolved merge reviews, or when store inspection throws
- **THEN** `SessionLifecycleController` freezes writes, refuses to revoke credentials or delete local databases, and exposes a structured blocked risk report until sync clears or the user explicitly authorizes discard

#### Scenario: Forced token revocation fences peer tabs and physically erases local storage without swallowing errors
- **WHEN** the server returns `401 TOKEN_REVOKED` or forced revocation while a peer tab or background sync is active on Web or Mobile
- **THEN** the controller fences peers, closes native readers and handles, removes the revoked replica, caches, credentials and database sidecars, and keeps failed cleanup inaccessible and retryable without reporting success
- **AND** only separately attributable personal unsent drafts are recoverable by the original owner; neither restricted source content, cached attachments, credentials nor another account's data are included

### Requirement: Unified DraftSafetyController with platform lifecycle hooks
`@inkade/sdk` SHALL provide a zero-DOM `DraftSafetyController` managing dirty state, 400ms debounced durable draft persistence during active editing on both Web and Mobile (with mount-isolated crash recovery and save-signature-matched cleanup), immediate flush on platform suspend (`pagehide`/`visibilitychange`, document switch, or `AppState`), and crash-draft recovery.

#### Scenario: Abrupt browser crash recovers debounced drafts without replaying live edits or deleting crash drafts on mount
- **WHEN** a Web user edits an article and the tab crashes 700ms after typing (after editor serialization and 400ms draft debounce), OR a `doc` query refreshes during live editing, OR a document mounts cleanly with a pre-existing crash draft
- **THEN** live `doc` refreshes never trigger `replayPersistedEmergencyDraft` on current-mount edits, initial mount clean state preserves pre-existing crash drafts for recovery, abrupt crash restores the persisted draft on reopen, and authoritative save clears persisted drafts only when content signatures match

#### Scenario: Platform suspend drains dirty draft durably before suspension on Web and Mobile
- **WHEN** a user edits a document or object offline and triggers `visibilitychange`/`pagehide`/unmount on Web or `AppState` backgrounding on Mobile
- **THEN** the client immediately requests durable flush, restores the last acknowledged draft after restart and never reports unacknowledged text as saved, even if suspension prevents the callback from completing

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

### Requirement: Isolated Stable Sync Handle and Volatile Sync State Subscriptions
The SDK React sync provider SHALL separate stable runtime handles from volatile sync snapshots—migrating `SyncReplicaQueryContext` and direct `.syncState` callers onto state hooks—and Web `WebSyncProvider` SHALL split `useWebSyncActions` from `useWebSyncSnapshot` so data consumers avoid sync-tick re-renders.

#### Scenario: Sync phase and counter ticks do not re-render data-only consumers
- **WHEN** the sync engine transitions across `syncing`, `idle`, `pendingCount`, or `lastSeq` updates
- **THEN** components that only read entity queries or stable sync handles experience zero Context-triggered re-renders, while explicit sync-status indicators still update reactively

#### Scenario: Missing sync provider falls back cleanly to online direct mode
- **WHEN** an SDK query or mutation hook mounts outside a sync provider (including Clipper, Desktop migration shell, or external hosts) or while local storage is degraded
- **THEN** stable handle selectors return `null` without throwing, and hooks fall back cleanly to online client execution

### Requirement: Delta-Driven Active-Observer Hydration with Zero-Cost Inactive Cache Invalidation
`SyncEngine` SHALL emit entity deltas via a single read-only proxy on `ctx.replicaStore` inside `createEngineContext` without changing protocol transitions, and hydration SHALL refresh only matching active observers from SQLite while marking matching inactive cached queries stale via `invalidateQueries({ queryKey, refetchType: "none" })`.

#### Scenario: Incremental sync updates active queries and marks unmounted cached routes stale at zero RPC cost
- **WHEN** a sync pull, rebase, conflict resolution, dead-letter discard, checksum repair, or quota eviction modifies 2 documents and 1 task in a workspace with 1,000 documents and 500 tasks while the `/tasks` route is unmounted (inactive cache entry present)
- **THEN** replica hydration reads only the affected active queries from SQLite rather than looping over all workspace documents or scanning 15 non-document tables
- **AND** matching inactive cached queries (such as `inkadeQueryKeys.tasks(...)`) are synchronously invalidated with `refetchType: "none"` (zero SQLite RPC and zero HTTP) so returning to `/tasks` immediately reads fresh data from the local SQLite replica

#### Scenario: Replica reset or scope-shrink tombstone cleans up evicted active and inactive caches
- **WHEN** a sync cycle performs a full replica reset or receives a cascade delete for a space or document currently held in cache
- **THEN** the delta carries the reset or deleted entity references, reconciling active caches and marking inactive affected caches stale without leaving deleted entities visible

### Requirement: Online Replica-First Reads with Realtime-Driven Freshness and Lazy Secondary Queries
When `isRealtimeReplicaFresh` holds (bootstrapped, realtime connected, no pending reconnect/resume catch-up pull, no protocol mismatch), whitelisted Sync V3 core entity queries SHALL serve from local SQLite with dynamic `staleTime: Infinity`, while non-synced derived endpoints stay remote and document secondary queries remain disabled until opened.

#### Scenario: Navigating across views and opening documents reads locally in single-digit milliseconds without stale reconnect reads
- **WHEN** a user with `isRealtimeReplicaFresh === true` switches between Library, Tasks, Daily, Spaces, and Document views after more than 15 seconds have elapsed
- **THEN** whitelisted core document, outline, task, project, space, and comment queries resolve directly from the local SQLite replica without firing redundant online HTTP refetches, and opening a document does not eagerly fetch revisions, share links, backlinks, related documents, templates, or Mobile workspace document pools until the corresponding panel/drawer opens
- **AND** if the client just reconnected SSE or resumed Mobile from background and the catch-up delta pull has not yet settled, `isRealtimeReplicaFresh` remains `false` until that pull settles so navigation never reads pre-gap stale replica state

#### Scenario: Authoritative server errors, unbootstrapped replicas, and non-synced derived endpoints never mask failures
- **WHEN** the replica has not completed bootstrap, a requested entity is missing locally, a query targets a non-synced derived endpoint (`workspaceSummary`, `calendarEvents`, `revisions`, `backlinks`, `relatedDocuments`, `audit`), or an online request returns `401`, `403`, or `404`
- **THEN** the query fetches from the remote API and surfaces authoritative `4xx`/`5xx` responses directly instead of masking permission denials with stale local data or locking `{ updatedAt: 0 }` pre-bootstrap primers under `staleTime: Infinity`

### Requirement: Foreground-Adaptive Realtime Sync Wakeup on Mobile
Mobile SHALL subscribe to the shared realtime event stream while the application is active and connected so cross-device mutations trigger near-instant delta sync and keep online Replica-First caches fresh, while disconnecting on backgrounding to preserve battery.

#### Scenario: Remote edit propagates to active Mobile session without waiting for fallback poll
- **WHEN** a document or task is edited on Web while Mobile is open in the foreground
- **THEN** Mobile receives the realtime event or `sync.poke` signal, triggers a coalesced delta pull within sub-second latency, and updates active native views (and marks inactive caches stale) via delta hydration without firing redundant 24-key coarse SSE invalidations

#### Scenario: Backgrounding pauses realtime stream and foreground resume reconciles missed deltas
- **WHEN** the Mobile app transitions to background or inactive state and later returns to active foreground
- **THEN** the realtime stream closes immediately upon backgrounding, and returning to foreground reconnects with `Last-Event-ID` preservation, marks `isRealtimeReplicaFresh` pending until the immediate catch-up delta pull finishes, and then resumes online Replica-First serving

### Requirement: Synchronous Optimistic Write Convergence for Non-Task Core Mutations
Local-first non-task SDK mutations (document metadata, trash/restore, daily append, entity comments) SHALL apply synchronous `onMutate` optimistic updates sharing deterministic IDs via `WeakMap`, patching list `DocumentSummary` entries safely without polluting uncached details, and rolling back or converging deterministically on error or `409`.

#### Scenario: Pinning, tagging, triaging, or commenting updates UI in the same frame without ID split-brain
- **WHEN** a user pins a document from a list view (where full `DocumentRecord` is not yet cached), toggles tags, marks an inbox item read/archived, appends a daily bullet, or submits a comment on Web or Mobile
- **THEN** the active detail or list `DocumentSummary` cache reflects the change synchronously in `onMutate` using the exact deterministic ID reused by `mutationFn` via `WeakMap` (never polluting an uncached `document(id)` entry with a partial summary)

#### Scenario: Partial metadata patch preserves omitted fields and rolls back cleanly on 409 conflict
- **WHEN** a partial document metadata patch specifies only `pinned: true` (omitting `title`, `tags`, and `properties`) and the server rejects with `409 VERSION_CONFLICT` or `403 FORBIDDEN`
- **THEN** optimistic caching preserves all omitted fields intact, and upon rejection `onError` rolls back the optimistic snapshot or converges to the authoritative server document without corrupting unaffected fields

### Requirement: Single-Source SDK Optimistic Task Mutations and Calendar Cascade Refresh
All task optimistic updates (create, patch, complete, batch update, delete) SHALL live exclusively inside `@inkade/sdk` (`useLocalFirstTaskMutations` including `!syncCtx?.engine` online fallback, `packages/sdk/src/react/mutations/tasks.ts`, and `syncTaskCachesFromReplica` cascading `calendarEvents` caches), prohibiting duplicate UI-layer optimistic arrays and running recurring-task `syncNow()` non-blockingly after upfront `markRecentlyCompleted`.

#### Scenario: Completing or updating a task over slow remote or offline-disabled transport
- **WHEN** a user toggles completion, renames, or updates priority on a task when `!syncCtx?.engine` or under delayed remote RTT
- **THEN** `onMutate` updates task and `calendarEvents` caches immediately without waiting for network roundtrip, and `syncNow()` for recurring tasks executes asynchronously in the background

#### Scenario: Optimistic task mutation fails on server rejection
- **WHEN** an optimistic `useLocalFirstTaskMutations` or `useUpdateTaskMutation` HTTP request fails or returns `409 Conflict`
- **THEN** `onError` deterministically rolls back the patched task and `calendarEvents` query caches to their exact pre-mutation snapshot

### Requirement: Leader-Scoped Realtime Storm Suppression During Burst Mutations
Realtime SSE storm suppression SHALL check that SyncEngine is bootstrapped, online, unblocked, acting as leader (`isLeader === true`), and in a healthy writable `SyncEnginePhase` (`idle` or `syncing`) independently of `pendingCatchupPull`, while Follower, `bootstrapping`, `offline`, `paused_session_expired`, `revoked`, and `degraded_quota` states keep receiving query cache updates.

#### Scenario: Leader tab coalesces burst entity changes while Follower, paused, and quota-degraded tabs never stall
- **WHEN** five `entity.changed` events for Sync V3 covered entities arrive within 50ms on a Leader tab in `idle` or `syncing` phase, or arrive on a Follower tab (`isLeader === false`) or a tab in `bootstrapping`/`paused_session_expired`/`revoked`/`degraded_quota` phase
- **THEN** the Leader tab coalesces all five events into a single debounced `triggerPoke()` pull without coarse invalidation storms (keeping `isRealtimeReplicaFresh` false until pull settles), while Follower and non-coalescing phase tabs never drop updates silently
