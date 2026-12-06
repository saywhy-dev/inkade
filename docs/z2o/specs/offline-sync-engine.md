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
- **M5 (Chaos Verification & Zero-Shim Cleanup)**: Full chaos E2E + 1,000-round PBT + 20k benchmark; complete removal of half-wired Yjs & legacy offline adapters per ADR-SYNC-002 and §7; synchronized CI gates (`coverage.ts`, `run-mutation-tests.ts`, `check-coverage-ratchet.ts`, `check-web-bundle-budget.ts`, `prune-docker-runner-modules.ts`).
- **M6 (Desktop Local Sidecar & Mode C Migration)**: Static inline Drizzle SQL, `bun build --compile` smoke, `sidecar.rs` (`sidecar.lock`, `127.0.0.1:3456` fallback `:0`, `INKADE_SIDECAR_SECRET`, `INKADE_SANDBOX_SAME_SITE=true`, `/internal/shutdown` + stdin EOF + Win32 Job Object, cloud-drive guard, `VACUUM INTO` pre-migrate backup & `-wal/-shm` clean rollback), `~/.config/inkade/local-server.json` MCP auto-discovery, dual-mode onboarding, and Mode C cloud migration wizard.

## Verification Contract

- Per-slice: targeted unit/property tests + `bun run lint:changed` + `bun run check:static`
- Milestone integration: `bun run typecheck` + `bun run test` + targeted E2E
- Final gate: `bun run check:static`, `bun run typecheck`, `bun run lint`, `bun run test`, `bun run check:coverage`, `bun run test:mutation`, `bun run build:web`, Clipper `verify-bundles.ts`, Playwright E2E + `test:e2e:a11y`.

## Decision Log

- `2026-12-07`: Branched `feat/offline-sync-engine` from `main @ 93ab0942` in isolated integration worktree `/Users/euanguo/Documents/projects/personal/inkade-worktrees/offline-sync-engine`.
- `2026-12-07`: Bucket assignment in `sync_entity_checksums` hashes `entityId` (stable partition `0..63`), while `hash_hi`/`hash_lo` hash `entityId:entitySeq` for commutative bucket sum verification.
