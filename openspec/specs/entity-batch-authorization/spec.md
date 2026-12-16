# entity-batch-authorization Specification

## Purpose

Resolves polymorphic entity target references (`document`, `outline_node`, `task`, `project`) in bounded SQL `IN (...)` batches for authorization and filtering, eliminating per-target N+1 queries while preserving fail-closed scope semantics.

## Requirements

### Requirement: Bounded SQL IN batch loading grouped by entity type
Polymorphic batch target loading SHALL deduplicate input entity references, group them by `entityType` (covering `document`, `outline_node`, `task`, `project`, and open `custom:*` objects), and fetch matching records in chunked SQL `IN (...)` queries (`<= 500` IDs per chunk) instead of executing per-target lookups.

#### Scenario: Mixed target batch resolves with constant query bound per chunk
- **WHEN** a caller requests batch target loading for up to 500 mixed `document`, `outline_node`, `task`, `project`, and `custom:*` object references in a single workspace
- **THEN** the store executes at most 6 SQL queries total for that chunk regardless of target count (loading all `custom:*` objects in one batched `objects` query and all tags in one batched `entity_tags` query)
- **AND** duplicate references in the input list are deduplicated before querying

#### Scenario: Large target batch exceeding 500 IDs chunks safely under SQLite variable limits
- **WHEN** a caller requests batch target loading for more than 500 entity references of the same type (built-in or `custom:*`)
- **THEN** the store partitions IDs into chunks of at most 500 parameters per `IN (...)` statement and merges all loaded targets into one keyed result map without hitting SQLite variable caps

### Requirement: Semantic parity and fail-closed authorization for batched targets
Batched entity loading SHALL populate the exact target metadata (`spaceId`, `scopeEntityType`, `entitySubtype`, `tags`, `trustTier`, `title`, `trashed`, and typed entity payload) required by 6-mouth scope evaluation—including `trustTier` and `entity_tags` for `custom:*` objects—and fail closed on missing, trashed, or out-of-scope targets.

#### Scenario: Outline node target inherits parent document scope and combined trashed state
- **WHEN** an `outline_node` reference is resolved in a batch where either the node is soft-deleted or its parent document is trashed
- **THEN** the loaded target carries the parent document's `spaceId`, `tags`, `trustTier`, and `entitySubtype`, and marks `trashed: true` so authorization evaluates fail-closed

#### Scenario: Project target loads associated entity tags in batch
- **WHEN** multiple `project` references are resolved in a batch
- **THEN** each loaded project target includes all tags associated with that project in `entity_tags` via batched SQL lookup
- **AND** tag-scoped tokens evaluate identical allow/deny decisions compared to single-target authorization

#### Scenario: Custom object target loads tags and trust tier in batch with single-target parity
- **WHEN** multiple `custom:*` object references are resolved in a batch
- **THEN** each loaded target includes its persisted `trustTier`, `trashed` state, and all associated tags from `entity_tags` via batched SQL lookup
- **AND** tag-scoped and trust-tier-scoped tokens evaluate identical allow/deny decisions compared to single-target authorization
