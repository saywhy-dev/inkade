import type {
  DatasetDocSpec,
  DatasetLocale,
  DatasetPropertySchemaSpec,
  DatasetSpaceSpec,
} from "../types.ts";
import { pick } from "./util.ts";

export interface RichDocsPart {
  readonly spaces: readonly DatasetSpaceSpec[];
  readonly propertySchemas: readonly DatasetPropertySchemaSpec[];
  readonly docs: readonly DatasetDocSpec[];
}

const SPACES: readonly DatasetSpaceSpec[] = [
  { key: "daily", slug: "daily", name: "Daily", icon: "CalendarDays", color: "amber", defaultKind: "outline", sortOrder: 10 },
  { key: "inbox", slug: "inbox", name: "Inbox", icon: "Inbox", color: "indigo", defaultKind: "clip", sortOrder: 20 },
  { key: "research", slug: "research", name: "Research", icon: "BookOpen", color: "emerald", defaultKind: "article", sortOrder: 30 },
  { key: "projects", slug: "projects", name: "Projects", icon: "FolderKanban", color: "blue", defaultKind: "article", sortOrder: 40 },
  { key: "rfcs", parentKey: "research", slug: "architecture-rfcs", name: "Architecture RFCs", icon: "Layers", color: "emerald", defaultKind: "article", sortOrder: 1 },
  { key: "evals", parentKey: "research", slug: "agent-evaluations", name: "Agent Evaluations", icon: "Cpu", color: "purple", defaultKind: "article", sortOrder: 2 },
  { key: "product", parentKey: "research", slug: "product-strategy", name: "Product Strategy", icon: "Lightbulb", color: "amber", defaultKind: "article", sortOrder: 3 },
  { key: "feedback", parentKey: "research", slug: "customer-feedback", name: "Customer Feedback", icon: "Inbox", color: "orange", defaultKind: "article", sortOrder: 4 },
  { key: "release", parentKey: "projects", slug: "release-v10", name: "Release v1.0", icon: "Rocket", color: "blue", defaultKind: "article", sortOrder: 1 },
  { key: "design", parentKey: "projects", slug: "design-system", name: "Design System", icon: "Layers", color: "rose", defaultKind: "article", sortOrder: 2 },
  { key: "mobile", parentKey: "projects", slug: "mobile-v2", name: "Mobile v2", icon: "Cpu", color: "violet", defaultKind: "article", sortOrder: 3 },
  { key: "reading", parentKey: "inbox", slug: "reading-list", name: "Reading List", icon: "BookOpen", color: "indigo", defaultKind: "clip", sortOrder: 1 },
];

function propertySchemas(locale: DatasetLocale): readonly DatasetPropertySchemaSpec[] {
  const docFields = [
    { key: "status", label: pick(locale, "Status", "状态"), type: "select" as const, options: [
      { value: "draft", label: pick(locale, "Draft", "草稿"), color: "slate" as const },
      { value: "review", label: pick(locale, "In Review", "评审中"), color: "amber" as const },
      { value: "active", label: pick(locale, "Active", "进行中"), color: "blue" as const },
      { value: "approved", label: pick(locale, "Approved", "已批准"), color: "emerald" as const },
      { value: "archived", label: pick(locale, "Archived", "归档"), color: "slate" as const },
    ], defaultValue: "draft", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "priority", label: pick(locale, "Priority", "优先级"), type: "select" as const, options: [
      { value: "p1", label: "P1", color: "rose" as const },
      { value: "p2", label: "P2", color: "amber" as const },
      { value: "p3", label: "P3", color: "blue" as const },
      { value: "p4", label: "P4", color: "slate" as const },
    ], defaultValue: "p2", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "owner", label: pick(locale, "Owner", "负责人"), type: "text" as const, options: [], defaultValue: "", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "progress", label: pick(locale, "Progress", "进度"), type: "number" as const, options: [], numberFormat: "percent" as const, defaultValue: 0, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "reviewDate", label: pick(locale, "Review Date", "评审日期"), type: "date" as const, options: [], defaultValue: null, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "public", label: pick(locale, "Public", "可公开"), type: "checkbox" as const, options: [], defaultValue: false, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "canonicalUrl", label: pick(locale, "Canonical URL", "规范链接"), type: "url" as const, options: [], defaultValue: null, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "topics", label: pick(locale, "Topics", "主题"), type: "multi_select" as const, options: [
      { value: "architecture", label: pick(locale, "Architecture", "架构"), color: "indigo" as const },
      { value: "security", label: pick(locale, "Security", "安全"), color: "rose" as const },
      { value: "product", label: pick(locale, "Product", "产品"), color: "amber" as const },
      { value: "design", label: pick(locale, "Design", "设计"), color: "pink" as const },
      { value: "ux", label: pick(locale, "UX", "体验"), color: "violet" as const },
      { value: "release", label: pick(locale, "Release", "发布"), color: "blue" as const },
      { value: "docs", label: pick(locale, "Docs", "文档"), color: "teal" as const },
      { value: "agents", label: pick(locale, "Agents", "Agent"), color: "emerald" as const },
      { value: "mobile", label: pick(locale, "Mobile", "移动端"), color: "violet" as const },
      { value: "research", label: pick(locale, "Research", "研究"), color: "orange" as const },
      { value: "pricing", label: pick(locale, "Pricing", "定价"), color: "emerald" as const },
      { value: "marketing", label: pick(locale, "Marketing", "市场"), color: "amber" as const },
      { value: "a11y", label: pick(locale, "Accessibility", "无障碍"), color: "teal" as const },
      { value: "sync", label: pick(locale, "Sync", "同步"), color: "blue" as const },
      { value: "data-model", label: pick(locale, "Data Model", "数据模型"), color: "indigo" as const },
    ], defaultValue: [], showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "relatedDoc", label: pick(locale, "Related Document", "关联文档"), type: "relation_doc" as const, options: [], defaultValue: null, showInTable: true, showInCard: true, requiredByAgent: false },
  ];
  const taskFields = [
    { key: "impact", label: pick(locale, "Impact", "影响"), type: "select" as const, options: [
      { value: "high", label: pick(locale, "High", "高"), color: "rose" as const },
      { value: "medium", label: pick(locale, "Medium", "中"), color: "amber" as const },
      { value: "low", label: pick(locale, "Low", "低"), color: "slate" as const },
    ], defaultValue: "medium", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "effort", label: pick(locale, "Effort", "估时"), type: "number" as const, options: [], numberFormat: "unit" as const, numberUnit: "h", defaultValue: 1, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "blocked", label: pick(locale, "Blocked", "阻塞"), type: "checkbox" as const, options: [], defaultValue: false, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "customer", label: pick(locale, "Customer", "关联客户"), type: "text" as const, options: [], defaultValue: "", showInTable: true, showInCard: true, requiredByAgent: false },
  ];
  const projectFields = [
    { key: "budget", label: pick(locale, "Budget", "预算"), type: "number" as const, options: [], numberFormat: "currency" as const, numberUnit: "USD", defaultValue: 0, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "teamSize", label: pick(locale, "Team Size", "团队规模"), type: "number" as const, options: [], numberFormat: "plain" as const, defaultValue: 1, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "risk", label: pick(locale, "Risk", "风险"), type: "select" as const, options: [
      { value: "low", label: pick(locale, "Low", "低"), color: "emerald" as const },
      { value: "medium", label: pick(locale, "Medium", "中"), color: "amber" as const },
      { value: "high", label: pick(locale, "High", "高"), color: "rose" as const },
    ], defaultValue: "medium", showInTable: true, showInCard: true, requiredByAgent: false },
  ];
  const expFields = [
    { key: "hypothesis", label: pick(locale, "Hypothesis", "假设"), type: "text" as const, options: [], defaultValue: "", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "status", label: pick(locale, "Status", "状态"), type: "select" as const, options: [
      { value: "planned", label: pick(locale, "Planned", "计划中"), color: "slate" as const },
      { value: "running", label: pick(locale, "Running", "运行中"), color: "blue" as const },
      { value: "shipped", label: pick(locale, "Shipped", "已上线"), color: "emerald" as const },
      { value: "archived", label: pick(locale, "Archived", "已归档"), color: "slate" as const },
    ], defaultValue: "planned", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "uplift", label: pick(locale, "Uplift", "提升"), type: "number" as const, options: [], numberFormat: "percent" as const, defaultValue: 0, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "sampleSize", label: pick(locale, "Sample Size", "样本量"), type: "number" as const, options: [], numberFormat: "plain" as const, defaultValue: 0, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "launchedAt", label: pick(locale, "Launched At", "上线日期"), type: "date" as const, options: [], defaultValue: null, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "verified", label: pick(locale, "Verified", "已验证"), type: "checkbox" as const, options: [], defaultValue: false, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "owner", label: pick(locale, "Owner", "负责人"), type: "text" as const, options: [], defaultValue: "", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "relatedDoc", label: pick(locale, "Related Document", "关联文档"), type: "relation_doc" as const, options: [], defaultValue: null, showInTable: true, showInCard: true, requiredByAgent: false },
  ];
  const bookFields = [
    { key: "author", label: pick(locale, "Author", "作者"), type: "text" as const, options: [], defaultValue: "", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "status", label: pick(locale, "Status", "状态"), type: "select" as const, options: [
      { value: "queued", label: pick(locale, "Queued", "待读"), color: "slate" as const },
      { value: "reading", label: pick(locale, "Reading", "在读"), color: "amber" as const },
      { value: "finished", label: pick(locale, "Finished", "已读"), color: "emerald" as const },
    ], defaultValue: "queued", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "rating", label: pick(locale, "Rating", "评分"), type: "number" as const, options: [], numberFormat: "plain" as const, defaultValue: 0, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "pagesRead", label: pick(locale, "Pages Read", "已读页数"), type: "number" as const, options: [], numberFormat: "plain" as const, defaultValue: 0, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "finishedAt", label: pick(locale, "Finished At", "读完日期"), type: "date" as const, options: [], defaultValue: null, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "format", label: pick(locale, "Format", "格式"), type: "select" as const, options: [
      { value: "paper", label: pick(locale, "Paper", "纸质"), color: "amber" as const },
      { value: "ebook", label: pick(locale, "Ebook", "电子书"), color: "blue" as const },
      { value: "audio", label: pick(locale, "Audio", "有声书"), color: "violet" as const },
    ], defaultValue: "ebook", showInTable: true, showInCard: true, requiredByAgent: false },
  ];
  const feedbackFields = [
    { key: "source", label: pick(locale, "Source", "来源"), type: "text" as const, options: [], defaultValue: "", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "sentiment", label: pick(locale, "Sentiment", "情绪"), type: "select" as const, options: [
      { value: "positive", label: pick(locale, "Positive", "正向"), color: "emerald" as const },
      { value: "neutral", label: pick(locale, "Neutral", "中性"), color: "slate" as const },
      { value: "negative", label: pick(locale, "Negative", "负向"), color: "rose" as const },
    ], defaultValue: "neutral", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "priority", label: pick(locale, "Priority", "优先级"), type: "select" as const, options: [
      { value: "p1", label: "P1", color: "rose" as const },
      { value: "p2", label: "P2", color: "amber" as const },
      { value: "p3", label: "P3", color: "blue" as const },
    ], defaultValue: "p2", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "area", label: pick(locale, "Area", "模块"), type: "select" as const, options: [
      { value: "editor", label: pick(locale, "Editor", "编辑器"), color: "indigo" as const },
      { value: "sync", label: pick(locale, "Sync", "同步"), color: "blue" as const },
      { value: "mobile", label: pick(locale, "Mobile", "移动端"), color: "violet" as const },
      { value: "security", label: pick(locale, "Security", "安全"), color: "rose" as const },
    ], defaultValue: "editor", showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "responded", label: pick(locale, "Responded", "已回复"), type: "checkbox" as const, options: [], defaultValue: false, showInTable: true, showInCard: true, requiredByAgent: false },
    { key: "link", label: pick(locale, "Link", "链接"), type: "url" as const, options: [], defaultValue: null, showInTable: true, showInCard: true, requiredByAgent: false },
  ];
  return [
    { entityType: "document", fields: docFields },
    { entityType: "task", fields: taskFields },
    { entityType: "project", fields: projectFields },
    { entityType: "custom:experiment", fields: expFields },
    { entityType: "custom:book", fields: bookFields },
    { entityType: "custom:customer_feedback", fields: feedbackFields },
  ];
}

const SHARED_CODE = "```ts\nconst scope = await compileObjectQueryToSql(ast, principal);\n```";

const MARKDOWN_CASES: Readonly<Record<string, (zh: boolean, title: string) => string>> = {
  "hero": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 双源 Agent 工作空间架构" : "# Dual-Origin Agent Workspace Architecture",
        "",
        zh ? "> 人机协作的要点不是模型更聪明，而是边界在 SQL 层强制生效。" : "> Human-agent collaboration is not about a smarter prompt; it is about boundaries enforced in SQL.",
        "",
        zh ? "核心能力：" : "Core pillars:",
        "",
        zh ? "- SQL 级 scope 下推：REST、MCP、SSE、Sync V3、FTS5 与 RAG 共用同一套强制过滤。" : "- SQL-level scope pushdown shared by REST, MCP, SSE, Sync V3, FTS5, and RAG.",
        zh ? "- 双源 Artifact 沙盒：零 Cookie iframe 与主题令牌桥接。" : "- Dual-origin Artifact sandboxes with zero-cookie iframes and theme token bridging.",
        zh ? "- 节点稳定大纲：Agent 与人都能安全地增量编辑。" : "- Node-stable outlines so agents and humans edit incrementally without overwriting each other.",
        "",
        SHARED_CODE,
        "",
        zh ? "相关文档：[[RFC-014: SQL 级 Scope 下推]]、[[MCP 作用域访问模型]]、[[Agent 唤醒与合并协议]]。" : "Related: [[RFC-014: SQL-Level Scope Pushdown]], [[MCP Scoped Access Model]], [[Agent Wake & Coalescing Protocol]].",
      ].join("\n");
  },
  "rfcScope": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# RFC-014: SQL 级 Scope 下推" : "# RFC-014: SQL-Level Scope Pushdown",
        "",
        zh ? "系统提示只是引导，真正的安全边界必须在 SQLite 查询中生效。每个列表、搜索、事件流与 MCP 工具都会把调用者的 `TokenScope` 编译成 SQL 谓词。" : "System prompts guide behavior; SQLite query pushdown enforces the security boundary. Every list, search, SSE stream, and MCP call compiles the caller's `TokenScope` into SQL predicates.",
        "",
        "| 能力 | 下推位置 |",
        "| --- | --- |",
        "| REST / MCP | `buildSqlEntityScopePushdown` |",
        "| FTS5 | `search_fts` JOIN scope |",
        "| RAG | `RagIndexRepo` scope filter |",
        "",
        zh ? "相关：[[双源 Agent 工作空间架构]]、[[MCP 作用域访问模型]]。" : "Related: [[Dual-Origin Agent Workspace Architecture]], [[MCP Scoped Access Model]].",
      ].join("\n");
  },
  "mcpModel": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# MCP 作用域访问模型" : "# MCP Scoped Access Model",
        "",
        zh ? "Streamable HTTP `/mcp` 复用 REST 的同一套 `TokenScope` 管线，权限级别包括 read / append / write / admin，硬删除默认拒绝。" : "Native Streamable HTTP `/mcp` reuses the exact same `TokenScope` pipeline as REST: read / append / write / admin, with hard delete denied by default.",
        "",
        "| 权限 | 创建/编辑 | Hard Delete |",
        "| --- | --- | --- |",
        "| `read` | 否 | 永不 |",
        "| `write` | 范围内 | 受 `denyHardDelete` 保护 |",
        "",
        zh ? "参见 [[RFC-014: SQL 级 Scope 下推]] 与 [[版本 v1.0 就绪清单]]。" : "See [[RFC-014: SQL-Level Scope Pushdown]] and [[Release v1.0 Readiness]].",
      ].join("\n");
  },
  "wakeSpec": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# Agent 唤醒与合并协议" : "# Agent Wake & Coalescing Protocol",
        "",
        zh ? "评论线程把人的反馈通过 1.5 秒防抖合并器路由回绑定的 ADE 线程，并带 20 req/min 速率限制。" : "Comment threads route human feedback back to the bound ADE thread through a 1.5-second debounce coalescer with a 20 req/min limiter.",
        "",
        "| 指标 | 数值 |",
        "| --- | --- |",
        "| Scoped FTS5 p50 | 6 ms |",
        "| Scoped FTS5 p95 | 18 ms |",
        "| Coalesced wake latency | 1.52 s |",
        "",
        zh ? "相关：[[双源 Agent 工作空间架构]]、[[本地优先离线同步与 OOXML 互操作]]。" : "Related: [[Dual-Origin Agent Workspace Architecture]], [[Local-First Offline Sync & OOXML Interop]].",
      ].join("\n");
  },
  "syncDoc": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 本地优先离线同步与 OOXML 互操作" : "# Local-First Offline Sync & OOXML Interop",
        "",
        zh ? "移动端和 Web 端通过 Sync V3 增量推送与校验和保持离线副本一致，并支持纯 TypeScript 的 `.docx` 导入导出。" : "Web and mobile replicas stay consistent through Sync V3 delta endpoints and checksums, with pure TypeScript `.docx` import/export.",
        "",
        "```mermaid",
        "flowchart LR",
        "  MD[\"Canonical Markdown\"] --> Slides[\"16:9 Presentation\"]",
        "  MD --> DOCX[\"OOXML (.docx)\"]",
        "```",
        "",
        zh ? "相关：[[双源 Agent 工作空间架构]]、[[Agent 唤醒与合并协议]]。" : "Related: [[Dual-Origin Agent Workspace Architecture]], [[Agent Wake & Coalescing Protocol]].",
      ].join("\n");
  },
  "releaseReadiness": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 版本 v1.0 就绪清单" : "# Release v1.0 Readiness",
        "",
        zh ? "跟踪安全加固、Docker 自托管与开源上手体验。" : "Tracking security hardening, Docker self-hosting, and open-source onboarding.",
        "",
        zh ? "- 已完成：单 owner 注册锁与 trustedOrigins 自动推导。" : "- Done: single-owner registration lock and trustedOrigins derivation.",
        zh ? "- 下一步：发布 Docker Compose 与 Cloudflare Tunnel 部署指南。" : "- Next: publish Docker Compose and Cloudflare Tunnel deployment guide.",
        "",
        zh ? "架构基线：[[双源 Agent 工作空间架构]]、[[MCP 作用域访问模型]]。" : "Architecture baseline: [[Dual-Origin Agent Workspace Architecture]], [[MCP Scoped Access Model]].",
      ].join("\n");
  },
  "rfcOpenObjects": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# RFC-015: 开放对象注册表与自定义类型" : "# RFC-015: Open Object Registry & Custom Types",
        "",
        zh ? "> 内置实体保持不可变；自定义对象类型通过同一套 CommandPipeline、scope 下推与审计链路扩展工作区。" : "> Built-in entity types stay immutable; custom object types extend the workspace through the same CommandPipeline, scope pushdown, and audit trail.",
        "",
        zh ? "## 契约" : "## Contract",
        "",
        "| 层 | 职责 |",
        "| --- | --- |",
        "| `object_types` | 类型、图标、能力与布局 |",
        "| `objects` | 标题、摘要、JSON 数据 |",
        "| `entity_property_index` | 类型化属性索引 |",
        "",
        "```ts\nconst schema = await client.propertySchemas.upsert({ entityType: \"custom:experiment\" });\n```",
        "",
        zh ? "相关：[[RFC-014: SQL 级 Scope 下推]]、[[双源 Agent 工作空间架构]]。" : "Related: [[RFC-014: SQL-Level Scope Pushdown]], [[Dual-Origin Agent Workspace Architecture]].",
      ].join("\n");
  },
  "rfcAudit": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# RFC-016: 审计账本与批量回滚" : "# RFC-016: Audit Ledger & Batch Rollback",
        "",
        zh ? "每个变更命令都会写入不可变审计条目，导入、同步推送和批量分类共享同一个 `batch_id`，支持一键回滚整个工作单元。" : "Every mutating command writes an immutable audit entry; imports, sync pushes, and bulk triage share a `batch_id` for one-click rollback.",
        "",
        "```sql\nSELECT batch_id, count(*) FROM audit_logs GROUP BY batch_id;\n```",
        "",
        zh ? "相关：[[RFC-015: 开放对象注册表与自定义类型]]、[[版本 v1.0.0 发布说明]]。" : "Related: [[RFC-015: Open Object Registry & Custom Types]], [[Release Notes v1.0.0]].",
      ].join("\n");
  },
  "researchRoadmap": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 2026 下半年研究路线图" : "# 2026 H2 Research Roadmap",
        "",
        zh ? "北极星：让 Inkade 成为人与自主编程 Agent 共同编辑、互不覆盖的知识工作空间。" : "North Star: make Inkade the calmest shared workspace where humans and coding agents edit without overwriting each other.",
        "",
        "| 主题 | 负责人 | 置信度 |",
        "| --- | --- | --- |",
        "| 可信 Agent 写入 | Maya | high |",
        "| 本地优先可靠性 | Jonas | medium |",
        "| 平静工艺体验 | Priya | high |",
        "",
        zh ? "相关：[[竞品格局：PKM 与 Agent IDE]]、[[定位：人与自主编程 Agent]]。" : "Related: [[Competitive Landscape: PKM + Agent IDEs]], [[Positioning: Humans + Autonomous Coding Agents]].",
      ].join("\n");
  },
  "competitive": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 竞品格局：PKM 与 Agent IDE" : "# Competitive Landscape: PKM + Agent IDEs",
        "",
        "| 细分 | 代表工具 | 缺口 |",
        "| --- | --- | --- |",
        "| PKM 笔记 | Obsidian / Notion | Agent 权限仅靠提示词 |",
        "| Agent IDE | Cursor / Codex | 缺少持久共享知识库 |",
        "| 团队文档 | Confluence | 重、云端、离线弱 |",
        "",
        zh ? "切入点：服务端强制 scope + 节点稳定日大纲。" : "Wedge: server-enforced scope plus a node-stable daily outliner.",
      ].join("\n");
  },
  "spaceGuideResearch": (zh: boolean, title: string): string => {
    void title;
    return zh ? "# 研究空间指南\n\n访谈整理成文章，长期综合沉淀为常青笔记，原始来源放回收件箱 clip。使用双向链接保持图谱连通。" : "# Research Space Guide\n\nCapture interviews as articles, evergreen synthesis as long-form notes, and raw sources as inbox clips. Link related notes with wikilinks.";
  },
  "positioning": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 定位：人与自主编程 Agent" : "# Positioning: Humans + Autonomous Coding Agents",
        "",
        zh ? "**Inkade 是面向人与自主编程 Agent 的开源知识中枢。**" : "**Inkade is the open-source knowledge hub built for humans and autonomous coding agents.**",
        "",
        zh ? "核心信息：人机互不覆盖；真正的服务端权限；100% 自托管、MIT、单容器 SQLite。" : "Message: humans and agents never overwrite each other; real server-enforced permissions; 100% self-hosted, MIT, single SQLite container.",
        "",
        zh ? "关联：[[定价与包装实验]]、[[访谈记录：自托管重度用户]]。" : "Linked: [[Pricing & Packaging Experiments]], [[Interview Notes: Self-Hosted Power Users]].",
      ].join("\n");
  },
  "pricing": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 定价与包装实验" : "# Pricing & Packaging Experiments",
        "",
        "| 方案 | 价格 | 目标 |",
        "| --- | --- | --- |",
        "| 自托管 | 免费 (MIT) | 个人与开源 |",
        "| 云个人版 | $9/月 | 独立开发者 |",
        "| 云团队版 | $29/席位/月 | 3+ 工程师 |",
        "",
        zh ? "开源核心保持完整，付费针对托管、团队 RBAC 与合规导出。" : "The OSS core stays complete; paid tiers monetize hosting, team RBAC, and compliance exports.",
      ].join("\n");
  },
  "interviewNotes": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 访谈记录：自托管重度用户" : "# Interview Notes: Self-Hosted Power Users",
        "",
        zh ? "> “我们让 Cursor 改文档文件夹，两周后它重写了事故复盘。我们需要可限定范围的只追加权限。”" : "> \"We gave Cursor a docs folder and by week two it had rewritten our incident postmortems. We need scoped append-only access.\"",
        "",
        zh ? "- 权限焦虑是 Agent 自主性的第一阻碍" : "- Permission anxiety is the #1 blocker to agent autonomy",
        zh ? "- 移动端离线摘录很重要" : "- Offline mobile capture matters",
        zh ? "- 需要不暴露整个空间的公开分享链接" : "- Reviewers ask for a public share link without exposing the whole space",
      ].join("\n");
  },
  "launchPlan": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# Inkade v1.0 发布计划" : "# Inkade v1.0 Launch Plan",
        "",
        zh ? "## 目标" : "## Objectives",
        "",
        zh ? "- 发布稳定可自托管的 v1.0.0 镜像" : "- Ship a stable, self-hostable v1.0.0 container image",
        zh ? "- 发布架构长文与 90 秒演示" : "- Publish architecture deep-dives and a 90-second demo",
        zh ? "- 发布周获得 300 位自托管用户" : "- Reach 300 self-hosters in launch week",
        "",
        zh ? "工作流：发布工程、文档与发布说明、社区发布。" : "Workstreams: release engineering, docs & release notes, community launch.",
        "",
        zh ? "参见 [[v1.0 发布检查清单]] 与 [[版本 v1.0 就绪清单]]。" : "See [[v1.0 Launch Checklist]] and [[Release v1.0 Readiness]].",
      ].join("\n");
  },
  "releaseNotes": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 版本 v1.0.0 发布说明" : "# Release Notes v1.0.0",
        "",
        zh ? "首个公开自托管版本，MIT 许可。" : "First public, self-hostable release under the MIT license.",
        "",
        zh ? "## 亮点" : "## Highlights",
        "",
        zh ? "- **Scope 下推**：每个查询、搜索、SSE 流和 MCP 工具在 SQL 中应用调用者作用域" : "- **Scope Pushdown** — every query, search, SSE stream, and MCP tool applies token scope in SQL",
        zh ? "- **CommandPipeline**：无锁 prepare + 短事务 commit" : "- **CommandPipeline** — lock-free prepare + short commit",
        zh ? "- **开放对象注册表**：自定义记录类型与类型化属性" : "- **Open Object Registry** — custom record types with typed properties",
        zh ? "- **双源 Artifact**：文章内零 Cookie 交互式 HTML 沙盒" : "- **Dual-Origin Artifacts** — zero-cookie interactive HTML sandboxes",
        "",
        "```bash\ndocker compose pull && docker compose up -d\n```",
        "",
        zh ? "相关：[[RFC-015: 开放对象注册表与自定义类型]]、[[Inkade v1.0 发布计划]]。" : "Related: [[RFC-015: Open Object Registry & Custom Types]], [[Inkade v1.0 Launch Plan]].",
      ].join("\n");
  },
  "calmUi": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# Inkade 平静 UI 原则" : "# Inkade Calm UI Principles",
        "",
        zh ? "1. **安静外框，突出内容**：工具栏在悬停或聚焦前保持退后。" : "1. **Quiet chrome, loud content** — toolbars recede until hovered or focused.",
        zh ? "2. **一屏一个主强调色**：主动作明确无歧义。" : "2. **One accent per screen** — the primary action is unambiguous.",
        zh ? "3. **动效解释状态**：120–220ms ease-out，禁止装饰性弹跳。" : "3. **Motion explains state** — 120–220 ms ease-out, never decorative bounce.",
        zh ? "4. **先令牌再皮肤**：`--inkade-*` L1 令牌不可被皮肤覆盖。" : "4. **Tokens before skins** — L1 `--inkade-*` tokens are immutable; skins only tint semantic layers.",
        "",
        "```css\n:root { --inkade-motion-duration-fast: 120ms; }\n```",
        "",
        zh ? "参见 [[组件清单与无障碍审计]]。" : "See [[Component Inventory & Accessibility Audit]].",
      ].join("\n");
  },
  "componentAudit": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 组件清单与无障碍审计" : "# Component Inventory & Accessibility Audit",
        "",
        "| 组件 | 变体 | 状态 |",
        "| --- | --- | --- |",
        "| Button | primary / secondary / ghost | pass |",
        "| Command palette | default / empty | needs review |",
        "| Sidebar tree | collapsed / active | pass |",
        "",
        zh ? "- [x] 10 套皮肤均通过 AA 对比度" : "- [x] All 10 skins pass AA contrast",
        zh ? "- [ ] 核查拖拽手柄的读屏标签" : "- [ ] Verify screen-reader labels on drag handles",
        "",
        zh ? "关联：[[Inkade 平静 UI 原则]]。" : "Linked: [[Inkade Calm UI Principles]].",
      ].join("\n");
  },
  "mobileArch": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 移动端离线架构" : "# Mobile Offline Architecture",
        "",
        zh ? "移动端是本地优先的：每次读取来自 SQLite 副本，写入先进入 outbox，再通过 Sync V3 推送。" : "The mobile client is local-first: every read comes from a SQLite replica, and writes enter an outbox before Sync V3 push.",
        "",
        "```mermaid\nflowchart TB\n  UI[React Native UI] --> Store[Query Cache]\n  Store --> Replica[(Replica Zone)]\n  Store --> Outbox[(Outbox Zone)]\n  Outbox --> Sync[Sync V3]\n```",
        "",
        "| 实体 | 冲突策略 |",
        "| --- | --- |",
        "| `outline_node` | 字段级基线合并 |",
        "| `document` | 乐观并发版本 |",
        "",
        zh ? "参见 [[QA 矩阵：Android 与 iOS]]。" : "See [[QA Matrix: Android & iOS]].",
      ].join("\n");
  },
  "contextGuide": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "# 上下文包实战指南" : "# Context Pack Playbook",
        "",
        zh ? "上下文包在 token 预算内组装经过作用域与信任等级过滤的 Markdown，供 Agent 提示使用。" : "Context packs assemble scoped, trust-filtered Markdown within a deterministic token budget for agent prompts.",
        "",
        zh ? "- 作用域：显式空间 / 项目 / 标签规则（fail-closed）" : "- Scope: explicit space / project / tag rules (fail-closed)",
        zh ? "- 信任等级：默认 `owner_authored` + `agent_authored`" : "- Trust tiers: `owner_authored` + `agent_authored` by default",
        zh ? "- 置顶实体优先占用预算" : "- Pinned entities always win budget priority",
        zh ? "- `includeLinkHops: 1` 扩展一跳双向链接" : "- `includeLinkHops: 1` expands wikilinks one hop",
        "",
        zh ? "相关：[[RFC-014: SQL 级 Scope 下推]]、[[双源 Agent 工作空间架构]]。" : "Related: [[RFC-014: SQL-Level Scope Pushdown]], [[Dual-Origin Agent Workspace Architecture]].",
      ].join("\n");
  },
  "clipPragmatic": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "## 为什么自托管回来了" : "## Why self-hosting is back",
        "",
        zh ? "> “运行优秀本地模型的边际成本一年降了 10 倍，团队希望上下文留在自己的硬件上。”" : "> \"The marginal cost of running a good model locally dropped 10x, and teams want their context on their own hardware.\"",
        "",
        zh ? "- 单二进制自托管工具正在赢得开发者心智" : "- Single-binary self-hosted tools are winning developer mindshare",
        zh ? "- Agent 权限必须在服务端强制，而不是提示词" : "- Agent permissions must be enforced server-side, not in prompts",
        zh ? "- SQLite WAL + 单容器足够小型团队" : "- SQLite WAL + a single container is enough for small teams",
        "",
        zh ? "来源：[The Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/self-hosted-ai-stack)" : "Source: [The Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/self-hosted-ai-stack)",
      ].join("\n");
  },
  "clipDdia": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "## 《数据密集型应用系统设计》摘记" : "## Notes from DDIA",
        "",
        zh ? "- **可靠性**：出错时系统仍能正确工作。" : "- **Reliability** means the system continues to work correctly even when things go wrong.",
        zh ? "- **可扩展性**：面对增长负载仍能保持 p99 延迟。": "- **Scalability** is about coping with increased load while keeping p99 bounded.",
        zh ? "- **可维护性**：可运维、简单、可演进。" : "- **Maintainability** favors operability, simplicity, and evolvability.",
        "",
        zh ? "相关：[[RFC-016: 审计账本与批量回滚]]、[[SQLite WAL 模式深入]]。" : "Related: [[RFC-016: Audit Ledger & Batch Rollback]], [[SQLite WAL Mode: A Deep Dive]].",
      ].join("\n");
  },
  "clipWal": (zh: boolean, title: string): string => {
    void title;
    return [
        zh ? "## SQLite WAL 模式深入" : "## SQLite WAL Mode: A Deep Dive",
        "",
        zh ? "WAL 允许读者与单个写者并发；定期 checkpoint 把 WAL 帧写回主库。" : "Write-Ahead Logging lets readers proceed alongside one writer; checkpoints fold WAL frames back into the main database.",
        "",
        "| PRAGMA | 建议值 |",
        "| --- | --- |",
        "| `journal_mode` | WAL |",
        "| `busy_timeout` | 5000 |",
        "| `synchronous` | NORMAL |",
        "",
        zh ? "> 写事务要短：不要在 `BEGIN IMMEDIATE` 内做网络 IO。" : "> Keep write transactions short — never hold `BEGIN IMMEDIATE` across network IO.",
      ].join("\n");
  },
  "trashDoc": (zh: boolean, title: string): string => {
    void title;
    return zh ? "# 弃用草稿\n\n旧 Sync V2 原型笔记，暂时留在回收站。" : "# Deprecated\n\nOld Sync V2 prototype notes; kept briefly in the recycle bin.";
  },
};

function markdown(locale: DatasetLocale, key: string, title: string): string {
  const zh = locale === "zh-CN";
  const builder = MARKDOWN_CASES[key];
  return builder ? builder(zh, title) : `# ${title}\n\n${title}`;
}

function docs(locale: DatasetLocale): readonly DatasetDocSpec[] {
  const zh = locale === "zh-CN";
  const doc = (
    key: string,
    spaceKey: string,
    kind: "article" | "clip" | "outline",
    title: string,
    extra: Partial<DatasetDocSpec> = {},
  ): DatasetDocSpec => ({
    key,
    spaceKey,
    kind,
    title,
    tags: extra.tags ?? [],
    contentMarkdown: markdown(locale, key, title),
    ...extra,
  });
  const baseProps = (status: string, priority: string, owner: string, progress: number, reviewDay: number, pub: boolean, topics: readonly string[], canonicalUrl: string) => ({
    status, priority, owner, progress, reviewDate: `__DAY_${reviewDay}__`, public: pub, topics: [...topics], canonicalUrl,
  });
  void baseProps;
  return [
    doc("hero", "research", "article", zh ? "双源 Agent 工作空间架构" : "Dual-Origin Agent Workspace Architecture", { icon: "FileText", docStatus: "active", tags: ["architecture", "sandbox", "security"], pinned: true, properties: { status: "approved", priority: "p1", owner: "Maya", progress: 100, reviewDayOffset: 20, public: true, topics: ["architecture", "security"], canonicalUrl: "https://inkade.dev/architecture" }, guidanceForSpaceSlugs: ["research"] }),
    doc("rfcScope", "rfcs", "article", zh ? "RFC-014: SQL 级 Scope 下推" : "RFC-014: SQL-Level Scope Pushdown", { icon: "FileText", docStatus: "active", tags: ["architecture", "sql", "security"], pinned: true, properties: { status: "approved", priority: "p1", owner: "Maya", progress: 100, reviewDayOffset: 15, public: true, topics: ["architecture", "security"], canonicalUrl: "https://inkade.dev/rfc-014" } }),
    doc("mcpModel", "rfcs", "article", zh ? "MCP 作用域访问模型" : "MCP Scoped Access Model", { icon: "FileText", docStatus: "active", tags: ["mcp", "security", "tokens"], properties: { status: "approved", priority: "p1", owner: "Maya", progress: 95, reviewDayOffset: 17, public: true, topics: ["architecture", "agents"], canonicalUrl: "https://inkade.dev/mcp" } }),
    doc("wakeSpec", "evals", "article", zh ? "Agent 唤醒与合并协议" : "Agent Wake & Coalescing Protocol", { icon: "FileText", docStatus: "active", tags: ["agents", "protocol", "benchmark"], properties: { status: "active", priority: "p2", owner: "Jonas", progress: 80, reviewDayOffset: 13, public: true, topics: ["agents", "architecture"], canonicalUrl: "https://inkade.dev/wake" } }),
    doc("syncDoc", "evals", "article", zh ? "本地优先离线同步与 OOXML 互操作" : "Local-First Offline Sync & OOXML Interop", { icon: "FileText", docStatus: "active", tags: ["sync", "docx", "offline"], properties: { status: "active", priority: "p2", owner: "Jonas", progress: 70, reviewDayOffset: 14, public: false, topics: ["mobile", "architecture"], canonicalUrl: "https://inkade.dev/sync" } }),
    doc("releaseReadiness", "release", "article", zh ? "版本 v1.0 就绪清单" : "Release v1.0 Readiness", { icon: "FileText", docStatus: "active", tags: ["release", "roadmap", "docs"], pinned: true, properties: { status: "review", priority: "p1", owner: "Maya", progress: 70, reviewDayOffset: 2, public: false, topics: ["release"], canonicalUrl: "https://inkade.dev/readiness" }, guidanceForSpaceSlugs: ["release-v10", "projects"] }),
    doc("rfcOpenObjects", "rfcs", "article", zh ? "RFC-015: 开放对象注册表与自定义类型" : "RFC-015: Open Object Registry & Custom Types", { icon: "FileText", docStatus: "active", tags: ["architecture", "objects", "registry", "security"], pinned: true, properties: { status: "review", priority: "p1", owner: "Maya", progress: 72, reviewDayOffset: 5, public: true, topics: ["architecture", "data-model"], canonicalUrl: "https://inkade.dev/rfc-015" }, revisionAppends: [
      { appendMarkdown: zh ? "\n\n## 实现说明\n\n- `objects` 通过复合外键指向 `object_types`。\n- `search_fts` 增加实体类型过滤。" : "\n\n## Implementation notes\n\n- `objects` references `object_types` via composite FK.\n- `search_fts` adds entity type filtering.", changeSummary: zh ? "补充实现说明与搜索计划" : "Add implementation notes and search plan" },
      { appendMarkdown: zh ? "\n\n## 上线检查\n\n- [x] 对象类型已初始化\n- [ ] 发布迁移手册" : "\n\n## Rollout checklist\n\n- [x] Object types seeded\n- [ ] Publish migration cookbook", changeSummary: zh ? "补充上线检查清单" : "Add rollout checklist" },
    ], guidanceForSpaceSlugs: ["architecture-rfcs"] }),
    doc("rfcAudit", "rfcs", "article", zh ? "RFC-016: 审计账本与批量回滚" : "RFC-016: Audit Ledger & Batch Rollback", { icon: "Shield", docStatus: "draft", tags: ["architecture", "audit", "security"], properties: { status: "draft", priority: "p2", owner: "Jonas", progress: 35, reviewDayOffset: 9, public: false, topics: ["architecture", "security"], canonicalUrl: "https://inkade.dev/rfc-016" } }),
    doc("researchRoadmap", "research", "article", zh ? "2026 下半年研究路线图" : "2026 H2 Research Roadmap", { icon: "Map", docStatus: "evergreen", tags: ["roadmap", "research", "agents"], pinned: true, properties: { status: "approved", priority: "p1", owner: "Maya", progress: 60, reviewDayOffset: 12, public: true, topics: ["product", "architecture"], canonicalUrl: "https://inkade.dev/research/roadmap" } }),
    doc("competitive", "research", "article", zh ? "竞品格局：PKM 与 Agent IDE" : "Competitive Landscape: PKM + Agent IDEs", { icon: "Search", docStatus: "active", tags: ["research", "market", "competitive"], properties: { status: "active", priority: "p2", owner: "Priya", progress: 80, reviewDayOffset: 8, public: false, topics: ["product", "research"], canonicalUrl: "https://inkade.dev/research/competitive" } }),
    doc("spaceGuideResearch", "research", "article", zh ? "研究空间指南" : "Space Guide · Research", { icon: "Compass", docStatus: "evergreen", tags: ["guide", "research"], properties: { status: "approved", priority: "p3", owner: "Maya", progress: 100, reviewDayOffset: 30, public: true, topics: ["research"], canonicalUrl: "https://inkade.dev/research/guide" }, guidanceForSpaceSlugs: ["research", "agent-evaluations", "product-strategy"] }),
    doc("positioning", "product", "article", zh ? "定位：人与自主编程 Agent" : "Positioning: Humans + Autonomous Coding Agents", { icon: "Target", docStatus: "active", tags: ["product", "positioning", "strategy"], pinned: true, properties: { status: "approved", priority: "p1", owner: "Priya", progress: 90, reviewDayOffset: 7, public: true, topics: ["product", "marketing"], canonicalUrl: "https://inkade.dev/positioning" } }),
    doc("pricing", "product", "article", zh ? "定价与包装实验" : "Pricing & Packaging Experiments", { icon: "Layers", docStatus: "draft", tags: ["product", "pricing", "experiment"], properties: { status: "review", priority: "p2", owner: "Priya", progress: 45, reviewDayOffset: 10, public: false, topics: ["product", "pricing"], canonicalUrl: "https://inkade.dev/pricing" } }),
    doc("interviewNotes", "product", "article", zh ? "访谈记录：自托管重度用户" : "Interview Notes: Self-Hosted Power Users", { icon: "FileText", docStatus: "active", tags: ["research", "interview", "product"], properties: { status: "active", priority: "p2", owner: "Priya", progress: 70, reviewDayOffset: 6, public: false, topics: ["product", "research"], canonicalUrl: "https://inkade.dev/interviews" } }),
    doc("launchPlan", "projects", "article", zh ? "Inkade v1.0 发布计划" : "Inkade v1.0 Launch Plan", { icon: "Rocket", docStatus: "active", tags: ["launch", "planning", "release"], pinned: true, properties: { status: "approved", priority: "p1", owner: "Maya", progress: 65, reviewDayOffset: 3, public: true, topics: ["product", "release"], canonicalUrl: "https://inkade.dev/launch" } }),
    doc("releaseNotes", "release", "article", zh ? "版本 v1.0.0 发布说明" : "Release Notes v1.0.0", { icon: "FileText", docStatus: "active", tags: ["release", "changelog", "docs"], pinned: true, properties: { status: "review", priority: "p1", owner: "Jonas", progress: 85, reviewDayOffset: 1, public: true, topics: ["release", "docs"], canonicalUrl: "https://inkade.dev/releases/v1.0.0" } }),
    doc("calmUi", "design", "article", zh ? "Inkade 平静 UI 原则" : "Inkade Calm UI Principles", { icon: "Compass", docStatus: "evergreen", tags: ["design", "ux", "system"], pinned: true, properties: { status: "approved", priority: "p1", owner: "Priya", progress: 95, reviewDayOffset: 14, public: true, topics: ["design", "ux"], canonicalUrl: "https://inkade.dev/design/calm-ui" }, guidanceForSpaceSlugs: ["design-system"] }),
    doc("componentAudit", "design", "article", zh ? "组件清单与无障碍审计" : "Component Inventory & Accessibility Audit", { icon: "Layers", docStatus: "active", tags: ["design", "a11y", "audit"], properties: { status: "active", priority: "p2", owner: "Priya", progress: 55, reviewDayOffset: 11, public: false, topics: ["design", "a11y"], canonicalUrl: "https://inkade.dev/design/audit" } }),
    doc("mobileArch", "mobile", "article", zh ? "移动端离线架构" : "Mobile Offline Architecture", { icon: "Cpu", docStatus: "active", tags: ["mobile", "offline", "sync"], pinned: true, properties: { status: "review", priority: "p1", owner: "Jonas", progress: 40, reviewDayOffset: 16, public: true, topics: ["mobile", "sync"], canonicalUrl: "https://inkade.dev/mobile/offline" }, guidanceForSpaceSlugs: ["mobile-v2"] }),
    doc("contextGuide", "research", "article", zh ? "上下文包实战指南" : "Context Pack Playbook", { icon: "Box", docStatus: "active", tags: ["context", "agents", "guide"], properties: { status: "active", priority: "p2", owner: "Maya", progress: 75, reviewDayOffset: 18, public: false, topics: ["architecture", "agents"], canonicalUrl: "https://inkade.dev/context-pack" } }),
    doc("weeklyReview", "projects", "outline", zh ? "每周工程回顾 · W51" : "Weekly Engineering Review · W51", { icon: "CalendarDays", docStatus: "active", tags: ["review", "engineering"], contentMarkdown: "" }),
    doc("launchChecklist", "release", "outline", zh ? "v1.0 发布检查清单" : "v1.0 Launch Checklist", { icon: "CheckSquare", docStatus: "active", tags: ["launch", "checklist", "release"], contentMarkdown: "" }),
    doc("mobileQa", "mobile", "outline", zh ? "QA 矩阵：Android 与 iOS" : "QA Matrix: Android & iOS", { icon: "CheckSquare", docStatus: "active", tags: ["mobile", "qa", "testing"], contentMarkdown: "" }),
    doc("clipPragmatic", "reading", "clip", zh ? "The Pragmatic Engineer：自托管 AI 技术栈" : "The Pragmatic Engineer: Inside the Self-Hosted AI Stack", { icon: "BookOpen", tags: ["reading", "ai", "engineering"], sourceUrl: "https://newsletter.pragmaticengineer.com/p/self-hosted-ai-stack", sourceMeta: { site: "newsletter.pragmaticengineer.com", author: "Gergely Orosz", readingTimeMin: 12 } }),
    doc("clipDdia", "reading", "clip", zh ? "《数据密集型应用系统设计》摘记" : "Designing Data-Intensive Applications — Notes", { icon: "BookOpen", tags: ["reading", "data", "notes"], sourceUrl: "https://dataintensive.net/", sourceMeta: { site: "dataintensive.net", author: "Martin Kleppmann", readingTimeMin: 18 } }),
    doc("clipWal", "inbox", "clip", zh ? "SQLite WAL 模式深入" : "SQLite WAL Mode: A Deep Dive", { icon: "BookOpen", tags: ["sqlite", "database", "reading"], sourceUrl: "https://www.sqlite.org/wal.html", sourceMeta: { site: "sqlite.org", readingTimeMin: 9 } }),
    doc("trashDoc", "research", "article", zh ? "弃用草稿 · 旧同步原型" : "Scratchpad · Deprecated Sync Prototype", { icon: "FileText", docStatus: "archived", tags: ["scratch", "legacy"], trashed: true }),
  ];
}

export function buildRichDocsPart(locale: DatasetLocale): RichDocsPart {
  return {
    spaces: SPACES,
    propertySchemas: propertySchemas(locale),
    docs: docs(locale),
  };
}
