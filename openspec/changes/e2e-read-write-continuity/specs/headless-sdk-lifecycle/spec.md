# headless-sdk-lifecycle Delta Specification

## MODIFIED Requirements

### Requirement: Unified DraftSafetyController with platform lifecycle hooks
`@inkade/sdk` SHALL provide a zero-DOM `DraftSafetyController` managing dirty state, 400ms debounced durable draft persistence during active editing on both Web and Mobile (with mount-isolated crash recovery and save-signature-matched cleanup), immediate flush on platform suspend (`pagehide`/`visibilitychange`, document switch, or `AppState`), and crash-draft recovery.

#### Scenario: Abrupt browser crash recovers debounced drafts without replaying live edits or deleting crash drafts on mount
- **WHEN** a Web user edits an article and the tab crashes 700ms after typing (after editor serialization and 400ms draft debounce), OR a `doc` query refreshes during live editing, OR a document mounts cleanly with a pre-existing crash draft
- **THEN** live `doc` refreshes never trigger `replayPersistedEmergencyDraft` on current-mount edits, initial mount clean state preserves pre-existing crash drafts for recovery, abrupt crash restores the persisted draft on reopen, and authoritative save clears persisted drafts only when content signatures match

#### Scenario: Platform suspend drains dirty draft durably before suspension on Web and Mobile
- **WHEN** a user edits a document or object offline and triggers `visibilitychange`/`pagehide`/unmount on Web or `AppState` backgrounding on Mobile
- **THEN** the client immediately requests durable flush, restores the last acknowledged draft after restart and never reports unacknowledged text as saved, even if suspension prevents the callback from completing
