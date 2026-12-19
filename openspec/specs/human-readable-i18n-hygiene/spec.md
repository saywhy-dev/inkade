# human-readable-i18n-hygiene Specification

## Purpose

Keep user-facing `zh-CN` copy free of internal engineering jargon and redundant English suffixes via value-only `check:i18n` enforcement, fold Desktop's running local-engine port behind advanced disclosure, and surface dismissible MCP tool failures in the header on desktop and mobile.

## Requirements

### Requirement: Plain-Language zh-CN Copy Without Internal Engineering Jargon
User-facing `zh-CN` copy across `packages/i18n/src/locales/zh-CN/*` SHALL express sync, storage, permission, search, clipper, and AI workflows in plain Chinese, removing raw backend identifiers and redundant `中文 (English)` / `中文（English）` suffixes while reusing `cmdk.keyword*` for bilingual search and preserving 100% `zh-CN`/`en-US` symmetry.

#### Scenario: Standard user flows display natural Chinese labels without developer suffixes
- **WHEN** a user views sync status, storage settings, saved views, clipper options, or permission denials in `zh-CN`
- **THEN** visible labels read in natural Chinese with zero backend identifier suffixes or redundant English parenthetical translations, Connect-AI/technical diagnostics keep accurate developer details inside dedicated sections, and bilingual `Cmd+K` search continues working via `cmdk.keyword*`

### Requirement: Automated Value-Only zh-CN Jargon Hygiene Guard
`scripts/check-i18n.ts` SHALL validate `zh-CN` string values (never object keys) inside `findStyleViolations`, failing closed on forbidden internal identifiers or redundant half-width/full-width English parenthetical suffixes outside explicit key-namespace and universal-term allowlists.

#### Scenario: Introducing an internal identifier or redundant English suffix fails check:i18n
- **WHEN** a developer adds a `zh-CN` visible string value containing `denyHardDelete`, `local_replica_`, `Tier 1/2`, `看板 (Board)`, or `防盗链图片镜像守护（MV3 DNR）` outside allowlisted technical keys
- **THEN** `bun run check:i18n` exits non-zero naming the offending file, key, and forbidden pattern, while valid keys containing identifiers in key names or universal allowlisted terms (`Markdown`, `PDF`, `LaTeX`, `URL`, `PWA`, `BYOK`, `Owner`, shortcuts) pass

### Requirement: Folded Desktop Running Port and Visible Web MCP Failure Feedback
`DesktopModeOnboarding.tsx` SHALL hide the running local-engine port inside `DesktopModeStatusBadge` while `advancedOpen` is collapsed (exposing port details inside `LocalAdvancedStoragePanel`), and `@inkade/sdk` realtime-tools wired into Web's `ActiveAgentActivityBadge` SHALL surface a brief dismissible failure status (visible on desktop and mobile even when `activeRunCount === 0`) on `agent.tool.finished` with `status: "error" | "denied"`.

#### Scenario: Desktop hides running port when collapsed and Web flags failed MCP tool calls across viewports
- **WHEN** a Desktop user views local mode with `advancedOpen` collapsed, or an external MCP tool emits `agent.tool.finished` with `status: "error"` or `"denied"` while Web is open on desktop or mobile
- **THEN** Desktop hides raw port numbers until expanded into `LocalAdvancedStoragePanel`, and Web renders a dismissible recent-failure state on `ActiveAgentActivityBadge` (best-effort for transient SSE events) even when active tool count is 0
