# streamlined-quality-gates Delta Specification

## ADDED Requirements

### Requirement: Ghost-Table Removal and Cancellable Daily Store Trigger
The SQLite baseline SHALL drop unused `document_yjs_states` (65 to 64 tables), and `GlobalCommandPalette` SHALL trigger daily serendipity via timed/cancellable workspace store readiness state (`dailyBodyMounted`) instead of `MutationObserver` DOM polling.

#### Scenario: Fresh database omits ghost table and daily serendipity cancels cleanly without DOM polling
- **WHEN** migrations initialize a workspace and a cancelled `/daily` navigation runs via `GlobalCommandPalette`
- **THEN** `document_yjs_states` is absent from DDL/schema/inline migrations/tests, and cancelled navigation clears pending serendipity via `dailyBodyMounted` store state without `MutationObserver` DOM polling
