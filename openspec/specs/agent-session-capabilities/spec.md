# agent-session-capabilities Specification

## Purpose

Provides a single cross-platform session capability contract separating human member roles from API token scopes, decoupling operator read-only gating from external agent provenance, and recording non-forgeable token ownership on external thread bindings.

## Requirements

### Requirement: Distinct Operator Role vs API Token Scope Evaluation
Clients SHALL evaluate operator permissions through one shared capability contract distinguishing human `workspaceRole` (`owner`, `admin`, `member`, `viewer`) from API token `scope.permission` (`read`, `append`, `write`, `admin`), never promoting a token-authenticated `admin` principal to workspace `"owner"`.

#### Scenario: API token with admin permission opens Workspace Settings
- **WHEN** a caller authenticated via an API token with `scope.permission = "admin"` and `principalKind = "token"` loads Workspace Settings
- **THEN** workspace-owner-only actions (such as deleting the workspace or managing owner-only membership mutations) remain disabled or hidden rather than failing with 403 after falsely treating the token as `"owner"`

#### Scenario: Cross-surface read-only operator gating remains fail-closed
- **WHEN** a `viewer` user or `read`/`append`-scoped token inspects pending approvals or workspace management forms on Web or Mobile
- **THEN** `isOperatorReadOnly` remains `true` and disables mutation/approval controls across Inbox, Detail Sheets, and Settings without relying on external agent binding scopes

### Requirement: Honest External Session Provenance Without Human Scope Spoofing
External session surfaces SHALL NOT synthesize an agent scope shield from the viewing user's `whoami` permissions, and external session permissions SHALL reflect only server-projected metadata derived from the server-recorded `created_by_token_id`.

#### Scenario: Workspace Owner views an external session bound by a read-only token
- **WHEN** a workspace Owner views a thread binding created by an API token with `read` permission (or created without a token)
- **THEN** the UI never displays a green "writable" shield derived from the Owner's own `whoami` permissions, displaying either the server-projected redacted token scope summary or omitting the scope badge when no token created the binding

#### Scenario: Client attempts to forge or clear token provenance on write
- **WHEN** a human user or client sends `createdByTokenId` or `created_by_token_id` in a REST or sync payload while creating or updating a thread binding
- **THEN** the server ignores or rejects client-supplied token provenance and sets `created_by_token_id` exclusively from `principal.tokenId` when `principal.kind === "token"`
