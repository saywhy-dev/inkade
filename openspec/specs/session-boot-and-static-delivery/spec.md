# session-boot-and-static-delivery Specification

## Purpose

Defines the single-round-trip authenticated session boot contract, build-time precompressed and cache-validated static SPA delivery, non-contending Service Worker prewarming boundaries, and Web router intent preloading so cold starts and navigation avoid serial waterfalls without harming interactive responsiveness or offline safety.

## Requirements

### Requirement: Single-Round-Trip Session Boot Endpoint with Fail-Closed Scope Parity
The server SHALL expose `GET /api/v1/session/boot` (registered in REST/MCP route coverage) reusing the existing bootstrap helper and `resolvePrincipalContextFromRequest` so workspace bootstrap metadata (including `serverInstanceId` and the `inkade_session_hint` cookie semantics) is returned alongside scoped caller identity, accessible spaces, and workspace summary in one round-trip with strict `Cache-Control: no-store, private` and `Vary: Authorization, Cookie, X-Inkade-Workspace` headers.

#### Scenario: Authenticated user or scoped token boots in one round-trip
- **WHEN** an authenticated Web or Mobile client calls `GET /api/v1/session/boot` with valid session cookies or a scoped Bearer token (and Sidecar secret header when running in Sidecar mode)
- **THEN** the response returns HTTP `200` with `Cache-Control: no-store, private`, `Vary: Authorization, Cookie, X-Inkade-Workspace`, `bootstrap` (including `serverInstanceId`), `authenticated: true`, `authStatus: "authenticated"`, `whoami`, `spaces`, and `workspaceSummary` filtered strictly by the caller's effective workspace and 6-mouth SQL scope rules
- **AND** Web `AuthGate`, `useAuthOfflineFallback`, and Mobile `_layout.tsx` boot flows consume this payload to seed client caches without issuing a second serial `/whoami` request

#### Scenario: Unauthenticated, expired, invalid, revoked, or forbidden caller receives fail-closed boot response
- **WHEN** a caller invokes `GET /api/v1/session/boot` without credentials, with an expired session cookie, with an invalid Bearer token, with a revoked API token, or targeting an unauthorized `X-Inkade-Workspace`
- **THEN** the response MUST NOT leak `spaces`, `workspaceSummary`, or another principal's workspace data, and MUST carry `Cache-Control: no-store, private`
- **AND** the response discriminates explicit `authStatus` values (`"unauthenticated"`, `"session_expired"`, `"invalid_token"`, `"token_revoked"`, or `"forbidden"`), while Web and Mobile boot clients handle `"token_revoked"` identically to HTTP `401 TOKEN_REVOKED` by triggering the fenced 5-step local purge without masking revocation as an offline or plain network error

#### Scenario: Scoped token with empty space intersection receives zero leaked metadata
- **WHEN** a valid API token whose scope resolves to an empty space set requests `GET /api/v1/session/boot`
- **THEN** `spaces` returns an empty list and `workspaceSummary` counts reflect zero inaccessible records in strict parity with `GET /api/v1/spaces` and `GET /api/v1/workspace/summary`

### Requirement: Precompressed In-Memory Hot Static Serving and ETag Revalidation
Static SPA delivery SHALL serve post-`VitePWA` precompressed `.br`/`.gz` sibling assets with encoding-specific ETags from an `mtimeMs`-validated bounded memory cache, compute post-rewrite ETags for dynamic SEO/`X-Forwarded-Prefix` HTML, and serve `prewarm-manifest.json` with `Cache-Control: no-cache` and `304` validation.

#### Scenario: Client with matching ETag revalidates mutable shell files and rewritten HTML safely
- **WHEN** a browser sends `GET /`, `GET /sw.js`, `GET /prewarm-manifest.json`, or a public `/share/:token` / `/site/:slug` page with `If-None-Match` matching the post-rewrite `ETag`
- **THEN** the server responds with HTTP `304 Not Modified` and an empty body while preserving `Cache-Control: no-cache` and `ETag`
- **AND** when public document SEO metadata or `X-Forwarded-Prefix` changes the rendered HTML, the post-rewrite `ETag` changes so the server returns HTTP `200` with fresh HTML instead of a stale `304`

#### Scenario: Client accepting Brotli receives precompressed asset with encoding-specific ETag
- **WHEN** a client requests an immutable hashed asset under `/assets/` with `Accept-Encoding: br, gzip` and a `.br` sibling exists on disk
- **THEN** the server serves the precompressed bytes directly with `Content-Encoding: br`, `Vary: Accept-Encoding`, an encoding-specific `ETag` (distinct from `.gz` and identity variants), and `Cache-Control: public, max-age=31536000, immutable` without dynamic re-compression

#### Scenario: Path traversal or missing precompressed sibling fails safely
- **WHEN** a request attempts directory traversal outside the configured web dist root or requests an asset without a `.br`/`.gz` sibling
- **THEN** traversal requests return HTTP `404` without reading outside the root, and assets without precompressed siblings fall back cleanly to raw or dynamically compressed delivery without error

### Requirement: Non-Contending Service Worker Prewarm Manifest Without Core Fragmentation
Web build prewarm rules SHALL remove `vendor-temporal-` and `Settings*` from `CORE_PREWARM_CHUNK_RE` and exclude heavy on-demand chunks (`mermaid`, `katex`, `calendar`, `temporal`, `pdf`, `graph`, `tokenizer`, `shiki`, non-default icon packs/locales), while retaining `vendor-markdown`, `vendor-structured`, core icons, and the default locale.

#### Scenario: Production prewarm manifest excludes heavy on-demand bundles while protecting offline core chunks
- **WHEN** the Web production bundle finishes building and a browser enters idle after first paint
- **THEN** `prewarm-manifest.json` contains zero entries matching `vendor-mermaid`, `vendor-katex`, `vendor-calendar`, `vendor-temporal`, or `SettingsPage` / `OfflineSyncSettings`, while keeping `vendor-markdown` and `vendor-structured` available for offline reading and editing
- **AND** authenticated workspace boot does not eagerly import settings routes immediately upon mount

#### Scenario: Malformed or unreachable prewarm manifest degrades silently
- **WHEN** `/prewarm-manifest.json` returns HTTP `404`, invalid JSON, or fails offline
- **THEN** background prewarm skips manifest entries without throwing unhandled rejections or blocking interactive route requests

### Requirement: True Intent-Driven Route Code and Data Preloading on Web
Web primary workspace routes (aligned with the post-Phase-2 route tree without removed `/threads` or `/connect` routes) SHALL receive injected Router Context (`queryClient` and a live `replicaStore` accessor wired from `App.tsx`) and wire route-level `.lazy()` modules and local-replica-warming `loader`s into TanStack Router's `intent` preloading lifecycle so hovering or focusing a navigation target preloads both code and local query cache prior to click.

#### Scenario: Hovering a primary sidebar route preloads route chunk and warms data before click
- **WHEN** a user hovers or focuses a primary workspace link (`/daily`, `/tasks`, `/library`, `/inbox`, `/projects`, `/spaces/$spaceId`, `/docs/$docId`)
- **THEN** the router starts loading the target route's lazy module and invokes its route loader to warm the target view's primary query from the local replica (or cleanly no-ops if sync runtime is not yet initialized) before click navigation commits

#### Scenario: Preloading an invalid route parameter or unauthorized document fails safely without error spam
- **WHEN** intent preloading triggers on a malformed daily date or a document that returns `403`/`404`
- **THEN** preloading aborts cleanly without mutating active view state, surfacing premature error toasts, or leaving broken cache entries

### Requirement: Parallel Web SQLite Worker Prewarm Without Initial Bundle Leakage
Web cold start SHALL trigger storage-free WASM compilation in `sync-sqlite.worker.ts` via dynamic `import()` in parallel with active `GET /api/v1/session/boot` fetches (never accessing OPFS/IDB prior to auth, never leaking `@journeyapps/wa-sqlite` into initial JS chunks, and disposing the warm worker on auth failure, revocation, or onboarding).

#### Scenario: Authenticated cold start overlaps Worker compilation while keeping initial JS bundle clean
- **WHEN** a Web client starts cold and begins fetching `GET /api/v1/session/boot` (with desktop ready, online, and not exchanging tickets)
- **THEN** `AuthGate` dynamically imports the prewarm helper to compile sync `wa-sqlite.wasm` in `sync-sqlite.worker.ts` with zero OPFS/IDB calls and hands off the warm handle to `WebSyncProvider` on auth success, unauthenticated/`token_revoked`/onboarding states immediately terminate any warm worker, and `check-web-bundle-budget` verifies zero `wa-sqlite` runtime symbols in initial JS chunks
