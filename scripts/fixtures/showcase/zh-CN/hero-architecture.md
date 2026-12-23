> [!NOTE]
> 本地优先 `wa-sqlite` Sync V4 速度、6 口 Fail-Closed SQL Scope Pushdown，以及零 Cookie 双源 Artifact 沙盒。

外部 Agent 严格受限于已授权的空间、实体模式、标签与信任等级，由 [[RFC-014: 六口 SQL Scope 下推]] 与 [[MCP V2.5 作用域访问模型]] 在数据库边界强制执行——绝不依赖系统提示词「自觉」。

## 1. 交互式沙盒模拟器

隔离在 `*.sandbox.localhost` 中，零 Cookie 访问、严格 CSP 响应头，并实时同步宿主主题令牌：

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

## 2. Enterprise Kernel V2 安全与隔离矩阵

| 层级 | 强制机制 | 验证方式 | 失效语义 |
| --- | --- | --- | --- |
| REST、`/mcp`、SSE、Sync V4、FTS5 与 RAG | 6 口 `TokenScope` SQL 下推 | 集成 + 属性测试 | 空允许集 → `0 = 1` |
| 间接提示注入防护 | 5 级 `ContentTrustTier` + 签署指导 | 5 个 SQLite 触发器 + ContextPack 默认隔离 | 不可信内容默认隔离 |
| 交互式 Artifact | 双源子域 + 严格 CSP | 实时沙盒探针 | 剥离 Cookie |
| 客户端存储（`wa-sqlite`） | Sync V4 D5 护栏 + `local_rpc_dedup` | TLA+（15 条不变量 / 3 条活性） | Fail-Closed + 逃生包 |

```typescript
export interface ScopedTokenPolicy {
  readonly permission: "read" | "append" | "write" | "admin";
  readonly spaceIds: "*" | readonly string[];
  readonly allowedEntityTypes: readonly string[]; // 如 ["document", "task", "custom:*"]
  readonly allowedTrustTiers: readonly string[];  // 如 ["owner_authored", "agent_authored"]
  readonly denyHardDelete: boolean;
}
```

<!-- notes:
  - Enterprise Kernel V2 通过 objects(type_id, id) 复合外键级联统一内置实体与 custom:* 开放对象。
  - 附件禁止在主应用源内联执行 HTML/SVG。
-->

---

## 3. 端到端请求、内核与沙盒拓扑

```mermaid
flowchart LR
  Agent["Claude Code / Codex / Cursor"] -->|"Streamable HTTP /mcp (40 工具)"| Guard["PrincipalResolver + CommandPipeline"]
  Guard -->|"6 口 SQL 下推"| DB["SQLite WAL + FTS5 + objects"]
  Guard -->|"剥离 Cookie 短票"| Sandbox["隔离的 *.sandbox 源"]
  DB -->|"SSE / Sync V4 (wa-sqlite)"| Web["Inkade 工作空间 UI"]
```

<!-- notes: Bun + Hono + SQLite WAL + FTS5 + 双源沙盒单容器运行，也可按需拆分为无状态计算 Worker 平面。 -->
