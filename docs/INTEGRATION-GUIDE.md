# Inkade Open Integration Guide

Inkade is **ADE-agnostic by design**. The core server, SDK, UI components, and Web application carry no built-in coupling to any commercial or third-party Agent Development Environment (ADE). Any ADE, coding agent, editor, terminal tool, or standalone host plugin can integrate with Inkade through **three open integration modes**.

---

## Integration Overview

| Mode | Best For | Key Packages / Endpoints | Server-Side Isolation |
| :--- | :--- | :--- | :--- |
| **Mode A · Pure MCP + SSE** | Cursor, Claude Code, Codex, Windsurf, OpenCode, Cline, Zed | `POST /mcp`, `GET /api/v1/events`, `INKADE_TOOL_DEFINITIONS`, `@inkade/cli` | Enforced in REST & `/mcp` handlers via `TokenScope` + `ProjectScopeRule` |
| **Mode B · Web Embed (`iframe` / WebView)** | Desktop / Web ADEs embedding `apps/web` panels | `?embed=1&chrome=...`, `X-Forwarded-Prefix`, `embedTicket`, `inkade.embed.v1` | Scoped short-lived embed session (`ink_emb_*`) + CSP `INKADE_FRAME_ANCESTORS` |
| **Mode C · Zero-DOM Headless SDK & Adapter Kit** | React Native, terminal TUI, CLI bridges, custom UI hosts | `@inkade/sdk` (`.`, `./offline`, `./sync`, `./embed`, `./react`), `@inkade/ade-kit`, `@inkade/core` | Verified DOM-free via `packages/sdk/tsconfig.react-headless.json` |

### Open Host Model (`AdeKind`)

Thread bindings and dispatch controls accept **any normalized open host slug** (`HOST_KIND_PATTERN = /^[a-z0-9][a-z0-9._-]*$/`) rather than a closed enum:

- `normalizeHostKind()`, `isNeutralHostKind()`, `formatHostDisplayName()`, `getHostInitials()`, and `getHostBadgeTone()` in `@inkade/core` provide deterministic display labels, monograms, and badge colors for arbitrary custom host slugs (`cursor`, `claude-code`, `codex`, `opencode`, `windsurf`, `custom.ade-1`, etc.).
- Use `"any"` (`DEFAULT_HOST_KIND`) when dispatching work to any external MCP agent without pre-binding a specific host.

---

## Mode A · Pure MCP + SSE (Zero Adapter Required)

### 1. Create a Scoped API Token

Create a token under **Settings → API Tokens** (or `POST /api/v1/tokens`) specifying server-enforced boundaries:

- `spaceIds`: allowed workspace spaces (with optional `includeDescendants`)
- `tagAllowlist`: required tags for visibility/mutation
- `allowedKinds`: subset of `outline`, `article`, `clip`
- `permission`: `"read" | "write" | "admin"`
- `denyHardDelete`: forbid permanent document/node deletion

### 2. Configure `/mcp` (Streamable HTTP JSON-RPC 2.0 + Toolsets)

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

Use `?toolsets=<profiles|sets>` or the `X-Inkade-Toolsets` header (or `inkade mcp --toolsets <spec>` / `INKADE_MCP_TOOLSETS` via `@inkade/cli`) to slice the exposed tool surface per agent workflow:

- `knowledge` (`core,docs,highlights`) — lean knowledge-base & research sync profile (22 tools for `write`, 10 for `read`; cuts schema tokens by 50%–82%)
- `daily` (`core,docs,outline,highlights`) — daily outline, tasks, and notes
- `ade` (`core,docs,outline,ade`) — bidirectional IDE thread dispatch and wakeups
- `all` (default when omitted) — all 36 consolidated tools (still dynamically filtered by `TokenScope` permission & `allowedKinds`)

Or match project context automatically with `ProjectScopeRule` (`POST /api/v1/scope-rules` and `POST /api/v1/scope-rules/match`) matching `repoName`, `gitRemote`, or `localPath` patterns.

### 3. Single Source of Truth Tool Catalog (`INKADE_TOOL_DEFINITIONS` — 36 V2 Tools)

External MCP wrappers or plugin adapters should inspect tool definitions, toolsets, permissions, input/output Zod schemas, and built-in prompts directly from `@inkade/core` (`packages/core/src/mcp/*`) — which drives `/mcp` (`REGISTERED_MCP_TOOL_NAMES`) and stays in 1:1 alignment with it — rather than duplicating tool metadata. All 36 tools emit MCP 2025/2026 `outputSchema` + `structuredContent`, compact JSON receipts, and semantic Space/Document addressing (`spc_*` / slug / `parent/child` path; `doc_*` / `spaceSlug/docSlug`). Key workflow tools include:

- `ensure_space_path` / `upsert_document` — idempotent multi-level Space creation and slug-keyed document create/update in single calls
- `list_bound_threads` / `get_thread_binding` — inspect active, waiting, or queued dispatched bindings before execution
- `manage_thread_binding` — unified `bind`, `claim`, and `update` lifecycle for ADE thread bindings (progress steps, `waiting_input` approvals, failure summaries, completion)
- `batch_mutate_outline` / `patch_document_section` / `upsert_document` — dual-engine structured mutations preserving `nodeId` references and article revision snapshots
- Built-in MCP Prompts (`prompts/list` & `prompts/get`): `sync_research_round`, `daily_triage_and_plan`, `review_document_marginalia`

### 4. Live Transient MCP Activity via SSE (`GET /api/v1/events`)

Every MCP `tools/call` invocation emits real-time transient `agent.tool.started` and `agent.tool.finished` events over `GET /api/v1/events` using the 11-variant discriminated `InkadeEvent` union (`entity.changed` + 10 specialized realtime events in `packages/core/src/events.ts`):

- Transient `agent.tool.*` events are **not** persisted to `event_logs` and do **not** invalidate query caches (`applyInkadeEventToQueryCache` ignores `event.type.startsWith("agent.tool.")`).
- `SseHub` applies `isEventVisibleToScope` so scoped tokens only receive tool activity for documents inside their allowed spaces (global calls without `documentId` are visible to workspace admins only, and payloads contain metadata — never raw content).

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
| `readonly` | `1` / `true` | Disables outline/article mutation and dispatch affordances |
| `host` | host slug (e.g. `cursor`, `opencode`, `windsurf`) | Identifies the embedding host in dispatch flows |
| `embedTicket` | single-use ticket string | Automatically exchanged for short-lived `ink_emb_*` session auth, then scrubbed from browser URL via `history.replaceState` |

### 2. Authentication for Embedded Iframes (No Token in URL!)

**Never** pass long-lived `ink_*` API tokens in iframe query strings. Choose one of:

1. **Reverse Proxy Header Injection**: The host's HTTP reverse proxy injects `Authorization: Bearer ink_...` upstream when forwarding requests to Inkade.
2. **Short-Lived Single-Use `embedTicket` Exchange**:
   - Host backend calls `POST /api/v1/auth/embed-ticket` (`client.auth.createEmbedTicket()`) using its server-held Bearer token -> receives a 60-second single-use ticket (`EmbedTicketResponse`).
   - Host opens iframe URL `/daily?embed=1&chrome=minimal&embedTicket=<ticket>`.
   - `AuthGate` calls `POST /api/v1/auth/embed-ticket/exchange` (`client.auth.exchangeEmbedTicket({ ticket })`), receives a short-lived `ink_emb_*` token tied to the original principal & `TokenScope` (live-checked against token revocation), and strips `embedTicket` from `window.location`.

### 3. Reverse Proxy & Subpath (`X-Forwarded-Prefix`) Contract

When mounting Inkade under a host subpath (e.g. `https://host.example/proxy/inkade/...`) so remote HTTPS hosts avoid mixed-content or cross-origin blocks:

- Strip `/proxy/inkade` before forwarding to Inkade and set `X-Forwarded-Prefix: /proxy/inkade` (validated against `/^\/[a-zA-Z0-9/_-]+$/`). The server only honours this header when `INKADE_TRUST_PROXY` enables proxy trust; otherwise use the server-side `INKADE_BASE_PATH` setting.
- Inkade server rewrites SPA HTML to inject `<base href="/proxy/inkade/">` and `<meta name="inkade-base-path" content="/proxy/inkade">` (no inline script, so strict `script-src 'self'` CSP stays valid). `apps/web` builds with `base: "./"`, reads the meta tag through `getAppBasePath()`, and mounts TanStack Router at that prefix.
- Set `INKADE_FRAME_ANCESTORS` (e.g. `'self' https://your-ade-host.example`) on the Inkade server when restricting who can frame Inkade via `Content-Security-Policy`.
- **Service Worker Guarantee**: production non-embed builds register `<base>/sw.js` with `scope: <base>/` via `withBasePath()` (for a `/proxy/inkade` mount: `/proxy/inkade/sw.js` scoped to `/proxy/inkade/`; at the root: `/sw.js` scoped to `/`). Embedded sessions (`?embed=1`) and native offline shells skip registration entirely, so Inkade never hijacks the host's origin root.

#### Reverse Proxy Streaming Checklist (Critical for SSE & Pointer Resize)

- **Never buffer `/api/v1/events`**: Pass through the upstream `ReadableStream` unbuffered with headers:
  - `Cache-Control: no-cache`
  - `X-Accel-Buffering: no`
  - Forward the downstream request `AbortSignal` / `req.on("close", ...)` to close the upstream SSE connection cleanly.
- **Drag-to-Resize Overlay**: While the user drags a split-pane divider adjacent to an embedded Inkade `<iframe>`, apply `pointer-events: none` to the `<iframe>` so mouse events aren't swallowed by the frame boundary.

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
  onReady: ({ currentPath }) => {
    console.log("Inkade ready at", currentPath);
  },
  onRouteChange: ({ path, documentId }) => {
    console.log("Navigated:", path, documentId);
  },
  onStatusChange: ({ waitingCount, unreadDocsCount, activeToolCalls }) => {
    updateBadge(waitingCount + unreadDocsCount);
  },
  onSpawnThread: async (payload) => {
    return myHost.spawnAgentThread(payload);
  },
  onOpenThread: async ({ binding }) => {
    await myHost.focusThread(binding.externalThreadId);
  },
  onCopy: async (text) => {
    await navigator.clipboard.writeText(text);
    return true;
  },
  onOpenUrl: async (url) => {
    window.open(url, "_blank", "noopener,noreferrer");
  },
});

// Imperative host commands after handshake:
host.navigate("/library");
host.setTheme("light");
host.setContext({ repoName: "other-repo" });
// Later:
host.destroy();
```

`useEmbedBridge` inside `apps/web` locks `parentOrigin` from the first valid `host.hello` message so subsequent incoming commands reject mismatched origins.

#### Origin lock, `document.referrer` and the `host.hello` handshake (OBS-1)

The embedded app never trusts `event.origin` blindly. `apps/web/src/lib/embed-bridge.ts` (`useEmbedBridgeLifecycle`) plus `apps/web/src/lib/embed-bridge/protocol.ts` implement a two-stage origin lock:

1. **`document.referrer` pre-lock.** Before any message is exchanged, `resolveParentOriginFromReferrer(document.referrer)` runs; when the referrer parses to an `http:`/`https:` origin it is locked as `parentOrigin` immediately. The referrer therefore always wins over `host.hello` — a third-party page that frames Inkade cannot take over the handshake from the real embedding document.
2. **`host.hello` fallback lock.** When the referrer is empty — `<iframe referrerpolicy="no-referrer">`, an upstream `Referrer-Policy: no-referrer`, or a browser-stripped cross-origin referrer — no pre-lock happens. The **first** `host.hello` whose `event.source === window.parent` and whose origin passes `isHttpOrigin()` (a `null` origin from a sandboxed or `file:` frame is rejected) locks `parentOrigin`; every message that arrives before that lock, and every message from a different origin afterwards, is dropped (`if (lockedOriginRef.current === null) return`).
3. **Handshake order.** A host must send `host.hello` first (`hostId`, `hostName`, `capabilities`, optional `theme` / `projectContext` / `cssVars`); Inkade answers with `inkade.ready` (`{ version, currentPath }`). Only after `host.hello` are `host.navigate`, `host.goto_anchor`, `host.theme_changed`, `host.context_changed` and `host.response` accepted.
4. **Outbound direction.** Replies use `window.parent.postMessage(msg, parentOrigin)`; while no origin is locked nothing is posted (`postMessageToEmbedHost` returns `false`). Top-level embed sessions (`window.parent === window` with `?embed=1&embedTicket=…`) mirror the same messages to the server through `auth.emitEmbedShellEvent` instead of `postMessage`.

Practical consequences for hosts: keep the referrer intact (or accept the `host.hello`-only lock), always embed with an explicit `https:`/`http:` origin, and never rely on wildcard `postMessage(..., "*")` — Inkade will not answer it.

Embedded hosts can also select a Control UI skin (`inkade` / `refined` / `modern-apple` / `linear`); Inkade applies it only as `data-skin` on the app content subtree, never on `<html>`, and never locks `colorScheme` or `motion`. Hosts must not set those attributes themselves.

> **Deprecated — host CSS bridge**: `@inkade/ui/host-bridge.css` and the old `.inkade-host-bridge` / `[data-inkade-host]` style layer have been removed. Hosts that need to pass surface/text/accent tokens must use Mode B (`?embed=1` + `inkade.embed.v1`); the embedded app applies them through `applyHostCssVars()` in `apps/web/src/lib/embed-bridge.ts` (`host.setTheme(...)` / `cssVars` payload).

---

## Mode C · Zero-DOM Headless SDK & Adapter Kit (`@inkade/sdk`, `./offline`, `./react`, `@inkade/ade-kit`)

`@inkade/sdk` exposes 5 strict dependency-isolated subpaths (with zero `@inkade/sdk/mobile` or `./tools` shims):

- `@inkade/sdk` (`.`): pure HTTP `InkadeClient` composed from domain resources (`bootstrap`, `auth`, `bootstrap`/`spaces`, `documents`, `outlineNodes`, `tasks`, `threadBindings`, `search`, `tokens`, `scopeRules`, `attachments`, `workspace`, `clips`, `highlights`, `templates`, `shareLinks`, `savedViews`, `auditLogs`, `ai`, `preferences`, etc.), `InkadeApiError`, `subscribeInkadeEvents`, and `inkadeQueryKeys` — zero DOM, zero Yjs, zero Zod.
- `@inkade/sdk/offline`: DOM-free generic offline mutation queue (`OfflineMutationQueueBackend`, `OfflineCacheBackend`, `MemoryOfflineCacheBackend`, `enqueueOfflineMutationWithCache`, `flushOfflineMutationQueue`).
- `@inkade/sdk/sync`: Yjs WebSocket/CRDT client (`YjsDocumentSyncClient` via `y-protocols`) and `idb`-backed `IndexedDbOfflineCacheBackend`.
- `@inkade/sdk/embed`: `createInkadeEmbedHost` iframe protocol host helper (`inkade.embed.v1`).
- `@inkade/sdk/react`: headless TanStack Query v5 `inkadeQueries` (`queryOptions`), typed query/mutation hooks (`useInkadeWhoami`, `useInkadeSpaces`, `useInkadeDocuments`, `useInkadeTasks`, `useCreateDocumentMutation`, `useUpdateTaskMutation`, etc.), `InkadeSdkProvider`, and `useInkadeRealtimeSync` + `applyInkadeEventToQueryCache`. Verified DOM-free via `tsc -p packages/sdk/tsconfig.react-headless.json --noEmit`.

For React apps composing custom rich-editor surfaces directly, combine `@inkade/ui` (pure styling tokens & Base UI primitives) and `@inkade/editor` (Tiptap Markdown/Outline editors, `ArticleReader`, `@inkade/editor/katex.css`).

---

## Building Custom External Host Adapters

Standalone ADE and editor adapters remain intentionally detached from the main Inkade repository so any host ecosystem can maintain and ship its own integration cleanly:

- Use open lowercase host slugs (`hostId`, e.g., `claude-code`, `codex`, `cursor`, `opencode`, `windsurf`, or `custom.ade-1`) and consume `@inkade/core` (`INKADE_TOOL_DEFINITIONS`) and `@inkade/ade-kit`.
- For zero-UI CLI/editor agents, attach directly via Streamable HTTP `POST /mcp` + Scoped API Token (Mode A), or use `@inkade/cli` (`inkade doctor` / `inkade mcp` / `inkade hook` / `inkade watch` / `inkade profile`). Generated plugin packages for 7 ADE harnesses are built via `bun run build:plugins` (`dist/ade-plugins/`).
- For Web/Desktop hosts embedding panels, use `embedTicket` + `/proxy/inkade` iframe + `createInkadeEmbedHost` from `@inkade/sdk/embed` (Mode B).
- For React Native, TUI, or daemon hosts, consume `@inkade/sdk`, `@inkade/sdk/offline`, zero-DOM `@inkade/sdk/react`, and `@inkade/ade-kit` (Mode C).
