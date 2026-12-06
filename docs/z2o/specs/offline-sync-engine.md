# Living Spec · Inkade Offline Sync Engine & Standalone Desktop Sidecar

> Canonical references:
> - `docs/OFFLINE-SYNC-ENDSTATE-ARCHITECTURE.md` (`ENDSTATE_ARCHITECTURE_V2.1_FINAL`)
> - `docs/OFFLINE-SYNC-EXECUTION-PLAN.md` (`EXECUTION_PLAN_AND_RFC_V2.1_FINAL`)

## Purpose & Primitives

Deliver the production-grade Server-Authoritative Offline Sync Engine (`@inkade/sync-engine` + `/api/v1/sync/{push,pull,checksums,blobs}` + `0005_sync_engine.sql`) across Web, Desktop, Mobile, and Clipper, plus optional Zero-Setup Local Standalone Desktop Sidecar (Mode A / Mode B / Mode C), with zero throwaway shims and full coverage of Red-Team risks R1–R17.

## Behavior & Edge Cases

- **M1 (Protocol & Server Engine)**: `SyncProtocolV1`, deterministic monotonic ULID IDs, pure-JS SHA-256/XXH64, `node-diff3` + `remark` AST 3-way merge gate, 5-table migration `0005`, Repo-level atomic `recordSyncChange` with overwrite compression, natural-key Daily/Inbox redirection, `markdown_task.patch`, outline cycle/resurrection tolerance, Two-Stage Bootstrap (`bootstrapStartSeq`), Mode C root-container CVR, 1C1G `<15ms` checksum buckets, >400KB blob chunk upload & oversize pull pointers, 50-doc chunked import yield, `SESSION_EXPIRED` vs `TOKEN_REVOKED` 401 codes, `YjsSyncHub` route tightening, and native-shell Origin/Sandbox policy.
- **M2 (`@inkade/sync-engine`)**: Four runtime-isolated subpaths (`./`, `./idb`, `./worker`, `./sqlite-adapter`), dual physical Dexie DBs (`inkade_outbox` strict + `inkade_replica` self-healing), cross-DB monotonic version guard, cross-`patch_meta` compaction, `A→B→C` Rebase & active editor bridge, aggregate-root partitioning + `dependsOn` tiered packing, Web Locks Leader + `bfcache`/`versionchange`, 20k MiniSearch hybrid tokenizer Worker, and SQLite FTS5 adapter.
- **M3 (Web / Desktop Local-First & Safe PWA)**: `@inkade/sdk/react` local-first bridge, zero-shim replacement of legacy capture/draft queues, persistent auto-merge review banner with one-click rollback & orphaned highlight indicators, responsive conflict drawer (`duplicateOf`), truthful `OfflineSyncSettings` with 50-entry diagnostics log & Markdown/ZIP escape hatch, `registerType: "prompt"` safe PWA updates, and `?embed=1` zero-disk memory store.
- **M4 (Cross-Platform Attachments, Mobile & Clipper)**: Deterministic `att_<ulid>` + `X-Inkade-Attachment-Status: uploading` hot reload + 24h Mark-and-Sweep GC, Web SW `injectManifest` attachment interceptor, Desktop authenticated Blob URL `AttachmentResolver` + dual CSP, Mobile bundled `apps/web/dist` + Expo Native Module (`WKURLSchemeHandler`/`WebViewAssetLoader` GET/HEAD only) + native HTTP bridge + shared `expo-sqlite` FTS5, and Clipper `/sync/push` integration respecting Clipper Runtime Split.
- **M5 (Chaos Verification & Zero-Shim Cleanup)**: Added `e2e/offline-sync-chaos.spec.ts` covering CDP `setOffline(true)` reload & convergence, 3-way merge + highlight re-anchoring & `duplicateOf` isolation, Daily `redirected` + `nod_dtpl_*` deduplication, >400KB chunked blob + oversize streaming SHA-256 + 413 halving, Mode C `cvr_reconcile` + `TOKEN_REVOKED`/`SESSION_EXPIRED` 401 layering, `sync_epoch` mismatch, `/settings?section=sync` replica reset, and dual-tab leader failover (live server protocol suites verified; Chromium browser UI scenarios await `apps/web/src/lib/sync-runtime.ts` `getSnapshot()` memoization fix for React 19 `useSyncExternalStore` #185; full Yjs removal stays scoped to Wave 5A/5B).
- **M6 (Desktop Local Sidecar & Mode C Migration)**: Delivered static inline Drizzle SQL, `sidecar.rs` (`sidecar.lock`, `127.0.0.1:3456` fallback `:0`, `INKADE_SIDECAR_SECRET`, `INKADE_SANDBOX_SAME_SITE=true`, `VACUUM INTO` pre-migrate backup & `-wal/-shm` cleanup), `sidecar-bridge.ts`, `migration-engine.ts`, `markdown-mirror.ts`, `~/.config/inkade/local-server.json` MCP auto-discovery (`packages/cli/src/local-discovery.ts`), dual-mode onboarding, and Mode C cloud migration wizard.

## Module Map (Shipped M1–M6)

- **Core & DB**: `packages/core/src/{types/sync.ts, sync/schemas.ts, sync/deterministic-ids.ts, sync/merge3.ts}`, `packages/db/drizzle/0005_sync_engine.sql` (5 sync tables), `SyncRepo` (`packages/db/src/repositories/ports/index.ts`)
- **Server Sync Engine**: `apps/server/src/routes/v1/sync.ts`, `apps/server/src/services/sync/{sync-push-service.ts, sync-push-document.ts, sync-push-outline.ts, sync-push-entities.ts, sync-pull-service.ts, sync-blob-store.ts, sync-checksums-service.ts}`
- **`@inkade/sync-engine` (4 subpaths)**: `packages/sync-engine/src/{index.ts, idb.ts, worker.ts, sqlite-adapter.ts}` (`core/{engine, compactor, partitioner, rebase, sdk-transport, attachment-gc, memory-store}.ts`, `idb/{replica-db, outbox-db, leader-elector, namespace-registry, quota}.ts`, `worker/{minisearch-index, tokenizer, rpc}.ts`, `sqlite/{schema, replica-store, outbox-store, fts-search, fts-tokenizer, tx}.ts`)
- **SDK & React Bindings**: `packages/sdk/src/{resources/sync.ts, react/sync-provider.tsx, react/sync-hooks.ts, react/sync-query-bridge.ts}`
- **Web App & PWA**: `apps/web/src/{sw.ts, lib/sync-runtime.ts, lib/pwa-update.ts, features/sync/*, pages/settings/OfflineSyncSettings.tsx}`
- **Mobile & Clipper**: `apps/mobile/modules/inkade-offline-shell/*`, `apps/mobile/scripts/sync-web-dist.ts`, `apps/mobile/src/{api/native-http-bridge.ts, api/offline-sync-controller.ts, storage/sync-sqlite-store.ts}`, `apps/clipper/src/core/clip-sync.ts`
- **Desktop Sidecar & CLI Discovery**: `apps/desktop/src-tauri/src/sidecar.rs`, `apps/desktop/src/{sidecar-bridge.ts, migration-engine.ts, markdown-mirror.ts}`, `packages/cli/src/local-discovery.ts`
- **E2E Chaos Suite & Living Docs**: `e2e/offline-sync-chaos.spec.ts`, `docs/{ARCHITECTURE.md, DEPLOYMENT.md, DEVELOPMENT-STANDARDS.md, MOBILE-ARCHITECTURE.md}`

## Verification Contract

- Per-slice: targeted unit/property tests + `bun run lint:changed` + `bun run check:static`
- Milestone integration: `bun run typecheck` + `bun run test` + targeted E2E
- Final gate: `bun run check:static`, `bun run typecheck`, `bun run lint`, `bun run test`, `bun run check:coverage`, `bun run test:mutation`, `bun run build:web`, Clipper `verify-bundles.ts`, Playwright E2E + `test:e2e:a11y`.

## Decision Log

- `2026-12-07`: Branched `feat/offline-sync-engine` from `main @ 93ab0942` in isolated integration worktree `/Users/euanguo/Documents/projects/personal/inkade-worktrees/offline-sync-engine`.
- `2026-12-07`: Bucket assignment in `sync_entity_checksums` hashes `entityId` (stable partition `0..63`), while `hash_hi`/`hash_lo` hash `entityId:entitySeq` for commutative bucket sum verification.
- `2026-12-07`: Wave 5C added `e2e/offline-sync-chaos.spec.ts` and synced M1–M6 living docs (`ARCHITECTURE.md`, `DEPLOYMENT.md`, `DEVELOPMENT-STANDARDS.md`, `MOBILE-ARCHITECTURE.md`). All 5 live-server Sync Engine protocol chaos probes pass against E2E server, while real-Chromium UI E2E scenarios expose a pre-existing React 19 `useSyncExternalStore` infinite loop (`React error #185`) in `apps/web/src/lib/sync-runtime.ts` (`getSnapshot()` returning fresh object literals) + `apps/web/src/features/sync/WebSyncProvider.tsx`, queued outside Wave 5C's mutually-exclusive write scope.
