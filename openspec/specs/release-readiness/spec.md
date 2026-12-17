# release-readiness Specification

## Purpose

TBD - created by archiving change v1-release-blocker-remediation. Update Purpose after archive.

## Requirements

### Requirement: Public Digital Garden Saved View Scope Enforcement
Public Digital Garden sites backed by a `saved_view` MUST evaluate every configured filter dimension (`spaceId`, `kind`, `tag`, `pinnedOnly`, `unreadOnly`, `query`, `propertyFilter`, `rules`) exclusively against active, non-trashed, non-system workspace documents, with zero fallback paths that bypass `spaceId` or other filters.

#### Scenario: Saved View with spaceId and query excludes other spaces
- **WHEN** a public site uses a `saved_view` filtering `spaceId = spc_public` and `query = roadmap`
- **THEN** a private document in `spc_private` whose title contains `roadmap` MUST NOT appear in `/api/v1/public/sites/:slug`, `/api/v1/public/sites/:slug/docs/:docSlug`, or `/site/:slug/feed.xml`

#### Scenario: Rules-only Saved View enforces rules strictly
- **WHEN** a public site uses a `saved_view` defined solely via `filter.rules`
- **THEN** only documents matching those rules in active spaces are exposed publicly

### Requirement: Cross-Account LocalStorage & Draft Isolation
Switching accounts or logging out MUST NEVER expose a previous user's localStorage drafts, conflict markers, offline create queues, or SW attachment caches to a subsequent user in the same browser.

#### Scenario: Identity switch with unsynced drafts cannot leak to new account
- **WHEN** User A has unsynced local drafts (Quick Capture, `/docs/new`, emergency article/outline drafts, or offline create queue) and User B signs in on the same browser
- **THEN** User B MUST NOT read User A's drafts or replay User A's offline queue, and normal sign-out MUST also clear `inkade:doc-emergency-conflict:v1:*` and cached whoami metadata

### Requirement: Atomic SQLite Pre-Migration Restore & Fail-Closed Boot
`restoreSqliteFromBackupSafe` MUST stage and integrity-check the restored database before moving or replacing the active database, and startup MUST fail-closed instead of initializing an empty database when recovery artifacts (`*.restoring` or `corrupted/`) exist while `dbPath` is missing.

#### Scenario: Failed copy during backup restore does not cause silent blank DB on restart
- **WHEN** `restoreSqliteFromBackupSafe` encounters an I/O error during backup staging
- **THEN** the active database remains intact (or startup refuses to create a fresh blank database when recovery artifacts exist)

### Requirement: Bounded Sync V3 Blob Staging Lifecycle
`SyncBlobStore` MUST prune expired staging blobs automatically (startup, periodic schedule, shutdown) and release consumed blobs after committed pushes so per-principal quotas never permanently deadlock sync with HTTP 429.

#### Scenario: Consumed large document push does not permanently consume staging quota
- **WHEN** a principal pushes >64 large (>400 KB) document revisions sequentially
- **THEN** consumed staging directories are released and subsequent pushes succeed without permanent HTTP 429 deadlock

### Requirement: Revision Attachment Durability
Restoring an article or outline revision MUST re-establish `object_blobs` inline bindings within the restore transaction, and orphan blob GC MUST protect blobs referenced by retained revisions and artifact sources.

#### Scenario: Attachment removed from head survives orphan GC and works after revision restore
- **WHEN** an image is removed from the latest document version, orphan GC runs, and the user restores the earlier revision containing that image
- **THEN** `object_blobs` binding is restored and downloading the attachment succeeds with HTTP 200

### Requirement: Direct Sub-Path Mounting (`INKADE_BASE_PATH`)
When `INKADE_BASE_PATH` is configured (e.g. `/notes`), `/<base>/api/v1/*`, `/<base>/api/auth/*`, `/<base>/mcp`, `/<base>/site/:slug/feed.xml`, SPA routes, healthchecks, and generated share/site/attachment/RSS URLs MUST resolve consistently without 404s.

#### Scenario: Direct sub-path boot loads workspace without 404
- **WHEN** the server runs with `INKADE_BASE_PATH=/notes` and a browser loads `/notes/`
- **THEN** `/notes/api/v1/bootstrap`, `/notes/api/v1/health`, and `/api/v1/health` all respond 200 without 404 errors

### Requirement: Release Gate, Packaging & Privacy Hygiene
`check:ratchet-lock --ci-auto` MUST succeed on `refs/tags/v*` and initial `main` pushes; tracked files MUST contain zero personal absolute paths or internal thread references; Firefox Clipper manifests MUST include `gecko.data_collection_permissions`; and all workspace/manifest/MCP/health versions MUST align to `INKADE_VERSION`.

#### Scenario: Tag push targeting main passes ratchet lock
- **WHEN** `check:ratchet-lock --ci-auto` executes with `GITHUB_REF=refs/tags/v0.1.0` and all-zero `GITHUB_EVENT_BEFORE`
- **THEN** it resolves a valid non-self-referential baseline and passes without self-reference failure
