# pipeline-side-effect-hygiene Delta Specification

## ADDED Requirements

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
