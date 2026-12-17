# Spec Delta

## ADDED Requirements

### Requirement: Reorganized Agent Settings IA and Unified Error-Gated Admin Panels
Settings SHALL organize into External Agents & Connections (wizard, 3-tier guardrails, connected kill switch, collapsible active session diagnostics, and `ContextPackPreviewPanel`), Capture & Ingest (Clipper/RSS/Webhook/Voice/Briefing), and Semantic Search & Built-in Intelligence, while all 12 admin panels enforce shared pending, retryable `isError`, honest empty, and `useSessionCapabilities` permission states with localized rule labels and mobile search clear affordance.

#### Scenario: Admin panel fails with 403 or network error or renders scope match rules
- **WHEN** a settings management panel (`WorkspaceMembersCard`, `WorkspaceInvitationsCard`, `TokensAndScopeSettings`, `SpacesSettings`, `ShareLinksSettings`, `PublicSitesSection`, `AuditLogsSettings`, `WorkflowStatesPanel`, `TemplatesSettings`, `RssPanel`, `WebhookPanel`, `StorageAndDataSettings`) fails to load or renders `ScopeRuleRowList`/`MatchTester`
- **THEN** the panel displays a retryable error state (never masking failure as an empty list), gates write controls by `useSessionCapabilities`, translates `matchTypeLabels`, and renders a clear button in `SettingsMobileHeader`

### Requirement: Humanized Error Messaging and Outcome-Oriented Sync Status
`resolveUserFacingError` SHALL translate plain string errors and sync dead-letter codes so all 20+ UI/editor error surfaces display plain localized guidance with collapsible technical details, while `SyncStatusPill` drops healthy `opacity-40` styling and presents outcome-oriented action prompts above collapsible queue diagnostics.

#### Scenario: Sync timeout, attachment failure, or editor query error occurs
- **WHEN** sync encounters `signal timed out`, a dead letter exists, or an attachment/capture/clipper/embedding/daily/editor error occurs
- **THEN** primary UI renders plain localized guidance without raw English error messages or kernel queue jargon (`Outbox`/`DeadLetter`/`Blob`), exposing raw diagnostics inside a collapsible details section alongside aligned banner margins
