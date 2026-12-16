# blob-physical-semantic-decoupling Specification

## Purpose

Decouples content-addressed physical binary blobs from local recomputable derived data and authorized semantic object bindings, guaranteeing crash-safe deduplicated garbage collection, cross-space reference authorization, O(1)-indexed orphan discovery, DoS-bounded lock-free MIME processing, and standalone blob-backed objects without pseudo companion documents.

## Requirements

### Requirement: Crash-safe content-addressed blobs with tombstone-only deletion and quarantine unlink
The system SHALL store physical blobs in `blobs` (`att_*`) keyed by workspace content hashes (`<ws>/sha256/<2>/<sha>`) using a `draft -> live -> tombstone -> quarantine -> unlink` lifecycle with workspace-serialized writes, tombstone-only deletion, quarantine unlink with `pending_blob_unlinks` retry, deduplicated `freedBytes`, and non-disclosing `404` on unauthorized lease renewal.

#### Scenario: Concurrent duplicate upload and orphan GC never delete a live shared physical file
- **WHEN** two uploads in a workspace share identical bytes (`storage_key`) while orphan GC runs concurrently against one expired unclaimed row
- **THEN** serialized workspace draft registration and transactional live-reference counting ensure the shared physical file survives intact while the live row remains downloadable
- **AND** deleting a blob row via `deleteAttachment` tombstones rather than hard-deleting so physical storage is reclaimed cleanly once the final live reference drops

#### Scenario: Final live blob reclamation quarantines, unlinks, and retries disk failures durably
- **WHEN** the last live `blobs` row for a `storage_key` is tombstoned by orphan GC
- **THEN** GC moves the file to quarantine and unlinks it after commit (or records a `pending_blob_unlinks` retry row if unlink fails) and reports `freedBytes` deduplicated per unique physical `storage_key`

### Requirement: Non-synced local recomputable blob derivatives
The system SHALL persist local derived binary artifacts (`extracted_text`, `metadata`, `pdf_pages`, `transcript`) in `blob_derivatives` (`bdv_*`, `ON DELETE CASCADE` on `blobs.id`), excluded from `sync_changelog` and writable only by trusted server processing paths, while preserving legacy `extractedText` / `extractionStatus` read projections.

#### Scenario: Blob derivative persists extracted text and metadata without mutating sync state
- **WHEN** a MIME processor writes `extracted_text` or `metadata` derivatives for a blob
- **THEN** the row is upserted in `blob_derivatives` keyed by `(blob_id, kind)` and surfaced through attachment read DTOs without writing to `sync_changelog`

### Requirement: Authorized object-blob bindings closing cross-space inline, cover, and public-share leaks
The system SHALL persist object-blob links in `object_blobs` (`role`, `source`, `source_ref_id`, active partial unique indexes, composite FK to `objects`), pre-authorizing every `att_*` via `assertCanBindExistingAttachment` across REST, Import, Restore, and Sync Push before inserting `inline_ref` or `cover_blob_id`, clearing `objects.cover_blob_id` on blob tombstone/reclaim, scoping comment refs via `source_ref_id`, and requiring active bindings for public shares.

#### Scenario: Restricted token cannot steal or pin another space's blob via Markdown or cover_blob_id
- **WHEN** a restricted token writes `att_victim` belonging to another space into its own document Markdown, comment, or `objects.cover_blob_id`
- **THEN** `prepare` rejects or strips the unauthorized reference before transaction commit, creates no `object_blobs` binding, leaves `att_victim`'s draft lease untouched, and blocks the restricted token from downloading `att_victim`

#### Scenario: Public share and public site attachment downloads require active non-comment bindings
- **WHEN** an anonymous visitor requests a public share or public site attachment URL for a blob ID appearing only as forged text or inside a comment rather than an active `object_blobs` binding on the document, its active outline nodes, or its `document_assets`
- **THEN** the server rejects the request with `404 Not Found`

#### Scenario: Restoring a soft-trashed document preserves or safely rebuilds authorized inline refs
- **WHEN** a soft-trashed document is restored after its upload lease has expired and multiple sweeps have run
- **THEN** restore re-validates and reconciles `inline_ref` bindings via `assertCanBindExistingAttachment` so live blobs stay bound and downloadable while comment `inline_ref` reads enforce the comment's `entity_comment` permission and `trustTier`

#### Scenario: Authorized inline reference reconciliation batches SQL and isolates sibling comments
- **WHEN** an authorized document, outline node, task, comment, or `BlobBacked` object saves or removes authorized `att_*` references
- **THEN** reconciliation skips texts lacking `"att_"`, updates leases and `object_blobs` in batched SQL statements, scopes comment refs via `source_ref_id` without violating `objects` FK or clobbering document refs, and preserves `explicit` bindings

### Requirement: Single-SQL indexed orphan discovery protecting live and trashed objects
Orphan discovery SHALL use a single indexed SQL query over `blobs` and `object_blobs` (with zero prose-table scans and zero stored `ref_count`) protecting unexpired leases, active bindings, covers, assets, and recoverable trashed objects (`objects.deleted_at IS NULL`). Trash retention alone SHALL NOT grant read, search, or sharing rights, and full historical-revision/reversible-audit blob pinning is deferred to a follow-up slice.

#### Scenario: Orphan discovery executes in one indexed SQL query and protects trashed objects
- **WHEN** `findOrphanCandidates` runs on a workspace containing live objects, trashed documents, outline nodes, tasks, and comments
- **THEN** SQLite executes one indexed query with zero queries touching `documents`, `outline_nodes`, `tasks`, or `entity_comments`
- **AND** blobs referenced only by soft-trashed objects remain protected across GC sweeps so an authorized restore downloads the original bytes with the same hash, while hard-deleted or unbound blobs become reclaimable

#### Scenario: Deletion is retried after a crash and a concurrent reupload
- **WHEN** the final reference is hard-deleted or unbound, quarantine starts, the process crashes, and the same bytes are uploaded again before retry
- **THEN** retry removes only the abandoned quarantined generation, preserves the new download, and accounts for reclaimed bytes once per unique physical key

### Requirement: DoS-bounded lock-free MIME blob processor registry and companion-document decoupling
The server SHALL provide a MIME `BlobProcessorRegistry` (`application/pdf`, `audio/*`, `image/*`, `text/*`) executing strictly outside `kernel.withTx` with hard CPU/page/byte/time limits, treating XML strictly as plain text (no external entity parsing), persisting only closed redacted error codes on failure, indexing ready text into scoped `search_fts`, and allowing standalone `BlobBacked` objects and PDF/Audio assets to exist without a mandatory `companionDocumentId`.

#### Scenario: Malformed or oversized binary fails safely without holding write locks or leaking secrets
- **WHEN** a registered `BlobProcessor` processes an oversized PDF, malformed image header, or XML payload while a concurrent fast write arrives
- **THEN** processing runs outside `kernel.withTx` under hard resource caps without stalling concurrent writes, records a closed failure code in `blob_derivatives` on error without rolling back the uploaded blob, and never parses XML external entities

#### Scenario: Standalone BlobBacked asset requires no pseudo companion document
- **WHEN** a client uploads a blob and binds it as `role: "primary"` to a `BlobBacked` `custom:media_asset` object without a companion document
- **THEN** the asset and blob are protected from orphan GC, searchable via FTS5, and create zero rows in `documents`
