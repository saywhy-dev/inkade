# contract-ssot-and-parity-guards Specification

## Purpose

Establishes a decoupled, zero-bundle-bloat Contract SSOT in `@inkade/core` separating Zod-free endpoint descriptors (`@inkade/core/contracts`) and typed `ClientInput` definitions from server-side Zod validators (`@inkade/core/validators`) and query coercion parsers, enforces dynamic four-category route parity and shared REST/MCP field-set checks, and closes silent optional-argument and duplicate-mapper drift across DB mappers and domain services.

## ADDED Requirements

### Requirement: Decoupled Zod-Free Endpoint Descriptors and Server-Only Zod Validators
`@inkade/core` SHALL separate lightweight, Zod-free `EndpointDescriptor` definitions and typed `ClientInput` / `ResWire` contracts (`@inkade/core/contracts`) from runtime Zod validation schemas and query coercion parsers (`@inkade/core/validators`), ensuring `packages/sdk/src/client.ts`, `packages/sdk/src/http-transport.ts`, `@inkade/core/clipper-lite`, and `@inkade/core/protocol-lite` remain free of injected Zod schema constructors.

#### Scenario: SDK consumes strongly typed inputs without pulling Zod runtime into Clipper background bundle
- **GIVEN** an endpoint such as comment reply or thread cancellation is defined via `EndpointDescriptor` in `@inkade/core/contracts` and validated via `@inkade/core/validators`
- **WHEN** `packages/sdk/src/resources/*` calls `transport.requestContract(descriptor, input)` and `apps/clipper` / `packages/sdk/src/client.ts` are bundled without marking `@inkade/core` external
- **THEN** `bun run typecheck` enforces all path params, query keys, body fields, and HTTP wire response shapes against `@inkade/core/contracts`
- **AND** `client.ts` and `http-transport.ts` bundles contain zero `_zod` or `ZodError` runtime code and `apps/clipper/dist/chrome/background.js` remains strictly within `MAX_BACKGROUND_BYTES` (`1250 KB`).

#### Scenario: ClientInput and Server WireQueryParser prevent `.default()` and `z.coerce` type corruption
- **GIVEN** a schema uses `.default(...)`, `.transform(...)`, `z.coerce.number()`, or `z.preprocess(...)` for HTTP query/body parsing (such as `includeCompleted`, `limit`, `tags`, or `completed`)
- **WHEN** SDK types and `packages/sdk/src/query-keys.ts` filter types are derived
- **THEN** client request and query filter types derive from non-coerced `ClientInput` (`z.input` / explicit typed `boolean`, `number`, `readonly string[]` interfaces, never `z.infer` or `Partial<Parsed*>`) so omitted defaulted fields remain optional and `exactOptionalPropertyTypes: true` (`TS2375` / `TS2739`) never rejects valid client inputs
- **AND** `HttpQueryCoercionSchema` parsers exist solely inside `@inkade/core/validators` for `apps/server` `zValidate` consumption.

### Requirement: Typed SDK Contract Transport, Wire Envelope Separation, and Modular Server Binding
`InkadeHttpTransport` SHALL provide `requestContract(descriptor, input)` supporting typed path parameters, array-aware query serialization via upgraded `buildQuery`, JSON bodies, and HTTP wire envelope responses (`ResWire`), while `apps/server` SHALL bind routes via modular contract helpers that preserve `restWriteCommand`, `CommandPipeline`, conditional status codes, and response header side effects.

#### Scenario: Wire envelope unwrapping and array query serialization preserve existing SDK behavior
- **GIVEN** a server route returns `{ task }` (`200` on replay / `201` on create) or sets response headers (`Set-Cookie`, `X-Inkade-Content-Sha256`), or a list endpoint accepts `tags: readonly string[]`
- **WHEN** the SDK resource calls `requestContract(descriptor, input)`
- **THEN** `descriptor` models the HTTP wire envelope and allowed status codes while the SDK resource method performs client-side unwrapping (`unwrapTask`) or derived field construction (`feedUrl`), and `buildQuery` serializes `readonly string[]` consistently for all list queries
- **AND** `apps/server/src/routes/v1/*` retains modular `register*Routes` registration and `http-body-limit.ts` protections without chaining a monolithic Hono `AppType` or violating `packages/* -> apps/*` dependency rules.

### Requirement: Four-Category Route Parity Guard, Shared MCP Field Symmetry, and Static Anti-Drift Rules
The test suite and `inkade-arch/*` ESLint plugin SHALL classify every mounted `/api/v1/*` route into one of four explicit contract categories (`json_contract`, `stream_with_json_input`, `multipart_or_binary`, or `internal_or_auth_or_probe`) and enforce schema/parameter parity across Server, SDK, and overlapping MCP tools.

#### Scenario: Adding an uncontracted route, inline route schema, or diverging shared field fails verification
- **GIVEN** a route under `/api/v1/*` (excluding Better Auth `/api/auth/*`, `/mcp`, `/events`, SPA, and `/internal/shutdown`) or a mapped REST/MCP entry in `REST_ROUTE_MCP_COVERAGE`
- **WHEN** `contract-parity.test.ts`, `drift-guard.test.ts`, and `bun run lint` execute
- **THEN** any uncategorized `/api/v1/*` route, any `stream_with_json_input` endpoint missing input contract validation, any unexempted inline cross-boundary `z.object(...)` in `apps/server/src/routes/v1/**`, any hand-written duplicate `*Input` / `*Query` / `*Filter` / inline request object in `packages/sdk/src/**`, or any shared REST/MCP key mismatch fails verification immediately.

### Requirement: Explicit Context Parameters, Single-Source DB Mappers, and Unified Service State Transitions
Core DB row mappers with domain/security projection dependencies SHALL require explicit context arguments (`| null` when intentionally absent rather than optional `?`), redundant inline sync-hydrate row mappers SHALL converge on canonical mappers, and multi-path service state transitions SHALL share one transactional invariant helper.

#### Scenario: Required mapper context and unified `mapOutlineNodeRow` eliminate silent field drops
- **GIVEN** the five audited DB mappers (`mapThreadBindingRow`, `mapAttachmentRow`, `mapDocumentAssetRow`, `mapDocumentSummaryRow`, `mapDocumentRow`) and the two diverging `mapOutlineNodeRow` implementations
- **WHEN** `attachment-ops.ts`, `entity-attachment-ops.ts`, `sync-hydrate-documents.ts`, and sibling hydration modules map persisted rows
- **THEN** omitting `derivative` (`BlobDerivativeRow | null`) on `mapAttachmentRow` or `tokenScopeSummaries` on `mapThreadBindingRow` fails `bun run typecheck`, preserving `extractionStatus` and `extractedText` across all 7 attachment hydration call sites and unifying `mapOutlineNodeRow` plus `sync-hydrate-{documents,work,metadata}.ts` row projections.

#### Scenario: All binding running transitions and comment dispatch paths uphold unified invariants
- **GIVEN** a thread binding transitions to `running` via `claimBinding`, `updateBinding`, `upsertBinding`, `renewLease`, `approveBindingOp`, or Sync V3 push, or a comment is mutated via `updateComment`, `setCommentStatus`, or `dispatchCommentToAgent`
- **WHEN** any path executes
- **THEN** `approveBindingOp` and all binding running-transition paths execute `promoteDelegatedTaskToStartedInTx` inside `runInTx` under unified transition rules, and `dispatchCommentToAgent` reconciles inline blob references consistently with `updateComment`.
