# Inkade Open Integration Guide (MCP V2.5 & Enterprise Kernel V2)

Inkade is **ADE-agnostic by design**. The core server, SDK, UI components, and Web application carry no built-in coupling to any commercial or third-party Agent Development Environment (ADE). Any ADE, coding agent, editor, terminal tool, or standalone host plugin can integrate with Inkade through **three open integration modes**.

---

## Integration Overview

| Mode | Best For | Key Packages / Endpoints | Server-Side Isolation |
| :--- | :--- | :--- | :--- |
| **Mode A · Pure MCP V2.5 + SSE** | Cursor, Claude Code, Codex, Windsurf, OpenCode, Pi, Zed | `POST /mcp`, `GET /api/v1/events`, `INKADE_TOOL_DEFINITIONS`, `@inkade/cli` | Enforced across 6 SQL pushdown mouths via `TokenScope` (`allowedEntityTypes`, `allowedTrustTiers`) + `ProjectScopeRule` |
| **Mode B · Web Embed (`iframe` / WebView)** | Desktop / Web ADEs embedding `apps/web` panels | `?embed=1&chrome=...`, `X-Forwarded-Prefix`, `embedTicket`, `inkade.embed.v1` | Scoped short-lived embed session (`ink_emb_*`) + `PrincipalResolver` + CSP `INKADE_FRAME_ANCESTORS` |
| **Mode C · Zero-DOM Headless SDK & Adapter Kit** | React Native, terminal TUI, CLI bridges, custom UI hosts | `@inkade/sdk` (`.`, `./offline`, `./embed`, `./react`), `@inkade/sync-engine` (`.`, `./idb`, `./worker`, `./sqlite-adapter`), `@inkade/ade-kit`, `@inkade/core` | Verified DOM-free via `packages/sdk/tsconfig.react-headless.json` |

### Open Host Model (`AdeKind`)

Thread bindings and dispatch controls accept **any normalized open host slug** (`HOST_KIND_PATTERN = /^[a-z0-9][a-z0-9._-]*$/`) rather than a closed enum:

- `normalizeHostKind()`, `isNeutralHostKind()`, `formatHostDisplayName()`, `getHostInitials()`, and `getHostBadgeTone()` in `@inkade/core` provide deterministic display labels, monograms, and badge colors for arbitrary custom host slugs (`cursor`, `claude-code`, `codex`, `opencode`, `pi`, `windsurf`, `custom.ade-1`, etc.).
- Use `"any"` (`DEFAULT_HOST_KIND`) when dispatching work to any external MCP agent without pre-binding a specific host.

---

## Mode A · Pure MCP V2.5 + SSE (Zero Adapter Required)

### 1. Create a Scoped API Token (`allowedEntityTypes` & `allowedTrustTiers`)

Create a token under **Settings → API Tokens** (or `POST /api/v1/tokens`) specifying server-enforced boundaries pushed into SQL across REST, `/mcp`, `/events`, Sync V2 Pull, `search_fts`, and `entity_chunks` vector retrieval:

- `spaceIds`: allowed workspace spaces (with optional `includeDescendants`; `[]` fails closed)
- `tagAllowlist`: required tags for visibility/mutation (`[]` fails closed)
- `allowedEntityTypes`: optional array of `EntityTypePattern` values — any of the 26 `CORE_ENTITY_TYPES` (e.g. `"document"`, `"task"`, `"project"`, `"entity_comment"`, `"entity_link"`), `"*"`, or `"custom:*"` (`[]` fails closed across all tools and endpoints)
- `allowedTrustTiers`: optional array of `ContentTrustTier` values (`"owner_authored" | "agent_authored" | "external_clip" | "external_ingest" | "collaborator_input"`) for indirect prompt-injection isolation (`ContextPack` defaults to `["owner_authored", "agent_authored"]`). It is a first-class `TokenScope` field, is persisted with the token, returned by `GET /api/v1/whoami` and effective-scope readback, and is part of `computeScopeHash`. Unknown authorization keys are rejected with `400 VALIDATION_ERROR` (schemas are `.strict()`); `allowedTrustTiers: []` is rejected rather than treated as unrestricted. A narrowed trust tier set changes `scopeHash`, forcing Sync V2 CVR reconciliation instead of reusing an older cursor/cache.
- The trust allowlist is enforced for `document`, `outline_node` (inherits its document), `task`, `entity_comment`, and their derived `search_fts` / `entity_chunks` entries across REST, `/mcp`, `/events`, Sync V2 pull/checksums/push, FTS5, and vector retrieval. Tool-level trust filters only narrow the token scope, never widen it.
- `permission`: `"read" | "append" | "write" | "admin"`
- `denyHardDelete`: forbid permanent entity/node deletion

### 2. Configure `/mcp` (Streamable HTTP JSON-RPC 2.0 + 10 Toolsets / 5 Profiles)

```json
{
  "mcpServers": {
    "inkade": {
      "type": "http",
      "url": "http://localhost:3456/mcp?toolsets=knowledge",
      "headers": {
        "Authorization": "Bearer ink_your_scoped_token"
      }
    }
  }
}
```

Use `?toolsets=<profiles|sets>` or the `X-Inkade-Toolsets` header (or `inkade mcp --toolsets <spec>` / `INKADE_MCP_TOOLSETS` via `@inkade/cli`) to slice the exposed tool surface per agent workflow across **5 preset profiles** and **10 toolsets**:

- **Profiles**:
  - `knowledge` (`core,docs,comments,entities`) — research sync, schema discovery, structured queries, links, and comments without task/execution mutation tools
  - `daily` (`core,docs,outline,tasks,comments`) — daily outliner, first-class tasks, and research notes
  - `execution` (`core,tasks,projects,comments,entities,ade`) — sprint execution, project milestones, task delegation/cancellation, links, and ADE wake loop
  - `ade` (`core,docs,outline,tasks,projects,comments,entities,ade,artifacts`) — full ADE companion except workspace audit log inspection
  - `all` (default when omitted) — all **38** consolidated tools (dynamically filtered via `selectVisibleMcpTools` by `TokenScope.permission` & `allowedEntityTypes`; `read` tokens see **16** read tools)
- **Toolsets (10)**: `core` (4), `docs` (13), `outline` (3), `tasks` (3), `projects` (1), `comments` (2), `entities` (3), `ade` (6), `artifacts` (2), `admin` (1).

Or match project context automatically with `ProjectScopeRule` (`POST /api/v1/scope-rules` and `POST /api/v1/scope-rules/match`) matching `repoName`, `gitRemote`, or `localPath` patterns.

### 3. Single Source of Truth Tool & Resource Catalog (`INKADE_TOOL_DEFINITIONS` — 38 <= 42 MCP V2.5 Tools)

External MCP wrappers or plugin adapters should inspect tool definitions, toolsets, permissions, input/output Zod schemas, and built-in prompts directly from `@inkade/core` (`packages/core/src/mcp/*`) — enforced 1:1 with `/mcp` by `bun run check:mcp-ssot` (tool cap `MAX_MCP_TOOL_COUNT = 42`, live `38` tools, `47` `ID_PREFIXES`, `<= 12` optional params & `<= 4000` JSON bytes per new tool). The MCP server passes full Zod `inputSchema` objects (`inputSchema: tool.inputSchema`) so `superRefine()` / discriminated checks and MCP 2025/2026 `outputSchema` + `structuredContent` work end-to-end.

Key V2.5 workflow tools:

- **Unified Schema Introspection & Entity Queries (`entities` toolset)**:
  - `discover_schema` — **bodyless introspection** returning visible spaces, `ENTITY_REGISTRY` capabilities, `workflowStates`, `propertySchemas`, and `owner_attested` hierarchical guidance pointers (`guidanceDocs` metadata + token estimates — **never guidance body text**, preventing prompt-bloat or unvetted instruction injection).
  - `query_entities` — unified cursor-paginated query across `document`, `task`, `project`, `entity_comment`, and `entity_link`, returning `trustTier` and `untrustedDataNotice` on external content.
  - `manage_entity_link` — list, create, update, or delete directed `entity_links` (`wikilink | embeds | blocks | relates_to | governs`) across polymorphic targets with `reanchorStatus`.
- **First-Class Tasks, Dual Accountability & Projects (`tasks` & `projects` toolsets)**:
  - `manage_task` — `get | create | update | delete | complete | reorder` on `TaskRecord` (`tsk_*`) with `spaceId`, `projectId`, `statusId`, `priority`, `scheduledDate`, `dueDate`, and human `assigneeId`.
  - `delegate_task` — bind or launch an AI agent session (`delegatedBindingId`, `task_assignments` lease) while keeping human `assigneeId` ownership separate.
  - `cancel_task` — gracefully interrupt an active AI delegation (honoring harness cancel ack timeouts `CANCEL_ACK_TIMEOUTS_BY_LEVEL`: `L1 = 30s`, `L2 = 120s`, `L3 = 600s` unless `force: true`) and revert task status via `cancelRevertStatusId`.
  - `manage_project` — `get | create | update | archive | upsert_milestone | delete_milestone` on Projects (`prj_*`) and Milestones (`mls_*`), including frozen `keyPrefix`, `descriptionDocId`, and owner-attested `guidanceDocId`.
- **Unified Comments Absorbing Highlights (`comments` toolset)**:
  - `manage_comment` & `reply_comment_thread` — replaces legacy highlight endpoints cleanly inside one polymorphic `entity_comment` (`cmt_*`) surface covering `anchorKind`: `"entity" | "text_quote" | "pdf_region"`, color annotations, threaded replies, resolution, and structured `@agent` wakeup via `mentionBindingId`.
- **Documents, Outline & ADE Control (`docs`, `outline`, `ade`, `artifacts`, `admin`)**:
  - `ensure_space_path`, `upsert_document`, `patch_document_section`, `get_context_pack`, `get_daily_outline`, `append_outline_node`, `batch_mutate_outline`, `list_bound_threads`, `get_thread_binding`, `manage_thread_binding`, `request_human_decision`, `poll_wake_events`, `get_viewer_context`, `validate_document_artifact`, `upsert_document_artifact`, `get_audit_logs`.
- **MCP Resources (7 registered endpoints across 6 canonical views)**:
  - `inkade://scope` — effective workspace & `TokenScope` matrix
  - `inkade://daily/today` — today's Daily outline & bullets
  - `inkade://doc/{id}` — authorized document content (+ outline nodes when applicable)
  - `inkade://pack/{slug}` — BPE-budgeted ContextPack supporting `projectIds`, `entityTypes`, 1-hop authorized link expansion (`includeLinkHops: 0 | 1`), and `allowedTrustTiers` (defaulting to `["owner_authored", "agent_authored"]`)
  - `inkade://entity/{entityType}/{entityId}` — read any scope-authorized first-class entity by polymorphic `EntityRef`
  - `inkade://projects/{projectId}/context` (plus alias `inkade://project/{id}/context`) — project metadata, milestones, tasks summary, and attested guidance metadata
  - `inkade://tasks/focus` — scope-authorized open & focused tasks (`tsk_*`) ordered by workflow and priority
- **Built-in MCP Prompts (3)**: `sync_research_round`, `daily_triage_and_plan`, `review_document_marginalia`.

### 4. Real-Time SSE (`GET /api/v1/events`) & `inkade.wake.v2` Payload Contract

#### 12-Variant SSE Stream (`InkadeEventPayloadMap`)

`GET /api/v1/events` streams strongly-typed discriminated events (`packages/core/src/events.ts`, 12 variants: `entity.changed`, `agent.tool.started`, `agent.tool.finished`, `wake.enqueued`, `wake.acked`, `bridge.session.updated`, `briefing.wakeup`, `embed.shell_event`, `audit.rolled_back`, `audit.batch_rolled_back`, `import.committed`, and `sync.poke`). `SseHub` filters every event through `isEventVisibleToScope` and uses per-workspace replay buffers (`sync.gap` emitted when `Last-Event-ID` falls behind eviction watermarks).

#### Wake V2 Contract (`inkade.wake.v2` in `packages/core/src/wake.ts`)

Mentioned comments, human-to-agent nudges, and thread handoffs deliver structured `WakeEnvelope` objects wrapping `WakeSourcePayload`:

```ts
interface WakeSourcePayload {
  readonly kind: "inkade.wake.v2";
  readonly wakeId: WakeEventId;
  readonly reason: WakeReason;
  readonly senderKind: WakeSenderKind;
  readonly senderName: string;
  readonly senderPrincipalId?: string | null;
  readonly target: EntityRef; // { entityType: EntityType; entityId: string }
  readonly targetTitle: string;
  readonly nodeId?: OutlineNodeId | null;
  readonly commentId?: EntityCommentId | null;
  readonly bindingId?: ThreadBindingId | null;
  readonly rootWakeId?: WakeEventId | null;
  readonly hop: number; // Loop-guarded: dropped if hop >= MAX_WAKE_HOP (2) or recentRootHops >= MAX_WAKE_RECENT_ROOT_HOPS (3)
  readonly summary: string;
  readonly createdAt: string;
}
```

- **Deterministic 3-Tier Mention Routing (`resolveMentionTarget`)**: routes sequentially from explicit `mentionBindingId` / active `task_delegate` -> `project_lead` -> `no_active_agent` (zero multi-agent broadcast storms).
- **Hook Dialects & Harness Profiles**: ships **4 built-in hook dialects** (`claude-code`, `cursor`, `copilot`, `antigravity`) and **7 harness plugin profiles** (`pi` configured as `L3` polling-only with `MAX_WORKFLOW` cancel window `600_000ms`), generated cleanly into `dist/ade-plugins/` via `bun run build:plugins`.

---

## Mode B · Full Web Embed (`iframe` / WebView)

Embed Inkade's full Vite React app directly in any ADE sidebar, tab, or WebView with URL-driven chrome trimming, dynamic reverse-proxy base paths, one-time tickets, and typed bidirectional messaging.

### 1. URL Query Parameters

Parameters persist in window-level `sessionStorage` (`inkade:embed:config:v1`) across in-app route navigation until `?embed=0` resets them:

| Parameter | Values | Effect |
| :--- | :--- | :--- |
| `embed` | `1` / `true` / `0` / `false` | Enables embed mode (`data-embed="true"` on `<html>`), suppresses PWA SW registration; `0` clears persisted embed state |
| `chrome` | `full` \| `minimal` \| `none` | `minimal`: hides sidebar & mobile bottom nav (keeps topbar & Inspector toggle); `none`: hides sidebar, topbar, Inspector, mobile nav, FAB & quick-capture |
| `hide` | comma-separated `sidebar,topbar,inspector,mobileNav,fab,quickCapture` | Explicit fine-grained chrome suppression (resets inherited computed hides when `chrome=` changes without `hide=`) |
| `theme` | `light` \| `dark` \| `system` | Pre-paint and live surface theme override |
| `density` | `comfortable` \| `compact` | Sets `data-density="compact"` spacing tokens for narrow side panels |
| `readonly` | `1` / `true` | Disables outline/article/task/project mutation and dispatch affordances |
| `host` | host slug (e.g. `cursor`, `opencode`, `windsurf`) | Identifies the embedding host in dispatch flows |
| `embedTicket` | single-use ticket string | Automatically exchanged for short-lived `ink_emb_*` session auth, then scrubbed from browser URL via `history.replaceState` |

### 2. Authentication Architecture (`PrincipalResolver` & OAuth 2.1 Readiness)

**Never** pass long-lived `ink_*` API tokens in iframe query strings. Choose one of:

1. **Reverse Proxy Header Injection**: The host's HTTP reverse proxy injects `Authorization: Bearer ink_...` upstream when forwarding requests to Inkade.
2. **Short-Lived Single-Use `embedTicket` Exchange**:
   - Host backend calls `POST /api/v1/auth/embed-ticket` (`client.auth.createEmbedTicket()`) using its server-held Bearer token -> receives a single-use ticket (`EmbedTicketResponse`).
   - Host opens iframe URL `/daily?embed=1&chrome=minimal&embedTicket=<ticket>`.
   - `AuthGate` calls `POST /api/v1/auth/embed-ticket/exchange` (`client.auth.exchangeEmbedTicket({ ticket })`), receives a short-lived `ink_emb_*` token tied to the original principal & `TokenScope` (live-checked against token revocation), and strips `embedTicket` from `window.location`.
3. **`PrincipalResolver` Boundary (`apps/server/src/auth/principal-resolver.ts`)**:
   - Unifies request credential resolution (`resolveFromRequest`), live scope checks (`resolveCurrentScope`), and fail-closed stored-creator re-verification (`resolveStoredPrincipal` for scheduled briefings and SSE streams).
   - Serves as the single identity seam reserved for OAuth 2.1 Bearer token & RFC 8707 Protected Resource Metadata verification without altering downstream services or SQL scope pushdown.

### 3. Reverse Proxy & Subpath (`X-Forwarded-Prefix`) Contract

When mounting Inkade under a host subpath (e.g. `https://host.example/proxy/inkade/...`) so remote HTTPS hosts avoid mixed-content or cross-origin blocks:

- Strip `/proxy/inkade` before forwarding to Inkade and set `X-Forwarded-Prefix: /proxy/inkade` (validated against `/^\/[a-zA-Z0-9/_-]+$/`). The server honours this header when `INKADE_TRUST_PROXY` enables proxy trust; otherwise configure `INKADE_BASE_PATH`.
- Inkade server rewrites SPA HTML to inject `<base href="/proxy/inkade/">` and `<meta name="inkade-base-path" content="/proxy/inkade">` (zero inline scripts, keeping strict `script-src 'self'` CSP valid). `apps/web` builds with `base: "./"` and reads the meta tag through `getAppBasePath()`.
- Set `INKADE_FRAME_ANCESTORS` (e.g. `'self' https://your-ade-host.example`) to control `Content-Security-Policy: frame-ancestors`.
- **Service Worker Guarantee**: non-embed builds register `<base>/sw.js` scoped to `<base>/`; embedded sessions (`?embed=1`) and native offline shells skip registration entirely.

#### Reverse Proxy Streaming Checklist (Critical for SSE & Pointer Resize)

- **Never buffer `/api/v1/events`**: Pass through the upstream `ReadableStream` unbuffered with `Cache-Control: no-cache`, `X-Accel-Buffering: no`, and forward downstream `AbortSignal` / close events.
- **Drag-to-Resize Overlay**: While dragging a split-pane divider adjacent to an embedded `<iframe>`, apply `pointer-events: none` to the `<iframe>` so mouse events aren't swallowed by the frame boundary.

### 4. Bidirectional Bridge (`inkade.embed.v1`)

Use `createInkadeEmbedHost` from `@inkade/sdk/embed`:

```ts
import { createInkadeEmbedHost } from "@inkade/sdk/embed";

const host = createInkadeEmbedHost(iframeElement, {
  hostId: "cursor",
  hostName: "Cursor",
  capabilities: ["spawn_thread", "open_thread", "copy_clipboard", "open_external_url"],
  theme: "dark",
  projectContext: { repoName: "my-app", localPath: "/path/to/my-app" },
  onReady: ({ currentPath }) => console.log("Inkade ready at", currentPath),
  onRouteChange: ({ path, documentId }) => console.log("Navigated:", path, documentId),
  onStatusChange: ({ waitingCount, unreadDocsCount, activeToolCalls }) => {
    updateBadge(waitingCount + unreadDocsCount);
  },
  onSpawnThread: async (payload) => myHost.spawnAgentThread(payload),
  onOpenThread: async ({ binding }) => myHost.focusThread(binding.externalThreadId),
  onCopy: async (text) => {
    await navigator.clipboard.writeText(text);
    return true;
  },
  onOpenUrl: async (url) => window.open(url, "_blank", "noopener,noreferrer"),
});

host.navigate("/tasks");
host.setTheme("light");
host.setContext({ repoName: "other-repo" });
host.destroy();
```

- **Two-Stage Origin Lock**: `resolveParentOriginFromReferrer(document.referrer)` locks valid `http:`/`https:` parents immediately; if referrer is omitted, the first valid `host.hello` from `event.source === window.parent` with an HTTP(S) origin locks `parentOrigin`, rejecting wildcard `postMessage(..., "*")` or sandboxed `null` origins.
- Embedded hosts can select a Control UI skin (`inkade`, `minimal`, `modern-apple`, `linear`, etc.); Inkade applies `data-skin` only on the app content subtree and accepts host CSS overrides through `cssVars` (`host.setTheme(...)`).

---

## Mode C · Zero-DOM Headless SDK, Sync V2 & Adapter Kit

`@inkade/sdk` exposes **4 strict dependency-isolated subpaths** (with zero `@inkade/sdk/sync` or Yjs coupling):

- `@inkade/sdk` (`.`): pure HTTP `InkadeClient` composed from V2 domain resources (`bootstrap`, `auth`, `spaces`, `documents`, `outlineNodes`, `projects`, `workflows`, `tasks`, `entityComments`, `entityLinks`, `entities`, `threadBindings`, `search`, `tokens`, `scopeRules`, `attachments`, `workspace`, `clips`, `templates`, `shareLinks`, `savedViews`, `auditLogs`, `ai`, `preferences`, etc.), `InkadeApiError`, `subscribeInkadeEvents`, and `inkadeQueryKeys` — zero DOM, zero Yjs, zero Zod.
- `@inkade/sdk/offline`: DOM-free Discriminated Union offline mutation queue (`OfflineMutationQueueBackend`, `OfflineCacheBackend`, `MemoryOfflineCacheBackend`, `enqueueOfflineMutationWithCache`, `flushOfflineMutationQueue`).
- `@inkade/sdk/embed`: `createInkadeEmbedHost` iframe protocol host helper (`inkade.embed.v1`).
- `@inkade/sdk/react`: headless TanStack Query v5 `inkadeQueries`, typed Local-First V2 hooks (`useLocalFirstTaskMutations`, `useLocalFirstProjectMutations`, `useLocalFirstWorkflowMutations`, `useLocalFirstEntityCommentMutations`, `useLocalFirstEntityLinkMutations`, `useLocalFirstOutlineBatch`, `useLocalFirstSaveDocumentContent`, etc.), `InkadeSdkProvider`, and `useInkadeRealtimeSync`. Verified DOM-free via `tsc -p packages/sdk/tsconfig.react-headless.json --noEmit`.

Offline-first clients pair `@inkade/sdk` with `@inkade/sync-engine` (4 subpaths: `.`, `./idb` [Dexie `version(2)` with `scopeRootType`/`scopeRootId`], `./worker`, `./sqlite-adapter` [zero-Dexie SQLite engine]) running Sync V2 (`SYNC_SCHEMA_VERSION = 2`, `entityTypeManifestHash`, Mode C `cvrRoots.roots[]`, `groupId` atomic batches, and `assignedFields` server key/sequence write-back).

---

## Building Custom External Host Adapters

Standalone ADE and editor adapters remain intentionally detached from the main Inkade repository:

- Use open lowercase host slugs (`hostId`) and consume `@inkade/core` (`INKADE_TOOL_DEFINITIONS`, `ENTITY_REGISTRY`, `@inkade/core/protocol-lite` for lightweight contexts) + `@inkade/ade-kit`.
- For CLI/editor agents, connect directly via Streamable HTTP `POST /mcp` + Scoped API Token (Mode A), or `@inkade/cli` (`inkade doctor` / `inkade mcp` / `inkade hook` / `inkade watch` / `inkade profile`). Prebuilt adapter packages for 7 ADE harnesses live in `dist/ade-plugins/` via `bun run build:plugins`.
- For Web/Desktop hosts embedding panels, use `embedTicket` + `/proxy/inkade` iframe + `createInkadeEmbedHost` (`@inkade/sdk/embed`) (Mode B).
- For React Native, TUI, or daemon hosts, compose `@inkade/sdk` (`.`, `./offline`, `./react`), `@inkade/sync-engine`, and `@inkade/ade-kit` (Mode C).
