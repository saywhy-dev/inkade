> [!NOTE]
> 本地优先 SQLite 速度，SQL 强制的 MCP 作用域边界，以及双源 Artifact 沙盒。

外部 Agent 只能看到被允许的 Spaces 和标签，由 [[RFC-014: SQL 级 Scope 下推]] 与 [[MCP 作用域访问模型]] 护栏强制约束。

## 1. 交互式沙盒模拟器

隔离在 `*.sandbox.localhost` 中，零 Cookie 访问、严格 CSP 响应头，并实时同步主题：

```inkade-artifact
id: {{ARTIFACT_ID}}
title: 作用域与延迟沙盒模拟器
kind: interactive_simulator
height: 212
fallbackMarkdown: |
  | 并发 Agent | FTS5 P95 延迟 | 合并唤醒 |
  | --- | --- | --- |
  | 6 个 Agent | 11 ms | 14 次/分 |
```

---

## 2. 安全与架构矩阵

| 层 | 隔离机制 | 验证门禁 | 绕过抵抗力 |
| --- | --- | --- | --- |
| REST 与 `/mcp` | `TokenScope` SQL 下推 | 集成测试 | 服务端强制 |
| 交互式 Artifact | 双源子域 + CSP | 实时沙盒检查 | 剥离 Cookie |
| 附件 | 安全 MIME 内联白名单 | 响应头测试 | 沙盒 + `nosniff` |
| 公开注册 | Owner 锁（`allowSignup`） | `403 SIGNUP_DISABLED` | 初始化后关闭 |

```typescript
export interface ScopedTokenPolicy {
  readonly permission: "read" | "append" | "write" | "admin";
  readonly spaceIds: "*" | readonly string[];
  readonly denyHardDelete: boolean;
}
```

<!-- notes:
  - 每个令牌权限检查都直接编译进 SQLite 查询谓词。
  - 附件禁止在主应用源内联执行 HTML/SVG。
-->

---

## 3. 端到端请求与沙盒拓扑

```mermaid
flowchart LR
  Agent["Claude Code / Codex / Cursor"] -->|"Streamable HTTP /mcp"| Guard["作用域与 CSRF 守卫"]
  Guard -->|"SQL 下推"| DB["SQLite WAL + FTS5"]
  Guard -->|"剥离 Cookie 的票据"| Sandbox["隔离的 *.sandbox 源"]
  DB -->|"过滤后的 SSE / Yjs"| Web["Inkade 工作空间 UI"]
```

<!-- notes: 突出单容器部署：Bun + SQLite + Hono + 沙盒宿主在一个进程中干净运行。 -->
