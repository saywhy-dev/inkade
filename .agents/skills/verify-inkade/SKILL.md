---
name: verify-inkade
description: "Drive the real Inkade application (production Web SPA + Hono/Bun server + SQLite/FTS5 + REST API + /mcp JSON-RPC + inkade CLI) in an isolated disposable instance to prove user-facing behavior and collect surviving evidence. Use whenever verifying UI flows, editor persistence, search, inbox triage, scoped agent tokens, MCP tools, or CLI commands in Inkade."
---

# Verify Inkade

Drives Inkade's real production server (`apps/server/src/index.ts`), built Web SPA (`apps/web/dist`), REST API (`/api/v1/*`), MCP Streamable HTTP endpoint (`/mcp`), and built CLI (`packages/cli/dist/inkade-bridge.mjs`) in a completely isolated ephemeral instance so concurrent verification runs never touch `./data/inkade.db` or a developer's running `:3456` server.

Read [features/README.md](./features/README.md) first to choose the matching user journey recipe.

## Launch

1. Ensure the production Web SPA and CLI bundle exist (rebuild if you changed Web or CLI code):
   ```sh
   bun run build:web
   bun run --filter @inkade/cli build
   ```
2. Pick a unique `RUN_ID` and launch an isolated Inkade server + persistent headless Chromium session:
   ```sh
   export INKADE_VERIFY_RUN_ID="run-$(date +%s)-$$"
   .agents/skills/verify-inkade/scripts/control-inkade launch
   # Only for AI endpoint journeys that need a loopback stub:
   # .agents/skills/verify-inkade/scripts/control-inkade launch --allow-private-ai
   ```

What `launch` does from an **empty** data directory (`/tmp/inkade-verify-$RUN_ID/data`):
- Starts `bun apps/server/src/index.ts` bound to `127.0.0.1:0` (ephemeral port), `INKADE_LOCAL_AUTO_AUTH=true`, `TZ=Asia/Shanghai`, and `INKADE_WEB_DIST_DIR=apps/web/dist`. Private/loopback AI endpoints stay fail-closed unless `launch --allow-private-ai` is passed; that flag injects `INKADE_ALLOW_PRIVATE_AI_ENDPOINTS=true` only into this isolated server and is reported in the launch JSON.
- Runs Drizzle SQLite + FTS5 migrations and seeds the default workspace (`ws_default`) and spaces (`spc_inbox`, `spc_research`, etc.).
- Waits until **usable** state: server prints its bound port, `GET /api/v1/health` returns `200`, AND `GET /api/v1/spaces` returns `200` with at least one seeded space (proving DB migrations, seed data, and local auto-auth are all live).
- Launches an isolated headless Playwright Chromium daemon (`1440x900`, `zh-CN`, `Asia/Shanghai`) that preserves cookies, IndexedDB offline sync replica, and continuous `console.error` / `pageerror` / HTTP `5xx` logs across all `browser` commands.
- Creates a separate evidence folder `/tmp/inkade-verify-evidence-$RUN_ID/` that survives teardown.

**Isolation:** Multiple runs execute safely side by side using distinct `--run <id>` (or `INKADE_VERIFY_RUN_ID`) values. Never drive an existing `:3456` server or touch `./data/inkade.db`.

**Secondary surfaces** (verified by repo scripts rather than `control-inkade` alone):
- Full Playwright E2E + a11y suite: `bun run test:e2e` / `bun run test:e2e:a11y`
- Lean Mobile Editor WebView bundle parity: `bun run build:mobile-editor && bun run --cwd apps/mobile sync:web-dist && bun run verify:mobile-editor`
- Clipper MV3 Chrome/Firefox bundles: `bun run --filter @inkade/clipper build && bun run apps/clipper/scripts/verify-bundles.ts`
- Desktop Tauri sidecar binary: `bun run scripts/build-sidecar.ts`

## Doctor

Run this read-only check before driving features or whenever anything looks unexpected:

```sh
.agents/skills/verify-inkade/scripts/control-inkade doctor
```

`doctor` exits `0` only when every check passes:
- Both `serverPid` and `daemonPid` started by this run are alive.
- `GET /api/v1/health` returns `200` and `GET /api/v1/spaces` returns `>= 1` seeded space.
- The Playwright browser daemon responds to `/health`.
- `apps/web/dist/index.html` exists and checkout `HEAD` matches the launched `gitSha`.

## Drive

Every command uses `INKADE_VERIFY_RUN_ID` (or explicit `--run <id>`) and targets only this run's isolated instance:

- **Browser navigation & interaction** (prefer `--role`/`--name`, `--testid`, `--placeholder`, or `--label` over raw CSS selectors; `Mod` auto-maps to `Meta` on macOS and `Control` on Linux/Windows):
  ```sh
  .agents/skills/verify-inkade/scripts/control-inkade browser goto /daily
  .agents/skills/verify-inkade/scripts/control-inkade browser click --role button --name "新建节点"
  .agents/skills/verify-inkade/scripts/control-inkade browser type "验证大纲节点"
  .agents/skills/verify-inkade/scripts/control-inkade browser press "Mod+k"
  .agents/skills/verify-inkade/scripts/control-inkade browser fill --placeholder "搜索文档、大纲节点，或运行快捷命令…" --value "验证"
  .agents/skills/verify-inkade/scripts/control-inkade browser wait --url "/docs/doc_"
  .agents/skills/verify-inkade/scripts/control-inkade browser reload
  .agents/skills/verify-inkade/scripts/control-inkade browser errors
  ```
- **Network route interception** (persists across navigation/reload for this browser session; `errors` reports active rules):
  ```sh
  .agents/skills/verify-inkade/scripts/control-inkade browser route --block '**/assets/locale-en-us-*.js'
  .agents/skills/verify-inkade/scripts/control-inkade browser route --unblock '**/assets/locale-en-us-*.js'
  .agents/skills/verify-inkade/scripts/control-inkade browser route --unblock   # clear every active rule
  ```
- **REST API** (read-only cross-checks, setup/cleanup, or scoped-token requests):
  ```sh
  .agents/skills/verify-inkade/scripts/control-inkade api GET "/api/v1/documents?limit=20"
  .agents/skills/verify-inkade/scripts/control-inkade api GET "/api/v1/documents/<docId>" --token "<rawToken>"
  ```
- **MCP JSON-RPC** (Streamable HTTP `/mcp`):
  ```sh
  .agents/skills/verify-inkade/scripts/control-inkade mcp initialize --token "<rawToken>"
  .agents/skills/verify-inkade/scripts/control-inkade mcp tools/list --token "<rawToken>" --session "<sessionId>"
  .agents/skills/verify-inkade/scripts/control-inkade mcp tools/call --token "<rawToken>" --session "<sessionId>" --params '{"name":"search_documents","arguments":{"q":"验证"}}'
  ```
- **CLI** (real built `packages/cli/dist/inkade-bridge.mjs` with isolated `HOME` and `INKADE_URL`):
  ```sh
  .agents/skills/verify-inkade/scripts/control-inkade cli -- doctor --json
  ```

Follow the feature-specific recipes in [features/README.md](./features/README.md).

## Evidence

Proof artifacts are stored under `/tmp/inkade-verify-evidence-$RUN_ID/` (or the path passed to `launch --evidence-dir <dir>`). Relative `--path` arguments to `browser snapshot` and `browser screenshot` resolve inside this directory automatically.

Proof standards:
- Drive the real user path (UI controls, keyboard shortcuts, CLI, `/mcp`)—never internal React setters or test-only endpoints.
- Capture **both** the user action and the resulting state (ARIA snapshot + screenshot for UI; command + stdout/stderr + exit code for CLI; status + JSON body for API/MCP).
- Confirm mutations from a **second independent view** (page reload, `/library` listing, or read-only `GET /api/v1/...` / MCP query).
- Check `browser errors` (`browser-events.jsonl`) at the end of every UI proof; unexpected `console.error`, `pageerror`, or `5xx` responses fail the proof unless the journey explicitly tests an error state.
- Record the feature ID and entry point tested; never report an untested entry point as verified.

## Cleanup

Always run cleanup at the end of a run—including after failed attempts—so no server or Chromium processes are left behind:

```sh
.agents/skills/verify-inkade/scripts/control-inkade cleanup
```

`cleanup`:
- Gracefully stops only the exact `daemonPid` and `serverPid` recorded in `/tmp/inkade-verify-$RUN_ID/state.json` (falling back to `SIGKILL` after 4s; never kills by process name).
- Removes the disposable `/tmp/inkade-verify-$RUN_ID/` runtime directory (SQLite DB, WAL/SHM, CLI temp home, logs).
- **Never deletes** `/tmp/inkade-verify-evidence-$RUN_ID/`: verify your proof artifacts still exist there after `cleanup`.

## Helpers

| Script | Purpose | Invocation |
| :--- | :--- | :--- |
| `.agents/skills/verify-inkade/scripts/control-inkade` | Executable Bun CLI controlling `launch`, `doctor`, `browser`, `api`, `mcp`, `cli`, and `cleanup` for an isolated Inkade instance. | `.agents/skills/verify-inkade/scripts/control-inkade <command> [--run <id>] ...` |
| `.agents/skills/verify-inkade/scripts/browser-daemon.mjs` | Internal persistent Playwright Chromium HTTP daemon spawned and torn down by `control-inkade launch` / `cleanup` (not invoked directly). | Managed by `control-inkade` |
