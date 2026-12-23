# Proposal

## Why

After Phase V3.3 delivers `ObjectQueryAST -> SQLite SQL` (with materialized replica columns + `local_replica_property_index`) and Phase V3.4a unifies cross-platform session/draft lifecycle controllers, Web remains the only platform still running Dexie IndexedDB (`packages/sync-engine/src/idb/`), a separate MiniSearch worker (`packages/sync-engine/src/worker/minisearch-index.ts`), and JS in-memory replica filtering (`packages/sdk/src/react/replica/replica-tasks.ts`) rather than `@inkade/sync-engine/sqlite-adapter`.

Because browser WASM SQLite (`wa-sqlite` + OPFS + IDB fallback + multi-tab RPC) carries real browser-compatibility and memory risks, Phase V3.4b isolates this engine swap behind an explicit **Gate 0 benchmark & compatibility proof** and hardens every database/concurrency edge case surfaced by red-team review (`PRAGMA`/WAL/`auto_vacuum`, 25MB BLOB OPFS pointers, `requestId` idempotent RPC, ID-only pagination, and physical OPFS/IDB file wipe on revocation).

## What Changes

- **Early Gate 0 decision (run right after V3.1.1, before V3.3)**: benchmark a disposable MIT `wa-sqlite` prototype against Dexie + MiniSearch across 1,000 / 5,000 / 20,000 documents per D1 before changing production dependencies, lockfiles, or writing throwaway Dexie query-compiler code in V3.3. Use pragmatic UX-budget Go criteria (`docs/archive/OFFLINE-SYNC-ENDSTATE-ARCHITECTURE.md` §6): if `wa-sqlite` stays within the 20k UX & bundle budgets with zero Chinese/English recall regression and solid Chromium/Firefox/WebKit crash/private-mode behavior, record **Go** to eliminate long-term dual-engine query maintenance; otherwise record **No-Go**, keep Dexie cleanly, and never block V3.5 or release.

**Only after a recorded Go**, the following production changes become eligible:
- **Hardened Browser `SqliteExecutor` (`wa-sqlite` Dedicated Worker)** (**BREAKING** internal `@inkade/sync-engine` exports: `./idb` replaced by `./browser` + `./sqlite-adapter`; zero external users):
  - Implement `packages/sync-engine/src/browser/` with `wa-sqlite` (MIT — passes `check:licenses`), `OPFSCoopSyncVFS` (zero COOP/COEP headers) + automatic `IDBBatchAtomicVFS` fallback (Safari Private Browsing), explicit SQLite PRAGMA initialization (`auto_vacuum = INCREMENTAL`, measured journal mode, `synchronous`, bounded `cache_size`, `storage.persist()` + quota degradation, periodic `PRAGMA incremental_vacuum`, crash `PRAGMA integrity_check`).
  - **Fix 25MB BLOB WASM heap spike without breaking Mobile native readers**: incrementally migrate `local_pending_blobs` via `ensurePendingBlobColumns` (`ALTER TABLE local_pending_blobs ADD COLUMN blob_storage_ref TEXT`), introduce an optional symmetric `ExternalBlobStorage` (`put(ns, id, bytes)` / `get(ref)` / `delete(ref)` / `clearNamespace(ns)`) in `SqliteOutboxStore` so Web spills >1 MiB staged payloads (up to 25 MiB) to OPFS sidecar files (IDB fallback store) on write, hydrates on demand in `getPendingBlob` (failing closed on missing bytes instead of returning `Uint8Array(0)`), switches `attachment-gc.ts:54,155` & `engine-push-wire.ts:175` from `listPendingBlobs()` to `listPendingBlobSummaries()` (hydrating bytes ONLY right before real network upload), branches `SqliteOutboxStore.updatePendingBlob` on `patch.bytes === undefined` so metadata-only patches never touch `bytes_blob` or `blob_storage_ref`, and cleans sidecar files on `deletePendingBlob`/`clearAll`, while **Mobile omits `ExternalBlobStorage`** so native Kotlin/Swift `InkadeOfflineShellModule` continues reading `bytes_blob` directly from SQLite. Migrate `apps/web/src/lib/sw-helpers.ts:86-136` offline attachment downloads to per-namespace `CacheStorage("inkade-att-${ns}")` keyed by `new URL(withBasePath(url), location.origin).href`, expose readonly `namespace` on `SyncEngine` + `onAttachmentEvicted(attachmentId)` callback in `engine-push-wire.ts:191` and BOTH `attachment-gc.ts:172` (uploaded retention) & `:222` (orphan grace expiry) so BOTH `<= 1 MiB` and `> 1 MiB` attachments write on stage and evict cleanly on upload/GC/revocation, and add `.wasm` + Worker precaching to `apps/web/vite.config.ts:135-167` & `sw-helpers.ts:22`.
  - **Fix cross-tab RPC double-apply & structured-clone bloat**: attach a monotonic `requestId` + Outbox-Zone `local_rpc_dedup` ledger (`OUTBOX_ZONE_SCHEMA_SQL` — never wiped by Replica-Zone rebuilds) to every mutating `BroadcastChannel` RPC so timeout retries never double-apply committed writes; return ID-only paginated query slices across the Worker/Tab boundary (hydrating full bodies on demand); support `sessionGeneration` fencing and physical OPFS/IDB database + WAL/SHM deletion for V3.4a's `SessionLifecycleController`.
- **Complete Retirement of Dexie, MiniSearch, Search Worker & JS Replica Filter Duplicates**:
  - Migrate all 7 Web `sync-engine/idb` callsites (`sync-runtime.ts`, `session-registry.ts`, `env-and-namespace.ts`, `session-exit-guard.ts`, `types.ts`, `runtime-methods.ts`, `sync-runtime.test.ts` including `instanceof DexieReplicaStore` assertions), relocate the remaining 4 active helpers from `packages/sync-engine/src/idb.ts:19-36` (`migrateOutboxBetweenNamespaces`, `resolveSyncNamespace`, `requestPersistentStorage`, `PersistentStorageStatus`) into `./browser` (or `./`), migrate `apps/web/src/lib/sw-helpers.ts`, Settings storage health (`apps/web/src/features/sync/sync-presenters.ts:252-305`, `apps/web/src/features/sync/index.ts:37`, `apps/web/src/pages/settings/OfflineSyncSettings.tsx:19,105,132-133`, `settings-controls.test.tsx:503-590`, plus i18n SQLite labels), 4 active Playwright E2E specs (`conflict-overlay-ux`, `offline-sync-chaos`, `pre-release-offline-chaos`, `realtime-offline-auth-journeys` via controlled read-only Worker/SyncRuntime diagnostic RPC + OPFS directory checks), and all 6 `packages/sync-engine/src/core/*.test.ts` Dexie/fake-indexeddb tests (+ `utf8.test.ts` + `.dependency-cruiser.cjs:256-284`) onto `SqliteOutboxStore`, `SqliteReplicaStore`, `SqliteFtsSearchIndex` (`local_replica_fts`), and `queryEntitiesByAst`.
  - Migrate `packages/sdk/src/react/replica/replica-tasks.ts` (and sibling readers) onto `SqliteReplicaStore.queryEntitiesByAst(...)`, then delete `packages/sync-engine/src/idb/`, MiniSearch + legacy search worker (`packages/sync-engine/src/worker.ts`, `src/worker/{rpc,minisearch-index,worker.test}.ts`, `./worker` export, `apps/web/src/lib/sync-search.worker.ts`), `dexie`, `fake-indexeddb`, and `minisearch` while keeping Web initial bundle and SW precache budgets green (WASM loaded exclusively in async Dedicated Worker).
- **Non-Goals**:
  - Embedding SQLite-WASM in `apps/clipper` MV3 extension (`content-loader.js <= 15KB`).
  - Extracting `@inkade/editor-host` from `apps/web` (Phase V3.5).

## Capabilities

### New Capabilities

- `unified-client-sqlite`: Evidence-gated Web storage choice. Only a successful candidate proceeds to browser SQLite, FTS5, idempotent multi-tab writes, recovery, and complete replacement of the existing engine.

### Modified Capabilities

<!-- None: existing main specs do not yet cover browser SQLite storage. -->

## Impact

- **Prerequisites**: **Gate 0 (`## 0`) runs right after V3.1.1 and BEFORE V3.3** so Web storage selection guides V3.3 query work. **Production cutover (`## 1–3`, Go only)** executes after V3.3 and V3.4a using their finalized query and session-lifecycle contracts. Never blocks V3.5 or release.
- **Affected Packages & Apps (Go only)**:
  - `packages/sync-engine`: Add MIT `wa-sqlite`, add `src/browser/`, add PRAGMA/vacuum/OPFS-blob-pointer support in `src/sqlite/`, delete `src/idb/`, `src/worker/minisearch-index.ts`, `dexie`, `fake-indexeddb`, and `minisearch`.
  - `packages/sdk`: Switch `src/react/replica/*` to `SqliteReplicaStore.queryEntitiesByAst`.
  - `apps/web`: Migrate all 7 `sync-runtime*` callsites and tests to browser `SqliteExecutor` / in-memory `bun:sqlite` test harness.
  - `scripts/run-mutation-tests.ts`: Register active mutation targets (`>= 80%`) for all mutable `packages/sync-engine/src/{sqlite,core,browser}/` and `packages/sdk/src/react/replica/` source files touched by V3.4b so PR CI `--mutate` passes fail-closed under `PROTECTED_MUTATION_PREFIXES`.
- **Dependencies**: None in production at Gate 0. After Go, verify the actual package license and `check:licenses` before adoption. Remove Dexie and MiniSearch only at the verified single cutover.
