<div align="center">

<img src="./apps/web/public/icon.svg" width="68" height="68" alt="Inkade" />

<h1>Inkade</h1>

<p><strong>The open-source knowledge hub built for humans and autonomous coding agents.</strong></p>

<p>Write long-form articles &amp; daily outlines, connect Claude Code / Cursor / Codex with server-enforced permissions, and review live interactive sandboxes — 100% self-hosted &amp; MIT.</p>

<p>
  <a href="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="MCP V2: 40 Tools" src="https://img.shields.io/badge/MCP%20V2-40%20Tools%20%2B%20Resources-10b981?style=flat-square" />
  <img alt="Self-Hosted SQLite" src="https://img.shields.io/badge/Self--Hosted-SQLite%20WAL%20%2B%20FTS5-0f766e?style=flat-square" />
</p>

<p>
  <strong>English</strong>
  &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="#quick-start">Quick Start</a>
  &nbsp;·&nbsp;
  <a href="#feature-showcase">Features</a>
  &nbsp;·&nbsp;
  <a href="#connect-any-mcp-agent">Connect AI</a>
  &nbsp;·&nbsp;
  <a href="#multi-surface-ecosystem">Ecosystem</a>
  &nbsp;·&nbsp;
  <a href="#comparison">Comparison</a>
  &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/hero-article-sandbox-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/hero-article-sandbox-light.png" />
  <img alt="Inkade 3-Pane Workspace: Spaces navigation, Article Studio with Dual-Origin Interactive Sandbox, and live Agent Threads Inspector" src="./docs/assets/showcase/hero-article-sandbox-light.png" width="100%" />
</picture>

<sub><em>3-pane workspace (auto-adapts to GitHub Light/Dark): Left Spaces &amp; Pinned · Center Article Studio with cookie-stripped Interactive Sandbox · Right Inspector with live Claude Code &amp; Codex threads.</em></sub>

</div>

---

## Why Inkade?

AI-assisted research and engineering work is split between IDE scratchpads locked to one vendor and traditional note apps that treat AI as an unmanaged file dump. **Inkade** bridges both in a single self-hosted, **100% MIT** workspace:

- **Humans and agents never overwrite each other**: Pairs a node-stable **Daily Outliner** with canonical **Markdown articles & web clips**, revision snapshots, and inline Track Changes — so live agent updates and human writing coexist cleanly.
- **Real server-enforced permissions, not prompt-only trust**: Every agent token is scoped by Space tree, tags, document kind, and permission level (`deny hard delete` by default) enforced at the SQL query boundary across REST, `/mcp`, FTS5 search, SSE, and HTTP Sync V3 (`/api/v1/sync/*`) — backed by a 1-click batch rollback audit ledger.
- **Host-neutral protocols & isolated interactive sandboxes**: Native **Streamable HTTP `/mcp`**, `?embed=1` iframe bridge, and headless React SDK work with any coding agent or IDE; agents can embed live HTML/JS simulators inside zero-cookie `*.sandbox` origins synced live with your workspace theme.
- **Customizable calm UI, zero lock-in**: Switch across **10 pure-CSS skins × 5 open-licensed icon packs** (auto-matched with live hover preview), 4 surface modes, and full `en-US` / `zh-CN` parity — with zero AGPL, GPL, or BSL code anywhere in the dependency tree.

---

## Quick Start

### 1. Self-Host with Docker Compose (Recommended)

One container runs the API, native `/mcp`, SSE (`/api/v1/events`), HTTP Sync V3 (`/api/v1/sync/*`), Web PWA, Dual-Origin Sandbox host, and persistent SQLite WAL storage:

```bash
git clone https://github.com/saywhy-dev/inkade.git && cd inkade
bun run init:env   # creates .env with a generated INKADE_AUTH_SECRET
# Optional: edit .env to set INKADE_BASE_URL / sandbox origins for your domain
docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

Open your instance to create the **initial owner account** — public sign-up automatically locks afterward (`403 SIGNUP_DISABLED` unless `INKADE_ALLOW_SIGNUP=true`).

### 2. Run Locally for Development (`Bun >= 1.3`)

```bash
bun install

# Terminal 1 — Server, /mcp, SSE, HTTP Sync V3 & Sandbox Host (http://localhost:3456)
INKADE_LOCAL_AUTO_AUTH=true bun run dev:server

# Terminal 2 — React + Vite Web Workspace (http://localhost:5173)
bun run dev:web

# Optional — Seed realistic Spaces, interactive sandbox doc, agent threads, Kanban & Graph
bun run scripts/seed-showcase.ts --url http://localhost:3456
```

> [!CAUTION]
> Never enable `INKADE_LOCAL_AUTO_AUTH=true` on network-exposed hosts. Keep Better Auth enabled with a strong `INKADE_AUTH_SECRET` in production.

### 3. Connect Any MCP Agent

<a id="connect-any-mcp-agent"></a>

Mint a least-privilege token in **Connect AI (`/connect`)** or **Settings → Scoped Tokens**, then add Inkade to Claude Code, Cursor, Codex, Antigravity, Copilot, OpenCode, Pi, BB / Paseo, or any MCP client (optionally slice tools with `?toolsets=knowledge|daily|ade|all`):

```json
{
  "mcpServers": {
    "inkade": {
      "type": "http",
      "url": "http://localhost:3456/mcp",
      "headers": {
        "Authorization": "Bearer ink_your_scoped_token"
      }
    }
  }
}
```

---

## Feature Showcase

### Daily Outliner, Live Agent Dispatch & Focus Rail
Organize daily work on a node-stable outline paired with the right **Focus Rail**. Dispatch any item to external coding agents, monitor live `Running` / `Done` / `Waiting` pills, send steering notes, and receive structured conclusions back as child nodes without line drift.

<img alt="Inkade Daily Outliner with live Claude Code and Codex thread bindings and Focus Rail" src="./docs/assets/showcase/daily-outline-threads.png" width="100%" />

### Connect AI (`/connect`), Scoped Guardrails & Context Packs
Issue least-privilege tokens (`read` / `append` / `write` / `admin`) scoped by Space, tag, and kind; copy 1-click configs for **9 AI hosts**; and assemble transparent token-budgeted **Context Packs** (`inkade://pack/{slug}`) backed by 40 cohesive MCP V2 tools.

<img alt="Inkade Connect AI console with scoped MCP guardrails and 9 host presets" src="./docs/assets/showcase/connect-mcp-scopes.png" width="100%" />

### 10 Pure-CSS Skins × 5 Switchable Semantic Icon Packs
Adapt Inkade's visual language without layout drift or page reloads. Combine **10 pure-CSS skins** (`inkade`, `minimal`, `modern-apple`, `linear`, `sketch`, `cuicui`, `mastra`, `rig`, `xp`, `windows-98`) with **5 open-licensed icon packs** (`Solar Linear`, `Solar Duotone`, `Lucide`, `Phosphor`, `Pixelarticons` — 242 symmetric glyphs, skin-linked `Auto` defaults, lazy-loaded chunks, and live hover preview).

<img alt="Inkade 2x2 Multi-Skin and Auto Icon Pack Showcase" src="./docs/assets/showcase/multi-skin-themes.png" width="100%" />

<img alt="Inkade 5 Switchable Semantic Icon Packs and Live Hover Preview Showcase" src="./docs/assets/showcase/icon-packs-showcase.png" width="100%" />

### Complete Knowledge Workspace at a Glance

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/library-powertable.png"><img alt="Structured Library PowerTable" src="./docs/assets/showcase/library-powertable.png" width="100%" /></a>
      <br /><strong>Structured Library &amp; PowerTable</strong> — 5 views (List, PowerTable, Grid, Board, Highlights), typed Space properties, live embedded <code>inkade-view</code> blocks, and closed-book cited Ask AI.
    </td>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/tasks-kanban.png"><img alt="Unified Tasks Kanban and Agenda" src="./docs/assets/showcase/tasks-kanban.png" width="100%" /></a>
      <br /><strong>Unified Tasks &amp; Agenda</strong> — Merges outline todos and Markdown <code>- [ ]</code> checkboxes into List, Schedule/Priority Kanban, and FullCalendar timeline with external ICS subscriptions.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/knowledge-graph.png"><img alt="WebGL Knowledge Graph" src="./docs/assets/showcase/knowledge-graph.png" width="100%" /></a>
      <br /><strong>WebGL Knowledge Graph</strong> — Visualizes explicit <code>[[wikilinks]]</code>, cross-outline mirrors, and hybrid semantic links with instant filtering by Space, kind, and tag.
    </td>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/presentation-mode.png"><img alt="16:9 Presentation Mode and Digital Garden" src="./docs/assets/showcase/presentation-mode.png" width="100%" /></a>
      <br /><strong>16:9 Presentation, DOCX &amp; Digital Garden</strong> — Instant Markdown slides with Shiki/Mermaid, isolated speaker cues, pure-TS <code>.docx</code> round-trip, and public <code>/share</code> &amp; <code>/site</code> publishing.
    </td>
  </tr>
</table>

<details>
<summary>View Dark Mode 3-Pane Hero Screenshot</summary>
<br />
<img alt="Inkade Dark Mode 3-Pane Workspace with Interactive Sandbox and Agent Inspector" src="./docs/assets/showcase/hero-article-sandbox-dark.png" width="100%" />
</details>

---

## Multi-Surface Ecosystem

| Surface / Protocol | Package | Highlights |
| :--- | :--- | :--- |
| **Web Workspace & PWA** | `apps/web` | 3-pane studio, offline-cached PWA, `/quick-capture`, `/share/$token`, `/site/$slug` |
| **Desktop Shell** | `apps/desktop` | Tauri v2 desktop shell with global Quick Capture shortcut, native bridge, and dual Local Standalone Sidecar / Remote Hosted modes |
| **Web Clipper** | `apps/clipper` | Official MIT MV3 extension (Chrome / Edge / Firefox), W3C highlights & Referer-safe image mirroring |
| **Companion CLI** | `packages/cli` | `inkade mcp \| hook \| watch \| profile \| doctor \| auth` for local agent workflows |
| **Mobile Shell** | `apps/mobile` | Expo React Native thin client with SQLite offline mutation queue sync |
| **Open Host Protocols** | `packages/sdk`, `packages/ade-kit` | Streamable HTTP `/mcp`, `?embed=1` iframe bridge (`inkade.embed.v1`), and headless `@inkade/sdk/react` ([Integration Guide](./docs/INTEGRATION-GUIDE.md)) |

---

## Comparison

| Capability | **Inkade** | Notion / AFFiNE / Outline | Obsidian |
| :--- | :--- | :--- | :--- |
| **License** | **100% MIT (zero GPL/AGPL/BSL)** | Proprietary / AGPL / BSL-1.1 | Proprietary app |
| **Content Engines** | **Node-stable Outline + Canonical Markdown** | Single block/JSON or Markdown | Local Markdown files |
| **Native MCP Server** | **Built-in Streamable HTTP `/mcp` (40 tools)** | External / community wrappers | Community plugins |
| **Agent Permissions** | **SQL-enforced Space/Tag/Kind + 1-click rollback** | Workspace-wide or prompt-only | Full local filesystem |
| **Interactive Artifacts** | **Zero-cookie `*.sandbox` origin + CSP + theme sync** | None or same-origin | Local scripts |
| **Agent Thread Sync** | **Native node/doc bindings + Focus Rail steering** | Not native | Not native |
| **Web Clipper** | **First-party MIT MV3 extension + image mirroring** | Varies / proprietary | Community / official |
| **Themes & Icons** | **10 CSS skins × 5 icon packs (Auto + live preview)** | Light / Dark | Community CSS themes |

---

<a id="architecture"></a>

## Architecture & Deployment

```mermaid
flowchart LR
  Clients["Web PWA · Tauri Desktop<br/>MV3 Clipper · Mobile · CLI"] --> Server["Single-Process Hono Server (:3456)<br/>REST · /mcp · SSE · HTTP Sync V3"]
  Agents["Claude Code · Cursor · Codex<br/>Antigravity · OpenCode · Any MCP"] -->|Scoped Bearer /mcp| Server
  Server -->|SQL Scope Pushdown| DB[("SQLite WAL + FTS5<br/>InkadeDbKernel + 7 Domain Stores")]
  Server -->|Cookie-Stripped Ticket| Sandbox["Dual-Origin *.sandbox Host<br/>Strict CSP · Live Theme Bridge"]
```

- **Production Self-Hosting**: Deploy on a single VPS via Docker Compose + Caddy/Nginx (disable proxy buffering on `/api/v1/events` SSE), or behind **Cloudflare Tunnel (`cloudflared`)** with zero open inbound ports and R2/Litestream SQLite backups. Pure Cloudflare Workers/D1 is not drop-in compatible because Inkade relies on `bun:sqlite` WAL/FTS5, the transactional Sync Engine (`sync_changelog` / `sync_entity_checksums`), local filesystem Blob storage (`INKADE_DATA_DIR`), in-memory `@orama/orama`, and `croner` schedulers. See **[`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)**.

<details>
<summary>Monorepo Package Structure (11 packages · 5 apps)</summary>

```text
packages/core          Zero-IO domain schemas (Zod v4), TokenScope SQL predicates, MCP V2 SSOT (40 tools / 10 toolsets), AST & diffing
packages/i18n          100% key-symmetric zh-CN & en-US catalogs enforced by ESLint & CI gate
packages/clipper-core  Shared web extractor (defuddle + 8 site adapters) & Markdown/Liquid template engine
packages/db            Drizzle SQLite (WAL + FTS5) baseline + InkadeDbKernel + 7 Domain Stores (object, work, proseTree, blob, searchRag, syncAudit, workspaceAuth)
packages/sdk           Typed client across 3 subpaths (./, ./embed, ./react) + zero-DOM lifecycle controllers
packages/sync-engine   Unified Web & Mobile SQLite dual-zone offline sync engine (outbox + replica)
packages/ade-kit       Host-neutral project→Space routing, thread state sync & steering helpers
packages/cli           Companion CLI (inkade mcp | hook | watch | profile | doctor | auth)
packages/ui            Control UI (Channel 3) + Base UI + Tailwind v4 + 10 CSS skins + 5 semantic icon packs (zero core/sdk deps)
packages/editor        5-layer DAG Tiptap/ProseMirror suite (/core, /article, /outline, /reader, /composer, /render), Shiki, Mermaid, KaTeX & PDF
packages/editor-host   Standalone zero-route embedded editor host (core + editor + ui + i18n; Vite dist synced to mobile assets)

apps/server            Single-process Hono API (19 REST domains + /mcp + SSE + HTTP Sync V3 + Dual-Origin Sandbox Host)
apps/web               React 19 + Vite + TanStack Router/Query workspace, responsive PWA, /quick-capture, /share & /site
apps/clipper           MIT Manifest V3 Chrome/Edge/Firefox web clipper with W3C highlights & Referer-safe image mirroring
apps/desktop           Tauri v2 desktop shell (Local Standalone Sidecar + Remote Hosted modes) + global Quick Capture shortcut
apps/mobile            Expo React Native thin shell + SQLite offline mutation sync
```

</details>

<details>
<summary>Verification &amp; Anti-Rot CI Gates (10 automated checks)</summary>

```bash
bun run check:static       # 14 concurrent static gates: licenses, i18n, motion, css-tokens, icons, test-hygiene, mcp-ssot, knip, deps, health, artifacts, orphans, fts-schema & ratchet-lock
bun run lint               # Full workspace ESLint (custom inkade-arch/* rules & zero hardcoded UI strings)
bun run typecheck          # Incremental TypeScript checks across workspaces, scripts & e2e
bun run test               # Sharded parallel unit/integration suite + isolated performance benchmarks
bun run check:coverage     # LCOV coverage ratchet gates across core workspaces
bun run test:mutation      # AST mutation testing gate for core/security targets (>= 85% kill rate)
bun run build:web && bun run scripts/check-web-bundle-budget.ts
bun run --filter @inkade/clipper build && bun run --filter @inkade/clipper verify
bun run verify:e2e         # Live HTTP + /mcp + SSE + PWA smoke verification
bun run test:e2e           # Parallel Playwright E2E suite (incl. WCAG 2.1 AA contrast & ARIA gates)
```

</details>

---

## Documentation & License

- [Architecture Blueprint](./docs/ARCHITECTURE.md) · [Deployment Runbook](./docs/DEPLOYMENT.md) · [Host Integration Guide](./docs/INTEGRATION-GUIDE.md) · [UX Design System](./docs/UX-DESIGN-SYSTEM.md) · [Engineering Standards](./docs/DEVELOPMENT-STANDARDS.md) · [Security Policy](./SECURITY.md)

Licensed under the **[MIT License](./LICENSE)** — zero AGPL, GPL, or BSL code anywhere in the dependency tree.
