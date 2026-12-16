# db-kernel Specification

## Purpose

Provides a concrete SQLite-only database kernel organized into seven cohesive domain stores with reentrant transaction coordination, instance-scoped caching, read tuning, slow-transaction observability, and strict transport-versus-service database boundaries.

## Requirements

### Requirement: Concrete SQLite-only database kernel with seven cohesive stores
The database package SHALL expose a concrete SQLite database kernel with transaction coordination (`withTx`, `runAtomic`, `runSyncAtomic`) and seven domain stores (`object`, `work`, `proseTree`, `blob`, `searchRag`, `syncAudit`, `workspaceAuth`) backed by the regenerated single SQLite baseline (`object_types`, `objects`, `blobs`, `blob_derivatives`, `object_blobs`, `pending_blob_unlinks`, specialized tables, 5 guidance triggers, and 10-column `0001_fts5.sql`).

#### Scenario: Kernel initialization exposes all seven domain stores
- **WHEN** the server, seed script, or test harness initializes a SQLite database handle through the database kernel factory
- **THEN** the kernel exposes `object`, `work`, `proseTree`, `blob`, `searchRag`, `syncAudit`, and `workspaceAuth` stores backed by the shared SQLite handle and reentrant transaction runner
- **AND** all existing workspace, space, document, outline, revision, task, project, entity-kernel, attachment/blob, open-object, FTS5, RAG, sync, audit, token, preference, calendar, context-pack, and ingest operations succeed without functional regression

#### Scenario: Phantom multi-dialect and port abstractions are absent
- **WHEN** the database package public exports, repository tree, and Drizzle baseline migrations are inspected
- **THEN** no `"postgres"` storage dialect union, standalone port directory, legacy 37-port repository facade, or retired `entity_roots`/`attachments`/`entity_attachments` tables exist
- **AND** `packages/db/drizzle/0000_enterprise_kernel.sql`, `packages/db/src/migrations-inline.ts`, the 5 guidance trust triggers, and the 10-column `0001_fts5.sql` schema are in SHA-256 parity with `PRAGMA foreign_key_check = 0`

### Requirement: Reentrant transaction and savepoint atomicity
The database kernel SHALL serialize top-level write transactions with `BEGIN IMMEDIATE` and convert nested transaction scopes on the same async execution context into SQLite `SAVEPOINT` frames, rolling back all writes atomically on failure and rejecting detached or thenable synchronous callbacks.

#### Scenario: Nested failure rolls back only the failing savepoint when caught
- **WHEN** an outer transaction executes a nested transaction that throws and the caller catches and handles the nested error
- **THEN** mutations inside the inner savepoint are rolled back while outer transaction mutations remain intact and committable

#### Scenario: Uncaught error rolls back entire transaction
- **WHEN** any write or audit step throws an uncaught error inside a top-level kernel transaction
- **THEN** every table write, FTS5 update, sync changelog entry, and audit record made in that transaction is rolled back atomically

### Requirement: Kernel instance isolation and workspace space-tree cache invalidation
The database kernel SHALL hold all internal caches and metrics strictly per kernel instance with zero module-level mutable singletons, and SHALL invalidate its instance-scoped workspace space-tree cache immediately whenever any space is created, updated, archived, or deleted.

#### Scenario: Concurrent independent kernel instances never leak cached state
- **WHEN** two independent `InkadeDbKernel` instances operate concurrently against separate SQLite databases in the same process
- **THEN** space reads and mutations in one kernel never pollute cached space trees or metrics in the other kernel

#### Scenario: Space mutation invalidates cached workspace space tree immediately
- **WHEN** a space is created, moved, archived, or deleted through the kernel
- **THEN** the next space-tree authorization lookup within the same workspace observes the updated hierarchy without stale parent or archive state

### Requirement: SQLite read tuning and slow-transaction observability
Database initialization SHALL configure safe SQLite read-cache PRAGMAs (`temp_store = MEMORY` and bounded `cache_size`), and kernel initialization SHALL forward transaction latency metrics (`queuedMs`, `txDurationMs`, active command context) to configured slow-transaction hooks and server logging.

#### Scenario: File-backed SQLite database applies memory temp store and bounded cache size
- **WHEN** `createSqliteDatabase` opens a file-backed SQLite database
- **THEN** SQLite reports `WAL` journal mode, `foreign_keys = 1`, `temp_store = MEMORY`, and a configured non-default page cache size

#### Scenario: Slow or queued write transaction emits structured warning diagnostics
- **WHEN** a write transaction exceeds the configured slow threshold in execution duration or write-mutex queue wait time
- **THEN** the kernel invokes the slow-transaction telemetry hook or logger with structured `queuedMs`, `txDurationMs`, `outcome`, and active command label

### Requirement: Health endpoint preserves SQLite dialect wire contract
The public health endpoint SHALL continue returning `dialect: "sqlite"` in both healthy and degraded JSON responses even after the internal multi-dialect type union is removed.

#### Scenario: Health check reports sqlite dialect
- **WHEN** a client requests `GET /api/v1/health`
- **THEN** the response JSON includes `dialect: "sqlite"` alongside `ok`, `service`, and `timestamp`

### Requirement: Transport-versus-service persistence boundary enforcement
Static architecture checks SHALL forbid HTTP route modules and MCP transport handlers from importing `drizzle-orm` or raw SQLite schema tables directly, while permitting server application and domain services to consume the database kernel and scoped SQL helpers without bypassing 6-mouth SQL scope pushdown.

#### Scenario: Route or MCP module importing ORM directly is rejected
- **WHEN** a module under `apps/server/src/routes/**` or `apps/server/src/mcp/**` imports `drizzle-orm`
- **THEN** lint and dependency-boundary checks fail with an explicit architecture violation error

#### Scenario: Domain service consuming database kernel passes boundary checks
- **WHEN** a server service or application pipeline module queries persistence through the concrete database kernel and scope pushdown helpers
- **THEN** lint and dependency-boundary checks pass while sync-engine layer purity remains strictly enforced
