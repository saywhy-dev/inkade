<div align="center">

<h1>Inkade</h1>

<p><strong>Local-first, MIT-licensed knowledge hub built for humans and autonomous coding agents.</strong></p>

<p>
  <a href="./README.md"><strong>English</strong></a>
  &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="./docs/ARCHITECTURE.md">Architecture</a>
  &nbsp;·&nbsp;
  <a href="./docs/DEPLOYMENT.md">Deployment Guide</a>
  &nbsp;·&nbsp;
  <a href="./docs/INTEGRATION-GUIDE.md">Integration Guide</a>
  &nbsp;·&nbsp;
  <a href="./SECURITY.md">Security</a>
</p>

<p>
  <a href="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml/badge.svg" /></a>
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg" />
  <img alt="TypeScript Strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6.svg" />
  <img alt="MCP V2 Streamable HTTP" src="https://img.shields.io/badge/MCP%20V2-36%20Tools%20%2B%20Resources-10b981.svg" />
  <img alt="Dual Engine: Outline + Markdown" src="https://img.shields.io/badge/Engines-Outline%20%2B%20Markdown-171717.svg" />
  <img alt="SQLite WAL + FTS5" src="https://img.shields.io/badge/Storage-SQLite%20WAL%20%2B%20FTS5-0f766e.svg" />
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/hero-article-sandbox-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/hero-article-sandbox-light.png" />
  <img alt="Inkade Document Studio with Dual-Origin Interactive Sandbox Artifact and Marginalia Review Threads" src="./docs/assets/showcase/hero-article-sandbox-light.png" width="100%" />
</picture>

</div>

---

## Why Inkade?

AI-assisted research and engineering workflows currently live in two disconnected worlds:

- **Built-in IDE / ADE scratchpads** sit close to coding sessions, but trap knowledge inside one proprietary host without web clipping, structured long-form reading, task scheduling, or cross-agent memory.
- **Traditional note apps** (Notion, Obsidian, Logseq, Outline, Memos) either carry restrictive licenses (AGPL/BSL/proprietary) or treat AI as a passive file dump without node-stable thread bindings, SQL-enforced permission boundaries, reversible agent ledgers, or isolated interactive Artifacts.

**Inkade** closes that gap with a **100% permissive (MIT)** TypeScript stack built around **universal knowledge primitives** and **host-neutral open protocols**:

1. **Dual-Engine Content Model**: A **node-stable Daily Outliner** (`fractional-indexing`) + **canonical Markdown Articles & Web Clips** (`remark` AST section patches, revision snapshots, and inline Track Changes) so human and agent edits never clobber each other or break thread references.
2. **Server-Enforced Scoped Security**: Least-privilege `TokenScope` rules (`spaceIds` inheritance, `tagAllowlist`, `allowedKinds`, `permission`, `denyHardDelete: true`) enforced identically across REST, **Streamable HTTP `/mcp`**, SQLite FTS5 pushdown, SSE streams, Embed channels, and bounded-frame Yjs WebSocket sync — paired with a reversible **Quiet Autonomy Audit Ledger (`rollbackBatch`)**.
3. **Host-Neutral Collaboration & Interactive Sandboxes**: Native **MCP V2** (36 high-cohesion tools across 7 toolsets / 4 profiles + projected Resources), `?embed=1` iframe bridge (`inkade.embed.v1`), zero-DOM `@inkade/sdk/react`, and **Dual-Origin Interactive Artifacts** rendered inside cookie-stripped sandbox subdomains synced live with your workspace Light/Dark theme.
4. **Customizable Calm UI**: Built on Control UI + Base UI + Tailwind v4 and a switchable semantic icon engine featuring **10 pure-CSS skins** (`inkade`, `refined`, `modern-apple`, `linear`, `sketch`, `cuicui`, `mastra`, `rig`, `xp`, `windows-98`), **5 open-licensed icon packs** (`Solar Linear`, `Solar Duotone`, `Lucide`, `Phosphor`, `Pixelarticons` with skin-linked `Auto` defaults and manual overrides), and full `en-US` / `zh-CN` i18n parity.

---

## Feature Showcase

### 1. Document Studio, Dual-Origin Interactive Artifacts & Batch Marginalia
Read and co-author long-form research in a calm studio featuring flicker-free lazy drafts (`/docs/new`), split-pane editing, inline metadata strip, a 3-tab right-rail Inspector (`Properties` · `Relations` · `Activity`), inline Track Changes diffing, and PDF viewer/annotations. Agents can publish interactive HTML/JS simulators and telemetry widgets inside **`*.sandbox` cookie-stripped origins** with strict CSP, live theme sync, and `sources` provenance — alongside batch Marginalia review threads that dispatch anchored feedback back to bound agent sessions.

<details>
<summary>View Dark Mode Interactive Sandbox & Marginalia Screenshot</summary>
<br />
<img alt="Inkade Dark Mode Interactive Sandbox Artifact and Marginalia" src="./docs/assets/showcase/hero-article-sandbox-dark.png" width="100%" />
</details>

---

### 2. Daily Outliner, Live ADE Thread Bindings & Focus Rail
Organize daily priorities on a stable `nodeId` tree with the companion **Focus Rail**, pull-based contextual related surfacing, and voice-to-skeleton quick capture. Dispatch any outline node directly to external agents (**Claude Code**, **Cursor**, **Codex**, **Antigravity**, **GitHub Copilot**, **OpenCode**, **Pi**, **BB / Paseo**, or any custom slug), track live status pills (`Running` / `Done` / `Waiting`), and receive structured conclusions back as child nodes without line-number drift.

<img alt="Inkade Daily Outliner with Live ADE Thread Bindings and Focus Rail" src="./docs/assets/showcase/daily-outline-threads.png" width="100%" />

---

### 3. Structured Library PowerTable, Typed Space Properties & Multi-View Knowledge Base
Browse any Space or the full workspace across **5 view modes**: **List**, **PowerTable** (TanStack Table with typed Space Property Schemas, inline editing, and footer aggregates), **Grid**, **Board**, and **Global Highlights Feed**. Embed live `inkade-view` query blocks directly inside articles, select multiple documents for strict **closed-book cited Ask AI** synthesis, save reusable filtered views, and run on-demand **Knowledge Health Audits**.

<img alt="Inkade Library PowerTable with Typed Space Properties" src="./docs/assets/showcase/library-powertable.png" width="100%" />

---

### 4. Unified Tasks: List, Kanban Board & FullCalendar Agenda
Unify outline todos (`outline_nodes`) and Markdown `- [ ]` checkboxes (`document_tasks`) into one workspace with **List**, **Kanban Board** (grouped by **Schedule**: `Overdue`, `Today`, `Upcoming`, `Anytime` — or by **Priority**: `P1`–`P4`), and **Agenda** (FullCalendar timeline with read-only external ICS calendar subscriptions). Includes natural-language quick syntax, duration estimates, Saved Views, source document jump pills, and agent badges.

<img alt="Inkade Unified Tasks Kanban Board" src="./docs/assets/showcase/tasks-kanban.png" width="100%" />

---

### 5. Interactive WebGL Knowledge Graph
Explore explicit `[[wikilink]]` edges, green cross-outline `Outline Mirror` links, and dashed `@orama/orama` hybrid semantic relationships on a Sigma WebGL canvas with instant filtering by Space, document kind, tag, and isolation state.

<img alt="Inkade WebGL Knowledge Graph" src="./docs/assets/showcase/knowledge-graph.png" width="100%" />

---

### 6. 16:9 Presentation Mode, DOCX Round-Trip & Public Digital Garden
Turn any structured Markdown document (`---` slide separators) into a 16:9 presentation deck supporting GFM tables, Shiki syntax highlighting, Mermaid diagrams, and isolated `<!-- notes: ... -->` speaker cue drawers that stay excluded from pure-TypeScript `.docx` exports. Publish scoped read-only **Public Shares (`/share/$token`)** or structured **Digital Garden sites (`/site/$slug`)** with sanitized embedded views.

<img alt="Inkade 16:9 Presentation Mode with Mermaid Topology and Speaker Notes" src="./docs/assets/showcase/presentation-mode.png" width="100%" />

---

### 7. Connect AI (`/connect`), MCP V2 Guardrails & Token-Metered Context Packs
Mint least-privilege tokens (`read` / `append` / `write` / `admin`) scoped by Space tree, tags, and document kind (`denyHardDelete: true` by default), copy ready-to-use MCP configs for **9 hosts** (`Claude Code`, `Cursor`, `Codex`, `Antigravity`, `GitHub Copilot`, `OpenCode`, `Pi`, `BB / Paseo`, and generic Streamable HTTP), assemble **transparent BPE token-budgeted Context Packs** exposed via `inkade://pack/{slug}`, and inspect companion CLI health (`inkade doctor`).

<img alt="Inkade Connect AI, Scoped MCP Guardrails, and Host Presets" src="./docs/assets/showcase/connect-mcp-scopes.png" width="100%" />

---

### 8. Composable Multi-Theme Engine, 10 Pure-CSS Skins & 5 Switchable Icon Packs
Adapt Inkade's visual identity without breaking layout invariants or triggering reloads. Compose **10 switchable pure-CSS Control UI skins** (`inkade`, `refined`, `modern-apple`, `linear`, `sketch`, `cuicui`, `mastra`, `rig`, `xp`, `windows-98`) and **5 open-licensed semantic icon packs** (`Solar Linear`, `Solar Duotone`, `Lucide`, `Phosphor`, `Pixelarticons` — 242 key-symmetric semantic glyphs, lazy-loaded non-default packs with `CacheFirst` caching, skin-linked `Auto` defaults, and manual overrides) independently with **4 surface modes** (`Light`, `Light Dimmed`, `Dark`, `Dark Dimmed`), **4 accent presets** (`Ink Indigo`, `Sage Forest`, `Terracotta`, `Mono Graphite`), warm **Sepia Paper** reading mode, and `Inset` / `Flush` shell styles — with live hover-and-arrow preview inside **Settings → Appearance (`/settings/appearance`)**.

<img alt="Inkade 2x2 Multi-Skin & Auto Icon Pack Showcase: Modern Apple + Solar Duotone, Linear Dark + Lucide, Sketch + Phosphor, and Windows 98 + Pixelarticons" src="./docs/assets/showcase/multi-skin-themes.png" width="100%" />

<img alt="Inkade 5 Switchable Semantic Icon Packs & Live Hover Preview Showcase: Solar Linear, Solar Duotone, Lucide, Phosphor, and Pixelarticons" src="./docs/assets/showcase/icon-packs-showcase.png" width="100%" />

---

## Comparison with Similar Open-Source Knowledge Hubs

| Capability | **Inkade** | Outline / AFFiNE / Memos | Obsidian (Local Vault) |
| :--- | :--- | :--- | :--- |
| **Core License** | **100% MIT / Permissive** | BSL-1.1 / AGPL / Fair-Source (varies) | Proprietary app |
| **Data Engines** | **Stable Outline Tree + Canonical Markdown** | Single block/JSON or Markdown model | Local Markdown files |
| **Native MCP Server** | **Built-in Streamable HTTP `/mcp` (36 tools + toolsets + Resources)** | External community wrappers | Community plugins |
| **Scope Enforcement** | **SQL-level pushdown (`spaceIds`, tags, kinds) + reversible ledger** | Often workspace-wide or prompt-based | Full vault filesystem access |
| **Interactive Sandbox** | **Dual-origin cookie-stripped iframe + CSP + theme bridge** | None or same-origin | Limited local scripts |
| **Agent Thread Sync** | **Node-bound `AdeThreadBinding` + wake coalescing + Context Packs** | Not native | Not native |
| **Web Clipper** | **First-party MIT MV3 extension (Chrome / Edge / Firefox) + Referer-safe image mirroring** | Varies / partial | Community / proprietary |
| **Theming & Skins** | **10 pure-CSS skins × 5 semantic icon packs (Auto sync) × 4 surfaces × 4 accents + live preview** | Light / Dark only | Community themes / CSS snippets |

---

## Architecture Overview

Inkade separates pure domain rules, repository ports, Hono transport handlers, and host-neutral UI modules across a strict-DAG Bun TypeScript monorepo:

```text
packages/core          Zero-IO domain schemas (Zod v4), TokenScope SQL predicates, MCP V2 SSOT (36 tools / 7 toolsets), AST & diffing
packages/i18n          100% key-symmetric zh-CN & en-US catalogs enforced by ESLint & CI gate
packages/clipper-core  Shared web extractor (defuddle + 8 site adapters) & Markdown/Liquid template engine
packages/db            Drizzle SQLite (WAL + FTS5) behind 23 narrow Repository Ports + migrations (0000_init.sql .. 0004_universal_primitives.sql, 42 tables)
packages/sdk           Typed client across 5 subpaths (./, ./offline, ./sync, ./embed, ./react)
packages/ade-kit       Host-neutral project→Space routing, thread state sync & steering helpers
packages/cli           Companion CLI (inkade mcp | hook | watch | profile | doctor)
packages/ui            Control UI (Channel 3) + Base UI + Tailwind v4 + Solar Icons + 10 pure-CSS skins (@inkade/ui/primitives, 13 @inkade/ui/composites; zero core/sdk deps)
packages/editor        5-layer DAG Tiptap/ProseMirror suite (/core, /article, /outline, /reader, /composer, /render), Shiki, Mermaid, KaTeX & PDF viewer

apps/server            Single-process Hono API (19 REST domains + /mcp + SSE + bounded Yjs WS + Dual-Origin Sandbox Host; default :3456)
apps/web               React 19 + Vite + TanStack Router/Query workspace, responsive PWA, /quick-capture, /share/$token & /site/$slug
apps/clipper           MIT Manifest V3 Chrome/Edge/Firefox web clipper with W3C highlights, side panel & dynamic session DNR Referer mirroring
apps/desktop           Tauri v2 light desktop shell + @inkade/desktop/bridge + global Quick Capture shortcut
apps/mobile            Expo React Native thin shell + queue-only SQLite offline mutation sync
```

---

## Quick Start

### Option A · Local Development (Bun)

Prerequisites: [Bun `>= 1.3`](https://bun.sh)

```bash
git clone https://github.com/saywhy-dev/inkade.git
cd inkade
bun install
```

Run backend + frontend with hot reload:

```bash
# Terminal 1 — API, /mcp, SSE, Yjs WebSocket & Sandbox Host (http://localhost:3456)
INKADE_LOCAL_AUTO_AUTH=true bun run dev:server

# Terminal 2 — React + Vite Web Workspace (http://localhost:5173)
bun run dev:web
```

> Never set `INKADE_LOCAL_AUTO_AUTH=true` on network-exposed hosts. Keep Better Auth enabled and set a strong `INKADE_AUTH_SECRET` in production.

Optional: load reproducible demo workspace data (Spaces, interactive sandbox article, Daily outline with Codex/Claude bindings, Kanban tasks, and Knowledge Graph):

```bash
bun run scripts/seed-showcase.ts --url http://localhost:3456
```

---

### Option B · Single-Container Docker Compose (Recommended for Self-Hosting)

The production `Dockerfile` builds the Web PWA and prunes unused monorepo/optional-peer modules from the Bun runtime layer automatically:

```bash
cp .env.example .env
# Generate a strong secret and update INKADE_AUTH_SECRET + INKADE_BASE_URL in .env:
openssl rand -hex 32

docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

Visit your instance to create the **initial owner account** — public registration automatically locks afterward (`403 SIGNUP_DISABLED` unless `INKADE_ALLOW_SIGNUP=true` is explicitly set).

---

### Option C · Connect Any MCP Agent (`POST /mcp`)

Generate a scoped Bearer token inside **Connect AI (`/connect`)** or **Settings → Scoped Tokens (`/settings/tokens`)**, then add Inkade to your MCP client (optionally slice visible tools with `?toolsets=knowledge|daily|ade|all`):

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

See [`docs/INTEGRATION-GUIDE.md`](./docs/INTEGRATION-GUIDE.md) for **Mode A (Pure MCP + SSE + CLI)**, **Mode B (`iframe` embed `?embed=1` + `inkade.embed.v1` + `@inkade/sdk/embed`)**, and **Mode C (zero-DOM `@inkade/sdk/react` + `@inkade/ade-kit`)**.

---

## Deployment Architecture & Cloudflare Compatibility

- **Single VPS + Docker Compose + Caddy / Nginx (Recommended)**: One container serves 19-domain REST, `/mcp`, long-lived SSE (`/api/v1/events`), Yjs WebSockets (`/api/v1/sync/:docId`), static PWA assets, Dual-Origin Sandbox Host, and persistent SQLite WAL + attachments. Disable proxy response buffering on SSE routes.
- **Home Server / VPS + Cloudflare Tunnel (`cloudflared`) + R2 Backups**: Zero open inbound firewall ports. Put Docker Compose or `bun apps/server/src/index.ts` behind `cloudflared`, bypass Cloudflare caching on `/api/*` and `/mcp`, and stream SQLite snapshots to R2 via Litestream or `sqlite3 .backup`. Note that Cloudflare Free Universal SSL covers first-level wildcards (`https://{id}.inkade-sandbox.example`), not second-level wildcards (`*.sandbox.example.com`).
- **Pure Cloudflare Workers + D1 + Pages**: Not drop-in compatible today because the runtime relies directly on `bun:sqlite` WAL/FTS5 pushdown, stateful `Bun.serve` Yjs WebSocket rooms, local `INKADE_DATA_DIR` storage, in-memory `@orama/orama` indexing, and `croner` job scheduling.

Read the complete production runbook (Caddy/Nginx templates, Cloudflare Tunnel caveats, security checklist, online backup & restore): **[`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)**.

---

## Verification & Anti-Rot Quality Gates

Inkade enforces strict architecture, license, i18n, mutation, accessibility, and end-to-end gates in CI:

```bash
bun run check:static       # 9 concurrent static gates: licenses, i18n, motion, css-tokens, icons, test-hygiene, mcp-ssot, knip & deps
bun run lint               # Full workspace ESLint (custom inkade-arch/* rules & zero hardcoded UI strings)
bun run typecheck          # Incremental TypeScript checks across workspaces, scripts & e2e
bun run test               # Sharded parallel unit/integration suite + 4 isolated performance benchmarks
bun run check:coverage     # Enforce 7 core LCOV coverage ratchet baselines
bun run test:mutation      # AST mutation testing across 16 core/security targets (>= 85% kill rate)
bun run build:web && bun run scripts/check-web-bundle-budget.ts
bun run --filter @inkade/clipper build && bun run --filter @inkade/clipper verify
bun run verify:e2e         # Live HTTP + /mcp + SSE + PWA smoke verification
bun run test:e2e           # Parallel Playwright E2E suite (incl. WCAG 2.1 AA contrast & ARIA gates via test:e2e:a11y)
```

---

## License

Licensed under the **[MIT License](./LICENSE)** — zero AGPL/GPL/BSL code anywhere in the dependency tree.
