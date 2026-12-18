# streamlined-quality-gates Specification

## Purpose

Provides a fail-closed retirement mechanism for relocated coverage buckets and mutation targets under `check:ratchet-lock`, enforces cross-commit ratchet protection in CI (`--base-ref origin/main`), tightens code-health ceilings safely with 5% headroom, and seals Foundation V3 architecture documentation and full-surface release verification.

## Requirements

### Requirement: Fail-closed retirement mechanism for relocated coverage buckets and CI cross-commit ratchet lock
`scripts/check-coverage-ratchet.ts` and `scripts/check-ratchet-lock.ts` SHALL support `retired?: true` for relocated coverage directories (verifying disk absence while retaining exact historic prefix and floor values), and `.github/workflows/ci.yml` `verify` job SHALL fetch base refs before `check:static` and run `check:ratchet-lock --base-ref` across both `pull_request` and `push` triggers.

#### Scenario: Relocating `mobile-editor` to `packages/editor-host` satisfies both coverage and ratchet-lock
- **WHEN** `apps/web/src/features/mobile-editor/` is deleted, its coverage bucket is marked `retired: true` (keeping its prefix entry), a new `packages/editor-host/src/` bucket is added, `mobile-editor-protocol.ts` is marked `retired: true` in `run-mutation-tests.ts`, and `packages/editor-host/src/bridge-contract.ts` is added as an active mutation target (`>= 85%`)
- **THEN** active coverage and mutation results show equal or stronger enforcement on the moved sources against the verified pre-change baseline

#### Scenario: Retirement hides a missing or weaker replacement
- **WHEN** a retired target remains live, a replacement is empty, unmeasured or less strict, or CI cannot resolve a distinct pre-change baseline
- **THEN** the gate fails even if the old threshold values still appear in configuration

### Requirement: Safe tightened health ceilings and full Foundation V3 release verification
`HEALTH_RATCHET_CEILINGS` in `scripts/check-code-health.ts` SHALL be tightened downward using measured post-V3 actuals plus an ~5% headroom buffer (never raising any ceiling and never creating a 0-slack cliff), architecture documentation SHALL reflect delivered Foundation V3 accurately, and full builds (`web`, `editor-host`/`mobile`, `clipper`, `cli`, `ade-plugins`), `verify-inkade`, and Playwright E2E + A11y suites SHALL pass.

#### Scenario: Storage evaluation is not the release gate
- **WHEN** the editor package passes but Web still uses the existing store
- **THEN** release remains conditional on mainline verification and Web, Desktop, packaged Mobile, Clipper, CLI and ADE evidence, not a database replacement

#### Scenario: Full Foundation V3 release verification passes across every surface
- **WHEN** the final V3.5 release verification runs `check:static`, uncached `lint`, `typecheck`, `test:coverage`, all distribution builds, `verify-inkade`, and `test:e2e`
- **THEN** every gate, build, bundle budget, live-stack check, and E2E/A11y suite exits `0`

### Requirement: Zero-Compatibility Threads Removal Gate and Ratchet Verification
Removing `apps/web/src/features/threads/` and `apps/mobile/src/features/threads/` (after migrating cross-module helpers) SHALL preserve `check:coverage` aggregate bucket thresholds (`apps/mobile/app/`, `apps/mobile/src/`, `apps/web/src/features/`), satisfy `requireInstrumentedFiles` and `run-mutation-tests.ts`, achieve `deadExports === 0` under `check:knip`, and pass all updated E2E specs.

#### Scenario: Deleting Web and Mobile threads modules after shared helper migration
- **WHEN** shared Mobile diff/lifecycle helpers are relocated first, obsolete `/threads` routes and directories are deleted, and full static/coverage/E2E gates run
- **THEN** `check:coverage` meets all aggregate bucket floors with zero stale `requireInstrumentedFiles` failures, `check:knip` reports `0` dead exports, `check:ratchet-lock` passes, and all updated Playwright E2E specs exit 0

#### Scenario: Detecting an unmigrated cross-module import or dangling `/threads` target
- **WHEN** `typecheck`, `check:knip`, or Playwright E2E runs with any remaining import into deleted `features/threads/` or stale `/threads` navigation
- **THEN** the gate fails immediately before phase sign-off

### Requirement: Ghost-Table Removal and Cancellable Daily Store Trigger
The SQLite baseline SHALL drop unused `document_yjs_states` (65 to 64 tables), and `GlobalCommandPalette` SHALL trigger daily serendipity via timed/cancellable workspace store readiness state (`dailyBodyMounted`) instead of `MutationObserver` DOM polling.

#### Scenario: Fresh database omits ghost table and daily serendipity cancels cleanly without DOM polling
- **WHEN** migrations initialize a workspace and a cancelled `/daily` navigation runs via `GlobalCommandPalette`
- **THEN** `document_yjs_states` is absent from DDL/schema/inline migrations/tests, and cancelled navigation clears pending serendipity via `dailyBodyMounted` store state without `MutationObserver` DOM polling
