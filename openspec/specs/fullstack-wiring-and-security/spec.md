# fullstack-wiring-and-security Specification

## Purpose

TBD - created by archiving change web-fullstack-craft-and-wiring-remediation. Update Purpose after archive.

## Requirements

### Requirement: Web SQLite WASM Asset Resolution & Graceful Degradation
The Web client MUST resolve `wa-sqlite.wasm` and `wa-sqlite-async.wasm` via build-time string asset URLs (never non-cloneable function callbacks or bare `.vite/deps` relative URLs) so both Vite dev and production builds serve `application/wasm` rather than SPA `index.html`.

#### Scenario: Dev mode task toggle initializes SQLite cleanly
- **GIVEN** the user opens Inkade in Vite dev (`localhost:5173`) or a nested route
- **WHEN** the local-first SQLite Worker opens `wa-sqlite.wasm` (or falls back to `wa-sqlite-async.wasm`)
- **THEN** the request resolves to a valid WebAssembly binary (`00 61 73 6d`) without hitting SPA HTML fallback
- **AND** if local SQLite initialization fails (e.g., `OpfsNamespaceLockedError`), `runtime.start()` rolls back `started=false`, surfaces a localized actionable degraded state rather than raw `Aborted(CompileError...)` in a Toast, and allows online fallback or retry.

### Requirement: Fail-Closed Scope Presets & Domain Action Endpoints
Token presets, briefing source space selectors, thread binding state transitions, and document revision restores MUST enforce fail-closed scope and domain state-machine invariants on both client and server.

#### Scenario: Connect AI default preset mints strictly scoped token
- **GIVEN** the user opens Connect AI with the default `daily_partner` preset
- **WHEN** they click Generate immediately without manually toggling spaces
- **THEN** `presetSpaceIds` is already materialized from the preset's `defaultSpaceSlugs`
- **AND** if a preset has `requiresSpaceSelection: true` or the user clears all spaces in Briefing/Connect AI, submission is blocked rather than silently expanding `spaceIds` to `"*"`.

#### Scenario: Thread binding retry wakes ADE and PATCH cannot bypass approval
- **GIVEN** a caller with `append` permission calls `PATCH /api/v1/thread-bindings/:id`
- **WHEN** the payload attempts to mutate `pendingApproval` or transition approval/execution status
- **THEN** the server rejects the field mutation; retrying a failed binding uses `POST /api/v1/thread-bindings/:id/retry` which atomically updates state and enqueues a `wake.enqueued` event, and undoing an approval requires `write` permission via a dedicated command.

### Requirement: Document Version vs Revision Consistency & Accurate History Review
Metadata-only document updates MUST NOT trigger false content autosave conflicts or corrupt history revision diffs.

#### Scenario: Viewing diff when doc.version exceeds latest stored revision
- **GIVEN** a document at `doc.version = 6` whose latest content revision row is `v1`
- **WHEN** the user opens History Review (`v1 -> v6`)
- **THEN** the review surface synthesizes or fetches the current document content for `v6` instead of comparing `v1` against `""`, renders accurate scrollable diffs and section line counts, and preserves hunk navigation across Article and Outline views.

### Requirement: Device-Scoped Appearance & Identity-Scoped Storage Registry
Appearance settings (theme, surface, accent, skin, icon pack, shell style, typeset, motion) MUST be strictly device-local, and switching accounts or workspaces MUST clear all identity/workspace-scoped client state.

#### Scenario: Switching accounts or workspaces leaves zero stale state
- **GIVEN** User A has pending preference edits and open workspace tabs
- **WHEN** User A signs out and User B signs in (or switches workspace)
- **THEN** `inkade:preferences:v1` and `useWorkspaceTabsStore` are reset by the central identity/workspace cleanup registry so User A's tabs and pending server patches never leak into User B.
