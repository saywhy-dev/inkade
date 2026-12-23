> [!NOTE]
> Local-first `wa-sqlite` Sync V4 speed, 6-mouth fail-closed SQL Scope Pushdown, and zero-cookie dual-origin Artifact sandboxes.

External agents operate strictly within permitted Spaces, entity patterns, tags, and trust tiers enforced by [[RFC-014: Six-Mouth SQL Scope Pushdown]] and [[MCP V2.5 Scoped Access Model]] — never by system prompts alone.

## 1. Interactive Sandbox Simulator

Isolated inside `*.sandbox.localhost` with Zero Cookie Access, strict CSP headers, and live host theme token sync:

```inkade-artifact
id: {{ARTIFACT_ID}}
title: Scope & Latency Sandbox Simulator
kind: interactive_simulator
height: 212
fallbackMarkdown: |
  | Concurrent Agents | FTS5 P95 Latency | Coalesced Wake |
  | --- | --- | --- |
  | 6 Agents | 11 ms | 14 req/m |
```

---

## 2. Enterprise Kernel V2 Security & Isolation Matrix

| Layer | Enforcement Mechanism | Verification | Failure Mode |
| --- | --- | --- | --- |
| REST, `/mcp`, SSE, Sync V4, FTS5 & RAG | 6-mouth `TokenScope` SQL pushdown | Integration + property tests | Empty allowset → `0 = 1` |
| Indirect Prompt Injection | 5-tier `ContentTrustTier` + attested guidance | 5 SQLite triggers + ContextPack defaults | Untrusted content isolated |
| Interactive Artifacts | Dual-origin subdomains + strict CSP | Live sandbox probe | Cookie-stripped |
| Client Storage (`wa-sqlite`) | Sync V4 D5 guard + `local_rpc_dedup` | TLA+ (15 invariants / 3 liveness) | Fail-closed + escape bundle |

```typescript
export interface ScopedTokenPolicy {
  readonly permission: "read" | "append" | "write" | "admin";
  readonly spaceIds: "*" | readonly string[];
  readonly allowedEntityTypes: readonly string[]; // e.g. ["document", "task", "custom:*"]
  readonly allowedTrustTiers: readonly string[];  // e.g. ["owner_authored", "agent_authored"]
  readonly denyHardDelete: boolean;
}
```

<!-- notes:
  - Enterprise Kernel V2 unifies built-in and custom:* types under objects(type_id, id) with composite FK cascade.
  - Attachments disallow inline HTML/SVG execution on the main application origin.
-->

---

## 3. End-to-End Request, Kernel & Sandbox Topology

```mermaid
flowchart LR
  Agent["Claude Code / Codex / Cursor"] -->|"Streamable HTTP /mcp (40 tools)"| Guard["PrincipalResolver + CommandPipeline"]
  Guard -->|"6-Mouth SQL Pushdown"| DB["SQLite WAL + FTS5 + objects"]
  Guard -->|"Cookie-Stripped Ticket"| Sandbox["Isolated *.sandbox Origin"]
  DB -->|"SSE / Sync V4 (wa-sqlite)"| Web["Inkade Workspace UI"]
```

<!-- notes: Bun + Hono + SQLite WAL + FTS5 + Dual-Origin Sandbox run cleanly in one container, with optional split-plane workers. -->
