<div align="center">

<img src="./apps/web/public/icon.svg" width="64" height="64" alt="Inkade" />

<h1>Inkade</h1>

<p><strong>An open-source, self-hosted workspace where you and your coding agents share notes, daily plans, tasks, and projects.</strong></p>

<p>Permissions are enforced in SQLite queries, not system prompts. Local-first offline sync works across web and mobile. Licensed under MIT.</p>

<p>
  <a href="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="TypeScript and Bun" src="https://img.shields.io/badge/TypeScript%20%2B%20Bun-111827?style=flat-square" />
  <img alt="MCP: 40 Tools" src="https://img.shields.io/badge/MCP-40%20scoped%20tools-0f766e?style=flat-square" />
</p>

<p>
  <strong>English</strong>
  &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a>
  &nbsp;·&nbsp;
  <a href="#walkthrough">Walkthrough</a>
  &nbsp;·&nbsp;
  <a href="#mobile-app">Mobile</a>
  &nbsp;·&nbsp;
  <a href="#web-clipper">Clipper</a>
  &nbsp;·&nbsp;
  <a href="#security-and-offline-sync">Security &amp; Sync</a>
  &nbsp;·&nbsp;
  <a href="#mcp-and-integrations">MCP</a>
  &nbsp;·&nbsp;
  <a href="#clients-and-repository">Clients</a>
  &nbsp;·&nbsp;
  <a href="#project-status">Status</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/hero-article-sandbox-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/hero-article-sandbox-light.png" />
  <img alt="Inkade three-pane workspace showing Spaces navigation, an article with an isolated interactive sandbox, and the four-tab inspector with active coding agent threads" src="./docs/assets/showcase/hero-article-sandbox-light.png" width="100%" />
</picture>

<sub><em>Three-pane workspace (adapts to GitHub Light and Dark): Spaces and pinned items on the left, Markdown studio with an isolated <code>*.sandbox</code> artifact in the center, and active Claude Code and Codex threads in the inspector.</em></sub>

</div>

---

## Why Inkade

Most AI coding tools keep conversations trapped inside a single editor. Most note apps either use restrictive licenses (proprietary, AGPL, or BSL), split tasks into disconnected tables, or hand agents full vault access behind a prompt rule.

Inkade puts your long-form research, daily outline, tasks, projects, and web clips into one self-hosted SQLite workspace that any MCP-compatible agent can read and update safely.

### How a typical workflow runs

1. **Capture and clip.** Save web articles with the MIT browser extension, drop links or notes into the Inbox, or jot ideas from mobile.
2. **Plan in the Daily Outliner.** Organize your day in a node-stable outline tree where every bullet keeps its own ID and survives concurrent edits.
3. **Delegate with scoped permissions.** Mint a token limited to one Space, tag, or entity type, then connect Claude Code, Codex, Cursor, OpenCode, Pi, Copilot, or Antigravity over Streamable HTTP `/mcp`.
4. **Review or roll back.** Read agent edits as inline diffs, inspect linked threads beside the document, or revert an entire multi-entity agent batch in one click.

---

<a id="quick-start"></a>

## Quick start

### 1. Self-host with Docker Compose

A single container runs the API, Streamable HTTP `/mcp`, SSE event stream, offline sync endpoints, Web PWA, isolated sandbox host, and persistent SQLite WAL storage.

```bash
git clone https://github.com/saywhy-dev/inkade.git && cd inkade
bun run init:env   # generates .env with a 64-char INKADE_AUTH_SECRET
docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

Open `http://127.0.0.1:3456` to create the owner account. Public registration locks automatically after initial setup unless you set `INKADE_ALLOW_SIGNUP=true`.

To offload heavy PDF extraction and full-text indexing to separate stateless workers, use [`docker-compose.split.yml`](./docker-compose.split.yml). Full production instructions (reverse proxy, S3/R2 blobs, Litestream backups) live in [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md).

### 2. Connect any MCP client

Create a scoped token in **Settings → Integrations** (`/settings/integrations`), then point your agent at `/mcp`. You can narrow the exposed tools with `?toolsets=knowledge|daily|execution|ade|all`.

```json
{
  "mcpServers": {
    "inkade": {
      "type": "http",
      "url": "http://localhost:3456/mcp?toolsets=execution",
      "headers": {
        "Authorization": "Bearer ink_your_scoped_token"
      }
    }
  }
}
```

<details>
<summary>Run from source for local development (requires Bun &gt;= 1.3)</summary>

```bash
bun install

# Terminal 1: API, /mcp, SSE, offline sync, and sandbox host (http://localhost:3456)
INKADE_LOCAL_AUTO_AUTH=true bun run dev:server

# Terminal 2: React 19 + Vite web workspace (http://localhost:5173)
bun run dev:web

# Optional: load realistic sample Spaces, docs, projects, tasks, and a sandbox artifact
bun run scripts/seed-showcase.ts --url http://localhost:3456
```

Do not set `INKADE_LOCAL_AUTO_AUTH=true` on any network-accessible host. Keep Better Auth enabled with a strong `INKADE_AUTH_SECRET` in production.

</details>

---

<a id="walkthrough"></a>

## Workspace walkthrough

### Daily outliner and live agent threads

Work in a keyboard-first outline tree with fractional indexing and IME-safe shortcuts. Bind any node to an external coding agent thread, watch live status pills (`Running`, `Waiting`, `Done`), and let agents append findings as child nodes without overwriting your prose.

<img alt="Inkade Daily Outliner with live Claude Code and Codex thread bindings and Focus Rail" src="./docs/assets/showcase/daily-outline-threads.png" width="100%" />

### Projects and milestones

Track work with immutable project prefixes (such as `INK`), milestone progress, linked spec docs, and owner-signed project guidance exposed to agents at `inkade://projects/{id}/context`.

<img alt="Projects and milestones overview" src="./docs/assets/showcase/projects-overview.png" width="100%" />

### Tasks, board, and agenda

Switch between List, project-scoped Board columns, and FullCalendar Agenda with ICS feeds. List and board cards display monotonic `KEY-123` identifiers, docs embed live `inkade-task` blocks, and tasks separate the human assignee from an AI delegate thread.

<img alt="Tasks Kanban board with project columns and task keys" src="./docs/assets/showcase/tasks-kanban.png" width="100%" />

### Structured library

Browse documents in split-preview List, typed PowerTable, Grid, Board, and Highlights views. Supports custom object schemas, saved views (including offline SQLite fallback), and SQL-pushed global sorting.

<img alt="Structured Library PowerTable view" src="./docs/assets/showcase/library-powertable.png" width="100%" />

### Knowledge graph

Explore typed links (`wikilink`, `embeds`, `blocks`, `relates_to`, `governs`) and cross-outline mirrors in a WebGL ForceAtlas2 graph with degree and edge budgets for large workspaces.

<img alt="WebGL Knowledge Graph" src="./docs/assets/showcase/knowledge-graph.png" width="100%" />

### Scoped tokens and Context Packs

Issue tokens (`read`, `append`, `write`, `admin`) bounded by Space tree, tags, entity types (including `custom:*`), and content trust tiers. Assemble token-budgeted Context Packs (`inkade://pack/{slug}`) that re-authorize linked documents at every hop.

<img alt="Inkade Integrations console with scoped MCP permissions and host presets" src="./docs/assets/showcase/connect-mcp-scopes.png" width="100%" />

### Presentations, `.docx` round-trip, and publishing

Turn any Markdown document (including Shiki code blocks and Mermaid diagrams) into a 16:9 slide deck with private speaker notes. Export and re-import standard `.docx` files in pure TypeScript, or publish read-only `/share/$token` pages and `/site/$slug` sites with RSS 2.0 feeds.

<img alt="Inkade 16:9 Presentation Mode with Mermaid diagram and speaker notes drawer" src="./docs/assets/showcase/presentation-mode.png" width="100%" />

### Skins and switchable icon packs

Switch between three pure-CSS skins (`Inkade`, `Minimal`, `Linear`) and four open-licensed icon packs (`Solar Linear`, `Solar Duotone`, `Lucide`, `Phosphor`, 242 symmetric icons) with live hover preview and no page reload.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/multi-skin-themes-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/multi-skin-themes.png" />
  <img alt="Inkade multi-skin comparison: Inkade Light, Linear Dark, Minimal Warm Paper, and Inkade Dark" src="./docs/assets/showcase/multi-skin-themes.png" width="100%" />
</picture>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/icon-packs-showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/icon-packs-showcase.png" />
  <img alt="Inkade Appearance settings with live Lucide hover preview alongside Solar Linear, Solar Duotone, Lucide, and Phosphor icon strips" src="./docs/assets/showcase/icon-packs-showcase.png" width="100%" />
</picture>

<details>
<summary>View dark-mode three-pane hero screenshot</summary>
<br />
<img alt="Inkade dark-mode three-pane workspace with interactive sandbox and inspector" src="./docs/assets/showcase/hero-article-sandbox-dark.png" width="100%" />
</details>

---

<a id="mobile-app"></a>

## Mobile app (`apps/mobile`)

The mobile app is built with Expo 58 and React Native 0.88 (Fabric), sharing the same SQLite sync engine as the web client.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/mobile-showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/mobile-showcase.png" />
  <img alt="Inkade Mobile on Android 15: Daily, Tasks, Inbox, Library, and Offline Reader" src="./docs/assets/showcase/mobile-showcase.png" width="100%" />
</picture>

- **Native shell and local search.** Four tabs (`Daily`, `Tasks`, `Inbox`, `Library`), a thumb-zone `+` Quick Capture sheet, local SQLite FTS5 search, and full English and Simplified Chinese parity.
- **Bundled offline editor.** Rich-text reading and article or outline editing run inside a static local `@inkade/editor-host` bundle shipped inside the app binary, with no remote JS hot-updates.
- **Local-first vault.** Works standalone in `local_only` mode before you connect a server, then migrates or syncs cleanly over `expo-sqlite` once signed in.
- **OS integration and Keychain/Keystore storage.** Tokens live in `expo-secure-store` and trigger a full SQLite file wipe on sign-out or revocation. Includes Android Share Target (`ACTION_SEND`), Android Today widget, iOS Share Extension, and WidgetKit support.

<details>
<summary>Inspect individual 1080×2400 Android captures</summary>
<br />
<table>
  <tr>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/daily.png"><img src="./docs/assets/showcase/mobile/daily.png" width="100%" alt="Daily" /></a><br /><sub>Daily</sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/tasks.png"><img src="./docs/assets/showcase/mobile/tasks.png" width="100%" alt="Tasks" /></a><br /><sub>Tasks</sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/inbox.png"><img src="./docs/assets/showcase/mobile/inbox.png" width="100%" alt="Inbox" /></a><br /><sub>Inbox</sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/library.png"><img src="./docs/assets/showcase/mobile/library.png" width="100%" alt="Library" /></a><br /><sub>Library</sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/reader.png"><img src="./docs/assets/showcase/mobile/reader.png" width="100%" alt="Offline Reader" /></a><br /><sub>Offline Reader</sub></td>
  </tr>
</table>
</details>

---

<a id="web-clipper"></a>

## Web clipper (`apps/clipper`)

The browser extension targets Manifest V3 on Chrome, Edge, and Firefox under the MIT license.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/clipper-showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/clipper-showcase.png" />
  <img alt="Inkade Web Clipper in Chromium: one-key clip popup, W3C web highlights with floating selection toolbar, Shadow DOM Reader view with highlights rail, and Companion Side Panel" src="./docs/assets/showcase/clipper-showcase.png" width="100%" />
</picture>

- **One-key popup and site adapters.** Extracts clean Markdown directly from the browser DOM using `defuddle` and 8 site adapters, applies Liquid templates, and mirrors images into workspace attachments in the background.
- **W3C web highlights and floating toolbar.** Renders persistent multi-color highlights inside an isolated `#inkade-clipper-root` Shadow DOM without touching host stylesheets, paired with a floating selection bar for notes and clips.
- **Shadow DOM Reader view.** Switches any article into a clean reading view (`Light`, `Sepia`, `Dimmed`, or `Dark`) with a collapsible rail for the table of contents and synced highlights.
- **Companion Side Panel and offline queue.** Shows clip status, synced page highlights, Knowledge Recall hits, and agent handoff beside the active tab. Failed writes stay queued locally until reconnected.

<details>
<summary>Inspect individual 2880×1780 Retina Google Chrome captures</summary>
<br />
<table>
  <tr>
    <td width="50%" align="center"><a href="./docs/assets/showcase/clipper/popup.png"><img src="./docs/assets/showcase/clipper/popup.png" width="100%" alt="One-key clip popup" /></a><br /><sub>Clip popup</sub></td>
    <td width="50%" align="center"><a href="./docs/assets/showcase/clipper/highlights.png"><img src="./docs/assets/showcase/clipper/highlights.png" width="100%" alt="W3C web highlights and floating toolbar" /></a><br /><sub>W3C highlights</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><a href="./docs/assets/showcase/clipper/reader.png"><img src="./docs/assets/showcase/clipper/reader.png" width="100%" alt="Shadow DOM Reader view with highlights rail" /></a><br /><sub>Reader view</sub></td>
    <td width="50%" align="center"><a href="./docs/assets/showcase/clipper/sidepanel.png"><img src="./docs/assets/showcase/clipper/sidepanel.png" width="100%" alt="Companion Side Panel beside highlighted article" /></a><br /><sub>Side Panel</sub></td>
  </tr>
</table>
</details>

---

<a id="security-and-offline-sync"></a>

## Security and offline sync

### Database-enforced boundaries

- **SQL scope pushdown across every entry point.** Token scopes (`spaceIds`, `tagAllowlist`, `allowedEntityTypes`, `allowedTrustTiers`, `permission`, `denyHardDelete`) compile directly into SQL predicates for REST, `/mcp`, SSE events, Sync V4, FTS5 search, and vector retrieval. Empty allowsets fail closed to `0 = 1`.
- **Owner-signed guidance.** Spaces and projects can attach guidance documents signed by the workspace owner. SQLite triggers clear the signature automatically if content changes or trust level drops.
- **Content trust tiers.** Records carry one of five trust levels (`owner_authored`, `agent_authored`, `external_clip`, `external_ingest`, `collaborator_input`). Context Packs exclude external clips and ingests by default to block indirect prompt injection.
- **Reversible agent batches.** Multi-entity writes share a `batchId` with optimistic version checks so you can undo an agent run across documents, outline nodes, tasks, links, and comments.
- **Isolated artifact sandbox.** Interactive HTML/JS artifacts render on a separate `*.sandbox` origin with cookies stripped and strict CSP headers. Untrusted SVG and HTML downloads force `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.

### Local-first SQLite sync (TLA+ verified)

Web and mobile run the same dual-zone SQLite adapter (`@inkade/sync-engine/sqlite-adapter`). Pending edits live in an outbox zone that survives replica rebuilds, while local search runs on `local_replica_fts` with CJK and Emoji tokenization.

- **No COOP/COEP headers required on web.** Uses synchronous `wa-sqlite` on OPFS inside a dedicated worker, with automatic fallback to `IDBBatchAtomicVFS` in private browsing. Attachments over 1 MiB spill to OPFS or IndexedDB sidecar storage.
- **Multi-tab coordination.** Web Locks leader election and RPC deduplication prevent duplicate mutations across tabs and reconnects.
- **Formal verification.** The Sync V4 protocol is model-checked with TLA+ and TLC across 15 safety invariants and 3 liveness properties in [`.agents/skills/verify-sync-protocol/spec/`](./.agents/skills/verify-sync-protocol/spec/). Full schema and protocol details are documented in [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

---

<a id="mcp-and-integrations"></a>

## MCP and host integrations

Inkade does not tie you to a single IDE or agent runtime. You can integrate at three levels:

| Approach | Best for | Entry points and packages |
| :--- | :--- | :--- |
| **MCP + SSE + CLI** | Claude Code, Codex, Cursor, OpenCode, Pi, Copilot, Antigravity | `POST /mcp`, `GET /api/v1/events`, `@inkade/cli` (4 hook dialects, 7 host configs) |
| **Embedded Web UI** | Desktop or cloud agent apps embedding workspace panels | `?embed=1&chrome=minimal`, 60s single-use `embedTicket`, `@inkade/sdk/embed` |
| **Headless TypeScript SDK** | Custom shells, daemons, React Native, or TUI tools | `@inkade/sdk` (HTTP/SSE only), `@inkade/client-runtime`, `@inkade/ade-kit` |

<details>
<summary>MCP catalog: 40 tools across 10 toolsets, 8 resources, and 3 workflow prompts</summary>

Read-only tokens see only the 16 read-only tools. Presets: `knowledge`, `daily`, `execution`, `ade`, `all`.

| Toolset | Count | Tools |
| :--- | :---: | :--- |
| `core` | 4 | `whoami_scope`, `list_spaces`, `ensure_space_path`, `update_space` |
| `docs` | 13 | `search_documents`, `list_documents`, `get_document`, `inspect_document_revisions`, `create_upload_url`, `get_context_pack`, `list_templates`, `upsert_document`, `scaffold_document`, `patch_document_section`, `trash_document`, `clip_url`, `create_from_template` |
| `outline` | 3 | `get_daily_outline`, `append_outline_node`, `batch_mutate_outline` |
| `tasks` | 3 | `manage_task`, `delegate_task`, `cancel_task` |
| `projects` | 1 | `manage_project` |
| `comments` | 2 | `manage_comment`, `reply_comment_thread` |
| `entities` | 5 | `discover_schema`, `query_entities`, `manage_entity_link`, `manage_object_type`, `manage_object` |
| `ade` | 6 | `list_bound_threads`, `get_thread_binding`, `manage_thread_binding`, `request_human_decision`, `poll_wake_events`, `get_viewer_context` |
| `artifacts` | 2 | `validate_document_artifact`, `upsert_document_artifact` |
| `admin` | 1 | `get_audit_logs` |

- **Resources:** `inkade://scope`, `inkade://daily/today`, `inkade://doc/{id}`, `inkade://pack/{slug}`, `inkade://entity/{entityType}/{entityId}`, `inkade://projects/{projectId}/context`, `inkade://tasks/focus`
- **Prompts:** `sync_research_round`, `daily_triage_and_plan`, `review_document_marginalia`

</details>

See [`docs/INTEGRATION-GUIDE.md`](./docs/INTEGRATION-GUIDE.md) for SDK usage, `embedTicket` handshakes, and reverse-proxy streaming setup.

---

<a id="clients-and-repository"></a>

## Clients and repository layout

| Client or component | Path | Summary |
| :--- | :--- | :--- |
| **Web workspace and PWA** | [`apps/web`](./apps/web) | React 19, TanStack Router and Query, offline `wa-sqlite`, `/quick-capture`, `/trash` (docs + tasks), `/share`, `/site` |
| **Server** | [`apps/server`](./apps/server) | Bun + Hono REST API, `/mcp`, SSE, Sync V4, isolated sandbox host, optional split worker container |
| **Desktop app** | [`apps/desktop`](./apps/desktop) | Tauri v2 wrapper with global quick capture, local standalone sidecar, and SHA-256 verified Markdown folder mirror |
| **Web clipper** | [`apps/clipper`](./apps/clipper) | Pure-MIT MV3 extension for Chrome, Edge, and Firefox with W3C highlights and image mirroring |
| **Mobile app** | [`apps/mobile`](./apps/mobile) | React Native (Expo 58) client with `expo-sqlite` sync and bundled offline editor |
| **CLI and host plugins** | [`packages/cli`](./packages/cli) | `inkade mcp \| hook \| watch \| profile \| doctor \| auth` plus `bun run build:plugins` |

<details>
<summary>Monorepo packages (13 packages, 5 apps)</summary>

```text
packages/core            Domain types, entity registry (27 built-in types + custom:*), query AST, Sync V4 & MCP schemas
packages/i18n            Symmetric en-US and zh-CN catalogs verified by check:i18n
packages/migration-core  Cross-surface migration orchestration
packages/clipper-core    Shared web extraction (defuddle + 8 site adapters) and Liquid template engine
packages/db              SQLite WAL + FTS5 schema, Drizzle migrations, and 8 domain stores
packages/sync-engine     Shared Web/Mobile dual-zone SQLite sync engine (wa-sqlite / expo-sqlite)
packages/sdk             Zero-Zod HTTP and SSE client (., ./embed, ./react)
packages/client-runtime  Headless client runtime combining core, sdk, and sync-engine
packages/ade-kit         Host-neutral Space routing, thread sync, and steering helpers
packages/cli             Companion CLI and ADE plugin bridge builder
packages/ui              Base UI + Tailwind v4 component library, 3 CSS skins, and 4 icon packs
packages/editor          Tiptap/ProseMirror article and outline editors, Shiki, Mermaid, KaTeX, PDF
packages/editor-host     Standalone static offline editor bundle embedded in apps/mobile
```

</details>

---

## Data ownership and backups

You keep full control over your data and can leave at any time:

- **Full workspace ZIP export and import.** Exports canonical Markdown, attachments, tasks, projects, and `_inkade/backup-manifest.json` integrity metadata.
- **Pure-TypeScript `.docx` round-trip.** Export and import `.docx` documents without external binaries.
- **Desktop Markdown mirror.** Sync your workspace to a local folder of plain Markdown files with SHA-256 conflict checks.
- **Continuous WAL replication.** [`docker-compose.split.yml`](./docker-compose.split.yml) includes optional Litestream and MinIO/S3 profiles.

---

<a id="project-status"></a>

## Project status and tradeoffs

Inkade is in active pre-1.0 development (`0.1.0`). Keep these scope boundaries in mind before deploying:

- **Single-writer SQLite by design.** Inkade targets personal vaults and small-to-medium teams on one server (with optional stateless worker containers for PDF and FTS processing). It is not a multi-region distributed database.
- **Platform availability.** Web PWA, Docker self-hosting, Chrome/Firefox MV3 clipper, CLI, Desktop (Tauri v2), and Android Release APK build from source today. Building the iOS native target requires macOS and Xcode via `expo prebuild`.
- **Prerequisites.** Docker and Docker Compose for self-hosting; Bun `>= 1.3` for local development; Rust toolchain for `apps/desktop`; JDK 17 and Android SDK for Android builds.

---

## Development, security, and license

Run the main verification checks locally before opening a pull request:

```bash
bun run lint:changed && bun run typecheck && bun run test
bun run check:static          # 20 concurrent checks (licenses, i18n, schema, health, boundaries)
bun run test:e2e              # Playwright end-to-end suite (web, extension, accessibility)
```

To regenerate README screenshots with custom stage presets (`warm-paper`, `pure-graphite`, `studio-fog`, `museum-snow`):

```bash
bun run build:web
bun run capture:showcase -- --theme warm-paper --dark-theme pure-graphite
bun run capture:mobile-showcase -- --compose-only --locale both
bun run capture:clipper-showcase -- --locale both          # requires cua-driver + Google Chrome; add --compose-only to re-theme existing PNGs
```

### Documentation

- [Architecture](./docs/ARCHITECTURE.md) · [Tech stack](./docs/TECH-STACK.md) · [Deployment](./docs/DEPLOYMENT.md) · [Integration guide](./docs/INTEGRATION-GUIDE.md)
- [UX design system](./docs/UX-DESIGN-SYSTEM.md) · [Mobile architecture](./docs/MOBILE-ARCHITECTURE.md) · [Clipper architecture](./docs/CLIPPER-ARCHITECTURE.md)
- [Development standards](./docs/DEVELOPMENT-STANDARDS.md) · [Gate ledger](./GATES.md) · [Security policy](./SECURITY.md) · [Changelog](./CHANGELOG.md) · [Third-party notices](./THIRD-PARTY-NOTICES.md)

Report security issues privately following [`SECURITY.md`](./SECURITY.md).

Licensed under the **[MIT License](./LICENSE)**. Runtime dependencies are restricted to permissive licenses (MIT, Apache-2.0, BSD, ISC, CC0-1.0) with zero AGPL, GPL, or BSL code, verified on every run of `bun run check:licenses`.
