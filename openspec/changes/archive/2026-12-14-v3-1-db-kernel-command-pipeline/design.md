# Design

## Context

See [proposal.md](./proposal.md) for motivation and problem statement.

This design covers **Phase V3.1** of `docs/FOUNDATION-V3-ARCHITECTURE.md` under these concrete repository constraints:

- **Schema Stability**: Phase V3.1 adds zero DDL changes of its own on top of the current 62-table SQLite baseline (`packages/db/drizzle/0000_enterprise_kernel.sql`, including `tasks.scheduled_end_date` landed by `workspace-seams-composer-dnd-agenda`) and `0001_fts5.sql`.
- **Zero-Compatibility Policy** (`AGENTS.md`): Zero external users; all internal callers and tests migrate within this change and legacy ports, wiring glue, and `UseCaseDispatcher` are physically deleted rather than shimmed.
- **SQLite Single-Writer Reality**: `SqliteTransactionRunner` (`packages/db/src/repositories/sqlite/transaction.ts`) serializes top-level write transactions behind a process-wide FIFO `mutexTail` + `BEGIN IMMEDIATE` (`busy_timeout = 5000`). Keeping write transactions strictly free of slow async I/O and bounded during bulk imports is mandatory to prevent server-wide write starvation.
- **SSE Side-Channel Contract**: `apps/server/src/realtime/scope-filter.ts:86-99` relies on `sync.poke` `payload.reason === "rest_write"` to suppress cross-space REST pokes for restricted tokens; bulk import tests (`apps/server/src/services/sync/sync-infra.test.ts:442-490`) require inter-chunk `setImmediate` yields every 50 docs and exactly one `sync.poke(reason: "import.committed")`.
- **Hard Static & Ratchet Guardrails**:
  - `scripts/check-code-health.ts`: Every logic file `<= 1000` lines (`SIZE_EXEMPT_FILES` is empty), cyclomatic complexity `<= 35`, zero new silent catches or type-assertion escapes.
  - `scripts/check-ratchet-lock.ts`: Coverage buckets (`packages/db/src/repositories/` `>= 98%` instrumented files; `apps/server/src/services/` with its 7 `requireInstrumentedFiles`), health ceilings, MCP cap (`<= 42`), and `DEFAULT_MUTATION_TARGETS` (`scope-pushdown.ts`, `task.repo.ts`) may only hold or tighten; removing a mutation target requires marking it `retired: true` while keeping its floor.
  - `scripts/check-knip.ts`: Currently allows `KNIP_BASELINE.deadExports = 75` (asserted in `scripts/static-guardrails.test.ts:979`); V3.1 drives this to `0`.

## Goals / Non-Goals

**Goals:**
- Collapse 33 port files / 37 narrow repository interfaces / 76 SQLite repo files into concrete `InkadeDbKernel` with 7 cohesive deep-module stores under `packages/db/src/repositories/sqlite/`, zero module-level global singletons, safe SQLite read PRAGMAs, instance-scoped space-tree caching, and slow-tx telemetry.
- Eliminate `StorageDialect = "sqlite" | "postgres"` internally while keeping `GET /api/v1/health` returning `dialect: "sqlite"`.
- Collapse the 7-file `apps/server/src/services/wiring/**` layer into a lean kernel-injected service container builder (`apps/server/src/services/create-services.ts`).
- Replace the REST-only `UseCaseDispatcher` (`apps/server/src/application/dispatcher.ts`) with a decentralized `defineCommand` + `CommandPipeline` engine supporting `execute`, `executeGroup`, and `executeBulkChunked`, enforcing lock-free `Prepare` → short atomic `Commit` (with single-parse `ParsedDocument` passthrough and declarative `idempotencyKey`) → reason-preserving `Post-Commit` across all external and internal server write ingresses.
- Replace N+1 `batchLoadEntityTargets` loops with bounded SQL `IN (...)` batching (`<= 6` queries per 500 mixed targets).
- Replace blanket `services/**` Drizzle import bans with strict transport-boundary enforcement (`routes/**` and `mcp/**` cannot import `drizzle-orm` or raw DB writes).
- Reach `KNIP_BASELINE.deadExports = 0` with `check:static`, `check:ratchet-lock`, `lint`, `typecheck`, `perf-1000-docs.test.ts`, and full server/db tests green.

**Non-Goals:**
- Open-world `objects` table migration, `custom:*` dynamic persistence, or `blobs` / `object_blobs` physical-semantic decoupling (Phase V3.2).
- Reducing Sync V2's 40 mutation ops to 6 generic Sync V3 primitives or building `ObjectQueryAST -> SQL` (Phase V3.3).
- Web `wa-sqlite` migration or Dexie deletion (Phase V3.4).
- Extracting `@inkade/editor-host` (Phase V3.5).
- Merging all 50+ domain service classes into 7 giant services (preserves readability, 1000L cap, and `requireInstrumentedFiles` coverage invariants).

## Decisions

### D1: Concrete `InkadeDbKernel`, 7 Stores, PRAGMAs, Instance Isolation & Telemetry

Introduce `packages/db/src/repositories/sqlite/kernel.ts` exporting `createInkadeDbKernel(sqlite, db, options?)` and `InkadeDbKernel`:

```ts
export interface InkadeDbKernel {
  readonly sqlite: Database;
  readonly db: InkadeSqliteDb;
  readonly tx: SqliteTransactionRunner;
  withTx<T>(fn: () => Promise<T>): Promise<T>;
  runAtomic<T>(fn: () => T): Promise<T>;
  runSyncAtomic<T>(fn: () => T): T;
  getCachedWorkspaceSpaces(workspaceId: WorkspaceId): Promise<readonly Space[]>;
  invalidateWorkspaceSpaces(workspaceId: WorkspaceId): void;
  readonly object: ObjectStore;
  readonly work: WorkStore;
  readonly proseTree: ProseTreeStore;
  readonly blob: BlobStore;
  readonly searchRag: SearchRagStore;
  readonly syncAudit: SyncAuditStore;
  readonly workspaceAuth: WorkspaceAuthStore;
}
```

Every one of the 37 existing repository domains maps deterministically into one of the 7 deep-module stores under `packages/db/src/repositories/sqlite/stores/`:

| Store (`kernel.<prop>`) | Store Facade File | Subsumed Legacy Repositories (37/37) |
| :--- | :--- | :--- |
| `object` | `stores/object.store.ts` | `entityRoot`, `entityTag`, `entityLink`, `entityComment`, `entityProperty`, `tag`, `savedView`, `threadBinding`, `briefing`, `wake`, `contextPack`, `ingest` + new `batchLoadEntityTargets` |
| `work` | `stores/work.store.ts` | `project`, `workflowState`, `task`, `taskReminder`, `focusSession`, `taskAssignment`, `calendar` |
| `proseTree` | `stores/prose-tree.store.ts` | `document`, `outline`, `revision`, `share`, `publicSite` |
| `blob` | `stores/blob.store.ts` | `attachment`, `entityAttachment` |
| `searchRag` | `stores/search-rag.store.ts` | `searchFts`, `ragIndex` |
| `syncAudit` | `stores/sync-audit.store.ts` | `sync`, `audit`, `idempotency`, `storageStats` |
| `workspaceAuth` | `stores/workspace-auth.store.ts` | `workspace`, `space`, `tokenRule`, `aiConfig`, `preferences` |

**Submodule, isolation, PRAGMA & telemetry discipline**:
- **Submodule sizing**: Each store facade composes focused internal modules under `stores/<domain>/` so no `.ts` file exceeds `1000` lines or cyclomatic complexity `35`. Concrete store types (`ObjectStore`, `WorkStore`, etc.) are inferred/exported directly from store modules — zero `.port.ts` interface mirroring.
- **Zero module-level mutable singletons (Database-per-Workspace ready)**: All per-database caches (`spaceTreeCache: Map<WorkspaceId, readonly Space[]>`, invalidated synchronously on every `workspaceAuth` space mutation) and telemetry state live strictly on the `InkadeDbKernel` instance so future multi-tenant cloud deployments can shard to `Map<WorkspaceId, InkadeDbKernel>` with zero kernel rewrites.
- **SQLite read tuning (`packages/db/src/client.ts`)**: Keep `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`, and add `PRAGMA temp_store = MEMORY;` plus `PRAGMA cache_size = -64000;` (64 MiB page cache) for file-backed DBs (conservative smaller default for `:memory:`) to prevent cold-page thrashing at 10k+ docs / large FTS5 indexes.
- **Slow-transaction observability**: Wire `createInkadeDbKernel` options (`slowThresholdMs`, `onSlowTx`, `onMetrics`, `resolveActiveCommandLabel`) into `SqliteTransactionRunner` and connect `apps/server/src/app.ts`'s `logger` so any slow or queued write transaction emits structured warnings carrying `commandName`, `queuedMs`, `txDurationMs`, and `outcome`.
- **Ratchet-lock compatibility**: Keeping stores under `packages/db/src/repositories/sqlite/stores/` preserves the locked `packages/db/src/repositories/` coverage bucket (`scripts/check-coverage-ratchet.ts:50`) and `scope-pushdown.ts` mutation target. When `task.repo.ts` is consolidated into `stores/work/task-ops.ts` and deleted in Wave 2, mark `task.repo.ts` as `retired: true` in `scripts/run-mutation-tests.ts` (preserving `minKillRatePct: 85`) and register `stores/work/task-ops.ts` as an active mutation target at `minKillRatePct: 85`.

*Alternative considered*: Moving stores to `packages/db/src/stores/` and editing `check-ratchet-lock.ts`. Rejected because altering ratchet-lock weakens auditability with zero architectural benefit.

### D2: Lean Service Assembly & 3-Layer Write Collapse

- Physically delete `apps/server/src/services/wiring/**` (7 files) and replace with `apps/server/src/services/create-services.ts` (moving wake bridges to `apps/server/src/services/wake/bridges.ts`) injecting `kernel: InkadeDbKernel`.
- Refactor domain services to accept `kernel: InkadeDbKernel` (or narrow structural `Pick<InkadeDbKernel, ...>` where focused unit tests fault-inject a single store method, e.g., `domain-contracts-decomposition.test.ts` on `syncAudit.markAuditLogsReversed`).
- **Prevent 5-layer pass-through bloat**: Do NOT wrap existing mutating services inside another thin forwarding command layer (`Route -> Command -> Service -> Helper -> Store`). Instead, compress write paths to **3 layers (`Transport -> CommandPipeline -> DbKernel Store`)**: domain write logic lives inside locally declared `DomainCommand` objects (or shared domain commit helpers called inside `command.commit`), while service classes remain thin read-query facades or delegate their write methods directly into `commandPipeline.run(...)`.

### D3: Decentralized `CommandPipeline` with Lock-Free Prepare, 3 Execution Modes & Complete Ingress Coverage

Evolve `apps/server/src/application/` into a decentralized command execution engine (replacing `dispatcher.ts` and `dispatch/{types,handlers}.ts`):

```text
apps/server/src/application/
├── command-pipeline.ts     # createCommandPipeline(): run(), runGroup(), runBulkChunked()
├── command-contract.ts     # defineCommand<Input, Prepared, Output>(), CommandContext, IdempotencySpec
├── pre-write-guards.ts     # Unified 6-mouth scope, property schema, inline #tag, trustTier & single-parse ParsedDocument
├── post-commit.ts          # PostCommitQueue coalescing sync.poke by (workspaceId, reason) + SSE/reindex/wake
├── execution-context.ts    # ExecutionContext (transport incl. system/scheduler/webhook), AuditSink, PostCommitQueue
└── audit-runner.ts         # Transactional allowed audit & rollback-safe denied/failed audit recording
```

Domain command definitions live beside their domain modules (e.g., `services/document/commands.ts`, `services/outline/commands.ts`, `services/task/commands.ts`, `services/import/commands.ts`, `services/sync/commands.ts`, `services/briefing/commands.ts`, `services/ingest/commands.ts`), so adding future V3.2 open objects, assets, or Tier 3 plugins requires **zero edits to `command-pipeline.ts`**.

**Strict Three-Phase Lifecycle (Zero Slow I/O in Write Lock)**:
1. **Phase 1 — Lock-Free `Prepare` (Outside `kernel.withTx`)**:
   - Performs all slow async work before touching SQLite's write mutex: HTTP fetches (`clip_url`, `calendar-service.ts` / `CalendarRefreshScheduler` ICS fetch + `convertIcsCalendar` parsing, webhook fetch), file/blob disk writes (`attachment`, `pdf`, `audio`), ZIP/DOCX parsing (`Import`), LLM calls (`ai_rewrite`, `briefing`), unified task quick-syntax resolution (`resolveTaskCreateIntent` so `WorkStore` never re-parses syntax), and single-pass Markdown parsing (`parseDocumentOnceCached`).
   - Runs pre-write guards (`pre-write-guards.ts`): strips control-plane properties, validates space property schemas, derives `trustTier` / `owner_attested_hash`, and checks inline `#tags` against `tagAllowlist`.
   - Passes the computed `Prepared` payload — including `ParsedDocument` (`plainText`, `excerpt`, `inlineTags`, `wikilinks`) — directly into Phase 2 so `ProseTreeStore` never re-parses large (500 KB+) Markdown bodies a second time.
2. **Phase 2 — Short Atomic `Commit` (Inside `kernel.withTx`)**:
   - Acquires `BEGIN IMMEDIATE` (or nested `SAVEPOINT`) strictly for fast, in-process SQLite operations; **never executes network, disk stream, ZIP, or LLM I/O inside `withTx`**.
   - Re-evaluates target existence, optimistic locks (`expectedVersion` / `ifMatchSha256`), and 6-mouth scope using `kernel.getCachedWorkspaceSpaces` + `kernel.object.batchLoadEntityTargets` to eliminate TOCTOU races.
   - If the command declares an `idempotencyKey`, checks/records idempotency atomically inside the same write transaction (replacing duplicated route-level idempotency wrappers such as `routes/v1/documents.ts:64-92`).
   - Writes domain tables, FTS5, `sync_changelog`, `sync_entity_checksums`, and allowed `audit_logs` atomically; denied/failed audit records persist safely after rollback via `recordAuditOutcomeSafe`.
3. **Phase 3 — Out-of-Transaction `Post-Commit` (`PostCommitQueue`)**:
   - Owned by the outermost pipeline boundary (nested calls append without flushing early; rollback discards the queue with zero side effects).
   - Flushes in deterministic order after commit:
     1. **`sync.poke` coalesced by `(workspaceId, reason)`** (with optional `affectedSpaceIds` metadata hook for future finer SSE filtering). Preserving `reason` guarantees `apps/server/src/realtime/scope-filter.ts:86-99` continues suppressing `reason: "rest_write"` for restricted tokens (zero cross-space timing side-channel) while delivering `import.committed` and `sync_push` pokes cleanly.
     2. Queued SSE entity-change events.
     3. Async semantic/Orama indexing triggers.
     4. `inkade.wake.v2` anti-loop wake dispatches.

**Three Execution Modes**:
- `pipeline.run(cmd, principal, input, ctx)`: Single command (Prepare → Short Tx Commit → Post-Commit flush).
- `pipeline.runGroup(entries, principal, ctx)`: Atomic `groupId` batch (Sync Push atomic groups and tightly coupled multi-entity writes) running inside one outer `kernel.withTx`; any conflict/error triggers `GroupRollbackSignal` rolling back every prior command and suppressing all side effects.
- `pipeline.runBulkChunked(entries, principal, ctx, { chunkSize: 50, pokeReason })`: Large multi-entity batches (Import Hub Pass 1 `doc-writer.ts` and Pass 2 `wikilink-rebind.ts`) that prepare items outside locks, commit in bounded 50-item short-tx chunks with `setImmediate` event-loop yields between chunks (preventing concurrent write starvation per `sync-infra.test.ts:442-490`), and hoist one outer `PostCommitQueue` that emits a single coalesced `sync.poke` on completion.

**Complete Write-Ingress Cutover**:
- **REST (`routes/api-v1.ts` + `routes/v1/**`)**: Mutating endpoints call `pipeline.run(...)` (using declarative `idempotencyKey` where supported); pure read endpoints (including `GET /calendar/schedule-overview` and `GET /calendar/feed.ics`) call typed read services directly; remove `SYNC_POKE_ENTITY_PATH_PATTERNS` middleware and delete `dispatcher.ts` / `dispatch/**`.
- **MCP (`mcp/server.ts` + `handlers.ts`)**: Mutating tools (including dynamic `get_thread_binding(consumeSteering: true)` and `poll_wake_events(markDelivered !== false)`) call `pipeline.run(...)`; remove `shouldEmitMcpSyncPoke`; preserve SSE tool telemetry, compact receipts, and 38-tool catalog (`check:mcp-ssot`).
- **Import Hub (`services/import/commit/{doc-writer,wikilink-rebind,context}.ts`)**: Both Pass 1 (document create/overwrite + outline materialization — closing the `materializeImportedOutline` inline `#tag` bypass) and Pass 2 (`wikilink-rebind.ts` link rewriting) execute via `pipeline.runBulkChunked(..., { chunkSize: 50, pokeReason: "import.committed" })`; remove direct `documentRepo`/`outlineRepo` writes and manual `sync.poke`.
- **Sync V2 Push (`services/sync/sync-push-service.ts` + `sync-push-*.ts`)**: Retain Sync V2 envelope framing, `ClientAliasLookup`, `rewriteOpWithAliases`, `sync_applied_mutations` idempotency replay, `GroupRollbackSignal` result mapping, and `assignedFields`, delegating each op's domain auth/validation/commit to `pipeline.run` / `pipeline.runGroup` with `pokeReason: "sync_push"`.
- **Internal & Background Transports (`system`, `scheduler`, `webhook`)**: Route `briefing/rag-runner.ts` (`scheduler`), `calendar-service.ts` (`refreshSubscription` / `refreshSubscriptionInBackground` driven by `CalendarRefreshScheduler`, with lock-free ICS fetch & parse in `prepare` and short-tx DB write in `commit`), `ingest/{webhooks,feeds,audio}.ts` (`webhook`/`system`), `pdf-service.ts`, and `AuditRollbackService` (privileged rollback mode with `suppressAudit` + post-commit `sync.poke` & reindex, preserving schedule-mutation `scheduledEndDate` rollback) through `pipeline.run(...)` so zero background bypasses remain.

**Mutation target addition**: Register `apps/server/src/application/command-pipeline.ts` in `scripts/run-mutation-tests.ts` with `minKillRatePct: 85`.

### D4: Bounded SQL `IN (...)` Batch Polymorphic Target Loader

Implement `batchLoadEntityTargets(workspaceId, targets)` in `packages/db/src/repositories/sqlite/stores/object/batch-targets.ts` and delegate `apps/server/src/services/entity-target-auth.ts`'s `batchLoadEntityTargets` directly to `kernel.object.batchLoadEntityTargets`:

1. Deduplicate `EntityRef`s by `${entityType}:${entityId}` and group IDs by `entityType` (`document`, `outline_node`, `task`, `project`).
2. Chunk each non-empty ID list via `chunkIdsForInArray(ids)` (`IN_ARRAY_CHUNK_SIZE = 500`) to stay safely below SQLite's 32,766 bound-parameter cap.
3. Execute bounded batched queries per chunk (`<= 6` statements total for up to 500 mixed targets across all 4 types):
   - `document`: 1 batched query on `documents` (+ batched tags parity with `proseTree.getDocumentById`).
   - `outline_node`: 1 batched query on `outline_nodes WHERE id IN (...)` + 1 batched query on parent `documents WHERE workspace_id = ? AND id IN (...)` (deduplicated against loaded `document`s), computing `trashed: node.deletedAt !== null || doc.trashedAt !== null`.
   - `task`: 1 batched query on `tasks WHERE workspace_id = ? AND id IN (...)` (+ batched tags parity with `work.getTaskById`).
   - `project`: 1 batched query on `projects WHERE workspace_id = ? AND id IN (...)` + 1 batched query on `entity_tags WHERE workspace_id = ? AND entity_type = 'project' AND entity_id IN (...)`.

### D5: Transport-vs-Kernel Boundary Guardrails

- **`eslint.config.mjs`**: Narrow `drizzle-orm` / `drizzle-orm/*` `no-restricted-imports` from `apps/server/src/{routes,services}/**` to `apps/server/src/routes/**` and `apps/server/src/mcp/**`, adding raw `@inkade/db` schema subpaths. Retain `./clipper-service` restrictions on `apps/server/src/services/**`.
- **`.dependency-cruiser.cjs`**: Replace `server-routes-and-services-no-drizzle` with `server-routes-and-mcp-no-drizzle` covering `^apps/server/src/(routes|mcp)/`. Keep `sync-engine-layer-purity` and all other DAG rules intact.
- **Static & Behavioral Anti-Bypass Verification**: Add an architecture test asserting routes/MCP never import `drizzle-orm` or invoke mutating `kernel.*` store methods directly, plus cross-ingress parity tests across REST, MCP, Import (Pass 1 + Pass 2), Sync Push, and background writers.

### D6: Zero Dead Exports (`check:knip`)

- Run `bunx knip --include exports --reporter json` after all cutovers, prune unused exports cleanly without blanket ignore rules, tighten `KNIP_BASELINE.deadExports` in `scripts/check-knip.ts` from `75` to `0`, and update `scripts/static-guardrails.test.ts:973-1002` to assert `KNIP_BASELINE.deadExports === 0` and verify failure on `deadExports >= 1`.

## Risks / Trade-offs

- **[Risk] Slow async I/O (`clip_url`, PDF/audio extraction, ZIP import, LLM calls) accidentally running inside `kernel.withTx` would starve SQLite's global write mutex.** → **Mitigation**: Enforce the explicit `prepare` (outside tx) vs `commit` (inside `withTx`) contract in `defineCommand`, audit all I/O-bearing commands, and add a concurrency test proving slow `prepare()` never blocks concurrent writes.
- **[Risk] Bulk imports (125–1000+ docs) causing either `sync.poke`/fsync storms (per-doc `run`) or write-lock starvation (single giant `runGroup`).** → **Mitigation**: Use `runBulkChunked` (50-doc short-tx chunks + `setImmediate` yields + outer coalesced `PostCommitQueue`), validated directly against `apps/server/src/services/sync/sync-infra.test.ts`.
- **[Risk] Coalescing `sync.poke` without preserving `reason` would break restricted-token cross-space suppression in `scope-filter.ts:86-99`.** → **Mitigation**: Key `PostCommitQueue` poke deduplication by `(workspaceId, reason)` and verify restricted-token suppression in `mcp-v2-architecture.test.ts` and `command-pipeline.test.ts`.
- **[Risk] Deleting `packages/db/src/repositories/ports/**` in Wave 1 before `apps/server` migrates would leave 114+ files uncompilable throughout Wave 2.** → **Mitigation**: Keep Wave 1 additive (`kernel.ts` + 7 concrete stores + `packages/db` tests green), migrate all `apps/server` and `scripts` callers in Wave 2, and physically delete `ports/**`, legacy `*.repo.ts`, and `wiring/**` at the close of Wave 2 so every wave ends with a clean `bun run typecheck`.
- **[Risk] Merge conflicts with sibling in-flight OpenSpec change `workspace-seams-composer-dnd-agenda` (overlapping `tasks`, `calendar-service.ts`, `eslint.config.mjs`, `scripts/static-guardrails.test.ts`).** → **Mitigation**: Wave 1 `stores/work/task-ops.ts` already absorbed `scheduledEndDate` / `resolveTaskScheduleSpan`; wait for `workspace-seams-composer-dnd-agenda` (`22/23` -> `23/23`) to finish and remove its temporary QA scripts (`scripts/qa-{capture,probe}-temp.ts`) before launching Wave 2, and apply surgical edits to `eslint.config.mjs` / `static-guardrails.test.ts` preserving its new `rules-layout.ts` gates.
- **[Risk] Double Markdown parsing on 500 KB docs or stale `spaceTreeCache` across workspaces.** → **Mitigation**: Thread `ParsedDocument` from `prepare` into `ProseTreeStore` (asserted via parse-count test + `perf-1000-docs.test.ts`), keep `spaceTreeCache` strictly per-`InkadeDbKernel` instance, and invalidate synchronously on all `workspaceAuth` space mutations.
- **[Risk] `check:ratchet-lock` or `check:health:strict` regression.** → **Mitigation**: Keep every `.ts` file `<= 1000` lines (target `<= 400` lines) and complexity `<= 35`, preserve `packages/db/src/repositories/` and `scope-pushdown.ts`, retire `task.repo.ts` with `retired: true` + add active `WorkStore` & `CommandPipeline` mutation targets at `>= 85%`, and run full `check:static` + `check:coverage` + targeted `test:mutation`.

## Migration Plan

Execute sequentially on a single working branch (coordinated with `workspace-seams-composer-dnd-agenda` merge order) with zero dual-write compatibility shims surviving beyond the change:

1. **Wave 1 — `packages/db` Concrete Kernel, 7 Stores, PRAGMAs & Telemetry (Build-Safe)**: Add `client.ts` read PRAGMAs (`temp_store = MEMORY`, bounded `cache_size`), implement `kernel.ts` (instance-scoped `spaceTreeCache`, slow-tx hooks, zero module globals) + 7 concrete stores (`stores/**`, including `object.batchLoadEntityTargets`), update `packages/db/src/{index,seed,test-helpers/sqlite-harness}.ts` and `packages/db` tests, and verify `bun test packages/db/` + `bun run typecheck` pass while keeping the repo compiling end-to-end.
2. **Wave 2 — Server Caller Cutover & Atomic Legacy Deletion**: Replace `apps/server/src/services/wiring/**` with `create-services.ts` (+ `wake/bridges.ts`), migrate `apps/server` services, `app.ts`, `bootstrap.ts` (literal `dialect: "sqlite"`), `entity-target-auth.ts` (SQL `IN` batch delegation), and `scripts/db-*.ts` onto `InkadeDbKernel`, then **in the same wave physically delete `packages/db/src/repositories/ports/**` (33 files), `StorageDialect`, `InkadeRepositories`, `createSqliteRepositories`, legacy `*.repo.ts`, and `services/wiring/**`**; verify `bun run typecheck`, `check:orphans`, `check:fts-schema`, and server/db tests pass.
3. **Wave 3 — Decentralized `CommandPipeline` Core**: Implement `defineCommand`, `command-pipeline.ts` (`run`, `runGroup`, `runBulkChunked`), `pre-write-guards.ts` (single-parse `ParsedDocument` passthrough), `post-commit.ts` (`(workspaceId, reason)` coalescing), and declarative `idempotencyKey`, proven by concurrency, bulk-yield, parse-count, and rollback-silence tests.
4. **Wave 4 — Complete Write-Ingress Cutover (External + Internal)**: Migrate REST (deleting `dispatcher.ts`/`dispatch/**` and `SYNC_POKE_ENTITY_PATH_PATTERNS`), MCP (deleting `shouldEmitMcpSyncPoke`), Import Hub Pass 1 (`doc-writer.ts`) & Pass 2 (`wikilink-rebind.ts`) onto `runBulkChunked`, Sync V2 Push onto `run`/`runGroup`, and internal/background writers (`briefing/rag-runner.ts`, `ingest/{webhooks,feeds,audio}.ts`, `pdf-service.ts`, `AuditRollbackService`).
5. **Wave 5 — Boundary Guardrails & Ratchet Alignment**: Update `eslint.config.mjs`, `.dependency-cruiser.cjs`, and `scripts/run-mutation-tests.ts` (retire `task.repo.ts` + register active `WorkStore` & `CommandPipeline` targets), and add static/behavioral anti-bypass tests.
6. **Wave 6 — Zero Dead-Exports Sweep & Documentation Sync**: Prune all dead exports across the monorepo, tighten `KNIP_BASELINE.deadExports` to `0` (updating `scripts/static-guardrails.test.ts`), and synchronize `AGENTS.md`, `docs/ARCHITECTURE.md`, and `docs/DEVELOPMENT-STANDARDS.md`.
7. **Wave 7 — Full Gate, Perf & Live-Stack Sign-Off**: Run `check:static`, `lint`, `typecheck`, `build:plugins`, full `test`, exclusive `perf-1000-docs.test.ts`, `check:coverage`, targeted `test:mutation`, and `verify-inkade` live smoke check.

**Rollback Strategy**: Because V3.1 performs zero SQLite DDL changes and zero external wire changes, rollback at any point before merge is a clean git revert with zero database migration rollback risk.
