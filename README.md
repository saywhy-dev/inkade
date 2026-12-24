<div align="center">

<img src="./apps/web/public/icon.svg" width="68" height="68" alt="Inkade" />

<h1>Inkade</h1>

<p><strong>The open-source, data-neutral AI-native work and knowledge kernel.</strong></p>

<p>Built on <strong>Enterprise Kernel V2</strong>, local-first <strong><code>wa-sqlite</code> Sync V4</strong>, <strong>6-mouth SQL Scope Pushdown</strong>, and native <strong>MCP V2.5 (40 tools)</strong> — unifying daily outlines, canonical Markdown, first-class tasks &amp; projects, and zero-cookie interactive sandboxes under a strict <strong>MIT</strong> stack.</p>

<p>
  <a href="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="TypeScript & Bun" src="https://img.shields.io/badge/stack-TypeScript%20%2B%20Bun-111827?style=flat-square" />
  <img alt="MCP V2.5: 40 Tools" src="https://img.shields.io/badge/MCP%20V2.5-40%20Tools%20%C3%97%2010%20Toolsets-10b981?style=flat-square" />
  <img alt="Sync V4: wa-sqlite" src="https://img.shields.io/badge/Sync%20V4-wa--sqlite%20OPFS%2FIDB-0f766e?style=flat-square" />
  <img alt="TLA+ Verified" src="https://img.shields.io/badge/TLA%2B-15%20Invariants%20%2B%203%20Liveness-4f46e5?style=flat-square" />
</p>

<p>
  <strong>English</strong>
  &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="#quick-start">Quick Start</a>
  &nbsp;·&nbsp;
  <a href="#feature-showcase">Showcase</a>
  &nbsp;·&nbsp;
  <a href="#mobile">Mobile</a>
  &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a>
  &nbsp;·&nbsp;
  <a href="#security-and-trust-boundaries">Security</a>
  &nbsp;·&nbsp;
  <a href="#local-first-sync-v4">Sync V4</a>
  &nbsp;·&nbsp;
  <a href="#mcp-and-integration">MCP &amp; Hosts</a>
  &nbsp;·&nbsp;
  <a href="#ecosystem">Ecosystem</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/hero-article-sandbox-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/hero-article-sandbox-light.png" />
  <img alt="Inkade 3-pane workspace: Spaces navigation, Article Studio with zero-cookie interactive sandbox, and 4-tab Document Inspector with live agent threads" src="./docs/assets/showcase/hero-article-sandbox-light.png" width="100%" />
</picture>

<sub><em>3-pane workspace (auto-adapts to GitHub Light/Dark): Left Spaces &amp; Pinned · Center Article Studio with cookie-stripped <code>*.sandbox</code> Interactive Artifact · Right 4-tab Inspector with live Claude Code &amp; Codex threads.</em></sub>

</div>

---

## Why Inkade?

AI-assisted research and engineering work is split between two broken extremes:

1. **IDE / ADE scratchpads** keep chat close to the code, but trap your knowledge inside one vendor with no typed work items, no long-form library, no provenance, and no cross-tool graph.
2. **Traditional note and workspace apps** either lock you behind proprietary / AGPL / BSL licenses, split todos and highlights into disconnected shadow tables, or expose your entire vault to agents with nothing stronger than a system prompt.

**Inkade** replaces both halves with a single, self-hosted, **100% MIT** semantic kernel — giving humans and arbitrary coding agents (Claude Code, Codex, Cursor, OpenCode, Pi, Copilot, Antigravity, or custom MCP clients) a shared, typed, auditable workspace with hard database boundaries.

- **One object root, zero shadow tables**: `objects(type_id, id)` unifies **27 built-in entity types** (`18 Class A + 8 Class B + 1 Derived`) and zero-DDL `custom:*` open objects with **11 composite-FK `ON DELETE CASCADE` tables** (`PRAGMA foreign_key_check = 0`).
- **Dual-engine prose + first-class work items**: Node-stable **Daily Outliner** (`fractional-indexing`, never overwrites threads) + canonical **Markdown articles & clips** (AST section patches, revisions, embedded ```` ```inkade-task ```` cards) + first-class **Tasks, Projects & Milestones** (`KEY-123` sequences, Linear-style human/AI dual accountability).
- **Database-enforced security, not prompt-only trust**: `TokenScope` compiles directly into SQL across **6 pushdown mouths** (REST, `/mcp`, SSE, Sync V4, FTS5, and RAG vector search). Empty allowsets fail closed to `0 = 1`.
- **Verified local-first sync with zero COOP/COEP**: Unified `@journeyapps/wa-sqlite` (`OPFSCoopSyncVFS` + privacy-mode `IDBBatchAtomicVFS`) and `expo-sqlite` dual-zone adapter, formally verified with **TLA+ / TLC (15 safety invariants + 3 liveness properties)**.

### At a Glance vs. Alternatives

| Dimension | **Inkade** | Proprietary / AGPL Cloud Suites | Local-File Note Apps |
| :--- | :--- | :--- | :--- |
| **License** | **MIT (zero AGPL/GPL/BSL)** | Proprietary / AGPL / BSL-1.1 | Proprietary app |
| **Data Model** | **`objects(type_id, id)` + 27 types + `custom:*`** | Block JSON or rigid tables | Unstructured Markdown files |
| **Documents & Work Items** | **Stable Outline + Markdown + First-class Tasks/Projects** | Separate DB tables or plugins | Community checklist regex |
| **Native MCP Server** | **Built-in Streamable HTTP `/mcp` (40 tools)** | External wrappers / limited | Community plugins |
| **Agent Permission Boundary** | **6-mouth SQL pushdown + 5-tier TrustTier + `batchId` undo** | Workspace-wide or prompt-only | Full local filesystem access |
| **Process Memory Safety** | **Owner-Attested Guidance (5 SQLite triggers)** | Unverified prompt docs | Unverified prompt docs |
| **Offline Sync Engine** | **Sync V4 `wa-sqlite` / `expo-sqlite` (zero COOP/COEP, TLA+)** | Cloud-first or proprietary sync | File-sync tools |
| **Interactive Artifacts** | **Zero-cookie `*.sandbox` origin + CSP + live theme sync** | None or same-origin | Local scripts |
| **UI Customization** | **3 pure-CSS skins × 4 icon packs (242 glyphs)** | Light / Dark | Community CSS |

---

## Quick Start

### 1. Self-Host with Docker Compose (Recommended)

A single container runs the Hono API, native `/mcp`, SSE (`/api/v1/events`), Sync V4 (`/api/v1/sync/*`), Web PWA, Dual-Origin Sandbox host, and persistent SQLite WAL storage:

```bash
git clone https://github.com/saywhy-dev/inkade.git && cd inkade
bun run init:env   # generates .env with a 64-char random INKADE_AUTH_SECRET
# Optional: configure INKADE_BASE_URL, sandbox origin, or S3/R2 driver in .env
docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

Open the instance to create the **initial owner account** — public sign-up automatically locks afterward (`403 SIGNUP_DISABLED` unless `INKADE_ALLOW_SIGNUP=true`).

> [!TIP]
> Need to isolate heavy PDF extraction and FTS tokenization? Use **`docker-compose.split.yml`** (`inkade-api` single WAL writer + horizontally scalable stateless `inkade-worker` replicas + optional `litestream` & `minio` profiles). See [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md).

### 2. Local Development (`Bun >= 1.3`)

```bash
bun install

# Terminal 1 — API, /mcp, SSE, Sync V4 & Sandbox host (http://localhost:3456)
INKADE_LOCAL_AUTO_AUTH=true bun run dev:server

# Terminal 2 — React 19 + Vite Web workspace (http://localhost:5173)
bun run dev:web

# Optional — Seed realistic Spaces, Kernel V2 docs, Projects, Tasks & Sandbox artifact
bun run scripts/seed-showcase.ts --url http://localhost:3456
```

> [!CAUTION]
> Never enable `INKADE_LOCAL_AUTO_AUTH=true` on network-exposed hosts. Keep Better Auth enabled with a strong `INKADE_AUTH_SECRET` in production.

### 3. Connect Any MCP Agent

Mint a least-privilege token under **Settings → Integrations (`/settings/integrations`)** or **Settings → Tokens & Scope (`/settings/tokens-scope`)**, then point any MCP client at `/mcp` (optionally slice tools with `?toolsets=knowledge|daily|execution|ade|all`):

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

---

## Feature Showcase

### Daily Outliner & Live Agent Dispatch
Plan daily work on a node-stable tree (`fractional-indexing` + IME-safe keyboard mechanics) paired with the **Focus Rail**. Dispatch any bullet to an external coding agent, monitor live `Running` / `Done` / `Waiting` status pills, steer mid-flight, and receive conclusions as child nodes without line drift.

<img alt="Inkade Daily Outliner with live Claude Code and Codex thread bindings and Focus Rail" src="./docs/assets/showcase/daily-outline-threads.png" width="100%" />

### Complete Workspace Gallery

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/projects-overview.png"><img alt="First-Class Projects and Milestones" src="./docs/assets/showcase/projects-overview.png" width="100%" /></a>
      <br /><strong>First-Class Projects &amp; Milestones</strong> — Frozen <code>KEY</code> prefixes (e.g. <code>INK-1</code>), milestone progress, linked spec/guidance docs, and Owner-Attested project context (<code>inkade://projects/{id}/context</code>).
    </td>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/tasks-kanban.png"><img alt="Unified Tasks Kanban and Agenda" src="./docs/assets/showcase/tasks-kanban.png" width="100%" /></a>
      <br /><strong>First-Class Tasks, Kanban &amp; Agenda</strong> — List, Board (project-scoped status columns) &amp; FullCalendar Agenda with ICS subscriptions, monotonic <code>KEY-123</code> keys on list &amp; board cards, server-side KPI stats, live <code>```inkade-task</code> embeds, and human/AI dual accountability (<code>assignee_id</code> + <code>delegated_binding_id</code>).
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/library-powertable.png"><img alt="Structured Library PowerTable" src="./docs/assets/showcase/library-powertable.png" width="100%" /></a>
      <br /><strong>Structured Library &amp; PowerTable</strong> — List (split preview), PowerTable, Grid, Board &amp; Highlights Feed backed by typed <code>entity_property_schemas</code>, <code>custom:*</code> open-object Saved Views (with offline SQLite fallback), SQL-pushed global sorting, live <code>inkade-view</code> blocks, and the 4-tab Document Inspector.
    </td>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/knowledge-graph.png"><img alt="WebGL Knowledge Graph" src="./docs/assets/showcase/knowledge-graph.png" width="100%" /></a>
      <br /><strong>WebGL Knowledge Graph</strong> — ForceAtlas2 visualization of typed <code>entity_links</code> (<code>wikilink</code>, <code>embeds</code>, <code>blocks</code>, <code>relates_to</code>, <code>governs</code>) and cross-outline mirrors across Spaces and tags, with bounded bidirectional Top-K degree &amp; edge budgets for large workspaces.
    </td>
  </tr>
</table>

### Integrations (`/settings/integrations`), Scoped Guardrails & Context Packs
Issue least-privilege tokens (`read` / `append` / `write` / `admin`) scoped by Space tree, tags, `allowedEntityTypes` (including `custom:*`), and `allowedTrustTiers`; generate copy-ready MCP V2.5 presets; and assemble BPE-budgeted **Context Packs** (`inkade://pack/{slug}`) with 1-hop re-authorized link expansion.

<img alt="Inkade Integrations console with scoped MCP V2.5 guardrails and host presets" src="./docs/assets/showcase/connect-mcp-scopes.png" width="100%" />

### 16:9 Presentation Mode, Pure-TS `.docx` Round-Trip & Publishing
Turn canonical Markdown (with Shiki code fences and Mermaid diagrams) directly into 16:9 presentation decks with isolated speaker cues, export/import standards-compliant `.docx` packages in pure TypeScript (`fflate` + custom OOXML), and publish read-only `/share/$token` links or `/site/$slug` digital gardens with RSS 2.0 feeds.

<img alt="Inkade 16:9 Presentation Mode with Mermaid diagram and isolated speaker notes drawer" src="./docs/assets/showcase/presentation-mode.png" width="100%" />

### 3 Pure-CSS Skins × 4 Open-Licensed Semantic Icon Packs
Switch visual identity live with zero page reloads and strict L1 layout invariants. Combine **3 pure-CSS skins** (`inkade`, `minimal`, `linear`) with **4 semantic icon packs** (`Solar Linear`, `Solar Duotone`, `Lucide`, `Phosphor` — **242 symmetric glyphs**, skin-linked `Auto` defaults, lazy chunks, and live hover preview).

<img alt="Inkade 2x2 Multi-Skin and Auto Icon Pack Showcase" src="./docs/assets/showcase/multi-skin-themes.png" width="100%" />

<img alt="Inkade 4 Switchable Semantic Icon Packs and Live Hover Preview Showcase" src="./docs/assets/showcase/icon-packs-showcase.png" width="100%" />

<details>
<summary>View Dark Mode 3-Pane Hero Screenshot</summary>
<br />
<img alt="Inkade Dark Mode 3-Pane Workspace with Interactive Sandbox and 4-tab Inspector" src="./docs/assets/showcase/hero-article-sandbox-dark.png" width="100%" />
</details>

---

<a id="mobile"></a>

## Native Mobile Companion (`apps/mobile`)

**A true Native-First mobile workspace — not a shrunken WebView wrapper — backed by an offline `expo-sqlite` Sync V4 engine and a strictly isolated offline `@inkade/editor-host` canvas.**

<p align="center">
  <img alt="Inkade Mobile 5-screen showcase on Android 15: Daily Focus & Outline Stream, Native Tasks, Inbox Clips & Swipe Triage, Library Spaces & Documents, and Offline Reader Canvas" src="./docs/assets/showcase/mobile-showcase.png" width="100%" />
</p>

<p align="center">
  <sub><em>Real Android 15 ARM64 Release APK screenshots (1080×2400, Demo Mode 09:41): Daily Outline · Native Tasks · Unified Inbox · Library · Offline <code>@inkade/editor-host</code> Reader.</em></sub>
</p>

- **Native-First shell, zero desktop-wrapper compromise**: Built with **Expo 58 / React Native 0.88 (Fabric) / Expo Router** across **4 native tabs** (`Daily`, `Tasks`, `Inbox`, `Library`) plus a thumb-zone `+` Quick Capture button (`formSheet`), `0ms` local SQLite FTS5 Search, and modular Settings (`appearance`, `reading`, `sync`, `conflicts`, `workspace`). Legacy standalone `threads` navigation is retired and unified directly into `Inbox` triage & document collaboration.
- **Standalone offline editor canvas (App Store 2.5.2 / 4.7.2 safe)**: Rich-text reading and dual-engine `Article` / `Outline` editing run inside a dedicated zero-route static bundle (`packages/editor-host/dist` → `apps/mobile/assets/web-dist`, currently **`7.24 MiB` / `75` files** against a `7.00 MiB` advisory / `8.50 MiB` hard ceiling). Zero remote HTML/JS hot-updates, zero PWA service workers, and zero desktop-heavy chunks (`pdf`, `graph`, `calendar`, `datepicker`, `temporal`).
- **Local-First `expo-sqlite` Sync V4 & standalone `local_only` vault**: Shares `@inkade/sync-engine/sqlite-adapter` with the Web app (`local_outbox_*` + `local_replica_*` + `local_replica_fts` FTS5). Fresh installs can run offline in `local_only` mode with an explicit **7-capability remote guard matrix** (`cloud_transcription`, `web_clip_ingest`, `share_links`, `remote_permissions`, `remote_ai_briefing`, `realtime_sse`, `workspace_switch`) that guides users to the in-app `/connect` setup instead of throwing 401 errors — plus lossless bidirectional `UserPreferences` sync for reader font, size, and paper mode.
- **Defense-in-depth mobile security & physical wipe**: Scoped tokens are stored exclusively in **Keychain / Keystore** (`expo-secure-store`, refusing plaintext SQLite KV fallback). **Bridge v2** enforces exact same-origin `event.origin` validation, unconditional per-session `sessionToken` checks, and `rotate_session_token` on document reuse. Sign-out/revocation runs a **5-step physical wipe** via `InkadeOfflineShellModule.releaseSqliteDbPath()` and verifies `.db` / `.db-wal` / `.db-shm` removal before updating the namespace registry. Expo config plugins are **fail-closed** (`GradleException` on missing release upload keystore, HTTPS-only `network_security_config.xml` with `allowBackup="false"`, and `SYSTEM_ALERT_WINDOW` stripped).
- **OS-native integrations & tactile materiality**: Ships **Android staged `ACTION_SEND` sharing** (private cache staging, 24h TTL, 64 files / 10 MiB cap, never leaking body text in deep-link queries), **Android `InkadeTodayWidgetProvider`**, **iOS `InkadeShareExtension` + `InkadeTodayWidget` WidgetKit** (App Group `group.app.inkade.mobile`), native glass materiality (**iOS 26+ `expo-glass-effect`**, **iOS `< 26` `expo-blur`**, **Android 12+ local `modules/inkade-glass` GPU `RenderEffect`**), haptics, Dynamic Type / safe-area adaptation, and 100% `en-US` / `zh-CN` parity.

<details>
<summary><strong>Inspect individual 1080×2400 mobile screenshots</strong></summary>
<br />
<table>
  <tr>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/daily.png"><img src="./docs/assets/showcase/mobile/daily.png" width="100%" alt="Daily" /></a><br /><sub><strong>Daily</strong></sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/tasks.png"><img src="./docs/assets/showcase/mobile/tasks.png" width="100%" alt="Tasks" /></a><br /><sub><strong>Tasks</strong></sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/inbox.png"><img src="./docs/assets/showcase/mobile/inbox.png" width="100%" alt="Inbox" /></a><br /><sub><strong>Inbox (Clips)</strong></sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/library.png"><img src="./docs/assets/showcase/mobile/library.png" width="100%" alt="Library" /></a><br /><sub><strong>Library</strong></sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/mobile/reader.png"><img src="./docs/assets/showcase/mobile/reader.png" width="100%" alt="Offline Reader" /></a><br /><sub><strong>Offline Reader</strong></sub></td>
  </tr>
</table>
</details>

```bash
# Build, sync, and verify the standalone offline editor bundle (SHA-256 parity + budget check)
bun run prepare:mobile-editor

# Audit Expo native plugins (14 rendered artifacts + Swift try? monotonicity)
bun run verify:native-plugins

# Audit generated Android project (fail-closed release signing + HTTPS-only config)
bun run --cwd apps/mobile verify:android-security

# Run mobile unit, parity, and local_only capability matrix tests
bun run --cwd apps/mobile test
```

> **Tip**: Re-generate these isolated Android showcase captures with `bun run scripts/capture-mobile-showcase.ts --device emulator-5556 --avd InkadeA1 --apk <path-to-release.apk> --locale both` (strictly refuses `emulator-5554` and cleans up Demo Mode on exit).

---

<a id="architecture"></a>

## Architecture (Enterprise Kernel V2 · Foundation V3)

Inkade runs a single-process Hono backend with strict write-path convergence (`Transport -> PrincipalResolver -> CommandPipeline -> InkadeDbKernel -> PostCommitQueue`) and a strict unidirectional monorepo DAG (`L0 core/i18n -> L1 db/sync-engine · L1.5 migration-core -> L2 sdk (zero sync-engine)/ade-kit/cli -> L2.5 client-runtime -> L3 ui/editor/editor-host -> L4 apps/*`).

```mermaid
flowchart LR
  Clients["Web PWA · Desktop Tauri v2 · MV3 Clipper · Mobile RN · CLI"] --> Server["Hono Server (:3456) · REST · /mcp V2.5 · SSE · Sync V4"]
  Agents["Claude Code · Codex · Cursor · OpenCode · Pi · Any MCP"] -->|"Scoped Bearer /mcp"| Server
  Server --> Pipeline["PrincipalResolver + CommandPipeline"]
  Pipeline -->|"6-Mouth SQL Pushdown"| DB[("SQLite WAL + FTS5 · 67 Tables + objects(type_id, id)")]
  Pipeline -->|"PostCommitQueue"| SSE["SSE Hub (12 Events) + sync.poke"]
  Server -->|"Cookie-Stripped Ticket"| Sandbox["Dual-Origin *.sandbox Host · Strict CSP"]
  Worker["Optional inkade-worker (PDF / FTS Compute Plane)"] -.->|"Internal Lease API"| Server
```

| Kernel Layer | Implementation & Verified Metrics |
| :--- | :--- |
| **Frozen Baseline + Incremental Migrations** | `0000_enterprise_kernel.sql` (**64 tables** + **5 guidance trust triggers**), `0001_fts5.sql` (`search_fts` **10 columns**, **7 `UNINDEXED`**), `0002_index_jobs.sql`, `0003_worker_jobs_and_fts_leases.sql`, and `0004_query_indexes.sql` → **67 non-shadow SQLite tables** total (+ `search_fts` virtual table). Protected by `check:drizzle-immutability`. |
| **Unified Object Root & Cascade Integrity** | `objects(type_id, id)` root unifies **27 built-in `CORE_ENTITY_TYPES`** (**18 Class A + 8 Class B + 1 Derived**) plus zero-DDL `custom:*` open objects and **49 `ID_PREFIXES`**. **11 polymorphic tables** enforce composite FK `ON DELETE CASCADE` (`PRAGMA foreign_key_check = 0`, verified by `check:orphans`). |
| **Single Kernel & Write Pipeline** | Concrete `InkadeDbKernel` (`packages/db`) exposes `sqlite` / `db` / `tx` and **8 domain Stores** (`object`, `work`, `proseTree`, `blob`, `searchRag`, `workerJobs`, `syncAudit`, `workspaceAuth`). All REST, `/mcp`, Import Hub, Sync V4 Push, and background writes converge through `CommandPipeline` (lock-free `prepare` + short `commit` + `PostCommitQueue`). |
| **Unified Query Compiler** | `ObjectQueryAST -> SQLite SQL` compiles queries identically for server tables and local SQLite replicas — mandatory `scopeFilter`, `?` parameter binding, keyset cursors (zero `OFFSET`), and `[custom:, custom;)` B-tree range scans. |
| **Web Surfaces (Router SSOT)** | `/daily`, `/daily/$date`, `/tasks`, `/projects`, `/projects/$projectId`, `/inbox` (4-bucket triage queue), `/library`, `/spaces/$spaceId`, `/docs/new`, `/docs/$docId`, `/graph`, `/trash` (unified Documents &amp; Tasks recovery + bulk empty), `/settings/$section` (15 canonical sections), `/share/$token`, `/site/$slug`, `/clipper/pair`, `/quick-capture`, `/invite/$token`. Legacy `/search` redirects `inkade://ask` deep links to `/library`. |

---

<a id="security-and-trust-boundaries"></a>

## Security & AI-Native Trust Boundaries

System prompts are not a security boundary. Inkade enforces isolation at the SQL, trigger, origin, and audit layers:

1. **6-Mouth Fail-Closed SQL Scope Pushdown** — `TokenScope` (`spaceIds`, `tagAllowlist`, `allowedEntityTypes` incl. `"*"` / `"custom:*"`, `allowedTrustTiers`, `permission`, `denyHardDelete`) is compiled into SQL across **REST, `/mcp`, SSE `/api/v1/events`, Sync V4 Pull/Push/Checksums/Blobs, `search_index + FTS5`, and `entity_chunks` vector RAG**. Empty allowsets always fail closed as `0 = 1`.
2. **Owner-Attested Hierarchical Guidance** — Spaces and Projects can attach Markdown guidance docs signed by the workspace owner (`owner_attested_{at,by,hash}`). **5 SQLite triggers** automatically drop attestation if a doc's trust tier drops below `owner_authored` or its content changes. Inheritance is capped (`depth <= 3`, `1500` tokens/layer, `6000` total); `discover_schema` emits metadata pointers only — never raw guidance bodies.
3. **5-Tier `ContentTrustTier` & 1-Hop `ContextPack`** — Every searchable record carries `owner_authored`, `agent_authored`, `external_clip`, `external_ingest`, or `collaborator_input`. `ContextPack` defaults to `["owner_authored", "agent_authored"]`, blocking external clips/ingest from indirect prompt injection, and re-authorizes every 1-hop `entity_links` expansion per hop.
4. **`inkade.wake.v2` & Linear-Style Dual Accountability** — Structured wake envelopes route `@agent` mentions across polymorphic `EntityRef` targets via a 3-tier deterministic router (explicit binding / task delegate → project lead → no active agent) with hard loop guards (`hop < 2`, `recentRootHops < 3`). Tasks strictly separate human `assignee_id` from AI `delegated_binding_id`, backed by `task_assignments` leases and graded graceful cancel ack timeouts (`L1: 30s`, `L2: 120s`, `L3: 600s`) reverting via `cancel_revert_status_id`.
5. **Cross-Entity Reversible Audit (`batchId`)** — Multi-entity agent mutations share a `batchId` with strict optimistic-version conflict checks and 1-click atomic rollback across documents, outline nodes, tasks, projects, links, and comments.
6. **Dual-Origin Zero-Cookie Artifact Sandbox** — Interactive HTML/JS artifacts run on isolated `*.sandbox` origins with zero cookie access, strict CSP headers, and live theme-token syncing. Untrusted HTML/SVG downloads force `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `default-src 'none'; sandbox`.

---

<a id="local-first-sync-v4"></a>

## Local-First Sync V4 (`wa-sqlite` · Zero COOP/COEP · TLA+)

Inkade's offline engine runs the **same dual-zone SQLite adapter** (`@inkade/sync-engine/sqlite-adapter`) across Web and Mobile — a single SQLite + FTS5 model with zero duplicate client databases:

- **Zero COOP/COEP browser storage**: Web loads synchronous `wa-sqlite.wasm` (`OPFSCoopSyncVFS`) inside a Dedicated Worker — no `SharedArrayBuffer` required, keeping cross-origin embeds frictionless. Under private browsing or restricted OPFS, it lazily falls back to `wa-sqlite-async.wasm` (`IDBBatchAtomicVFS`).
- **Dual-zone isolation**: **Outbox Zone** (`local_outbox_mutations`, `local_dead_letters`, `local_pending_blobs`, `local_rpc_dedup`) survives replica resets untouched; **Replica Zone** (`local_replica_entities`, `local_replica_fts` with CJK + Emoji tokenizer auto-backfill, `local_replica_property_index`, `local_replica_tags`) rebuilds cleanly on schema/scope/epoch shifts.
- **`>1 MiB` blob spillover & SW attachment cache**: Pending attachments over 1 MiB spill out of SQLite into OPFS (`inkade-blobs/${ns}/`) or IDB sidecar storage, with namespace-isolated Service Worker `CacheStorage("inkade-att-${ns}")`.
- **Multi-tab Leader RPC & idempotency**: Web Locks leader election + `local_rpc_dedup` prevents duplicate mutations across browser tabs and reconnect replays; `pagehide`/`pageshow` cleanly handles `bfcache`.
- **Wire contract & D5 fail-closed guardrails**: `protocolVersion = 4`, `LOCAL_SYNC_STORAGE_VERSION = 4` (`[N-1, N]` post-GA window), **7 discriminated op families** (`object.upsert`, `object.patch`, `object.lifecycle`, `relation.mutate`, `prose.patch`, `outline.batch`, `daily.append`), **23 protected server fields**, 6-column `sync_client_id_aliases` isolation, Mode C CVR scope reconciliation (`space`, `project`, `document`, `task`, `custom:*`), and permanent D5 fail-closed protocol-mismatch guards with escape-bundle export and `_inkade/backup-manifest.json` ZIP verification.
- **Formally verified with TLA+ / TLC**: `.agents/skills/verify-sync-protocol/spec/SyncProtocol.{tla,cfg}` checks **15 safety invariants** (epoch/scope bootstrap skew, manifest mismatch bypass, CVR & `custom:*` root omission, dynamic type reset loop, tag/trust revocation, protocol mismatch zero-wipe, HTTP 413 dead-lettering, bounded pull restarts) plus **3 liveness properties** with zero violations.

---

<a id="mcp-and-integration"></a>

## MCP V2.5 & Host-Agnostic Integration

Inkade has zero hard-coded coupling to any IDE or ADE. Integrate through **3 open modes**:

| Mode | Best For | Contract & Packages |
| :--- | :--- | :--- |
| **Mode A · Pure MCP + SSE + CLI** | Claude Code, Codex, Cursor, OpenCode, Pi, Copilot, Antigravity, custom agents | `POST /mcp?toolsets=<spec>`, `GET /api/v1/events` (12-variant SSE), `/api/v1/sync/*`, `@inkade/cli` (`4` hook dialects, `7` plugin profiles) |
| **Mode B · Web Embed (`iframe` / WebView)** | Desktop / cloud ADEs embedding live workspace panels | `?embed=1&chrome=minimal`, `X-Forwarded-Prefix` / `INKADE_BASE_PATH`, 60s single-use `embedTicket`, `inkade.embed.v1` (`@inkade/sdk/embed`) |
| **Mode C · Zero-DOM Headless SDK** | React Native, TUI, daemons, custom shells | `@inkade/sdk` (`.`, `./embed`, `./react` + zero-DOM controllers), `@inkade/sync-engine`, `@inkade/ade-kit` |

**MCP V2.5 Catalog (Single Source of Truth in `@inkade/core`, enforced by `check:mcp-ssot`):**
- **40 tools** (`<= 42` cap, **16 read-only** tools exposed to `read` tokens, full Zod `inputSchema` & `outputSchema` / `structuredContent`)
- **5 preset profiles**: `knowledge`, `daily`, `execution`, `ade`, `all`
- **8 registered resource endpoints** (7 URI patterns): `inkade://scope`, `inkade://daily/today`, `inkade://doc/{id}`, `inkade://pack/{slug}`, `inkade://entity/{entityType}/{entityId}`, `inkade://projects/{projectId}/context` (alias `inkade://project/{id}/context`), `inkade://tasks/focus`
- **3 built-in workflow prompts**: `sync_research_round`, `daily_triage_and_plan`, `review_document_marginalia`

<details>
<summary>Expand MCP V2.5 toolset breakdown (10 toolsets · 40 tools)</summary>

| Toolset | Count | Tools |
| :--- | :---: | :--- |
| `core` | 4 | `whoami_scope`, `list_spaces`, `ensure_space_path`, `update_space` |
| `docs` | 13 | `search_documents`, `list_documents`, `get_document`, `inspect_document_revisions`, `create_upload_url`, `get_context_pack`, `list_templates`, `upsert_document`, `scaffold_document`, `patch_document_section`, `trash_document`, `clip_url`, `create_from_template` |
| `outline` | 3 | `get_daily_outline`, `append_outline_node`, `batch_mutate_outline` |
| `tasks` | 3 | `manage_task`, `delegate_task`, `cancel_task` |
| `projects` | 1 | `manage_project` |
| `comments` | 2 | `manage_comment` (`entity` / `text_quote` / `pdf_region` + `@agent`), `reply_comment_thread` |
| `entities` | 5 | `discover_schema` (metadata only), `query_entities`, `manage_entity_link`, `manage_object_type`, `manage_object` |
| `ade` | 6 | `list_bound_threads`, `get_thread_binding`, `manage_thread_binding`, `request_human_decision`, `poll_wake_events`, `get_viewer_context` |
| `artifacts` | 2 | `validate_document_artifact`, `upsert_document_artifact` |
| `admin` | 1 | `get_audit_logs` |

</details>

See [`docs/INTEGRATION-GUIDE.md`](./docs/INTEGRATION-GUIDE.md) for complete SDK, `embedTicket`, reverse-proxy streaming, and custom host adapter recipes.

---

<a id="ecosystem"></a>

## Multi-Surface Ecosystem

| Surface | Path | Highlights |
| :--- | :--- | :--- |
| **Web Workspace & PWA** | `apps/web` | React 19 + TanStack Router/Query, `wa-sqlite` Sync V4, 4-tab Inspector, `/quick-capture`, `/share/$token`, `/site/$slug` |
| **Desktop App** | `apps/desktop` | Tauri v2 shell with global Quick Capture shortcut, Local Standalone Sidecar (`127.0.0.1:3456` + MCP auto-discovery) & Remote Hosted modes |
| **Web Clipper** | `apps/clipper` | Pure-MIT MV3 extension (Chrome / Edge / Firefox), shared `@inkade/clipper-core` (`defuddle` + 8 site adapters + Liquid), W3C highlights & Referer-safe image mirroring |
| **Mobile App** | `apps/mobile` | Native-First React Native + `expo-sqlite` Sync V4 + standalone offline `@inkade/editor-host` |
| **Companion CLI** | `packages/cli` | `inkade mcp \| hook \| watch \| profile \| doctor \| auth` + `bun run build:plugins` (7 harness adapters) |
| **Self-Hosted Server** | `apps/server` | Single-container Bun/Hono + SQLite WAL + optional `docker-compose.split.yml` workers, S3/R2/MinIO blobs & Litestream WAL replication |

<details>
<summary>Monorepo Layout (13 packages · 5 apps)</summary>

```text
packages/core            Zero-IO domain SSOT: ENTITY_REGISTRY (27 types), pure/protocol-lite/worker-safe subpaths, ObjectQueryAST, Sync V4, MCP V2.5 (40 tools)
packages/i18n            100% key-symmetric en-US & zh-CN catalogs enforced by check:i18n & ESLint
packages/migration-core  L1.5 cross-surface migration orchestration (depends solely on @inkade/core)
packages/clipper-core    Shared web extractor (defuddle/full + 8 site adapters) & Turndown/Liquid template engine
packages/db              Frozen GA Drizzle baseline (64 tables) + incremental migrations (67 total) + InkadeDbKernel & 8 Domain Stores
packages/sync-engine     Unified Web/Mobile SQLite dual-zone Sync V4 engine (., ./sqlite-adapter, ./browser with wa-sqlite)
packages/sdk             Zero-Zod HTTP/SSE typed client (., ./embed, ./react) + DraftSafetyController (zero @inkade/sync-engine)
packages/client-runtime  L2.5 headless runtime converging core + sdk + sync-engine (controllers/, queries/, mutations/, sync/, replica/, SYNCED_ENTITY_CACHE_REGISTRY)
packages/ade-kit         Host-neutral project->Space routing, thread sync & steering helpers
packages/cli             Companion CLI (inkade mcp | hook | watch | profile | doctor | auth)
packages/ui              Control UI + Base UI + Tailwind v4 + 3 CSS skins + 4 semantic icon packs (242 glyphs)
packages/editor          Unidirectional DAG Tiptap/ProseMirror suite (+ ./task-embed, ./katex-css), Shiki, Mermaid, KaTeX & PDF
packages/editor-host     Standalone zero-route offline editor host (dist synced directly to apps/mobile/assets/web-dist)

apps/server              Hono backend: 30+ domain REST routes, /mcp V2.5, SSE, Sync V4, Dual-Origin Sandbox, optional worker plane
apps/web                 React 19 + Vite workspace, wa-sqlite offline PWA, /quick-capture, /share & /site
apps/clipper             MIT MV3 Chrome/Edge/Firefox web clipper with strict Runtime Split bundle budgets
apps/desktop             Tauri v2 shell + Local Standalone Sidecar + SHA-256 verified Markdown directory mirror
apps/mobile              Native-First Expo React Native app + expo-sqlite Sync V4 + embedded @inkade/editor-host
```

</details>

<details>
<summary>Engineering & Anti-Rot CI Gates (20 concurrent static checks + verification)</summary>

```bash
bun run check:static             # 20 concurrent gates: licenses, privacy-hygiene, version-parity, i18n, motion, css-tokens, icons, test-hygiene, protected-paths, mcp-ssot, knip, deps, health:strict, artifacts, orphans, fts-schema, drizzle-immutability, domain-literals (0/0), verify:native-plugins & ratchet-lock
bun run lint                     # 5-shard uncached ESLint (inkade-arch/* rules & zero hardcoded UI strings)
bun run typecheck                # Incremental TypeScript checks across all workspaces, scripts & e2e
bun run test                     # Sharded parallel unit/property suites + isolated perf benchmarks
bun run check:coverage           # LCOV line coverage ratchet (24 buckets: 23 active + 1 retired replacement guard)
bun run test:mutation            # AST mutation testing (timeout excluded from kills)
bun run build:web && bun run scripts/check-web-bundle-budget.ts
bun run prepare:mobile-editor    # Build @inkade/editor-host, sync to apps/mobile/assets/web-dist & verify SHA-256 parity
bun run --filter @inkade/clipper build && bun run --filter @inkade/clipper verify
bun run test:e2e                 # Playwright E2E (incl. offline SQLite chaos, Enterprise Kernel V2 & WCAG 2.1 AA)
```

</details>

---

## Documentation & License

- [Architecture Blueprint](./docs/ARCHITECTURE.md) · [Tech Stack & ADRs](./docs/TECH-STACK.md) · [Deployment Guide](./docs/DEPLOYMENT.md) · [Host Integration Guide](./docs/INTEGRATION-GUIDE.md) · [UX Design System](./docs/UX-DESIGN-SYSTEM.md) · [Mobile Architecture](./docs/MOBILE-ARCHITECTURE.md) · [Web Clipper Architecture](./docs/CLIPPER-ARCHITECTURE.md)
- [Development Standards](./docs/DEVELOPMENT-STANDARDS.md) · [Gate Ledger](./GATES.md) · [Security Policy](./SECURITY.md) · [Changelog](./CHANGELOG.md) · [Third-Party Notices](./THIRD-PARTY-NOTICES.md)

Licensed under the **[MIT License](./LICENSE)** — strictly permissive dependencies (MIT / Apache-2.0 / BSD / ISC / CC0-1.0); zero AGPL, GPL, or BSL code anywhere in the runtime graph (enforced by `bun run check:licenses`).
