# open-object-kernel Specification

## Purpose

Provides a governance-protected open-world object type registry and unified object root persistence layer reusing existing capability descriptors and scoped property schemas, so workspaces and agents can manage `custom:<slug>` objects—and developers can mount future self-contained specialized tables—with full 6-mouth SQL scope, trust-tier isolation, FTS5 search, and clean cascade/sync lifecycle without touching other modules.

## Requirements

### Requirement: Domain-local evolution with one authority per field
The system SHALL support both schema-only types and specialized domain tables. Shared identity, lifecycle and scope fields SHALL have one writer, with rebuildable projections only. Domain constraints SHALL apply equally to generic and dedicated entry points.

#### Scenario: A specialized file asset is added after a simple bookmark
- **WHEN** the shared interfaces are frozen and an example asset with a domain-specific unique constraint is added
- **THEN** the asset works without a fake document or changes to bookmark, prose, outline or task rules, and a generic write cannot bypass the constraint
- **AND** moving, trashing, restoring and rebuilding projections produces no differences in space, visibility or version

### Requirement: Governance-protected object type registry reusing existing schemas and capabilities
The system SHALL persist all 26 seeded built-in types and workspace `custom:<slug>` types keyed by `(workspace_id, type_id)`, reusing `ENTITY_REGISTRY` capabilities plus engine traits (`ProseBody`, `TreeBody`, `WorkItem`) and 4-scope `entity_property_schemas` as the single field-schema source, restricting default layouts to `table | cards | board`, and requiring owner/admin with `allowGovernanceMutation` for type mutations.

#### Scenario: Creating a custom object type registers capabilities without duplicating property schemas
- **WHEN** an owner/admin principal with `allowGovernanceMutation` registers `custom:media_asset` with valid capabilities and attaches fields via `entity_property_schemas`
- **THEN** the type is persisted under `(workspace_id, 'custom:media_asset')` and advertised with JSON Schema metadata in `discover_schema`
- **AND** a non-admin or space-scoped token without `allowGovernanceMutation` is denied creation, modification, or deletion of any object type

#### Scenario: Deleting or tampering with built-in or in-use object types fails closed
- **WHEN** a caller attempts to mutate or delete a built-in type or delete a `custom:*` type that still has live rows in `objects`
- **THEN** the mutation is rejected fail-closed (`ON DELETE RESTRICT` + service check) and existing `objects` remain intact

### Requirement: Unified objects root table with specialized table referential integrity
The database SHALL persist all root entity headers and `custom:*` object instances in a single `objects` table keyed by globally unique `id`, `UNIQUE (type_id, id)`, and `FOREIGN KEY (workspace_id, type_id) REFERENCES object_types(workspace_id, type_id) ON DELETE RESTRICT`, while retaining specialized tables (`documents`, `outline_nodes`, `tasks`, `projects`) referencing `objects(id) ON DELETE CASCADE` and updated atomically inside the same write transaction.

#### Scenario: Open custom object full lifecycle operates with zero bespoke SQL tables
- **WHEN** an authorized client creates, reads, updates with optimistic `expectedVersion`, soft-trashes, restores, and hard-deletes a `custom:invoice` object
- **THEN** all state transitions persist directly in `objects` (`obj_*`, monotonic `version`, prototype-pollution-safe bounded `data_json`) with transactional audit and sync recording

#### Scenario: Built-in entity writes and space migrations keep objects and specialized tables synchronized
- **WHEN** a space, document, outline node, task, or project is created, moved across spaces, trashed, restored, or hard-deleted
- **THEN** its `objects` root row and specialized table row stay strictly synchronized inside the same transaction with zero space or trash drift

### Requirement: Composite cascade integrity plus explicit sync, checksum, and FTS5 cleanup
All nine polymorphic satellite tables SHALL declare composite `FOREIGN KEY (..., ...) REFERENCES objects(type_id, id) ON DELETE CASCADE`, and hard-deleting any built-in or `custom:*` object SHALL explicitly emit `del` entries into `sync_changelog`, prune `sync_entity_checksums`, and delete matching `search_fts` rows inside the same write transaction.

#### Scenario: Hard-deleting a custom object leaves zero orphans, zero FTS hits, and clean sync checksums
- **WHEN** a `custom:media_asset` object with tags, links, comments, blob bindings, indexed properties, chunks, thread bindings, wake events, and FTS5 entries is hard-deleted
- **THEN** all nine polymorphic tables have zero remaining rows, `PRAGMA foreign_key_check` returns zero violations, `search_fts` returns zero hits for that object, and `sync_changelog` / `sync_entity_checksums` reflect complete deletion without phantom buckets

### Requirement: Complete six-mouth fail-closed scope and SQL trust-tier enforcement for open objects
Every `custom:*` object SHALL persist `trust_tier` and be enforced as trust-tier- and visibility-scoped across TypeScript scope evaluation, ALL Drizzle/raw SQL pushdown sites (`objects`, `search_fts`, `entity_chunks`, `entity_tags`, `entity_links` src+dst, `entity_comments`, `entity_property_index`, `sync-hydrate-scope`, stats), range predicate `type_id >= 'custom:' AND type_id < 'custom;'`, scope-before-version 404, and space-scoped `sync_push` pokes.

#### Scenario: Trust-tier-restricted token cannot discover untrusted custom objects in SQL, FTS5, or RAG
- **WHEN** a scoped token with `allowedEntityTypes: ["custom:*"]` and `allowedTrustTiers: ["owner_authored"]` runs object list, FTS5 keyword search, RAG retrieval, or direct `GET`/`PATCH` against an `external_ingest` `custom:media_asset`
- **THEN** SQL pushdown excludes the object across list, FTS5, and RAG queries, direct `GET`/`PATCH` returns non-disclosing `404 Not Found` before checking `expectedVersion`, and cross-space `sync_push` pokes are suppressed for restricted subscribers

### Requirement: Scoped property indexing and FTS5 search for open objects
When a `custom:*` object is created or updated, the system SHALL strip control-plane and prototype-pollution keys, validate `data_json` against active `entity_property_schemas`, synchronize `entity_property_index` rows when custom properties are enabled, and update `search_index` / `search_fts` atomically when search is enabled.

#### Scenario: Searchable custom object is indexed and filtered through scoped property and FTS5 queries
- **WHEN** a searchable `custom:media_asset` object is created with title, summary, and typed fields declared in `entity_property_schemas`
- **THEN** scoped FTS5 search matches the object (excluding trashed and `system_hidden` rows) and typed property queries filter accurately on text, numeric, date, and boolean columns
