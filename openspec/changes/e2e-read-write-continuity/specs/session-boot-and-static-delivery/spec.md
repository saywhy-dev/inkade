# session-boot-and-static-delivery Delta Specification

## ADDED Requirements

### Requirement: Parallel Web SQLite Worker Prewarm Without Initial Bundle Leakage
Web cold start SHALL trigger storage-free WASM compilation in `sync-sqlite.worker.ts` via dynamic `import()` in parallel with active `GET /api/v1/session/boot` fetches (never accessing OPFS/IDB prior to auth, never leaking `@journeyapps/wa-sqlite` into initial JS chunks, and disposing the warm worker on auth failure, revocation, or onboarding).

#### Scenario: Authenticated cold start overlaps Worker compilation while keeping initial JS bundle clean
- **WHEN** a Web client starts cold and begins fetching `GET /api/v1/session/boot` (with desktop ready, online, and not exchanging tickets)
- **THEN** `AuthGate` dynamically imports the prewarm helper to compile sync `wa-sqlite.wasm` in `sync-sqlite.worker.ts` with zero OPFS/IDB calls and hands off the warm handle to `WebSyncProvider` on auth success, unauthenticated/`token_revoked`/onboarding states immediately terminate any warm worker, and `check-web-bundle-budget` verifies zero `wa-sqlite` runtime symbols in initial JS chunks
