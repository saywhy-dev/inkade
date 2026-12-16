# unified-client-sqlite Specification

## Purpose

Defines a reversible evaluation. All SQLite-specific requirements and scenarios below apply only if the candidate earns a recorded Go. Retaining the existing engine is a valid outcome.

## Requirements

### Requirement: Early pragmatic Gate 0 evaluation before committing Web storage
Gate 0 SHALL evaluate MIT `wa-sqlite` against the documented 20,000-document UX, recall, bundle, and cross-browser correctness budgets (D1) on isolated data before any production dependency or storage change (and before V3.3 locks in Dexie query parity). The system SHALL keep Dexie and MiniSearch if any required budget or correctness criterion fails.

#### Scenario: Candidate misses a 20k UX budget, recall, or cross-browser correctness criterion
- **WHEN** the 20,000-document UX budget (`<800ms` hot interactive, `<5ms` point read, `<15ms` list/search, `<3ms` write), Chinese/English recall@10, SW bundle limit, OPFS/IDB VFS fallback, or abrupt-kill `PRAGMA integrity_check` fails
- **THEN** Gate 0 records No-Go, production remains on Dexie and MiniSearch, V3.3 includes Dexie query parity, and V3.5/release remain unblocked

#### Scenario: Candidate passes pragmatic Gate 0 criteria
- **WHEN** all D1 UX, recall, bundle, and cross-browser correctness criteria pass on the isolated prototype and integrated candidate
- **THEN** Gate 0 records Go so V3.3 skips throwaway Dexie query code and V3.4b cuts Web over to unified SQLite cleanly once V3.3/V3.4a land, with V3.3's permanent fail-closed pending-work guard active

### Requirement: Browser SQLite Dedicated Worker with explicit PRAGMA, vacuum, and VFS fallback contract
The Web sync runtime SHALL run SQLite in a Dedicated Worker via MIT `wa-sqlite` using `OPFSCoopSyncVFS` (zero COOP/COEP) with `IDBBatchAtomicVFS` fallback, explicit PRAGMAs (`auto_vacuum = INCREMENTAL`, `incremental_vacuum`, quota persistence), Web-only >1 MiB spillover via symmetric `ExternalBlobStorage` (Mobile retains inline `bytes_blob`), SW `.wasm` & write+read `CacheStorage` staging, and crash `PRAGMA integrity_check`.

#### Scenario: Standard and private browsers persist SQLite, FTS5, and large blobs safely within memory bounds
- **WHEN** the Web app runs in a standard OPFS browser or falls back to `IDBBatchAtomicVFS` in private browsing, stages a 20 MiB offline attachment, and deletes it after sync
- **THEN** the large binary spills to an OPFS/blob sidecar via symmetric `ExternalBlobStorage` (failing closed if missing, unlinked on delete/clear, while Mobile keeps inline `bytes_blob`), Web stages offline attachment Responses in per-namespace `CacheStorage` (evicted on upload/GC/revocation), `PRAGMA incremental_vacuum` reclaims freed pages, SW precaches the `.wasm` worker cleanly, and `PRAGMA integrity_check` passes across restarts and abrupt worker kills

### Requirement: Idempotent single-leader multi-tab RPC, bfcache release, and physical file wipe
Multi-tab Web sessions SHALL elect one leader via Web Locks, tag mutating `BroadcastChannel` RPCs with a `requestId` deduplicated in Outbox-Zone `local_rpc_dedup` (never cleared by Replica-Zone resets), return ID-only paginated query slices, release handles on `pagehide` (`bfcache`), and physically delete OPFS `.sqlite`/`-wal`/`-shm` files or IDB VFS databases on `sessionGeneration` revocation.

#### Scenario: Leader crash and RPC retry never double-apply a committed mutation across tabs
- **WHEN** a follower tab sends a mutating RPC with `requestId`, the leader commits it and drops the response or crashes before replying (even across a Replica-Zone rebuild), and the follower retries the same `requestId`
- **THEN** the Outbox-Zone `local_rpc_dedup` ledger deduplicates the retry with zero duplicate outbox rows or double mutations
- **AND** forced session revocation physically removes the OPFS `.sqlite`/`-wal`/`-shm` files (or IDB VFS database) so re-login starts completely clean

### Requirement: Complete retirement of Dexie, MiniSearch, and JS replica filtering
After Gate 0 validates `wa-sqlite` latency and SW `.wasm` precache budgets against Dexie, the workspace SHALL migrate all Web `idb`/Settings/E2E callsites, 6 `sync-engine/src/core` tests, and `@inkade/sdk` replica readers onto `SqliteOutboxStore`, `SqliteReplicaStore.queryEntitiesByAst`, and `local_replica_fts`, remove `src/idb/`, MiniSearch/`worker`, `dexie`, `fake-indexeddb`, and `minisearch`, and keep Web bundle budgets green.

#### Scenario: Web and Mobile run identical SQLite queries and FTS5 with zero Dexie or MiniSearch remaining
- **WHEN** Web builds and runs offline search, task/object filtering, Settings storage health, Playwright offline chaos E2E, and bundle-budget checks after retirement
- **THEN** zero imports of `dexie`, `fake-indexeddb`, `minisearch`, `@inkade/sync-engine/idb`, or the legacy MiniSearch worker remain, WASM SQLite stays strictly inside the async Dedicated Worker bundle, and `check:licenses`, `check:knip`, `check-web-bundle-budget.ts`, and `test:e2e` all pass
