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

### Requirement: Honest UI Dispatch Without Unclaimed Placeholder Bindings
Standalone Web and Mobile UI dispatch surfaces SHALL NOT insert unclaimed `PENDING_THREAD_PREFIX` placeholder bindings with zero wake delivery, SHALL preserve `suggestionMode` inside generated prompt instructions, and SHALL route cleanly between direct Embed/online-Bridge dispatch and structured clipboard context copy while keeping server `PENDING_THREAD_PREFIX` CAS protocols intact.

#### Scenario: Submitting standalone dispatch with suggestion mode enabled
- **WHEN** a user submits "Send to External AI" from standalone Web or Mobile (with no live Embed spawn or online Bridge session) and toggles `suggestionMode = true`
- **THEN** the generated structured prompt explicitly includes track-changes/suggestion instructions, copies structured context for the user's external tool, and creates zero unclaimed `PENDING_THREAD_PREFIX` zombie records

#### Scenario: Online Bridge or Embed host dispatch alongside backend MCP claim parity
- **WHEN** an active Embed host or online Bridge session dispatches work, or an MCP tool creates a server-backed pending binding and claims it via `claimThreadBinding`
- **THEN** live dispatch triggers the host/Bridge flow and existing MCP `PENDING_THREAD_PREFIX` CAS claim semantics continue working identically across all 40 MCP tools

### Requirement: Transactional Task Promotion Upon Active Claim or Running Transition
Delegating a task without an already-running external session SHALL retain the task's current workflow state (marking it pending claim) and SHALL atomically promote eligible tasks to `started` while recording `cancelRevertStatusId` inside the same database transaction only when the bound session is claimed or enters `running`.

#### Scenario: Delegating a task before an external agent claims the session
- **WHEN** an operator delegates an `unstarted` task creating a new `queued` binding without an already-running `bindingId`
- **THEN** the binding awaits claim (`queued`) and the task remains in its prior `unstarted` status rather than falsely jumping to `started`

#### Scenario: Claiming or transitioning a delegated binding to running and later canceling
- **WHEN** an external agent claims a delegated task binding (`claimBinding` with `status = "running"`) or transitions a `queued` binding into `"running"` via `updateBinding`
- **THEN** the server atomically promotes the task to `started` and persists `cancelRevertStatusId` in the same transaction, so subsequent `cancel_delegate` or sweep timeouts revert the task to its pre-run status

### Requirement: Graceful Comment Persistence on Stale Bindings and Bridge Forwarding
Creating a comment (including offline sync replay) targeting an inactive, released, or missing `mentionBindingId` SHALL persist the comment body with `bindingId = null` without failing with `409 CONFLICT`, and `createComment` SHALL forward `bridgeSessionId` to mention wake emission while explicit dispatch on an inactive binding still fails closed.

#### Scenario: Offline comment created against a binding that later released before sync replay
- **WHEN** an offline client submits a comment referencing a `mentionBindingId` whose binding was released or canceled prior to replay
- **THEN** the comment persists cleanly with `bindingId = null` and omits wake dispatch instead of stalling sync with `409 CONFLICT`, whereas explicit `POST /api/v1/comments/:id/dispatch` against an inactive binding still rejects with `CONFLICT`

#### Scenario: Creating a comment with an active bridgeSessionId
- **WHEN** a caller submits `createComment` supplying a valid `bridgeSessionId`
- **THEN** `createComment` persists the comment and forwards `bridgeSessionId` to mention wake emission
