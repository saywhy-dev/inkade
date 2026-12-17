# Spec Delta

## ADDED Requirements

### Requirement: Isomorphic Two-Phase Instant Hybrid Search Across Web and Mobile
Web Command Palette and Mobile Unified Search SHALL share a headless two-phase `useInstantHybridSearch` hook supporting `keyword`, `hybrid`, and `semantic` modes that renders enriched local SQLite FTS5 matches immediately and merges remote hits asynchronously while preserving `activeSearchIdentity` cancellation isolation and deduplicated degraded-search toasts.

#### Scenario: Typing in hybrid or semantic mode displays local FTS5 results immediately while remote search runs
- **WHEN** an online user types a query in Web Command Palette (`hybrid` or `semantic` mode) or Mobile Search with a populated local SQLite replica
- **THEN** local enriched FTS5 hits render within the first local query frame without waiting for the remote `/api/v1/search` or `/api/v1/search/semantic` HTTP response
- **AND** when the remote response arrives for the same `activeSearchIdentity`, remote and semantic hits merge smoothly by canonical entity key without wiping visible local matches

#### Scenario: Zero-hit local search avoids full-workspace scan and preserves stale-response and toast isolation
- **WHEN** a user types a query that matches zero local documents or rapidly edits the query while a previous remote semantic request fails with a timeout or `403`
- **THEN** empty-replica detection uses O(1) `hasAnyEntities` checks instead of listing all workspace entities
- **AND** stale remote errors or responses from superseded `activeSearchIdentity` values are discarded cleanly without overwriting active results, and degraded remote-search failure toasts remain deduplicated per active search identity
