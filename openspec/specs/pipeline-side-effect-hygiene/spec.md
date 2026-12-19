# pipeline-side-effect-hygiene Specification

## Purpose

Eliminates post-V3.1 server pipeline side-effect leaks by deferring legacy service SSE, reindex, and disk-purge actions into `PostCommitQueue`, honoring `suppressAudit` in `runAuditedUseCase`, preserving committed chunk attachments on import failure, closing remaining route bypasses, and invalidating `spaceTreeCache` safely on commit and rollback.

## Requirements

### Requirement: Effects follow the complete transaction ancestry
The pipeline SHALL isolate preparation and every transaction frame, including raw savepoints, nested commands, groups and bulk chunks, independently of who supplied the queue.

#### Scenario: A parent catches a failed sweep and successfully rebinds a file
- **WHEN** a sweep queues physical deletion, its savepoint rolls back, and the parent binds that attachment and commits
- **THEN** the binding and original downloadable bytes survive; only successful sibling effects run, once, in order, outside the transaction
- **AND** rollback of a middle savepoint cancels a previously released child, and a failed prepare leaves an existing batch untouched

#### Scenario: A write claims an unowned wake
- **WHEN** a full update, section patch or outline edit claims a pending wake in a command that subsequently rolls back
- **THEN** the wake stays unclaimed and neither waiters nor SSE nor reindex receive the aborted change
- **AND** a successful retry commits the claim and only then notifies subscribers once

### Requirement: Staged sync bodies never require file I/O inside a write transaction
Sync Push SHALL read and verify incoming staged content before acquiring the SQLite write lock and retain serialized checks for replay, aliases, scope and version.

#### Scenario: A staged create and update target the same document
- **WHEN** a group creates and updates a document using staged bodies, then a duplicate arrives after the staged bytes expire
- **THEN** both reads occur outside the transaction, the final content matches the update, and the duplicate replays without reading the file again
- **AND** missing or corrupt non-replay content rejects one standalone item or rolls back its whole group without cancelling unrelated successful items

### Requirement: Post-commit deferral of service SSE, reindex, and purge side effects
All write services invoked under `CommandPipeline` transactions SHALL defer SSE, `onDocumentChanged`, subscriber revocation, wake `rateLimiter`/`notifyWaiters`, Cron changes, and disk/Orama cleanup onto `ctx.postCommit`, execute HTTP/DNS/LLM/long-poll/hash I/O strictly outside `BEGIN IMMEDIATE`, and emit zero duplicate or rolled-back effects.

#### Scenario: Briefing, PDF, Ingest, and Sync Push commands emit single post-commit SSE and reindex with zero rollback leakage
- **WHEN** `briefing`, `pdf`, `ingest`, or `sync` creates or updates documents or daily outlines through `CommandPipeline`
- **THEN** each committed document emits at most one SSE event and one `onDocumentChanged` reindex after commit (preserving full revision diff audit, backlinks, unread flags, and wake claiming on REST document writes)
- **AND** if a later step in the transaction or hard-delete throws and rolls back, zero SSE events, reindex calls, or disk/Orama deletions occur

### Requirement: Strict `suppressAudit` enforcement preventing Sync Push audit pollution
`runAuditedUseCase` SHALL skip persisting audit rows in both success and error branches whenever `execCtx.suppressAudit === true`, ensuring Sync Push mutations (including replays and rejections) never emit spurious `sync.push_mutation` rows in `audit_logs`.

#### Scenario: Sync Push batch with applied, replayed, and rejected items writes zero spurious audit rows
- **WHEN** `SyncPushService` processes a mixed batch of applied, idempotent-replay, and rejected mutations through `CommandPipeline`
- **THEN** `audit_logs` records zero `sync.push_mutation` rows while normal REST and MCP mutations continue auditing identically

### Requirement: Safe partial-chunk import cleanup and full write-ingress pipeline coverage
Import Hub SHALL NOT delete disk blobs belonging to committed chunks on later failure, SHALL preflight `overwrite` targets and use transactional `ProseTreeStore.restoreDocumentCreatedAt`, and all remaining write routes (`briefings`, `calendar`, `ingest-feeds-webhooks`, `ai`, `account`, `workspaces`, `clips`, `wake/poll`, `search/reindex`), `command-pipeline.ts` boundary helpers, and commit/rollback `spaceTreeCache` invalidation SHALL enforce strict isolation.

#### Scenario: Partial chunk failure in Import Hub preserves committed chunk attachments
- **WHEN** an import run commits chunk 1 (with attachments) and fails on chunk 2 or link rebinding
- **THEN** blobs referenced by chunk 1 remain intact on disk and downloadable, while `scope-preflight` blocks unauthorized `overwrite` targets before any chunk commits

#### Scenario: Rolled-back space mutation invalidates `spaceTreeCache` cleanly
- **WHEN** a transaction mutates a space and subsequently rolls back
- **THEN** `spaceTreeCache` is invalidated on rollback so no concurrent reader observes uncommitted space state

### Requirement: Rejection-Isolated Realtime Hub Dispatch
Server realtime event publication SHALL catch and log any asynchronous failure during workspace space resolution or subscriber delivery so a transient read or stream error never escapes as an unhandled promise rejection.

#### Scenario: Workspace space lookup fails during SSE event publication
- **WHEN** a server command publishes an event to active SSE subscribers and resolving workspace spaces throws a transient database or I/O error
- **THEN** the server logs the dispatch failure cleanly, keeps the process alive, and continues serving subsequent REST, MCP, and SSE requests without exiting

### Requirement: Guaranteed Post-Commit Flushing and Blob Cleanup on Partial Sync Push Failure
Batch sync push execution SHALL run `ensureWorkspaceState`, `sync.poke` enqueue, `batchQueue.flush(logger)`, and `releaseConsumedAssembledBlobs` inside isolated `finally` blocks whenever at least one unit committed, without masking the original batch failure error.

#### Scenario: Later unit throws after earlier units commit in the same sync push batch
- **WHEN** a sync push batch commits units 1 through `k` (including staged >400KB bodies) to SQLite and unit `k+1` throws an unexpected server error
- **THEN** `sync.poke`, document indexing notifications, and consumed staged-blob cleanup still execute for units 1 through `k`, any secondary cleanup error is logged without masking the original error, and the original batch error propagates cleanly

### Requirement: Transactional Principal Audit Durability
Mutating commands under `CommandPipeline` (single, group, bulk-chunked, and MCP write handlers including `clip_url` and `poll_wake_events`, excluding replays and `suppressAudit`) SHALL persist their principal audit row atomically inside `kernel.withTx` (never auditing inside `prepare`), while non-tx denied/error audit failures SHALL emit alerts without masking the primary error.

#### Scenario: Committed mutation and MCP write handlers cannot lose or double-write principal audit rows
- **WHEN** a mutating REST or MCP command (including lock-free `clip_url` via `prepareClipIngest`/`commitClipIngest` or `poll_wake_events` via read-only `waitForWakeCandidatesOp` + transactional `pollWakeEventsOp`) commits under `CommandPipeline` without `suppressAudit` and audit persistence throws inside `kernel.withTx`, or an idempotent replay or denied request executes
- **THEN** `prepare` performs zero DB writes and never writes an allowed audit row before commit, an in-transaction audit failure rolls back both the business write and audit row cleanly without `runAuditedUseCase` emitting a duplicate fallback row, replays skip duplicate outcomes, and denied-path audit errors emit a structured alert while still throwing the original error
