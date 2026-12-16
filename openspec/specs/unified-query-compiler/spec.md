# unified-query-compiler Specification

## Purpose

Defines a pure parameterized `ObjectQueryAST -> SQLite SQL` compiler in `@inkade/core` with mandatory fail-closed scope enforcement, keyset pagination, explicit operator-index guarantees, a normalized `"server"` profile, and a materialized-column + `local_replica_property_index` `"replica"` profile verified by deterministic golden parity fixtures.

## Requirements

### Requirement: Shared query semantics across active storage backends
Server and every active client replica backend (SQLite on Mobile and, if V3.4b Gate 0 records Go, SQLite on Web; or Dexie if Gate 0 records No-Go) SHALL share a declared operator and ordering contract. Unsupported requests SHALL be reported explicitly and SHALL NOT silently return partial results.

#### Scenario: Equal authorization, data watermark, and pending changes
- **WHEN** the same supported query runs over equal effective rows across `"server"` and every active client backend including pending edits, missing values, tied sort keys, multi-value fields, and Chinese text
- **THEN** all active backends agree on ordered IDs, counts, and keyset page boundaries without omissions or duplicates, including after access narrows
- **AND** a backend lacking a required search capability reports that fact explicitly rather than approximating the result

### Requirement: Strictly parameterized ObjectQueryAST compiler with mandatory scope and keyset pagination
`@inkade/core` SHALL expose a zero-I/O `ObjectQueryAST` schema and `compileObjectQueryToSql(ast, scopeFilter, profile)` requiring a non-optional `scopeFilter`, binding every user value and property key strictly via `?` parameters against closed allowlists, enforcing keyset `(sortKey, id)` pagination (disallowing unbounded `OFFSET`), and documenting an explicit operator-index matrix separating indexed operators (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`) from opt-in substring `contains`.

#### Scenario: Compiler rejects missing scope, unknown columns, or offset scans and parameterizes all predicates
- **WHEN** a caller compiles an `ObjectQueryAST` with space, tag, `trustTier`, typed property, and FTS5 filters
- **THEN** an empty scope compiles fail-closed to `0 = 1`, every literal and property key is bound via `?`, unknown columns or `OFFSET` requests fail validation, and `EXPLAIN QUERY PLAN` on primary `"server"` list queries confirms index lookup with zero full-table scans or temp B-trees

### Requirement: Materialized replica columns and property index guaranteeing deterministic query parity
The SQLite replica SHALL materialize hot filter/sort columns (`trashed_at`, `status_id`, `project_id`, `due_date`, `scheduled_date`, `order_key`, `trust_tier`, `visibility`) on `local_replica_entities` and maintain `local_replica_property_index` via shared `extractEntityPropertyIndexRows` across inserts, schema/space `entries` & `deletes`, and cascade deletes so `"server"` and `"replica"` profiles return identical ordered results across a deterministic golden parity suite.

#### Scenario: Deterministic golden parity suite matches server SQL and replica SQL across bootstrap, schema, and space updates
- **WHEN** a client completes tier-ordered bootstrap (`object_type` and `entity_property_schema` before entities) or receives later `entity_property_schema` / `space` `entries` or `deletes` (re-indexing affected rows in-tx) or deletes/cascades entities, and runs curated `ObjectQueryAST` cases (`multi_select`, numeric `gt/lte`, ISO date ranges, booleans, tags, `trustTier`, `custom:*`, FTS5, keyset cursors)
- **THEN** `"server"` and `"replica"` SQL profiles return identical ordered entity IDs, counts, and next-page cursors across every case, and single/cascade deletes plus replica reset (`DROP_REPLICA_ZONE_SQL`/`clearAll`) clean `local_replica_property_index` completely

### Requirement: Server and SQLite replica query paths adopt the unified compiler
Server `ViewQueryService`, open-object listing (`ObjectService`), task query filtering, and `SqliteReplicaStore.queryEntitiesByAst` SHALL execute SQL emitted by `compileObjectQueryToSql` while preserving active `view-query.ts`/`filter-rules.ts` consumers cleanly without premature file deletion or ratchet violations.

#### Scenario: Server entity queries and replica queries execute compiled SQL under full scope pushdown
- **WHEN** callers query documents, tasks, projects, or `custom:*` objects via REST, MCP, or `SqliteReplicaStore`
- **THEN** every query compiles through `compileObjectQueryToSql` with fail-closed 6-mouth SQL scope pushdown and passes all existing view, task, and security suites
