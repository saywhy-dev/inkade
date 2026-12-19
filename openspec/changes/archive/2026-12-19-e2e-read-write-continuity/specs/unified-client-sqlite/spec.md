# unified-client-sqlite Delta Specification

## ADDED Requirements

### Requirement: Offline Local FTS5 Indexing for Outline Documents
Local SQLite replica hydration SHALL aggregate live `outline_node` plain text into each parent outline document's `local_replica_fts` row using post-merge page state (handling both node-first and document-first pagination, daily placeholder reparents, and local optimistic edits) with a bounded text cap and deletion-safe `searchDeletes` for trashed or hidden parents.

#### Scenario: Offline search matches outline text across pagination orders without resurrecting deleted docs
- **WHEN** an outline document and its `outline_node` items sync in either node-first or document-first page order, or an outline node arrives in the same pull page that trashes or deletes its parent document
- **THEN** live outline documents match node-body queries in `searchEnriched` (resolving cleanly to the parent outline document), editing or deleting a node updates the index, and trashed, `system_hidden`, or deleted parent documents emit `searchDeletes` and are never resurrected into `local_replica_fts`
