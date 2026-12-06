# `@inkade/server`

Single-process Hono HTTP + WebSocket server (default port `:3456`) backed by Drizzle SQLite (`WAL` + `FTS5`) behind 23 narrow Repository Ports (`@inkade/db`):

- **19-Domain REST API (`/api/v1/*`)**: Strict Zod v4 body/query/param validation, lightweight `DocumentSummary` lists, SQL-level scope pushdown (`spaceIds`, `tagAllowlist`, `allowedKinds`, `permission`, `denyHardDelete`), and `pino` structured logs with `X-Request-Id`.
- **Native Streamable HTTP MCP V2 (`/mcp`)**: 36 high-cohesion tools with strict `outputSchema`, 7 toolsets / 4 profiles (`?toolsets=`), 3 built-in prompts, and projected MCP Resources (`inkade://doc/{id}`, `inkade://pack/{slug}`, `inkade://daily/today`, `inkade://scope`).
- **Authentication & Scoped Access**: Better Auth browser sessions (owner lock after initial signup) + hot-reloading Scoped Bearer `api_tokens` + single-use 30s tickets for Embed sessions and Yjs WebSocket sync.
- **Realtime & Collaboration**: Scope-filtered SSE Hub (`/api/v1/events` with `Last-Event-ID` replay) and bounded-frame Yjs WebSocket sync (`/api/v1/sync/:docId` with live revocation eviction and Origin whitelist).
- **Dual-Origin Artifact Sandbox Host**: Serves untrusted interactive HTML/JS Artifacts on isolated cookie-stripped origins (`INKADE_SANDBOX_ORIGIN`) with strict CSP and theme bridge.
- **Knowledge & Ingest Services**: Typed Space Property Schemas & dynamic `inkade-view` query engine, token-budgeted Context Packs, Public Shares & Digital Garden sites, Quiet Autonomy reversible Audit Ledger (`rollbackBatch`), server-side Web Clipper with Referer-aware image mirroring & SSRF guards, multimodal PDF/Audio/OCR ingest, ICS calendar sync, and local FS / S3 / R2 attachment storage.
