# open-object-api-and-mcp Specification

## Purpose

Exposes open-world object types and object instances through generic REST endpoints, SDK client methods, and two budgeted MCP tools routed through the decentralized server command pipeline, while extending schema discovery (with JSON Schema output), unified entity queries, and polymorphic relation APIs to operate natively on `custom:*` objects.

## Requirements

### Requirement: Portable standalone objects and default-closed unmanaged Agent writes
ZIP export/import SHALL preserve authorized object type definitions, typed fields, links, and original files by stable object identity without requiring companion document paths, failing closed on missing bytes or hash mismatch. Until a `custom:*` type has a human-visible management surface or explicit workspace opt-in, external Agent mutations to that type SHALL be rejected fail-closed.

#### Scenario: Standalone file asset round-trips through ZIP export and import without a companion document
- **WHEN** an owner exports a workspace containing a standalone `custom:media_asset` with typed fields, links, and an attached binary file and imports the archive into a clean workspace
- **THEN** object definitions, fields, authorized relations, and original byte hashes match with zero placeholder documents, leaked credentials, or unauthorized edges
- **AND** missing bytes or a manifest hash mismatch prevent a false complete-import report, while an external Agent write to an unmanaged `custom:*` type without explicit opt-in is denied fail-closed

### Requirement: Generic REST endpoints for object types and open objects
The server SHALL expose REST endpoints for object type management (`/api/v1/object-types`, `/api/v1/object-types/:typeId`) and open object lifecycle (`/api/v1/objects`, `/api/v1/objects/:id`, `/api/v1/objects/:id/restore`, `/api/v1/objects/:id/hard-delete`), mounted in `apps/server/src/routes/api-v1.ts`, registered in `apps/server/src/mcp/coverage-routes.ts`, and routed exclusively through decentralized `defineCommand` modules on `CommandPipeline` without modifying `command-pipeline.ts`.

#### Scenario: End-to-end REST lifecycle for a custom object type and instance
- **WHEN** an authorized caller registers `custom:media_asset` via `POST /api/v1/object-types`, defines fields via `/api/v1/property-schemas`, creates an object via `POST /api/v1/objects`, updates it with `expectedVersion` via `PATCH /api/v1/objects/:id`, trashes via `DELETE /api/v1/objects/:id`, restores via `POST /api/v1/objects/:id/restore`, and lists via `GET /api/v1/objects?typeId=custom:media_asset`
- **THEN** every endpoint enforces 6-mouth scope (evaluating scope before version conflict so unauthorized updates return `404`), returns typed JSON payloads, records transactional audit entries, and passes REST-to-MCP route drift checks

#### Scenario: Stale optimistic lock version on an authorized object returns conflict
- **WHEN** an authorized caller submits `PATCH /api/v1/objects/:id` with a stale `expectedVersion`
- **THEN** the server rejects the write with `409 Conflict` and leaves persisted state unchanged

### Requirement: Generic open-object MCP tools within the 42-tool budget
The MCP tool catalog SHALL add exactly two generic tools (`manage_object_type` and `manage_object`) under the `entities` toolset, keeping total registered MCP tools at `40 <= 42` (`MAX_MCP_TOOL_COUNT`), adhering to parameter bloat bounds (`<= 12` optional parameters and `<= 4000` schema bytes per tool), and executing all mutations through `CommandPipeline`.

#### Scenario: MCP SSOT audit and drift guards pass with 40 tools and full handler parity
- **WHEN** `check:mcp-ssot`, `domain-drift.test.ts`, `drift-guard.test.ts`, and `mcp-v2-architecture.test.ts` run after adding `manage_object_type` and `manage_object`
- **THEN** tool count is `40` (`<= 42`), every `@inkade/core` definition has a 1:1 handler in `apps/server`, every `*Id` parameter cites a valid `ID_PREFIXES` token, and all bloat bounds pass

#### Scenario: Agent manages custom object types and objects via MCP under scope and governance checks
- **WHEN** a scoped agent invokes `manage_object_type` and `manage_object` over `/mcp`
- **THEN** reads (`list`, `get`) execute without a write transaction or `sync.poke`, `manage_object_type` writes enforce owner/admin + `allowGovernanceMutation`, and `manage_object` writes execute through `CommandPipeline` with `commandTransport: "mcp"` enforcing 6-mouth scope and `allowedTrustTiers`

### Requirement: Open-type integration in discover_schema, query_entities, and polymorphic relations
`discover_schema` (returning both `PropertyFieldDefinition[]` and machine-readable JSON Schema per type), `query_entities`, and polymorphic endpoints (`entity-tags`, `entity-links`, `entity-comments`, `attachments` binding) SHALL accept registered `custom:*` object types alongside built-in entity types while preserving all existing wire contracts for built-in entities and Sync V2.

#### Scenario: discover_schema advertises registered custom object types with validatable JSON Schema
- **WHEN** a caller invokes `GET /api/v1/schema/discover` or MCP `discover_schema` in a workspace with a registered `custom:media_asset` type and scoped property schema
- **THEN** `entityTypes` includes `custom:media_asset` with its capabilities, default layout, field definitions, and derived JSON Schema for `data` validation

#### Scenario: query_entities and polymorphic relations work seamlessly on custom objects
- **WHEN** a caller attaches tags, creates links, posts comments, binds an authorized primary blob, and queries `entityTypes: ["custom:media_asset"]` via `POST /api/v1/entities/query` or MCP `query_entities`
- **THEN** all polymorphic operations succeed under 6-mouth scope checks and `query_entities` returns cursor-paginated `custom:media_asset` items filtered by space, tags, `trustTier`, text query, and indexed properties

### Requirement: Zero-kernel-code proof for new domain concepts
Adding a brand-new domain concept (such as an image/file media asset library with custom fields, primary blob, metadata derivative, tags, links, comments, and scoped FTS search) SHALL require zero SQL migrations, zero edits to `packages/db`, and zero edits to `apps/server/src/application/command-pipeline.ts`.

#### Scenario: Automated integration proof models a complete media asset workflow dynamically
- **WHEN** the integration test registers `custom:media_asset` at runtime, uploads an image blob, binds it as `role: "primary"` to a `custom:media_asset` object, attaches tags/comments/links, searches by keyword, verifies cross-space `inline_ref` theft denial and `allowedTrustTiers` denial, and hard-deletes the object
- **THEN** the entire lifecycle succeeds end-to-end via REST and MCP APIs, cleans all 9 satellite tables + FTS5 + sync checksums cleanly, and releases the blob via single-SQL quarantine GC
