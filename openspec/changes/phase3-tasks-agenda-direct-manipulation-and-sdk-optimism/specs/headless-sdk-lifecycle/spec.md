# Spec Delta

## ADDED Requirements

### Requirement: Single-Source SDK Optimistic Task Mutations and Calendar Cascade Refresh
All task optimistic updates (create, patch, complete, batch update, delete) SHALL live exclusively inside `@inkade/sdk` (`useLocalFirstTaskMutations` including `!syncCtx?.engine` online fallback, `packages/sdk/src/react/mutations/tasks.ts`, and `syncTaskCachesFromReplica` cascading `calendarEvents` caches), prohibiting duplicate UI-layer optimistic arrays and running recurring-task `syncNow()` non-blockingly after upfront `markRecentlyCompleted`.

#### Scenario: Completing or updating a task over slow remote or offline-disabled transport
- **WHEN** a user toggles completion, renames, or updates priority on a task when `!syncCtx?.engine` or under delayed remote RTT
- **THEN** `onMutate` updates task and `calendarEvents` caches immediately without waiting for network roundtrip, and `syncNow()` for recurring tasks executes asynchronously in the background

#### Scenario: Optimistic task mutation fails on server rejection
- **WHEN** an optimistic `useLocalFirstTaskMutations` or `useUpdateTaskMutation` HTTP request fails or returns `409 Conflict`
- **THEN** `onError` deterministically rolls back the patched task and `calendarEvents` query caches to their exact pre-mutation snapshot
