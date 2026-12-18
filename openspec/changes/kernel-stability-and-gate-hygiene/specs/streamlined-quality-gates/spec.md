# streamlined-quality-gates Delta Specification

## ADDED Requirements

### Requirement: Zero-Mutant Fast-Skip, Tiered Execution and Ratchet-Safe Mutation Tightening
Mutation testing SHALL skip subprocess spawns for zero-mutant files (`total === 0` recorded as `{ skipped: true, passed: true, killRatePct: 100 }`), support `--tier core`, register `apps/server/src/realtime/sse-hub.ts` in `DEFAULT_MUTATION_TARGETS`, and monotonically tighten `0%` floors on core logic targets without removing or lowering entries.

#### Scenario: Running mutation tests skips zero-mutant type files while honoring ratchet lock
- **WHEN** `bun run test:mutation` runs across `DEFAULT_MUTATION_TARGETS` (including `--mutate` on touched protected sources) and `bun run check:ratchet-lock` validates against base ref
- **THEN** zero-mutant pure type files complete immediately without temp-file subprocess spawns, `sse-hub.ts` and tightened core logic modules pass mutation floors with zero `unmatched-protected-sources` errors, and `check:ratchet-lock` exits 0

### Requirement: Accurate Health Denominators and Shrink-Only Boilerplate Fallback Ratchet
`check:health` SHALL exclude `**/test-utils/**` fixtures and declarative SVG renderers (`SiteBrandIcons.tsx`) from production complexity counts while tightening `HEALTH_RATCHET_CEILINGS`, and SHALL enforce a shrink-only `boilerplateFallbackCatches` ceiling blocking any new generic `best-effort` `intentional-fallback:` comment.

#### Scenario: Test fixtures do not pollute complexity and new boilerplate fallback comments fail health check
- **WHEN** `bun run check:health:strict` runs on the repository
- **THEN** test-utility mocks and declarative SVG icon tables are excluded from production complexity counts, `HEALTH_RATCHET_CEILINGS` stay monotonically tightened, and adding any new generic `best-effort` `intentional-fallback:` comment fails the health gate immediately

### Requirement: Ghost-Table Removal, Cancellable Store Trigger and Shrink-Only Archaeology Guard
The SQLite baseline SHALL drop unused `document_yjs_states` (65 to 64 tables), `GlobalCommandPalette` SHALL trigger daily serendipity via timed/cancellable workspace store state instead of `MutationObserver`, and `check:test-hygiene` SHALL reject any new `wave\d*` or `hygiene` test basename while tracking existing legacy names in a shrink-only allowlist.

#### Scenario: Fresh database omits ghost table, serendipity cancels cleanly, and new archaeology filenames fail closed
- **WHEN** migrations initialize a workspace, a cancelled `/daily` navigation runs via `GlobalCommandPalette`, and `bun run check:test-hygiene` runs
- **THEN** `document_yjs_states` is absent from DDL/schema/tests, cancelled navigation clears pending serendipity without DOM polling, existing allowlisted tests (including Milestone C targets) continue passing, and adding any new `wave\d*` or `hygiene` test filename fails immediately
