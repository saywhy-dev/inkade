# Inkade verification map

<!-- sync_commit: b1793bc1 (last audited product code commit) -->

This directory is the maintained source for verifying user-facing behavior in Inkade. Read this index before driving the app, then follow the matching feature file.

## Baseline preconditions

- Build the production Web SPA (`bun run build:web`) and CLI bridge (`bun run --filter @inkade/cli build`) if missing or stale.
- Choose a unique `INKADE_VERIFY_RUN_ID` and run `.agents/skills/verify-inkade/scripts/control-inkade launch`.
- Launch starts an isolated server on `127.0.0.1:0` with a disposable SQLite database (`/tmp/inkade-verify-$INKADE_VERIFY_RUN_ID/data/inkade.db`), local auto-auth enabled, default seeded spaces (`spc_inbox`, `spc_research`, etc.), and a `zh-CN` `1440x900` Chromium session.
- Run `.agents/skills/verify-inkade/scripts/control-inkade doctor` and require `ok: true`, matching git SHA, `healthOk: true`, and `spacesCount >= 1`.
- Never drive a developer's running `:3456` server or touch `./data/inkade.db`.

## Driving conventions

- Start every recipe from a healthy instance verified by `doctor`.
- Prefer ARIA roles (`--role`, `--name`), `data-testid` (`--testid`), `--placeholder`, and route paths over brittle CSS selectors or pixel coordinates.
- Treat commands in feature files as literal; keep quoted accessible names and flags unchanged.
- Run UI actions through `.agents/skills/verify-inkade/scripts/control-inkade browser ...`.
- Run read-only API cross-checks through `.agents/skills/verify-inkade/scripts/control-inkade api ...`.
- Run MCP calls through `.agents/skills/verify-inkade/scripts/control-inkade mcp ...`.
- Run CLI checks through `.agents/skills/verify-inkade/scripts/control-inkade cli -- ...`.
- Always run `.agents/skills/verify-inkade/scripts/control-inkade cleanup` when done; proof artifacts in `/tmp/inkade-verify-evidence-$INKADE_VERIFY_RUN_ID/` survive teardown.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- UI proof includes an ARIA snapshot (`browser snapshot --path ...`), a screenshot (`browser screenshot --path ...`) with Inkade chrome visible, and a `browser errors` check (`count: 0` for healthy flows).
- API / MCP / CLI proof includes the invoked command, HTTP/exit status, and response payload.
- Mutation proof includes a second independent read (page reload, `/library`, or `api GET /api/v1/...`).
- Record the feature ID and entry point used with every artifact.
- Report an unreachable path with the attempted command and the unmet precondition; never report a skipped entry point as verified via another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior, followed by exactly four H2 sections in this order:

1. `Sub-features` lists short IDs with one line per behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with control-inkade` starts with `Preconditions:` and pairs each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep internal implementation details out of feature files; record only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Create and edit a document](./create-and-edit-document.md) covers zero-modal `/docs/new` lazy creation for articles and outlines, untouched draft zero-leakage, debounced persistence across reload, and `/library` + API confirmation.
- [Daily note and outline editor](./daily-and-outline.md) covers `/daily` node creation, `Tab`/`Shift+Tab` hierarchy nesting, `Mod+Enter` todo checkboxes, server `nod_` assignment, and reload + API persistence.
- [Search and command palette](./search-and-command-palette.md) covers `Mod+k` Super Command Palette, 1/2/3+ char CJK FTS5 search, super filter syntax (`#tag space: kind:`), natural date jump, opening results, and MCP search parity.
- [Inbox triage and quick capture](./inbox-and-quick-capture.md) covers `/inbox?tab=clips` two-pane `j`/`k` navigation, `e` archive with `撤销` undo, and `新增快记` Quick Capture.
- [Agent tokens, MCP, and CLI](./agent-tokens-mcp-cli.md) covers `/settings/tokens` UI token creation, `inkade-bridge.mjs doctor --json`, `/mcp` JSON-RPC `initialize` / `tools/list` / `tools/call`, and fail-closed out-of-scope isolation.
- [Adversarial release regression pack](./adversarial-release-pack.md) covers ragged Markdown table fidelity, workspace ZIP attachment/outline byte round-trip, lazy `en-US` locale switching with blocked-chunk fallback, bidirectional 409 conflict recovery, Ask AI error-state input retention, and half-SSE truncation without fake success.
