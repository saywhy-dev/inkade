# Spec Delta

## ADDED Requirements

### Requirement: Complete Inbox Filter Reset and Dedicated Domain Skeletons
Clearing filters from an empty Inbox queue SHALL reset `filterText`, `filterRules`, `unreadOnly`, and active bucket state simultaneously, while Inbox queue and detail panes SHALL render dedicated domain skeletons and properly aligned header slots instead of borrowing Library or TrackChanges skeletons.

#### Scenario: Clearing active filter rules and unread toggle from empty Inbox state
- **WHEN** an Inbox queue displays empty because `filterRules` or `unreadOnly` is active and the user clicks "Clear filters"
- **THEN** `filterRules`, `unreadOnly`, `filterText`, and tab constraints reset cleanly so unfiltered Inbox items reappear immediately rather than remaining locked empty

#### Scenario: Loading Inbox queue, detail pane, clip actions, and briefing cards
- **WHEN** Inbox queue/detail panes load or a Briefing failure card renders an error
- **THEN** Inbox displays structured queue/detail skeletons without double `p-2` padding, `InboxClipDetailView` separates left metadata from right actions, and Briefing errors show humanized localized explanations

### Requirement: Unified Inbox Conflict Triage and Digest Batch Rollback
Inbox `exceptions` (`待处理`) SHALL handle concurrent session conflicts inline (including "Stop one" and opening document Diff directly) alongside Mobile approval options and adjustments, while Inbox `digest` (`动态与简报`) SHALL surface `batchId` one-click rollback and "View Diff" actions directly on digest cards.

#### Scenario: Resolving an agent conflict or rolling back a quiet digest batch in Inbox
- **WHEN** a conflict or agent rewrite digest appears in `/inbox` and the user inspects it on Web or Mobile
- **THEN** conflicts offer "Stop one" and direct Diff navigation (`reviewDiff: true`), and digests offer direct "View Diff" plus one-click `batchId` rollback (respecting `isOperatorReadOnly` fail-closed gating)
