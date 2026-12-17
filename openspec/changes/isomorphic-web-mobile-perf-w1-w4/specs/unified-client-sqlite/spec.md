# Spec Delta

## ADDED Requirements

### Requirement: Cross-Platform Atomic Batch Execution in Unified Client SQLite
The unified SQLite executor contract SHALL support parameterized batch execution across Web Worker and Mobile `expo-sqlite`, distinguishing top-level atomic `executor.batch` from active-transaction `tx.batch` (which reuses the existing `txId`/`txn` without nested transactions or lock re-entry) and tracking `batch` inside `wrapManagedSqliteExecutor`.

#### Scenario: Multi-statement replica and outbox writes execute inside an active transaction without deadlocking
- **WHEN** `SqliteReplicaStore.applyEntriesMonotonic` runs inside `runInSqliteTransaction` and submits a batch of parameterized `UPSERT`/tag/property/FTS statements via `tx.batch` on Web or Mobile
- **THEN** Web transmits the batch with the active `txId` in one Worker `postMessage` round-trip directly into `activeTx` without re-entering `enqueueExclusive` or opening a nested transaction, and Mobile executes the statements sequentially on the active `txn` without re-entering `withExclusiveTransactionAsync`, returning per-statement results in exact input order

#### Scenario: Top-level atomic batch rolls back cleanly on mid-batch error and preserves close safety
- **WHEN** a top-level `executor.batch` call encounters a SQL syntax, constraint, or abort error mid-batch (or races with Mobile database close)
- **THEN** the entire batch rolls back with zero partial writes persisted to SQLite, `wrapManagedSqliteExecutor` accounts for in-flight `batch` operations before closing, subsequent queued operations remain unblocked, and callers receive a structured error without deadlocking

### Requirement: Single-SQL Enriched Local FTS5 Search Eliminating N+1 Entity Lookups
The SQLite FTS5 index SHALL expose `searchEnriched` joining `local_replica_fts` with `local_replica_entities` in one SQL query—projecting all display columns strictly from `local_replica_entities` while excluding trashed/`system_hidden` rows and honoring scope/kind/tag filters—plus O(1) `hasAnyEntities` existence checks.

#### Scenario: Local FTS5 query returns enriched document metadata from entity columns in a single SQL statement
- **WHEN** Web or Mobile executes `searchEnriched` matching 20 documents in `local_replica_fts`
- **THEN** the search resolves clean canonical display metadata (`title`, `slug`, `kind`, `excerpt`, `tags`, `spaceId`, `updatedAt`) from `local_replica_entities` in a single `JOIN` query without issuing N follow-up per-document `getEntity` round-trips or leaking FTS-augmented CJK/tokenization text
- **AND** `trashed_at IS NOT NULL` or `visibility = 'system_hidden'` rows are excluded directly in SQL

#### Scenario: Empty, aborted, or empty-space-scope search fails closed without full-table scan
- **WHEN** the caller passes an aborted `AbortSignal`, an empty `spaceIds: []` scope intersection, or a punctuation-only query with no FTS tokens, or checks whether local synced entities exist
- **THEN** the search immediately rejects on abort or returns `[]` on empty scope/tokens without executing a full-table replica scan, and empty-replica detection uses O(1) `SELECT 1 ... LIMIT 1` (`hasAnyEntities`) instead of listing all workspace entities
