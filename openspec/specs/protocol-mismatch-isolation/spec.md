# protocol-mismatch-isolation Specification

## Purpose

Isolate Sync V3 D5 protocol-mismatch blocking strictly to the active workspace namespace while preserving inactive-namespace diagnostics, enforce a fail-closed domain-write guard on `InkadeClient` with explicit recovery/read-only exemptions, and merge local `DraftSafetyController` drafts into Web and Mobile escape bundles.

## Requirements

### Requirement: Per-Namespace Protocol Mismatch Isolation
Protocol-mismatch detection SHALL compute `blocked`, `primaryReason`, `recoveryActions`, and blocking counts strictly from the active namespace, retain `inactiveNamespaceDiagnostics` on `SyncEngineState` even when unblocked, and scope `confirmDiscardProtocolMismatchAndResetReplica` strictly to the active namespace.

#### Scenario: Inactive namespace legacy records do not lock the active workspace
- **WHEN** the active workspace namespace matches the expected sync protocol version while an inactive persisted namespace contains an unstamped or older-version mutation
- **THEN** `blocked` is `false`, `primaryReason` is `null`, the active namespace syncs normally, `inactiveNamespaceDiagnostics` remains inspectable in engine state and recovery UI, and active discard does not silently cascade into inactive namespaces

### Requirement: App-Layer Escape Export Merging Local Drafts Under Protocol Mismatch
When the active namespace enters protocol-mismatch blocked state, the sync engine SHALL halt remote sync cycles and incompatible outbox writes while local `DraftSafetyController` buffers remain writable, and Web/Mobile app-layer export adapters SHALL merge local unsaved drafts (including Web `inkade:outline-emergency-ops:v1:` outline emergency snapshots) with outbox rows into recovery and exit escape bundles.

#### Scenario: User continues typing locally and exports recovery bundle under protocol mismatch
- **WHEN** the active namespace is blocked due to a sync protocol mismatch, the user edits a document locally, and triggers protocol-mismatch or session-exit escape export on Web or Mobile
- **THEN** network push/pull and incompatible outbox enqueue remain blocked, `DraftSafetyController` persists the local text safely without throwing, and the app-layer export seam merges both outbox records and local unsaved drafts into the escape bundle

#### Scenario: Web escape export preserves pending outline emergency operations
- **WHEN** Web `localStorage` contains a non-empty `inkade:outline-emergency-ops:v1:` snapshot alongside malformed or empty entries and the user triggers ZIP or Markdown escape export
- **THEN** the non-empty outline operations snapshot is included in `supplemental-drafts.json`, `drafts/local-outline-ops-*.md`, and single-file Markdown export without crashing on malformed/empty entries or mutating `sync-engine`'s pure `exportEscapeBundle()`

### Requirement: Domain-Scoped Client Guard Preventing Online REST Divergence Under Protocol Mismatch
While the active namespace is blocked by protocol mismatch, mutating domain REST requests SHALL fail closed at the `InkadeClient` transport guard (including standalone Web `/capture` windows synchronized via per-origin storage state) with `InkadeApiError(409, "PROTOCOL_MISMATCH_BLOCKED", ...)` and surface recovery UI, while sync, auth, sign-out, search, embed, diagnostic, and read-only `POST` endpoints remain exempt.

#### Scenario: Online domain mutation is blocked while recovery, sign-out, and read-only POST endpoints remain reachable
- **WHEN** the active namespace is blocked by protocol mismatch and the client attempts a domain write (document, outline, task, `entity-links`, `entity-tags`, `milestones`, `property-schemas`, `preferences`, `workspaces`, `context-packs`, `pdf`, `pdf-assets`, `thread-bindings`, `import/commit`, `audit-logs/*/rollback`, `audit/batches/*/rollback`) versus a sign-out, auth, diagnostic, sync recovery, or read-only `POST` (`views/query`, `artifacts/validate`, `artifacts/:id/sandbox-ticket`, `import/preview`, `context-packs/render-adhoc`) call
- **THEN** the domain write fails closed with `PROTOCOL_MISMATCH_BLOCKED` and directs the user to recovery UI, while `/api/v1/sync/*`, `/api/auth/*`, `/api/v1/auth/*`, `/api/v1/maintenance/*`, `/api/v1/search/*`, `/api/v1/embed/*`, and the read-only `POST` endpoints remain unblocked

#### Scenario: Standalone `/capture` window blocks writes when the same-origin main tab is D5-blocked
- **WHEN** the main Web tab persists the per-origin protocol-mismatch flag for its server URL and a standalone `/capture` window attempts a synced domain write (before or after a `storage` event)
- **THEN** the `/capture` window's `InkadeClient` rejects the write fail-closed with `InkadeApiError(409, "PROTOCOL_MISMATCH_BLOCKED", ...)`, keeps another server origin unaffected, and re-enables writes as soon as the flag clears
