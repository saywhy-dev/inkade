# Agent tokens, MCP, and CLI

Agent tokens, MCP, and CLI lets a user mint a space-scoped API token in `/settings/tokens`, verify local connectivity with `inkade-bridge.mjs doctor --json`, invoke real `/mcp` JSON-RPC tools with that token, and confirm that out-of-scope documents fail closed with zero leakage.

## Sub-features

- `tokens-ui-create` creates a named token in `/settings/tokens` and shows the one-time reveal banner.
- `cli-doctor` runs the built `packages/cli/dist/inkade-bridge.mjs doctor --json` against the isolated instance and reports healthy JSON.
- `mcp-roundtrip` completes `initialize` → `tools/list` → `tools/call` (`search_documents`) over `/mcp` with a scoped Bearer token.
- `scope-fail-closed` proves that a token scoped to `spc_research` can read `spc_research` documents and receives `404` / `0` search hits for `spc_inbox` documents across both REST and `/mcp`.

## How to get to it (user POV)

- Navigate to `/settings/tokens` (Settings → `API Tokens 与 MCP`) and click `创建 Token`.
- Run `node packages/cli/dist/inkade-bridge.mjs doctor --json` in a terminal with `INKADE_URL` set.
- Send Streamable HTTP JSON-RPC requests to `POST /mcp` with `Authorization: Bearer <rawToken>`.

## Driving it with control-inkade

Preconditions:

- `control-inkade doctor` reports `ok: true` and `cliBuilt: true`.
- Set `CTRL=".agents/skills/verify-inkade/scripts/control-inkade"`.
- Seed one document in `spc_research` and one hidden document in `spc_inbox`:
  `$CTRL api POST /api/v1/documents --data '{"spaceId":"spc_research","kind":"article","title":"允许空间文档-Verify","contentMarkdown":"Visible research note"}'`
  `$CTRL api POST /api/v1/documents --data '{"spaceId":"spc_inbox","kind":"article","title":"隐藏空间机密-Verify","contentMarkdown":"Secret inbox canary"}'`

- **Create a token via Settings UI.** Open `/settings/tokens`, click `创建 Token`, enter a token name, and press `Enter`. Run `$CTRL browser goto /settings/tokens`, `$CTRL browser click --role button --name "创建 Token"`, `$CTRL browser fill --placeholder "例如：Cursor Agent - Research Only" --value "verify-ui-token"`, `$CTRL browser press Enter`, `$CTRL browser wait --text "Token 已创建：verify-ui-token"`, and `$CTRL browser click --role button --name "我已保存"`. The token appears in the token list.
- **Mint a `spc_research`-scoped Bearer token via API for CLI/MCP boundary proof.** Run `$CTRL api POST /api/v1/tokens --data '{"name":"verify-scoped-research","scope":{"permission":"read","spaceIds":["spc_research"]}}'`. Status is `201` and response contains `rawToken`.
- **Verify CLI `doctor --json`.** Run `$CTRL cli -- doctor --json --token "<rawToken>"`. Exit code is `0`, `stderr` is empty, and stdout JSON reports the isolated instance URL and healthy connectivity.
- **Verify `/mcp` initialize, `tools/list`, and scoped `search_documents`.** Run `$CTRL mcp initialize --token "<rawToken>"`, capture `sessionId`, then run `$CTRL mcp tools/list --token "<rawToken>" --session "<sessionId>"`, and `$CTRL mcp tools/call --token "<rawToken>" --session "<sessionId>" --params '{"name":"search_documents","arguments":{"q":"Verify"}}'`. `tools/list` returns Inkade's registered MCP tool catalog; `search_documents` returns `"允许空间文档-Verify"` and **omits** `"隐藏空间机密-Verify"`.
- **Verify REST fail-closed existence oracle.** Query the hidden `spc_inbox` document ID with the `spc_research`-scoped token. Run `$CTRL api GET "/api/v1/documents/<hiddenInboxDocId>" --token "<rawToken>"`. Status is `404` with no hidden document content leaked.
- **Proof.** Capture Settings tokens ARIA snapshot, screenshot, and `browser errors`. Run `$CTRL browser snapshot --path agent-tokens-mcp-cli/tokens.aria.txt`, `$CTRL browser screenshot --path agent-tokens-mcp-cli/tokens.png`, and `$CTRL browser errors`. Artifacts show `verify-ui-token` in `/settings/tokens` and `count: 0` errors.

## Gotchas

- Raw token strings are shown only once at creation time; record `rawToken` from the creation response immediately and never log production tokens into tracked files.
- `/mcp` requires `Accept: application/json, text/event-stream`; `control-inkade mcp` sets this header automatically and extracts JSON from SSE `data:` frames.
- `control-inkade cli` isolates `HOME` inside `/tmp/inkade-verify-<runId>/cli-home` and exports `INKADE_URL` so the CLI never discovers or hits a developer's real `:3456` server or `~/.inkade` profiles.
