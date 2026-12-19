# pipeline-side-effect-hygiene Delta Specification

## ADDED Requirements

### Requirement: Transactional Principal Audit Durability
Mutating commands under `CommandPipeline` (single, group, bulk-chunked, and MCP write handlers including `clip_url` and `poll_wake_events`, excluding replays and `suppressAudit`) SHALL persist their principal audit row atomically inside `kernel.withTx` (never auditing inside `prepare`), while non-tx denied/error audit failures SHALL emit alerts without masking the primary error.

#### Scenario: Committed mutation and MCP write handlers cannot lose or double-write principal audit rows
- **WHEN** a mutating REST or MCP command (including lock-free `clip_url` via `prepareClipIngest`/`commitClipIngest` or `poll_wake_events` via read-only `waitForWakeCandidatesOp` + transactional `pollWakeEventsOp`) commits under `CommandPipeline` without `suppressAudit` and audit persistence throws inside `kernel.withTx`, or an idempotent replay or denied request executes
- **THEN** `prepare` performs zero DB writes and never writes an allowed audit row before commit, an in-transaction audit failure rolls back both the business write and audit row cleanly without `runAuditedUseCase` emitting a duplicate fallback row, replays skip duplicate outcomes, and denied-path audit errors emit a structured alert while still throwing the original error
