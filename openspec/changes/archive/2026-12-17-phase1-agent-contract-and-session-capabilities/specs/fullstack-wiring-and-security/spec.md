# Spec Delta

## ADDED Requirements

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
