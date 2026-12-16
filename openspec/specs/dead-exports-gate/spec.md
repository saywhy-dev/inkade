# dead-exports-gate Specification

## Purpose

Enforces a zero-tolerance dead-export guardrail across the Inkade monorepo so refactoring and feature work cannot accumulate orphaned public exports.

## Requirements

### Requirement: Zero dead-exports baseline in static knip gate
The workspace knip guardrail SHALL enforce a hard ceiling of zero dead exports (`KNIP_BASELINE.deadExports === 0`) alongside existing hard ceilings for dead files, unused dependencies, unlisted imports, unresolved imports, and unused binaries.

#### Scenario: Clean monorepo passes zero dead-exports gate
- **WHEN** `bun run check:knip` runs on a workspace with zero unused exports
- **THEN** the command reports `0/0` dead exports and exits with status 0

#### Scenario: Any newly introduced dead export fails the gate immediately
- **WHEN** a file exports a symbol with zero valid consumers in the workspace and `bun run check:knip` runs
- **THEN** the command reports that `deadExports` exceeds ceiling `0` and exits with a non-zero status

### Requirement: Ratchet-lock and static guardrail test alignment
Tightening dead exports to zero SHALL keep all ratchet-lock baselines non-regressing and update the static guardrail unit tests to assert the zero ceiling and verify rejection of any single dead export.

#### Scenario: Static guardrail unit tests assert zero ceiling enforcement
- **WHEN** the static guardrail test suite runs against `check-knip`
- **THEN** it asserts `KNIP_BASELINE.deadExports === 0` and verifies that a report containing one dead export fails `auditKnipExports`

#### Scenario: Ratchet lock accepts tightened baselines and retired legacy mutation targets
- **WHEN** `bun run check:ratchet-lock` runs after migrating legacy repository files and tightening dead exports
- **THEN** it reports zero violations across health, coverage, mutation, and MCP tool-count surfaces
