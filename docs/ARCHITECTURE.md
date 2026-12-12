# Inkade 长期整体架构设计（Enterprise Kernel V2 Blueprint）

> 目标：打造一个**纯 MIT / 宽松开源协议、全栈 TypeScript、面向多 ADE 生态（Claude Code / Codex / Cursor / OpenCode / Pi / MCP Agents）的 AI-Native 个人与协同工作内核**——以「强类型核心实体 + 多态横切内核 + UDD 统一检索索引」承载文档、大纲、一等任务、项目里程碑与多实体的安全协作，并支持从个人零配置单机自托管平滑演进到多租户云托管。

---

## 1. 产品定位与不可妥协的架构原则

### 1.1 我们解决什么断层？

当前 AI 编程与研究工作流存在两个割裂世界：
1. **IDE / ADE 内置笔记与对话历史**：离会话极近、context switch 极低，但数据锁死在单一工具内部，缺乏跨实体结构化工作项、防投毒边界、程序记忆溯源与长文知识库。
2. **传统多端笔记与协作工具**：要么协议受限（AGPL/BSL/闭源），要么把大纲勾选、划词批注、项目任务拆成相互孤立的影子表，无法在「文档 ↔ 任务 ↔ 项目 ↔ 线程」之间构成可回滚、可审计、可形式化验证的知识协同闭环。

**Inkade Enterprise Kernel V2 的定位**：数据与权限中立的语义工作与知识内核（强类型实体 + 多态横切 + UDD 注册表）+ Linear 式人机双轨责任的 ADE 会话总线 + 宿主中立的开放集成协议。

### 1.2 六条架构铁律

1. **纯宽松开源栈（MIT / Apache-2.0 / BSD / ISC / CC0-1.0 / Zlib）**：核心代码与所有传递依赖禁止引入 AGPL/GPL/BSL，并由自动化 `bun run check:licenses` 门禁守护（E2E/构建专用的 MPL-2.0 包严禁进入运行时图）。
2. **双引擎文档完整性 + 一等工作项实体**：
   - `outline`（每日大纲）：基于稳定 `nodeId` 与 `fractional-indexing` 的节点树，按节点增量操作，绝不整篇覆盖，支持 `embedded_entity_type` / `embedded_entity_id` 与 `mirror_of_node_id`，保证绑定在任意条目上的 ADE 会话永不断链；
   - `article` / `clip`（调研报告 & 网页剪藏）：以干净 Markdown + Heading 锚点为核心，基于 `remark` AST 偏移量做章节级 Patch，生成完整 `document_revisions` 版本历史与行级 Diff；正文内通过围栏 ```` ```inkade-task ```` 块（`@inkade/editor/task-embed`）嵌入实时交互的一等 `TaskRecord`，彻底废除正文中立影子任务表；
   - 一等 `Task` / `Project` / `WorkflowState`：独立强类型域实体与单调自增 `sequence_number`（冻结项目前缀生成 `KEY-123`），严格区分人类责任人（`assignee_id`）与 AI 委派会话（`delegated_binding_id`）。
3. **服务端 6 口同源 Fail-Closed SQL Scope Pushdown**：
   - `TokenScope` 以 `allowedEntityTypes`（`EntityTypePattern[]`：精确实体类型 / `"*"` / `"custom:*"`）、`spaceIds`（子空间继承）、`tagAllowlist`、`allowedTrustTiers`、`permission`（`read | append | write | admin`）与 `denyHardDelete` 为统一权限边界；
   - 由 `packages/db/src/repositories/sqlite/scope-pushdown.ts` 的 `buildEntityScopeConditions` / `buildSqlEntityScopePushdown` 在 **REST、`/mcp`、SSE `/api/v1/events`、Sync V2 Pull（bootstrap/delta/cvr）、`search_index` + FTS5 以及 `entity_chunks` 向量检索（`RagIndexRepo.listEntityChunkVectors`）** 6 处入口统一执行 SQL 下推；空空间、空实体模式集或空标签集一律 fail-closed 拒访问，绝不在内存分页裁剪权限。
4. **全栈 TypeScript 单仓统一实体注册表与真源（SSOT）**：
   - `packages/core` 收敛完整领域语义：**`ENTITY_REGISTRY`（26 种 `EntityType`：17 Class A + 8 Class B + 1 Derived，计算 `ENTITY_TYPE_MANIFEST_HASH` 并经 `assertRegistryComplete()` 自举校验）**、**47 个 `ID_PREFIXES`**（`ids-pure.ts`）、**零 Zod 精简子包 `@inkade/core/protocol-lite`**（仅含 synced 25 实体类型、25 ID 前缀与 `PROTOCOL_LITE_MANIFEST_HASH`，专供轻量 Clipper 注入脚本）、多工作区 RBAC、`CanonicalFilterRule`、**12 变体判别联合 `InkadeEventPayloadMap`**（新增 `sync.poke`）、**`inkade.wake.v2` 防环路由与 7 宿主优雅中断超时矩阵**、以及单一来源 **MCP V2.5 契约层（38 工具 × 10 Toolsets × 5 Profiles × 7 注册资源端点 × 3 Prompts）**。
5. **五层严格单向依赖与零 Shim 减法**：`L0 (@inkade/core + @inkade/i18n)` → `L1 (@inkade/db | @inkade/sync-engine)` → `L2 (@inkade/sdk [4 子入口 `.`/`./offline`/`./embed`/`./react`] + @inkade/ade-kit + @inkade/cli)` → `L3 (@inkade/ui [10 皮肤 + 5 图标包] | @inkade/editor [含 ./task-embed] | 独立 dist-mobile-editor)` → `L4 (apps/web, apps/desktop, apps/clipper, apps/mobile)`；彻底零兼容垫片。
6. **AI-Native 可审计透明信任边界**：用可验证文档与 `owner_attested_hash` 过程记忆替代黑盒记忆；全实体注入 5 级 `trust_tier` 防间接提示词注入；1-hop `ContextPack` 逐跳重鉴权；全实体共享可逆审计 `auditUndoPayloadSchema`（`batchId` 跨实体原子回滚）。

---

## 2. 系统总体分层与依赖方向

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  L4 Surfaces (apps/)                 │  Open Host & External Adapters   │
│  • apps/web     (SaaS + Embed + PWA) │  • Mode A: /mcp V2.5 + SSE + CLI │
│  • apps/desktop (Tauri v2 + Sidecar) │  • Mode B: Web iframe ?embed=1   │
│  • apps/clipper (MIT MV3 Clipper)    │           + @inkade/sdk/embed    │
│  • apps/mobile  (Native-First RN +   │  • Mode C: Zero-DOM @inkade/sdk  │
│      dist-mobile-editor [NOOP embed])│           /react + @inkade/ade-kit│
└──────────────────┬───────────────────┴──────────────────┬───────────────┘
                   │                                      │
                   ▼                                      ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  L2–L3 Shared Client, UI & Editor Layer (严格单向 DAG，19 静态门禁守护) │
│  • packages/clipper-core (defuddle + turndown + liquidjs shared core)   │
│  • packages/editor  (core/render/composer/template/task-embed/article/  │
│                      outline/reader; 严格内部单向 DAG)                   │
│  • packages/ui      (Base UI + Tailwind v4; 10 皮肤按需 + 5 语义图标包)  │
│  • apps/web/vite.mobile-editor.config.ts -> dist-mobile-editor (8.5MiB) │
│  • packages/i18n    (i18next + react-i18next, zh-CN & en-US 对称词典)   │
│  • packages/ade-kit (Project→Space routing, Thread state sync, prompts) │
│  • packages/cli     (mcp / hook / watch / profile / doctor / auth reset)│
│  • packages/sdk     (core + sync-engine; 4 子入口 ./offline ./embed     │
│                      ./react, Local-First Sync V2 & X-Inkade-Workspace)  │
│  • packages/sync-engine (./, ./idb Dexie v2 scopeRootId, ./worker,      │
│                          ./sqlite-adapter; 零 Yjs 残留)                 │
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │ HTTP / SSE / Streamable HTTP MCP V2.5
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  apps/server (Hono 分层：Transport -> PrincipalResolver -> Services)    │
│  • REST (/api/v1/* 30+ 域路由) + /mcp V2.5 (38 工具) + /api/v1/sync V2  │
│  • 默认 frame-ancestors 'self' + X-Frame-Options: SAMEORIGIN + OG Meta  │
│  • PrincipalResolver (Better Auth + Scoped Bearer + Embed/WS + OAuth预留)│
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  packages/db (Drizzle ORM + 37 窄接口 Ports) + packages/core             │
│  • Single-baseline Migrations: 0000_enterprise_kernel.sql               │
│    (62 张表 + 5 指导信任触发器) + 0001_fts5.sql (search_fts 10 列虚表)   │
│  • Storage: SQLite (WAL + FTS5) [Local/Self-Host] -> Postgres [SaaS]    │
│  • Blobs:   Local FS [Self-Host]                   -> S3 / R2  [SaaS]   │
└─────────────────────────────────────────────────────────────────────────┘
```

### 2.1 服务端四层架构（REST、`/mcp` 与 Sync 同源收敛）

1. **Transport 层**：
   - REST `/api/v1/*`（在 `apps/server/src/routes/v1/*.ts` 下按 30+ 业务域拆分，由 `routes/api-v1.ts` 总装并自动对实体写请求边界去抖发布 `sync.poke`；默认监听端口 `3456`）；
   - 原生 Streamable HTTP `/mcp`（`@modelcontextprotocol/sdk`，统一注册 `inputSchema: tool.inputSchema` 以保留 `superRefine` 等精细 union 约束与 `outputSchema` / `structuredContent`）；
   - SSE `/api/v1/events`（12 变体 `InkadeEvent`，按 `workspaceId` 独立环形缓冲分区 + `Last-Event-ID` 补推 + `sync.gap` 水位提醒）；
   - WebSocket `/api/v1/sync/:docId`（`y-protocols/sync` + `awareness` 有界协同会话，30s 单次票据 + 实时作用域吊销踢出 + Origin 白名单）；
   - 结构化日志采用 `pino` + `X-Request-Id`；所有 `:id` 参数强制挂载 `zValidate("param", ...)`，Transport 与 Service 层严禁直接导入 `drizzle-orm` 或 `InkadeSqliteDb`。
2. **`PrincipalResolver`、多工作区租户隔离与认证抽象**：
   - `apps/server/src/auth/principal-resolver.ts` 统一收敛 Better Auth 浏览器会话、`Bearer ink_*` Scoped API Token、60s 单次 `embedTicket`（换取 `ink_emb_*`），以及定时任务（`BriefingService`）与 SSE 长连接的持久化身份重鉴权（`resolveStoredPrincipal`），为后续 OAuth 2.1 / RFC 8707 Protected Resource Metadata 接入保留唯一稳定接口；
   - 按 `X-Inkade-Workspace`（或 `inkade_workspace_id` Cookie）在 `workspace_members` 中执行 **Fail-Closed 成员资格校验**（非成员 `403 FORBIDDEN`），踢出成员或吊销 Token 下一条事件立即热断流。
3. **领域 Service 层（含 6 口 SQL Scope 下推与事务编排）**：
   - 跨实体原子编排（大纲节点操作、一等任务创建与项目序列号分配、委派租约/优雅中断、多态标签与双链更新、`rollbackBatch` 跨实体回滚）在 Service 层通过 `TransactionRunner.runInTx()` 原子提交：写入 `entity_roots` + 主表/kernel 表 + `document_revisions` / `search_index` / `search_fts` + 同事务 `sync_changelog` / `sync_entity_checksums`；
   - 列表与聚合检索全部下推 SQL（禁止 `inkade-arch/no-memory-pagination` 大列表内存切片），列表默认返回剔除大文本的轻量 Summary。
4. **Repository 层 (`@inkade/db`)**：
   - 暴露 `StorageDialect`、`TransactionRunner`（`tx`）与 **37 个细粒度窄接口 Ports**（`InkadeRepositories`：`workspace`, `space`, `share`, `publicSite`, `savedView`, `document`, `outline`, `revision`, `project`, `workflowState`, `task`, `taskReminder`, `focusSession`, `taskAssignment`, `entityRoot`, `entityTag`, `entityLink`, `entityAttachment`, `entityComment`, `entityProperty`, `idempotency`, `threadBinding`, `briefing`, `wake`, `tokenRule`, `audit`, `storageStats`, `sync`, `tag`, `attachment`, `searchFts`, `ragIndex`, `aiConfig`, `preferences`, `calendar`, `contextPack`, `ingest`）；
   - Drizzle Schema 清洁模块化于 `packages/db/src/schema/sqlite/*.ts`（8 个域模块由 `sqlite.ts` 统一导出：`workspace-auth`, `documents`, `entities-kernel`, `agent-collab`, `document-intel`, `sync-ops`, `extensions`, `work-items`）及 `auth-sqlite.ts`；
   - 数据库结构由单基线迁移 `packages/db/drizzle/0000_enterprise_kernel.sql`（**62 张业务/内核/同步/认证表 + 5 个指导信任触发器**）与 `0001_fts5.sql`（`search_fts` 10 列虚表）单一生成，零历史增量补丁。

### 2.2 前端状态、工作台架构与多端适配

1. **统一客户端偏好存储（Zustand `inkade:preferences:v1`）**：驱动主题、强调色、纸张模式、排印密度与阅读设置，配合首屏防闪烁内联初始化与服务端同步。
2. **声明式表单、`@inkade/editor` 与独立子包**：
   - `@inkade/ui`（零 `@inkade/core`/`@inkade/sdk` 依赖）封装 Base UI + Tailwind v4 原语、14 个纯 Composite 与 10 套按需 CSS 皮肤 / 5 套语义图标包；
   - `@inkade/editor` 维持严格单向内部 DAG，并提供 `/core`, `/render`, `/composer`, `/template`, `/task-embed`, `/article`, `/outline`, `/reader` 子入口；其中 `@inkade/editor/task-embed` 为文章与公共分享提供实时双向勾选/委派状态胶囊的 ```` ```inkade-task ```` 卡片；
   - `apps/web/vite.mobile-editor.config.ts` 通过 `VIRTUAL_NOOP_TASK_EMBED` 隔离重型交互与日期选择器（严禁 `vendor-datepicker`），产出的 `dist-mobile-editor`（`<= 8.50 MiB`）经 SHA-256 对账同步给 `apps/mobile`。
3. **路由工作台与 4 标签 Inspector**：
   - 主要工作区路由：`/daily`、`/tasks`（**List · Board · Agenda** + ICS 订阅）、`/projects` & `/projects/$projectId`（里程碑、项目任务、Owner-Attested 指导、自定义属性与讨论）、`/inbox`（**统一 4 桶队列**：`exceptions | digest | clips | snoozed`）、`/library` & `/spaces/$spaceId`（List · PowerTable · Grid · Board · Global Highlights Feed）、`/docs/new` & `/docs/$docId`、`/ask`、`/graph`、`/threads`、`/trash`、`/connect`、`/settings/$section`；
   - 文档详情 `DocumentInspectorPanel` 统一承载 **4 标签**（`outline` · `annotations` [统一 `entity_comments`] · `relations` [`entity_links` / 反向链接 / 关联实体] · `activity` [线程、审计、文档信息、附件与分享]）。

---

## 3. Enterprise Kernel V2 三层领域模型与数据库 Schema（62 张表 + `search_fts` 虚表）

所有内核实体强制从建表层携带 `workspace_id`，且所有支持标签、链接、评论、附件、自定义属性、分块检索与线程绑定的实体统一接入 `entity_roots` 复合主键父表。

### Layer 1 · 强类型核心实体层（Strongly-Typed Core Entities）

| 表 / 实体 | 核心字段 | 设计意图 |
| :--- | :--- | :--- |
| `workspaces`, `workspace_members`, `workspace_invitations` | `id`, `slug`, `role` (`owner \| admin \| editor \| viewer`), `token_hash` | 多租户强隔离与一次性 SHA-256 邀请令牌表；支撑 Fail-Closed 跨租户隔离与热撤销 |
| `spaces` | `id`, `workspace_id`, `parent_id`, `slug`, `guidance_doc_id`, `sort_order`, `archived_at` | 多级目录树（授权与自定义属性作用域单元），可挂载经 Owner 签署的程序记忆指导文档 |
| `workflow_states` | `id` (`wst_*`), `workspace_id`, `space_id`, `project_id`, `category`, `name`, `position` | 标准 6 阶段工作流状态机（`triage \| backlog \| unstarted \| started \| completed \| canceled`），支持 Space/Project 定制 |
| `projects` & `project_milestones` | `id` (`prj_*`), `key_prefix`, `status`, `lead_id`, `description_doc_id`, `guidance_doc_id`; `milestone` (`mls_*`, `target_date`, `completed_at`) | 一等项目容器与里程碑；`key_prefix` 在创建时冻结用于生成单调任务编号（`task_sequence_counters`） |
| `documents` | `id` (`doc_*`), `space_id`, `kind` (`outline \| article \| clip`), `slug`, `daily_date`, `visibility`, `trust_tier`, `owner_attested_{at,by,hash}`, `content_markdown`, `version`, `unread_agent_update` | 统一承载每日大纲、调研报告与网页剪藏；内置信任分级与防篡改程序记忆签名摘要 |
| `outline_nodes` | `id` (`nod_*`), `document_id`, `parent_node_id`, `order_key`, `content_markdown`, `checked`, `source_binding_id`, `mirror_of_node_id`, `rolled_over_to_doc_id`, `embedded_entity_{type,id}` | 每日大纲稳定 `nodeId` 原子树；支持节点镜像、顺延及多态实体嵌入引用 |
| `tasks` | `id` (`tsk_*`), `space_id`, `project_id`, `milestone_id`, `parent_task_id`, `sequence_number`, `task_key`, `status_id`, `cancel_revert_status_id`, `priority`, `assignee_id`, `delegated_binding_id`, `due_date`, `scheduled_date`, `recurrence_rule`, `trust_tier`, `version` | **一等工作项实体**：独立生命周期、工作流、重复日程，以及 Linear 式「人类负责 `assignee_id` + AI 委派 `delegated_binding_id`」双轨字段 |
| `task_reminders`, `focus_sessions`, `task_assignments` | `rmd_*` (`fire_at`, `fired_at`), `fcs_*` (`duration_sec`, `outcome`), `tas_*` (`task_id`, `binding_id`, `assigned_at`, `released_at`) | 提醒触发（`Class B`）、专注番茄钟记录（`Class B`）与 AI 委派交接/释放账本（外键绑定 `ade_thread_bindings`） |

### Layer 2 · 多态横切内核层（`entity_roots` 复合主键 + 9 表 FK 级联）

`entity_roots(entity_type, entity_id)` 作为复合主键父表，以下多态横切表外键 `(entity_type, entity_id)`（及 `entity_links` 的 `(src_type, src_id)`、`ade_thread_bindings`/`thread_wake_events` 的 `(target_type, target_id)`）统一强制声明 **`ON DELETE CASCADE`**，由静态/动态门禁 `bun run check:orphans` 执行真实 SQLite 删根后检查 `PRAGMA foreign_key_check = 0`（覆盖共 9 张多态级联表）：

| 表 / 实体 | 核心字段 | 设计意图 |
| :--- | :--- | :--- |
| `entity_tags` & `workspace_tags` | `(entity_type, entity_id, tag_key)`, `workspace_tags` (`color`, `icon`, `description`) | 统一全实体标签打标与 Workspace 级元标签管理（重命名联动站点由 `check:tag-sites` 静态审计） |
| `entity_links` | `id` (`lnk_*`), `src_{type,id,space_id}`, `dst_{type,id,space_id,unresolved_key}`, `relation_kind`, `anchor_json`, `reanchor_status` | 统一跨实体有向知识图谱与引用修复（`wikilink \| embeds \| blocks \| relates_to \| governs`） |
| `entity_comments` | `id` (`cmt_*`), `target_{type,id}`, `parent_id`, `root_id`, `anchor_kind`, `color`, `anchor_json`, `body_markdown`, `mention_binding_id`, `status`, `trust_tier` | **合并旧划线与评论域**：在单表内统一承载实体讨论（`entity`）、划词高亮批注（`text_quote`）、PDF 区域摘录（`pdf_region`）与结构化 `@agent` 唤醒锚点 |
| `entity_attachments` & `attachments` | `att_*` 元数据与 `(entity_type, entity_id, attachment_id)` 关联表 | 本地/S3/R2 附件内容去重与多实体绑定（静默 PDF/Audio/OCR 文本抽取） |
| `entity_property_schemas` & `entity_property_index` | `scope_type` (`workspace \| space \| project \| template`), `fields_json`; 派生索引 `value_{text,num,num_int,date,bool}` | 多实体强类型属性 Schema（`CHECK` 约束作用域合法性）与同步派生 EAV 查询索引（由 `bun run db:reindex:properties` 从主表重算，不走跨端 Sync） |
| `entity_chunks` & `chunk_embeddings` | `scope_root_{type,id}`, `space_id`, `trashed_at`, `trust_tier`, `heading_path`, `text`, `vector` | 向量语义召回分块表；直接携带冗余作用域与信任列以实现第 6 口 SQL Fail-Closed Scope Pushdown |

### Layer 3 · UDD 注册表、统一检索与支撑表

- **UDD 检索索引层（`search_index` + FTS5 `search_fts`）**：
  - `search_index` 通过 `(entity_type, entity_id)` 外键级联于 `entity_roots`，记录 `entity_key`、`scope_root_id`、`project_id`、`space_id`、`trust_tier` 与 `trashed_at`；
  - `search_fts`（`0001_fts5.sql`）使用 `unicode61` 分词器，包含 10 列与 **7 个 `UNINDEXED` 元数据列**（`entity_key`, `workspace_id`, `entity_type`, `entity_id`, `scope_root_id`, `space_id`, `entity_subtype`；检索列为 `title`, `body`, `tokens`），由 `bun run check:fts-schema` 守护 `MATCH` / `bm25` / `snippet` 合法列索引。
- **迁移目标种子身份**：`document_seed_identities` 由服务端播种时写入 `seed_key`、`seed_version` 与文档/大纲原始 SHA-256 指纹，任何正文、标题、标签、大纲节点或版本号变更都会让指纹永久失配；迁移预检仅据此区分 `truly_empty` / `pristine_seeded_only` / `has_user_content`，绝不按标题识别或删除用户文档。`INKADE_SKIP_SEED=true` 以结构-only 空库启动，供 `blank_remote` 直通。
- **审计、同步与支撑基础设施**：`document_revisions`、`audit_logs`（含 `audit_undo_payload_json` CHECK `<= 65536` 字节）、`document_templates`、`saved_views`、`context_packs`、`document_artifacts`、`document_assets`、`ade_thread_bindings`、`thread_wake_events`、`agent_briefing_jobs`、`agent_briefing_runs`、`bridge_sessions`、`document_triage`、`calendar_subscriptions`、`calendar_events_cache`、`sync_applied_mutations`、`sync_changelog`、`sync_client_id_aliases`、`sync_entity_checksums`、`sync_workspace_state` 等共 62 张 SQLite 表与 Better Auth 认证表 (`users`, `sessions`, `accounts`, `verifications`)。

---

## 4. Sync V2 断代协议与多端状态机

Enterprise Kernel V2 将同步引擎升级为 **Breaking Sync V2**：协议拒绝任何 `v1` 握手（`SYNC_MIN_PROTOCOL_VERSION = 2`、`SYNC_MAX_PROTOCOL_VERSION = 2`、`SYNC_SCHEMA_VERSION = 2`），当服务端与客户端的实体类型或结构哈希（`entityTypeManifestHash`）不一致时下发 `"manifest_mismatch"` 触发干净全量重水合（Rebootstrap）。

### 4.1 26 类实体分级（17 Class A / 8 Class B / 1 Derived）

| 同步分级 | 实体集合（来自 `ENTITY_REGISTRY`） | 同步与迁移策略 |
| :--- | :--- | :--- |
| **Class A (17 类)** | `workspace`, `space`, `workflow_state`, `project`, `project_milestone`, `document`, `outline_node`, `task`, `entity_tag`, `entity_comment`, `entity_link`, `entity_attachment`, `entity_property_schema`, `document_template`, `saved_view`, `workspace_tag`, `user_preferences` | 双向 Bootstrap / Delta / Push 全量同步，支持离线变更队列；Desktop 端迁移按 Dependency Tier 0–6 拓扑落库并严格行数对齐 |
| **Class B (8 类)** | `attachment_meta`, `document_asset`, `document_artifact`, `thread_binding`, `calendar_event`, `context_pack`, `task_reminder`, `focus_session` | 按作用域下发至客户端只读副本或单向按需同步（其中 `attachment_meta`, `document_asset`, `document_artifact`, `task_reminder` 参与 Desktop `STRICT_CLASS_B_TYPES` 严格数量对账） |
| **Derived (1 类)** | `entity_property_index` | 严禁进入 Sync 账本；两端在应用实体写入或全量水合后直接本地调用 `derivePropertyIndex()` / `db:reindex:properties` 重算 |

### 4.2 Mode C CVR 泛化、原子批推、回写与 TLA+ 形式化校验

1. **Mode C CVR 泛化根切片（`cvrRoots.roots[]`）**：旧文档单一 ID 向量升级为 `cvrRoots: { roots: readonly SyncPullCvrRootSlice[] }`，统一覆盖 `ENTITY_REGISTRY` 中声明 `cvrRoot: true` 的 4 类范围根实体（`space`, `project`, `document`, `task`），确保 Scoped Token 权限收窄或跨空间移动后能精准定位并清理所有下属子实体（如某 `task` 或 `project` 从允许范围移出）。
2. **`groupId` 原子变更组与 `assignedFields` 服务端回写**：
   - 离线批量创建关联实体（如同时离线新建 `project` + `task` + 围栏或标签）通过 `SyncMutationEnvelope.groupId` 在服务端同事务按依赖排序落库并原子成功或整组回滚；
   - 离线新建的 `Task` 等实体不预先占位项目编号，由服务端在同步 Push 事务内从 `task_sequence_counters` 分配单调序号与 `task_key`，通过 `SyncPushMutationResult.assignedFields` 回写客户端离线副本，避免双端离线撞号。
3. **跨端副本一致性与实时推醒**：
   - 客户端局部副本（Dexie `ReplicaDexieDb` `version(2)` 的 `[entityType+scopeRootId]` 索引；SQLite `local_replica_entities` 的 `scope_root_type` / `scope_root_id` 列及 `SYNC_SCHEMA_VERSION:ENTITY_TYPE_MANIFEST_HASH` 契约校验）与服务端 `sync_entity_checksums`（`xxhash64` 64 桶）保持严格对称；REST 写边界去抖发布 SSE `sync.poke` 唤醒邻近标签页拉取；
   - `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla` 使用 TLA+ / TLC 形式化建模 `ScopedEntity`、权限收窄清理与 CVR 根级防漏（`NoRevokedScopedEntityAfterSteadyPull`、`NoCvrRootOmissionLeak`），保证零违例。

---

## 5. AI-Native 安全模型、协作闭环与 MCP V2.5

### 5.1 Owner-Attested 过程记忆与全实体 TrustTier 防投毒

- **Owner-Attested Hierarchical Guidance（透明且可审计的程序记忆）**：
  - `spaces.guidance_doc_id` 与 `projects.guidance_doc_id` 指向 Markdown 文档；人类 Owner 显式批准签署后，服务端计算规范文本摘要写入 `documents.owner_attested_{at,by,hash}`，同时 SQLite `0000_enterprise_kernel.sql` 内置 **5 个触发器**（`trg_spaces_guidance_trust_{insert,update}`、`trg_projects_guidance_trust_{insert,update}`、`trg_documents_invalidate_guidance_on_trust_drop`）确保当指导文档的信任等级从 `owner_authored` 降级或内容篡改导致哈希失配时自动失效；
  - `packages/core/src/guidance.ts` 限定继承最大深度 `GUIDANCE_MAX_SPACE_DEPTH = 3`、单层 Token 上限 `1500`、总装配上限 `6000`；MCP 自省工具 `discover_schema` 仅返回 `guidanceDocs` 元数据指针（`guidanceDocId`, `ownerAttested`, `tokenEstimate`），绝不在工具发现响应中直接注入未鉴权正文。
- **5 级 `ContentTrustTier` 与 1-hop ContextPack / 双类 AskCitation**：
  - 全部可检索内容携带 5 级不可篡改信任标识（`owner_authored | agent_authored | external_clip | external_ingest | collaborator_input`）；
  - `ContextPack` 扩展支持 `projectIds`、`entityTypes`、`includeLinkHops: 0 | 1`（沿着出边 `entity_links` 执行逐跳 `resolveAuthorizedEntity` 授权验证）以及 `allowedTrustTiers`（默认仅包含 `['owner_authored', 'agent_authored']`，默认隔离网页剪藏与外部摄入以防间接提示词注入）；
  - `AskCitation` 分为 **`kind: "text"`**（正文/实体分块引用）与 **`kind: "record"`**（任务/项目/状态等权威结构化记录字段引用）。

### 5.2 `inkade.wake.v2`、Linear 式双轨责任与全实体可逆审计

1. **Wake V2 与防环点名路由（`packages/core/src/wake.ts`）**：
   - `WakeSourcePayload` 升级为 `kind: "inkade.wake.v2"`，统一以多态 `target: EntityRef` 寻址并携带 `rootWakeId` + `hop`；
   - `shouldDropWakeForLoopGuard` 在 `hop >= MAX_WAKE_HOP (2)` 或 `recentRootHops >= MAX_WAKE_RECENT_ROOT_HOPS (3)` 时丢弃自激回环；`resolveMentionTarget` 实现确定性 **3 层点名路由**（显式 `mentionBindingId` / `task_delegate` -> `project_lead` -> `no_active_agent`，禁止多 Agent 广播踩踏）；
   - 注册 **4 套内建 Hook 方言**（`claude-code`, `cursor`, `copilot`, `antigravity`）与 **7 套导出宿主机型策略**（其中 `pi` 显式标记为 `L3` 纯轮询模式）。
2. **Linear 式双轨责任（Dual Accountability）与优雅中断**：
   - `tasks.assignee_id` 记录真实人类责任归属，`tasks.delegated_binding_id`（外键 `ON DELETE RESTRICT`）记录当前执行 AI 会话，切换过程由 `task_assignments` 完整审计；
   - `cancel_task`（及 UI 停止委派）遵守分级中断超时协议 `CANCEL_ACK_TIMEOUTS_BY_LEVEL`（`L1: 30_000ms` / `L2: 120_000ms` / `L3: 600_000ms`），超时或确认取消后自动按 `cancel_revert_status_id` 回退任务状态。
3. **跨实体可逆审计（`batchId` 回滚）与 `delegate_race` 冲突雷达**：
   - `auditUndoPayloadSchema` 收录 11 种 `.strict()` 判别联合撤销载荷（受限于 `audit_logs` CHECK `length <= 65536` 字节），支持以 `batchId` 一键原子回滚同批次下跨 `document` / `outline_node` / `task` / `project` / `entity_link` / `entity_comment` 的全部修改（冲突检查直接比对 `currentVersion !== audit.entityVersionAfter`）；
   - `detectBindingConflicts` 按 `entityKey` 聚合活跃线程冲突，并专门探测多绑定同时委派同一任务导致的 **`delegate_race`** 竞争告警。

### 5.3 Streamable HTTP `/mcp` V2.5（38 工具 × 10 Toolsets × 5 Profiles × 7 资源端点 × 3 Prompts）

- **工具总量严格封顶**：共 **38 个**高内聚工具（由 `check:mcp-ssot` 硬封顶 `<= 42`，且支持 Zod `inputSchema` refined union 校验与 MCP `outputSchema` / `structuredContent`），只读 Token 经 `selectVisibleMcpTools` 仅暴露 **16 个只读工具**，越权 `tools/call` 二次拦截记录审计。
- **5 个预设 Profile × 10 个 Toolset**：
  - Profiles：`knowledge` (`core,docs,comments,entities`)、`daily` (`core,docs,outline,tasks,comments`)、`execution` (`core,tasks,projects,comments,entities,ade`)、`ade` (`core..artifacts`)、`all`（默认全 10 域）。
  - Toolsets：
    - `core` (4)：`whoami_scope`、`list_spaces`、`ensure_space_path`、`update_space`
    - `docs` (13)：`search_documents`、`list_documents`、`get_document`、`inspect_document_revisions`、`create_upload_url`、`get_context_pack`、`list_templates`、`upsert_document`、`scaffold_document`、`patch_document_section`、`trash_document`、`clip_url`、`create_from_template`
    - `outline` (3)：`get_daily_outline`、`append_outline_node`、`batch_mutate_outline`
    - `tasks` (3)：`manage_task`、`delegate_task`、`cancel_task`
    - `projects` (1)：`manage_project`
    - `comments` (2)：`manage_comment`（整合 `entity`/`text_quote`/`pdf_region` 划线与 `@agent` 唤醒，吸收旧高亮接口）、`reply_comment_thread`
    - `entities` (3)：`discover_schema`（仅返回空间/注册表/状态/属性/指导元数据，不返回指导正文）、`query_entities`（统一游标分页查询）、`manage_entity_link`
    - `ade` (6)：`list_bound_threads`、`get_thread_binding`、`manage_thread_binding`、`request_human_decision`、`poll_wake_events`、`get_viewer_context`
    - `artifacts` (2)：`validate_document_artifact`、`upsert_document_artifact`
    - `admin` (1)：`get_audit_logs`
- **MCP Resources (7 注册端点 / 6 规范视图)**：`inkade://scope`、`inkade://daily/today`、`inkade://doc/{id}`、`inkade://pack/{slug}`、`inkade://entity/{entityType}/{entityId}`、`inkade://projects/{projectId}/context`（含别名 `inkade://project/{id}/context`）、`inkade://tasks/focus`。
- **MCP Prompts (3)**：`sync_research_round`、`daily_triage_and_plan`、`review_document_marginalia`。

---

## 6. 开放 ADE 无关集成架构（Three Integration Modes）

详细配置、Schema 契约与示例代码见 [`docs/INTEGRATION-GUIDE.md`](./INTEGRATION-GUIDE.md)：

| 接入模式 | 适用宿主形态 | 复用层 / 协议 | 关键能力与边界保证 |
| :--- | :--- | :--- | :--- |
| **模式 A · 纯 MCP + SSE** | Cursor / Claude Code / Codex / OpenCode / Pi / Zed 等 | `POST /mcp?toolsets=...` + `ProjectScopeRule` + `GET /api/v1/events` + `@inkade/cli` | MCP V2.5（38 工具、Scope 动态裁剪 + 10 Toolsets / 5 Profiles、`outputSchema`、`discover_schema`）；`inkade.wake.v2` 防环唤醒；12 变体 `InkadeEventPayloadMap` 实时推流 |
| **模式 B · Web iframe / WebView** | 支持嵌入 Web 面板的桌面或云端 ADE | `apps/web` `?embed=1` + `embedTicket` + `inkade.embed.v1` + `@inkade/sdk/embed` | 双阶段来源锁定（`document.referrer` + 首个合法 `host.hello`）；4 标签 `DocumentInspectorPanel` 抽屉；`allowedEntityTypes` 与 `CSP frame-ancestors` 严格隔离 |
| **模式 C · 无 DOM 原生端与 Headless Kit** | React Native、终端 TUI、后台 Daemon / CLI | `@inkade/sdk` (`.`, `./offline`, `./embed`, `./react`) + `@inkade/sync-engine` (`.`, `./sqlite-adapter`, `./idb`, `./worker`) + `@inkade/ade-kit` | `tsconfig.react-headless.json` 零 DOM 强验证；Typed Local-First V2 Sync 与双轨任务委派 Hooks |

---

## 7. 开放生态与多端部署演进

技术选型细节见 [`docs/TECH-STACK.md`](./TECH-STACK.md)，工程标准与 19 项静态防回潮门禁见 [`docs/DEVELOPMENT-STANDARDS.md`](./DEVELOPMENT-STANDARDS.md)，架构收口与垂直切片台账见 [`docs/CODE-HYGIENE-LIVING-SPEC.md`](./CODE-HYGIENE-LIVING-SPEC.md)，自托管与部署方案见 [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md)，Native-First 移动端规划见 [`docs/MOBILE-NATIVE-ARCHITECTURE-PLAN.md`](./MOBILE-NATIVE-ARCHITECTURE-PLAN.md)。

单仓原生涵盖 `apps/server`（SQLite WAL + FTS5 + Enterprise Kernel V2 + `/api/v1/sync/*` V2）、`apps/web`（React 19 PWA + Dexie `version(2)` `[entityType+scopeRootId]` + 全部一等任务/项目/图谱/Ask AI 工作台）、`apps/clipper`（MV3 严控注入脚本边界与 `@inkade/core/protocol-lite`）、`apps/desktop`（Tauri v2 + Sidecar + 17 Class A 全拓扑迁移对账引擎）与 `apps/mobile`（Native-First React Native + 一等 `/tasks` & 只读 `NativeProjectsList` + `expo-sqlite` V2 + 独立 `dist-mobile-editor` `<= 8.50 MiB`）。
