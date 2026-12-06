> [!NOTE]
> Local-first SQLite speed with SQL-enforced MCP scope boundaries and dual-origin Artifact sandboxes.

External agents see only permitted Spaces and tags via [[RFC-014: SQL-Level Scope Pushdown]] and [[MCP Scoped Access Model]] guardrails.

## 1. Interactive Sandbox Simulator

Isolated inside `*.sandbox.localhost` with Zero Cookie Access, strict CSP headers, and live theme sync:

```inkade-artifact
id: {{ARTIFACT_ID}}
title: Latency & Scope Isolation Budget Simulator
kind: interactive_simulator
height: 212
fallbackMarkdown: |
  | Concurrent Agents | FTS5 P95 Latency | Coalesced Wake |
  | --- | --- | --- |
  | 6 Agents | 11 ms | 14 req/m |
```

---

## 2. Security & Architecture Matrix

| Layer | Isolation Mechanism | Verification Gate | Bypass Resistance |
| --- | --- | --- | --- |
| REST & `/mcp` | `TokenScope` SQL pushdown | Integration tests | Server-enforced |
| Interactive Artifacts | Dual-origin subdomains + CSP | Live sandbox checks | Cookie-stripped |
| Attachments | Safe-MIME inline allowlist | Header tests | Sandbox + `nosniff` |
| Public Sign-up | Owner lock (`allowSignup`) | `403 SIGNUP_DISABLED` | Closed post-setup |

```typescript
export interface ScopedTokenPolicy {
  readonly permission: "read" | "append" | "write" | "admin";
  readonly spaceIds: "*" | readonly string[];
  readonly denyHardDelete: boolean;
}
```

<!-- notes:
  - Every token permission check compiles directly into SQLite query predicates.
  - Attachments disallow inline HTML/SVG execution on the main application origin.
-->

---

## 3. End-to-End Request & Sandbox Topology

```mermaid
flowchart LR
  Agent["Claude Code / Codex / Cursor"] -->|"Streamable HTTP /mcp"| Guard["Scope & CSRF Guard"]
  Guard -->|"SQL Pushdown"| DB["SQLite WAL + FTS5"]
  Guard -->|"Cookie-Stripped Ticket"| Sandbox["Isolated *.sandbox Origin"]
  DB -->|"Filtered SSE / Yjs"| Web["Inkade Workspace UI"]
```

<!-- notes: Highlight single-container deployment: Bun + SQLite + Hono + Sandbox host run cleanly in one process. -->
