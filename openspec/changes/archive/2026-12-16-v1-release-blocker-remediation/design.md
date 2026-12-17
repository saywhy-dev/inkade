# Design: Inkade v1.0 Pre-Release Blocker Remediation

## Architectural Constraints & Non-Negotiables
1. **Zero Compatibility / Zero Legacy Shims**: Follow `AGENTS.md` strictly — no deprecated aliases, no dual-write shims, no lowered ratchet ceilings.
2. **Anti-Goodhart Guardrails**: Never modify `HEALTH_RATCHET_CEILINGS`, `DEFAULT_COVERAGE_THRESHOLDS`, `DEFAULT_MUTATION_TARGETS`, or `MAX_MCP_TOOL_COUNT`. Never add `.skip`/`.only`/`.todo`.
3. **100% i18n Symmetry**: Every user-visible string added or changed in `packages/i18n/src/locales/zh-CN/` MUST be mirrored identically in `packages/i18n/src/locales/en-US/` and verified with `bun run check:i18n`.
4. **Zero Dead Exports (`check:knip`)**: Every new export must have a live production caller or remain module-private.
5. **Single Version SSOT**: Define `INKADE_VERSION` in `packages/core/src/version.ts` (aligned to root `package.json` `0.1.0`) and consume it across `/api/v1/health`, MCP `serverInfo.version`, `context-pack-service`, and `scripts/check-version-parity.ts`.

## Key Root-Cause Fixes

### 1. Security & Scope Pushdown (P0-01, P0-02, P1-03, P1-07)
- **Digital Garden Saved View (`apps/server/src/services/public-site/selection.ts`)**:
  - Remove the query-only `title`/`excerpt` fallback (`selection.ts:71-77`).
  - Pass `filter.rules`, `filter.propertyFilter`, `filter.spaceId`, `filter.kind`, `filter.tag`, `filter.pinnedOnly`, `filter.unreadOnly` faithfully into `evaluateViewQueryOnDocuments` (or shared view query evaluation), and restrict `workspaceDocs` to `activeSpaces` (excluding archived/trashed/system docs).
- **Cross-Account LocalStorage Isolation (`apps/web/src/lib/session-exit-auth.ts`, `SignInView.tsx`, `api.ts`, `user-scoped-storage.ts`, draft modules)**:
  - Never ignore `purgeIdentitySwitchLocalState() === false`. On identity switch when `beginSessionExitGuard()` reports `blocked`, either fail-closed and block switching until exported/discarded OR atomically quarantine unsynced shared-key drafts under an `ownerKey`-scoped key and clear all shared keys + SW attachment caches before completing login.
  - Partition/validate `ownerKey` on read for `quick-capture-draft`, `new-doc-draft`, `doc-emergency-draft`, `outline-emergency-ops`, and `offline-create-queue`.
  - Add `inkade:doc-emergency-conflict:v1:`, `inkade:new-doc-draft-active:v1:`, `inkade:new-doc-draft-create-started:v1:`, and `inkade:qc-cached-whoami:v1` to `clearUserScopedLocalStorage()`.
- **7 Server Scope/SSRF/Bootstrap Gaps**:
  - `import/preview.ts` + `matching.ts`: scope-filter `existingDocs` before dedupe matching so out-of-scope `dedupeMatchedDocId` cannot leak.
  - `calendar-service.ts`: replace `permission === "admin" && spaceIds === "*"` with `isUnrestrictedAdmin(principal)` and enforce `tagAllowlist`/`allowedTrustTiers`/`allowedEntityTypes` in `canReadWorkspaceExternalCalendars`.
  - `sync/pull/scope.ts` + `packages/db/src/repositories/sqlite/sync-hydrate-scope.ts`: treat `tagAllowlist.length === 0` as fail-closed (`isEmptySyncScope` returns `true` and SQL emits `0 = 1`).
  - `entity-comment-service.ts` + `context-pack/entity-resolver.ts`: enforce per-comment `allowedTrustTiers` in `listCommentThreads` and summary comment rendering.
  - `pdf-service.ts`: replace `allowPrivateLoopback: settings.provider === "ollama"` with `isPrivateAiEndpointExplicitlyAllowed(settings.baseUrl)`.
  - `bootstrap-service.ts` + `app.ts` + `auth/principal.ts`: guard initial owner bootstrap and `/api/auth/sign-up/*` atomically (single serialized lock/transaction); stop `resolveAuthenticatedUserPrincipal` from implicitly claiming default workspace owner on arbitrary authenticated requests.
  - `document/{write-validation,update}.ts` + `tag-service.ts`: enforce per-tag `tagAllowlist` checks on explicit `tags` create/update/replace and on `detachTag`.

### 2. Data Integrity, SQLite Backup, Sync V3 & Graceful Shutdown (P0-03, P0-04, P0-05, P0-06, P1-04, P1-05, P1-06)
- **Atomic SQLite Restore (`packages/db/src/client.ts`)**:
  - Stage backup copy into `${dbPath}.restoring`, run `PRAGMA quick_check` on the staged copy, fsync, and only then atomically move existing `.db`/`-wal`/`-shm` into `corrupted/<ts>/` and rename `.restoring` into `dbPath` (with rollback back to original if final rename fails).
  - On `createSqliteDatabase()`, if `dbPath` is missing/zero-byte BUT `${dbPath}.restoring` or non-empty `corrupted/` directory exists alongside `dbPath`, fail-closed with an actionable recovery error rather than silently creating a blank DB.
- **Sync V3 Blob Store Cleanup (`apps/server/src/services/sync/sync-blob-store.ts`, `create-services.ts`, `sync-push-service.ts`)**:
  - Call `pruneExpiredBlobs()` at startup, on a periodic hourly timer (cleaned up on shutdown), and on shutdown.
  - Delete/release assembled blob directories after committed push consumption (or mark consumed and exclude from active staging quota) so per-principal quota only bounds live pending uploads.
- **Revision Restore & Orphan GC Protection (`revisions.ts`, `outline/tx-helpers.ts`, `packages/db/src/repositories/sqlite/stores/blob/attachment-ops.ts`)**:
  - Re-run `prepareInlineBlobRefs` + `reconcileInlineBlobRefsInTx` inside the same transaction when restoring article or outline revisions.
  - Extend orphan GC candidate SQL to exclude blobs referenced by retained `document_revisions` (`content_markdown`, `outline_snapshot_json`) and `document_artifacts` (`sources_json`).
- **Workspace ZIP Fidelity & Truthful Copy (`export-service.ts`, `import/**`, `packages/core/src/types/export.ts`, `packages/i18n/**`)**:
  - Preserve frontmatter system metadata (`icon`, `docStatus`, `slug`, `dailyDate`, `updatedAt`), PDF asset metadata (`pageCount`, `annotations`, `extractedPages`), custom object original `spaceId`/`createdAt`/`updatedAt`, document property schemas, and outline node attachment bindings (`nodeId`) across ZIP export/import.
  - Update `zh-CN` & `en-US` export success copy so it accurately states content export scope (documents, outlines, attachments & custom objects; use SQLite database backup for full disaster recovery including built-in tasks/projects/comments/views).
- **Graceful SIGTERM & Post-Commit Durability (`apps/server/src/index.ts`, `app.ts`, `command-pipeline.ts`, `semantic-search-service.ts`, `briefing-service.ts`, `document/lifecycle.ts`)**:
  - Stop accepting new connections (`server.stop(false)`), await in-flight requests, tracked `PostCommitQueue` flushes, active cron jobs, and semantic index jobs within a bounded grace window, then checkpoint WAL & close SQLite cleanly.
  - Persist purged blob storage keys into `pending_blob_unlinks` inside the DB transaction and drain `pending_blob_unlinks` + schedule missing semantic chunk repair on startup.
- **Client Offline Drafts, Optimistic Locking, Protocol Upgrade & Multi-Tab OPFS**:
  - Carry `expectedVersion` in `local-first-document-meta.ts` outbox ops; in `engine-drafts.ts`, only delete entries from `pendingLocalDrafts` after persistence succeeds; in `sync-runtime.ts` `flushAndCloseForUpdate`, flush/stop engine *before* closing `tabRpcHost`/`tabRpcClient`.
  - In `useDocumentEmergencyDraftLifecycle.ts`, retain emergency draft in `localStorage` until `replayEmergencyDraftOnline` succeeds.
  - On `TOKEN_REVOKED`, preserve unsynced server-replica edits/outbox/dead-letters into isolated escape bundle before physical namespace wipe.
  - Return explicit `PROTOCOL_VERSION_MISMATCH` from server sync push/pull and handle it in `packages/sync-engine` by entering `protocolMismatchBlocked` (keeping Outbox intact rather than dead-lettering as `VALIDATION_ERROR`) + check `workspaceSchemaVersion`.
  - In `sqlite-backend.ts`, dispose timed-out/failed worker and reset `ensureOpen` state; in `wa-sqlite-backend.ts`, avoid silent fallback from OPFS to a brand-new empty IDB DB when another tab owns OPFS for the same namespace.

### 3. Sub-Path Mounting, PWA, Packaging, CI/CD, Privacy & Docs (P0-07..10, P1-01, P1-02, P1-07..09)
- **`INKADE_BASE_PATH` End-to-End (`apps/server/src/app.ts`, `routes/static-spa.ts`, `share-service.ts`, `public-site/**`, Web/Editor URL helpers)**:
  - Add request path prefix stripping/routing when `configuredBasePath` is non-empty so `/<base>/api/v1/*`, `/<base>/api/auth/*`, `/<base>/mcp`, and `/<base>/site/:slug/feed.xml` work directly, while `/api/v1/health` and `/<base>/api/v1/health` both respond 200.
  - Replace hardcoded `window.location.origin` / relative `/share/...` URL concatenation in Web & Editor with a single origin+basePath URL builder; prefix public share/site attachment and RSS URLs with basePath.
- **PWA Stale-Chunk Recovery (`apps/web/src/lib/pwa-update.ts`, `RouteErrorFallback.tsx`, `AppErrorBoundary.tsx`)**:
  - Expose standalone `activateWaitingSwAndReload()` usable outside `WebSyncProvider` and wire it into `RouteErrorFallback`, `AppErrorBoundary`, and `vite:preloadError` so public/pre-auth routes escape stale-chunk reload loops.
- **Docker, Desktop, Mobile & Clipper Packaging**:
  - `docker-compose.yml` & `.env.example`: forward all documented server env vars (via `env_file` + overrides) with a static parity test; `Dockerfile`: run `bun run build:plugins`, copy `dist/ade-plugins/inkade-ade-plugins.zip` + `LICENSE` + `THIRD-PARTY-NOTICES.md`, make `HEALTHCHECK` basePath-aware, and document bind-mount UID/chown in `docs/DEPLOYMENT.md`.
  - Desktop (`apps/desktop/src-tauri/tauri.conf.json`, `scripts/build-sidecar.ts`, `package.json`, `lifecycle.rs`): add `build:sidecar` & `build:desktop`, wire sidecar + `web-dist` bundle resources, tighten `--smoke` to assert real SPA assets (not fallback HTML), wire minimal `bundle.macOS.entitlements`, expand Tauri CSP `frame-src` to allow remote `https:` sandboxes, and set explicit `HOST=127.0.0.1` for sidecar.
  - Mobile (`packages/editor-host/src/MobileEditorCanvasPage.tsx`, `apps/mobile/src/editor/EditorCanvasWebView.tsx`, `apps/mobile/app.config.ts`, `.github/workflows/mobile-android-build.yml`): add React `ErrorBoundary` in `editor-host`, 10s init handshake timeout + retry in `EditorCanvasWebView`, `NSLocalNetworkUsageDescription` + `NSAllowsLocalNetworking` + explicit `versionCode`/`buildNumber` in `app.config.ts`, and `--apk` parity check in Android CI.
  - Clipper (`apps/clipper/package.json`, `scripts/manifests.ts`, `scripts/verify-bundles.ts`): align version to `0.1.0`, add required Firefox `gecko.data_collection_permissions: { required: ["none"] }` and `clipper@inkade.app`, and assert both in `verify-bundles.ts`.
- **Privacy Hygiene, Ratchet Lock, Release CI, Licensing & Docs**:
  - Scrub all 138 personal home-path occurrences, internal thread-storage paths, `@thread:thr_*`, and private hostnames from tracked files + add `scripts/check-privacy-hygiene.ts` (wired into tests/static checks).
  - Fix `scripts/check-ratchet-lock.ts` for `refs/tags/*` and initial `main` push (`before=0000...` where `merge-base === HEAD`) + tests.
  - Update `README.md` & `README.zh-CN.md` Quick Start with an executable `.env` secret-generation command (`bun run init:env` / `scripts/init-env.ts`).
  - Add `dev` + `workflow_dispatch` to `.github/workflows/ci.yml`, add `.github/workflows/release.yml` (`v*` tags, minimal `permissions`), create `CHANGELOG.md`, add `scripts/check-version-parity.ts`, update `THIRD-PARTY-NOTICES.md` + `scripts/check-licenses.ts` Cargo.lock & vendored coverage (with explicit documented approval for the 5 Tauri MPL-2.0 crates & `Unicode-3.0`/`OFL-1.1`), and rewrite `docs/INTEGRATION-GUIDE.md` for Sync V3 / 40 MCP tools / 49 `ID_PREFIXES` / 27 `CORE_ENTITY_TYPES` / accurate SDK/CLI distribution.
