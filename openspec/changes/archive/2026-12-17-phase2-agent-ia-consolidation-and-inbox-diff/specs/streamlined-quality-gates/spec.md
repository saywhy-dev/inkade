# Spec Delta

## ADDED Requirements

### Requirement: Zero-Compatibility Threads Removal Gate and Ratchet Verification
Removing `apps/web/src/features/threads/` and `apps/mobile/src/features/threads/` (after migrating cross-module helpers) SHALL preserve `check:coverage` aggregate bucket thresholds (`apps/mobile/app/`, `apps/mobile/src/`, `apps/web/src/features/`), satisfy `requireInstrumentedFiles` and `run-mutation-tests.ts`, achieve `deadExports === 0` under `check:knip`, and pass all updated E2E specs.

#### Scenario: Deleting Web and Mobile threads modules after shared helper migration
- **WHEN** shared Mobile diff/lifecycle helpers are relocated first, obsolete `/threads` routes and directories are deleted, and full static/coverage/E2E gates run
- **THEN** `check:coverage` meets all aggregate bucket floors with zero stale `requireInstrumentedFiles` failures, `check:knip` reports `0` dead exports, `check:ratchet-lock` passes, and all updated Playwright E2E specs exit 0

#### Scenario: Detecting an unmigrated cross-module import or dangling `/threads` target
- **WHEN** `typecheck`, `check:knip`, or Playwright E2E runs with any remaining import into deleted `features/threads/` or stale `/threads` navigation
- **THEN** the gate fails immediately before phase sign-off
