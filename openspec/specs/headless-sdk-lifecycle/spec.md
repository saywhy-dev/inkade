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
`@inkade/sdk` SHALL provide a zero-DOM `DraftSafetyController` managing dirty state, debounced durable draft persistence, immediate flush on platform suspend (`pagehide`/`visibilitychange` on Web, `AppState` on Mobile), and crash-draft recovery across Web and Mobile.

#### Scenario: Platform suspend drains dirty draft durably before suspension on Web and Mobile
- **WHEN** a user edits a document or object offline and triggers `visibilitychange`/`pagehide` on Web or `AppState` backgrounding on Mobile
- **THEN** the client immediately requests durable flush, restores the last acknowledged draft after restart and never reports unacknowledged text as saved, even if suspension prevents the callback from completing

### Requirement: Reactive ObjectReplicaController and clean `@inkade/sdk/offline` retirement
`@inkade/sdk` SHALL provide a zero-DOM `ObjectReplicaController` coordinating optimistic creates, settlement ID replacement, and query invalidations, while migrating all four `@inkade/sdk/offline` callsites (Web `document-draft-persistence.ts`/`new-doc-draft.ts` and Clipper `offline-queue-policy.ts`/`offline-queue.test.ts`) to targeted modules, deleting `packages/sdk/src/offline-queue*`, and retiring its mutation target under `check:ratchet-lock`.

#### Scenario: Legacy `@inkade/sdk/offline` is retired with all callsites migrated and ratchets green
- **WHEN** Clipper, Web, and Mobile build and run unit/mutation/ratchet checks after retiring `packages/sdk/src/offline-queue.ts`
- **THEN** Clipper offline queue policy/tests, Web `document-draft-persistence.ts` (`isRetryableOfflineStatus`), and Web `new-doc-offline-queue.ts` pass all tests without importing `@inkade/sdk/offline`, `scripts/run-mutation-tests.ts` marks `offline-queue.ts` `retired: true` and tests `session-lifecycle.ts` at `>= 85%`, and `check:ratchet-lock` + `check:knip` pass

### Requirement: Single-Source SDK Optimistic Task Mutations and Calendar Cascade Refresh
All task optimistic updates (create, patch, complete, batch update, delete) SHALL live exclusively inside `@inkade/sdk` (`useLocalFirstTaskMutations` including `!syncCtx?.engine` online fallback, `packages/sdk/src/react/mutations/tasks.ts`, and `syncTaskCachesFromReplica` cascading `calendarEvents` caches), prohibiting duplicate UI-layer optimistic arrays and running recurring-task `syncNow()` non-blockingly after upfront `markRecentlyCompleted`.

#### Scenario: Completing or updating a task over slow remote or offline-disabled transport
- **WHEN** a user toggles completion, renames, or updates priority on a task when `!syncCtx?.engine` or under delayed remote RTT
- **THEN** `onMutate` updates task and `calendarEvents` caches immediately without waiting for network roundtrip, and `syncNow()` for recurring tasks executes asynchronously in the background

#### Scenario: Optimistic task mutation fails on server rejection
- **WHEN** an optimistic `useLocalFirstTaskMutations` or `useUpdateTaskMutation` HTTP request fails or returns `409 Conflict`
- **THEN** `onError` deterministically rolls back the patched task and `calendarEvents` query caches to their exact pre-mutation snapshot
