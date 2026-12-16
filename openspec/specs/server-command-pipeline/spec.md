# server-command-pipeline Specification

## Purpose

Provides a decentralized server-side mutation pipeline across all external and internal write ingresses with lock-free preparation, single-parse Markdown reuse, 6-mouth scope enforcement, short atomic SQLite transactions, chunked bulk execution, declarative idempotency, and reason-preserving post-commit side-effect dispatch.

## Requirements

### Requirement: Single mutation funnel across all external and internal server write ingresses
All mutating domain operations arriving via REST `/api/v1/*`, Streamable HTTP `/mcp`, Import Hub Pass 1 (`doc-writer`) and Pass 2 (`wikilink-rebind`), Sync V2 Push, and internal/background transports (`system`, `scheduler`, `webhook`, including Briefing, Ingest, Calendar ICS refresh, PDF, and Audit Rollback) SHALL execute through the unified server command pipeline.

#### Scenario: Equivalent mutations across REST, MCP, Import, and Sync obey identical invariants
- **WHEN** a scoped principal creates or updates a document, outline node, task, project, or entity relation through REST, MCP, Import Hub, or Sync Push
- **THEN** the command pipeline enforces identical 6-mouth scope evaluation, property schema validation, trust-tier derivation, transactional audit/changelog recording, and post-commit event emission across every ingress

#### Scenario: Background writers and audit rollbacks execute through pipeline transports
- **WHEN** a scheduled briefing job, scheduled calendar ICS refresh, webhook/feed/audio ingest, PDF upload, or audit batch rollback mutates domain state
- **THEN** the write runs through the command pipeline with its explicit transport (`scheduler`, `webhook`, or `system` / rollback mode) and emits post-commit `sync.poke` / SSE and reindex triggers after commit

#### Scenario: Existing external REST, MCP, Import, and Sync V2 wire contracts remain intact
- **WHEN** existing REST clients, MCP agents, Import Hub workflows, or Sync V2 clients invoke documented endpoints and tools
- **THEN** HTTP status codes, JSON DTO shapes, idempotency replay behavior, MCP tool catalog (`<= 42` tools), and Sync V2 push/conflict/redirect payloads match existing contracts without breaking changes

### Requirement: Decentralized command definitions and declarative idempotency
The command pipeline SHALL execute locally declared domain command objects (`defineCommand`) without requiring a monolithic central command-enum table, and SHALL support declarative `idempotencyKey` replay atomically inside the write transaction.

#### Scenario: New domain command executes without modifying pipeline core
- **WHEN** a domain module defines a new typed command object and invokes `pipeline.run(command, principal, input, ctx)`
- **THEN** the command inherits full prepare/commit/post-commit lifecycle, audit logging, and scope guarantees without registering entries in a central switch or enum file

#### Scenario: Declarative idempotency key prevents duplicate writes on retry
- **WHEN** a client retries a mutating command with the same `Idempotency-Key` and request hash
- **THEN** the pipeline returns the recorded idempotent replay result without executing duplicate mutations or emitting duplicate side effects

### Requirement: Lock-free preparation and single-parse Markdown reuse
The command pipeline SHALL execute slow asynchronous preparation (HTTP/ICS fetches, file/blob disk I/O, ZIP/PDF/audio extraction, LLM calls, task quick-syntax intent resolution, and Markdown AST parsing) strictly before acquiring the SQLite write mutex, and SHALL pass pre-parsed Markdown results from validation into persistence to avoid duplicate parsing.

#### Scenario: Slow command preparation does not starve concurrent SQLite writes
- **WHEN** a command performs slow async I/O during its `prepare` phase while another client submits a fast write mutation
- **THEN** the fast write commits immediately through `kernel.withTx` without waiting for the slow command's preparation to finish

#### Scenario: Large Markdown document is parsed once across validation and commit
- **WHEN** a client creates or updates a large Markdown document through the command pipeline
- **THEN** inline `#tag` extraction, plain-text indexing, excerpt derivation, and wikilink extraction reuse a single `ParsedDocument` instance rather than re-parsing the full Markdown in both validation and store layers

### Requirement: Unified pre-write inline-tag, property schema, and trust-tier enforcement
Before committing any content or metadata mutation, the command pipeline SHALL strip control-plane properties, validate custom properties against active space schemas, derive and enforce `allowedTrustTiers`, and reject newly introduced inline `#tags` outside the principal's `tagAllowlist` across Markdown bodies, outline nodes, imported outlines, and synced mutations.

#### Scenario: Imported outline introducing disallowed inline tag is rejected
- **WHEN** a principal with a restricted `tagAllowlist` imports an outline document containing a node whose Markdown introduces a disallowed inline `#tag`
- **THEN** the command pipeline rejects the write with an authorization error before persisting the document or outline nodes

#### Scenario: Untrusted content mutation enforces trust-tier and attestation rules
- **WHEN** a scoped token restricted by `allowedTrustTiers` attempts to write or mutate content whose derived trust tier is outside its allowlist
- **THEN** the command pipeline fails closed and persists no partial state

### Requirement: Atomic single-command and group-batch transaction execution
The command pipeline SHALL execute each single mutation (`run`) or `groupId` atomic batch (`runGroup`) inside a short SQLite transaction that atomically persists domain state, FTS5 indexes, `sync_changelog`, `sync_entity_checksums`, and `audit_logs` metadata.

#### Scenario: Atomic group rolls back all prior commands on mid-batch failure
- **WHEN** a `groupId` batch of multiple mutations fails or hits a conflict on a subsequent command
- **THEN** every preceding command's domain writes, sync changelog rows, checksum updates, and audit logs in that group are rolled back cleanly
- **AND** the caller receives structured per-mutation rejection or conflict results without partial database commits

#### Scenario: Denied or failed mutation records structured audit outcome
- **WHEN** a mutating command fails authorization or raises a runtime error
- **THEN** the pipeline records the appropriate audit outcome (respecting hidden-resource 404 non-disclosure semantics) without leaking existence of out-of-scope resources

### Requirement: Chunked bulk execution without write-lock starvation or poke storms
The command pipeline SHALL provide a chunked bulk execution mode (`runBulkChunked`) that commits large multi-entity operations in bounded short-transaction chunks (default 50 items), yields the event loop between chunks so concurrent writes interleave promptly, and coalesces post-commit side effects to a single outer flush.

#### Scenario: 125-document bulk import interleaves concurrent writes and emits one sync poke
- **WHEN** Import Hub commits 125 documents via `runBulkChunked` while a concurrent single-document REST write arrives
- **THEN** the event loop yields between 50-doc chunks so the concurrent write completes without starvation
- **AND** the bulk import emits exactly one `sync.poke` event with `reason: "import.committed"` after completion

### Requirement: Reason-preserving post-commit side-effect dispatch
The command pipeline SHALL queue non-transactional side effects (`sync.poke`, SSE entity events, semantic/Orama indexing, and `inkade.wake.v2` notifications), coalesce `sync.poke` by `(workspaceId, reason)` to preserve restricted-token SSE side-channel suppression, and flush effects only after the outermost SQLite transaction commits.

#### Scenario: Restricted token does not receive cross-space REST sync pokes
- **WHEN** a REST mutation commits through the command pipeline in a space outside a restricted token's scope
- **THEN** the emitted `sync.poke` preserves `reason: "rest_write"` so SSE scope filtering suppresses it for the restricted token while delivering it to unrestricted subscribers

#### Scenario: Rolled-back mutation emits zero post-commit side effects
- **WHEN** a command or atomic group rolls back due to validation error, scope denial, conflict, or database fault
- **THEN** no `sync.poke`, SSE entity-change event, semantic reindex trigger, or wake notification is emitted
