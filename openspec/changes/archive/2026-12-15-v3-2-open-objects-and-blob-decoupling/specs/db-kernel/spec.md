# Spec Delta

## MODIFIED Requirements

### Requirement: Concrete SQLite-only database kernel with seven cohesive stores
The database package SHALL expose a concrete SQLite database kernel with transaction coordination (`withTx`, `runAtomic`, `runSyncAtomic`) and seven domain stores (`object`, `work`, `proseTree`, `blob`, `searchRag`, `syncAudit`, `workspaceAuth`) backed by the regenerated single SQLite baseline (`object_types`, `objects`, `blobs`, `blob_derivatives`, `object_blobs`, `pending_blob_unlinks`, specialized tables, 5 guidance triggers, and 10-column `0001_fts5.sql`).

#### Scenario: Kernel initialization exposes all seven domain stores
- **WHEN** the server, seed script, or test harness initializes a SQLite database handle through the database kernel factory
- **THEN** the kernel exposes `object`, `work`, `proseTree`, `blob`, `searchRag`, `syncAudit`, and `workspaceAuth` stores backed by the shared SQLite handle and reentrant transaction runner
- **AND** all existing workspace, space, document, outline, revision, task, project, entity-kernel, attachment/blob, open-object, FTS5, RAG, sync, audit, token, preference, calendar, context-pack, and ingest operations succeed without functional regression

#### Scenario: Phantom multi-dialect and port abstractions are absent
- **WHEN** the database package public exports, repository tree, and Drizzle baseline migrations are inspected
- **THEN** no `"postgres"` storage dialect union, standalone port directory, legacy 37-port repository facade, or retired `entity_roots`/`attachments`/`entity_attachments` tables exist
- **AND** `packages/db/drizzle/0000_enterprise_kernel.sql`, `packages/db/src/migrations-inline.ts`, the 5 guidance trust triggers, and the 10-column `0001_fts5.sql` schema are in SHA-256 parity with `PRAGMA foreign_key_check = 0`
