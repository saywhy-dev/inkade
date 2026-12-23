# Inkade 长期整体架构设计（Foundation V3 · Enterprise Kernel 终态）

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
   - 由 `packages/db/src/repositories/sqlite/scope-pushdown.ts` 的 `buildEntityScopeConditions` / `buildSqlEntityScopePushdown` 在 **REST、`/mcp`、SSE `/api/v1/events`、Sync V4 Pull（bootstrap/delta/cvr）、`search_index` + FTS5 以及 `entity_chunks` 向量检索（`RagIndexRepo.listEntityChunkVectors`）** 6 处入口统一执行 SQL 下推，并由统一查询编译器 `compileObjectQueryToSql`（`packages/core/src/query/`）对结构化列表查询强制 `scopeFilter`（空允许集 fail-closed 为 `0 = 1`）；空空间、空实体模式集或空标签集一律 fail-closed 拒访问，绝不在内存分页裁剪权限。
4. **全栈 TypeScript 单仓统一实体注册表与真源（SSOT）**：
   - `packages/core` 收敛完整领域语义：**`ENTITY_REGISTRY`（27 种 `EntityType`：18 Class A + 8 Class B + 1 Derived，计算 `ENTITY_TYPE_MANIFEST_HASH` 并经 `assertRegistryComplete()` 自举校验）**、**49 个 `ID_PREFIXES`**（`ids-pure.ts`）、**零 Zod 子入口 `@inkade/core/pure`、`@inkade/core/protocol-lite`**（`PROTOCOL_LITE_SYNC_PROTOCOL_VERSION = 4`、`PROTOCOL_LITE_MANIFEST_HASH`）、`@inkade/core/worker-safe`、`@inkade/core/clipper-lite`、`@inkade/core/editor-lite` 与测试专用 `@inkade/core/parity`（`ENTITY_FIELD_MATRIX`），以及多工作区 RBAC、`CanonicalFilterRule`、`ObjectQueryAST` 统一查询编译器、**12 变体判别联合 `InkadeEventPayloadMap`**（含 `sync.poke`）、**`inkade.wake.v2` 防环路由与 7 宿主优雅中断超时矩阵**、以及单一来源 **MCP V2.5 契约层（40 工具 × 10 Toolsets × 5 Profiles × 7 注册资源端点 × 3 Prompts）**。
5. **严格单向依赖 DAG（18 Workspaces：13 packages + 5 apps）与零 Shim 减法**：`L0 (@inkade/core + @inkade/i18n)` → `L1.5 (@inkade/migration-core [仅依 @inkade/core])` | `L1 (@inkade/db | @inkade/sync-engine)` → `L2 (@inkade/sdk [3 子入口 `.`/`./embed`/`./react`，纯 HTTP/SSE，零 `@inkade/sync-engine` 依赖，已退役 `./offline`] + @inkade/ade-kit + @inkade/cli)` → `L2.5 (@inkade/client-runtime [`.`/`./controllers`，合流 `core`+`sdk`+`sync-engine`，承载 `controllers/`、`queries/`、`mutations/`、`sync/`、`replica/` 与 `SYNCED_ENTITY_CACHE_REGISTRY`])` → `L3 (@inkade/ui [10 皮肤 + 5 图标包] | @inkade/editor [含 ./task-embed 与 ./katex-css] | @inkade/editor-host [依赖 core+editor+ui+i18n，零 SDK/apps；Vite dist 直接同步 apps/mobile/assets/web-dist])` → `L4 (apps/web, apps/desktop, apps/clipper, apps/mobile, apps/server)`；已退役 `apps/web/dist-mobile-editor` 与旧 `apps/web/src/features/mobile-editor` 历史路径，彻底零兼容垫片。
6. **AI-Native 可审计透明信任边界**：用可验证文档与 `owner_attested_hash` 过程记忆替代黑盒记忆；全实体注入 5 级 `trust_tier` 防间接提示词注入；1-hop `ContextPack` 逐跳重鉴权；全实体共享可逆审计 `auditUndoPayloadSchema`（`batchId` 跨实体原子回滚）。

---

## 2. 系统总体分层与依赖方向

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  L4 Surfaces (apps/)                 │  Open Host & External Adapters   │
│  • apps/web     (SaaS + Embed + PWA) │  • Mode A: /mcp V2.5 + SSE + CLI │
│  • apps/desktop (Tauri v2 + Sidecar) │  • Mode B: Web iframe ?embed=1   │
│  • apps/clipper (MIT MV3 Clipper)    │           + @inkade/sdk/embed    │
│  • apps/mobile  (Native-First RN +   │  • Mode C: Zero-DOM client-rt  │
│      @inkade/editor-host offline)    │      + @inkade/sdk + ade-kit     │
└──────────────────┬───────────────────┴──────────────────┬───────────────┘
                   │                                      │
                   ▼                                      ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  L2–L3 Shared Client/UI/Editor (严格单向 DAG，21 项静态门禁 + 架构测试) │
│  • packages/clipper-core (defuddle + turndown + liquidjs shared core)   │
│  • packages/editor  (core/render/composer/template/task-embed/article/  │
│                      outline/reader/katex-css; 严格内部单向 DAG)        │
│  • packages/ui      (Base UI + Tailwind v4; 10 皮肤按需 + 5 语义图标包)  │
│  • packages/editor-host (core+editor+ui+i18n; Vite dist<=8.50MiB->mobile)│
│  • packages/i18n    (i18next + react-i18next, zh-CN & en-US 对称词典)   │
│  • packages/ade-kit (Project→Space routing, Thread state sync, prompts) │
│  • packages/cli     (mcp / hook / watch / profile / doctor / auth reset)│
│  • packages/migration-core (L1.5, 仅 core；跨端迁移拓扑/预检/对账编排)  │
│  • packages/client-runtime (L2.5, core+sdk+sync-engine; controllers/    │
│                             react/sync/replica/adapters & 失效注册表)   │
│  • packages/sdk     (L2, core+eventsource-parser; . ./embed ./react 零  │
│                      Zod、零 sync-engine 依赖、X-Inkade-Workspace)      │
│  • packages/sync-engine (., ./sqlite-adapter, ./browser; 统一Web/Mobile │
│                          SQLite双区+wa-sqlite分包+Leader RPC+D5护栏)    │
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │ HTTP / SSE / Streamable HTTP MCP V2.5
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  apps/server (Hono：Transport -> PrincipalResolver -> CommandPipeline)  │
│  • REST (/api/v1/* 30+ 域路由) + /mcp V2.5 (40 工具) + /api/v1/sync V4  │
│  • 写入口: CommandPipeline -> PostCommitQueue(reason 保留)              │
│  • 默认 frame-ancestors 'self' + X-Frame-Options: SAMEORIGIN + OG Meta  │
│  • PrincipalResolver (Better Auth + Scoped Bearer + Embed + OAuth预留)  │
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  packages/db (InkadeDbKernel + 8 领域 Stores) + packages/core           │
│  • Frozen GA Migrations: 0000_enterprise_kernel.sql (64 表 + 5 触发器)  │
│    + 0001_fts5.sql (search_fts_rowid_map + search_fts 10 列虚表)        │
│    + 0002_index_jobs.sql (pending_index_jobs)                           │
│    + 增量 0003_worker_jobs_and_fts_leases.sql (worker_jobs)             │
│    + 增量 0004_query_indexes.sql (3 小写查询索引) → 共 67 表 + 1 虚表   │
│  • Storage: SQLite (WAL + FTS5 + temp_store=MEMORY, bounded cache_size) │
│  • Blobs:   Local FS [Self-Host]                   -> S3 / R2  [SaaS]   │
└─────────────────────────────────────────────────────────────────────────┘
```

### 2.1 服务端四层架构（REST、`/mcp` 与 Sync 同源收敛）

1. **Transport 层**：
   - REST `/api/v1/*`（在 `apps/server/src/routes/v1/*.ts` 下按 30+ 业务域拆分，由 `routes/api-v1.ts` 总装；变更类端点一律调用 `services.commandPipeline`，提交后由 `PostCommitQueue` 按 `(workspaceId, reason)` 合并发布 `sync.poke`；默认监听端口 `3456`）；
   - 原生 Streamable HTTP `/mcp`（`@modelcontextprotocol/sdk`，统一注册 `inputSchema: tool.inputSchema` 以保留 `superRefine` 等精细 union 约束与 `outputSchema` / `structuredContent`）；
   - SSE `/api/v1/events`（12 变体 `InkadeEvent`，按 `workspaceId` 独立环形缓冲分区 + `Last-Event-ID` 补推 + `sync.gap` 水位提醒）；
   - 结构化日志采用 `pino` + `X-Request-Id`；所有 `:id` 参数强制挂载 `zValidate("param", ...)`，`apps/server/src/{routes,mcp}/**` 严禁直接导入 `drizzle-orm` 或原始 `@inkade/db` schema，也禁止直接调用变更类 `kernel.*` 写方法（ESLint + `.dependency-cruiser.cjs` `server-routes-and-mcp-no-drizzle` + 架构测试）。
2. **`PrincipalResolver`、多工作区租户隔离与认证抽象**：
   - `apps/server/src/auth/principal-resolver.ts` 统一收敛 Better Auth 浏览器会话、`Bearer ink_*` Scoped API Token、60s 单次 `embedTicket`（换取 `ink_emb_*`），以及定时任务（`BriefingService`）与 SSE 长连接的持久化身份重鉴权（`resolveStoredPrincipal`），为后续 OAuth 2.1 / RFC 8707 Protected Resource Metadata 接入保留唯一稳定接口；
   - 按 `X-Inkade-Workspace`（或 `inkade_workspace_id` Cookie）在 `workspace_members` 中执行 **Fail-Closed 成员资格校验**（非成员 `403 FORBIDDEN`），踢出成员或吊销 Token 下一条事件立即热断流。
3. **领域 Service 层（含 6 口 SQL Scope 下推与事务编排）**：
   - 跨实体原子编排（大纲节点操作、一等任务创建与项目序列号分配、委派租约/优雅中断、多态标签与双链更新、`rollbackBatch` 跨实体回滚）经 `CommandPipeline` 的短事务 `commit`（`kernel.withTx`，`BEGIN IMMEDIATE` 或嵌套 `SAVEPOINT`）原子提交：写入 `objects` 对象根 + 主表/kernel 表 + `document_revisions` / `search_index` / `search_fts` + 同事务 `sync_changelog` / `sync_entity_checksums`；
   - 列表与聚合检索全部下推 SQL（禁止 `inkade-arch/no-memory-pagination` 大列表内存切片），列表默认返回剔除大文本的轻量 Summary。
4. **Kernel 层 (`@inkade/db`) 与写入口收敛**：
   - 单一具体内核 `InkadeDbKernel`（`createInkadeDbKernel(sqlite, db, options?)`，`packages/db/src/repositories/sqlite/kernel.ts`）暴露 `sqlite` / `db` / `tx`（`SqliteTransactionRunner`：`withTx` / `runAtomic` / `runSyncAtomic` / `withCommandLabel`）、实例级 `spaceTreeCache`（`workspaceAuth` 每次空间变更同步失效，零模块级可变单例，为 Database-per-Workspace 分片预留）与 **8 个领域聚合 Stores**（`object` / `work` / `proseTree` / `blob` / `searchRag` / `workerJobs` / `syncAudit` / `workspaceAuth`，`packages/db/src/repositories/sqlite/stores/{object,work,prose-tree,blob,search-rag,worker-jobs,sync-audit,workspace-auth}.store.ts`，各自以 `stores/<domain>/*` 子模块保持文件 `<= 1000` 行与圈复杂度 `<= 35`），完整覆盖原 37 个窄端口的全部领域；
   - `packages/db/src/client.ts` 统一 PRAGMA：`journal_mode = WAL`、`foreign_keys = ON`、`busy_timeout = 5000`、`synchronous = NORMAL`、`temp_store = MEMORY` 与有界 `cache_size`（文件库 64 MiB，`:memory:` 走保守上限）；`SqliteTransactionRunner` 的排队与慢事务指标经 `createInkadeDbKernel` 的 `onSlowTx` hook 接入 `apps/server/src/app.ts` 结构化 logger（`commandName` / `queuedMs` / `txDurationMs` / `outcome`）；
   - 多态批量授权 `kernel.object.batchLoadEntityTargets`（`packages/db/src/repositories/sqlite/stores/object/batch-targets.ts`）按 `entityType` 分组、以 `IN_ARRAY_CHUNK_SIZE = 500` 的 `WHERE workspace_id = ? AND id IN (...)` 分块查询，500 个混合目标 `<= 6` 条 SQL 语句；`apps/server/src/services/entity-target-auth.ts` 直接委派，fail-closed 404/403 语义不变；
   - 服务装配只保留单一组合根 `apps/server/src/services/create-services.ts`（`createInkadeServices({ kernel, ... })` → `InkadeServices`，含 `commandPipeline`），注入 `InkadeDbKernel` 而非逐端口 cherry-picking；
   - 全部外部与内部写入口（REST、`/mcp`、Import Hub Pass 1/2、Sync V4 Push，以及 Briefing / Calendar / Ingest / PDF / AuditRollback 后台写入）收敛到去中心化 `CommandPipeline`（`apps/server/src/application/command-pipeline.ts`）：`run` / `runGroup` / `runBulkChunked`（`DEFAULT_BULK_CHUNK_SIZE = 50` + `setImmediate` 让出 + 外层 `PostCommitQueue` 合并一次 poke）；`pre-write-guards.ts` 承担 6 口 scope、属性 schema、内联 `#tag` 与 trustTier 校验，`post-commit.ts` 按 `(workspaceId, reason)` 合并 `sync.poke` 并保留 `reason`（`rest_write` 受限 Token 抑制不变）；
   - Drizzle Schema 清洁模块化于 `packages/db/src/schema/sqlite/*.ts`（8 个域模块由 `sqlite.ts` 统一导出：`workspace-auth`, `documents`, `entities-kernel`, `agent-collab`, `document-intel`, `sync-ops`, `extensions`, `work-items`）及 `packages/db/src/schema/auth-sqlite.ts`；
   - 数据库结构由已冻结 GA 基线迁移 `packages/db/drizzle/0000_enterprise_kernel.sql`（**64 张业务/内核/同步/认证表 + 5 个指导信任触发器**）、`0001_fts5.sql`（`search_fts` 10 列虚表 + `search_fts_rowid_map` 表）、`0002_index_jobs.sql`（`pending_index_jobs` 异步 FTS5 索引作业表）与已提交增量迁移 `0003_worker_jobs_and_fts_leases.sql`（`worker_jobs` 表 + `pending_index_jobs` 租约列）、`0004_query_indexes.sql`（3 个小写查询索引：`idx_entity_tags_ws_lower`、`idx_workspace_tags_ws_lower`、`idx_epi_ws_lower_text`）组成，共 **67 张常规表 + 1 张 FTS5 虚表（`search_fts`）**，由 `bun run check:drizzle-immutability` 强制不可变。

### 2.2 前端状态、工作台架构与多端适配

1. **统一客户端偏好存储（Zustand `inkade:preferences:v1`）**：驱动主题、强调色、纸张模式、排印密度与阅读设置，配合首屏防闪烁内联初始化与服务端同步。
2. **声明式表单、`@inkade/editor` 与独立子包**：
   - `@inkade/ui`（零 `@inkade/core`/`@inkade/sdk` 依赖）封装 Base UI + Tailwind v4 原语、14 个纯 Composite 与 10 套按需 CSS 皮肤 / 5 套语义图标包；
   - `@inkade/editor` 维持严格单向内部 DAG，并提供 `/core`, `/render`, `/composer`, `/template`, `/task-embed`, `/article`, `/outline`, `/reader`, `/katex-css` 子入口；其中 `@inkade/editor/task-embed` 为文章与公共分享提供实时双向勾选/委派状态胶囊的 ```` ```inkade-task ```` 卡片；KaTeX 样式加载器下沉至 `packages/editor/src/core/katex-css.ts`；
   - `@inkade/editor-host`（独立零路由嵌入式编辑宿主，依赖 `@inkade/core + @inkade/editor + @inkade/ui + @inkade/i18n`，零 SDK/apps）由 `packages/editor-host/vite.config.ts` 通过 `VIRTUAL_NOOP_TASK_EMBED` 隔离重型交互与日期选择器（严禁 `vendor-datepicker`），产出的 `packages/editor-host/dist`（`<= 8.50 MiB`）经全量 SHA-256 对账直接同步 `apps/mobile/assets/web-dist`；`packages/editor-host/src/bridge-contract.ts` 强制同源 `event.origin` 与无条件 `sessionToken`，冷启动 KaTeX 动态水合不进入静态启动闭包，`zod-jitless` 下沉 `packages/editor-host/src/`。
3. **路由工作台与 4 标签 Inspector**：
   - 主要工作区路由：`/daily`、`/tasks`（**List · Board · Agenda** + ICS 订阅）、`/projects` & `/projects/$projectId`（里程碑、项目任务、Owner-Attested 指导、自定义属性与讨论）、`/inbox`（**统一 4 桶队列**：`exceptions | digest | clips | snoozed`）、`/library` & `/spaces/$spaceId`（List · PowerTable · Grid · Board · Global Highlights Feed）、`/docs/new` & `/docs/$docId`、`/search`（仅承接已停用 `/ask` 与 `inkade://ask` 深链，重定向到 `/library` 检索面）、`/graph`、`/threads`、`/trash`、`/connect`、`/settings/$section`；
   - 文档详情 `DocumentInspectorPanel` 统一承载 **4 标签**（`outline` · `annotations` [统一 `entity_comments`] · `relations` [`entity_links` / 反向链接 / 关联实体] · `activity` [线程、审计、文档信息、附件与分享]）。

### 2.3 架构四视图（Stage C / D 收口终态）

| 视图 | 关键边界与单一事实源 | 守护机制 |
| :--- | :--- | :--- |
| **1. 模块与包依赖视图** | **18 Workspaces（13 packages + 5 apps）**：`L0 (@inkade/core [含零 Zod ./pure, ./protocol-lite, ./worker-safe] + @inkade/i18n)` → `L1.5 (@inkade/migration-core [仅依 @inkade/core])` | `L1 (@inkade/db | @inkade/sync-engine)` → `L2 (@inkade/sdk [零 Zod、零 @inkade/sync-engine] + @inkade/ade-kit + @inkade/cli)` → `L2.5 (@inkade/client-runtime [controllers/react/sync/replica/adapters])` → `L3 (@inkade/ui | @inkade/editor | @inkade/editor-host)` → `L4 (apps/*)`；`@inkade/core/pure` 取代物理拆出 `@inkade/contracts` 包（详见 `docs/TECH-STACK.md` ADR-013） | `.dependency-cruiser.cjs`、`check:deps`、`tsconfig.react-headless.json` |
| **2. 运行期数据流与客户端状态职责视图（`I6`）** | 服务端是最终确认态；客户端六类状态严格单一归属，无双源争夺：<br>• **Replica**（SQLite 副本表）：已确认远端副本<br>• **Outbox**（SQLite Outbox + `local_rpc_dedup`）：待提交变更意图<br>• **Projection**：由 Replica + Outbox 确定性派生<br>• **DraftSafety**（Web 单例 / Mobile）：未提交草稿与归属隔离<br>• **DocumentSession**：独占当前编辑与冲突状态机（已移除 `lastAckedServerVersionRef` 等重复镜像）<br>• **React Query Cache**：纯可重建视图缓存（非 RMW 读优先走 Replica-First，活跃/非活跃失效以 `SYNCED_ENTITY_CACHE_REGISTRY` 为单一事实源） | `SyncRuntimeCoordinator`（`apps-sync-via-runtime-coordinator`）、`projection-parity.test.ts`、`release:gate` `R3` |
| **3. 安全与服务端 Scope 下推视图** | `PrincipalResolver` 解析统一主体；`TokenScope`（`spaceIds` / `tagAllowlist` / `allowedEntityTypes` / `allowedTrustTiers` / `permission` / `denyHardDelete`）在 REST、`/mcp`、`/events`、Sync V4 `/api/v1/sync/*`、FTS5 `search_fts`、`RagIndexRepo` 向量检索与 `compileObjectQueryToSql`（空允许集 fail-closed 为 `0 = 1`）统一 SQL 下推 | `scope-pushdown.ts`、ESLint `server-routes-and-mcp-no-drizzle`、`check:mcp-ssot`、`permission-matrix.test.ts` |
| **4. 存储与多端部署视图** | 服务端 SQLite WAL + 冻结基线 `0000_enterprise_kernel.sql`（64 表）+ `0001_fts5.sql`（`search_fts_rowid_map` + `search_fts` 虚表）+ `0002_index_jobs.sql`（`pending_index_jobs`）+ 增量 `0003_worker_jobs_and_fts_leases.sql`（`worker_jobs`）+ `0004_query_indexes.sql`（3 索引），共 **67 张常规表 + 1 张虚表**；Web 端 Worker `@journeyapps/wa-sqlite`（`OPFSCoopSyncVFS` + 隐私模式 `IDBBatchAtomicVFS`）+ >1 MiB 外部 Blob 侧车 + SW `CacheStorage`；Mobile 端 `expo-sqlite` + 离线 `@inkade/editor-host`（`packages/editor-host/dist` → `apps/mobile/assets/web-dist`）；Desktop 端 Tauri v2 + `markdown-mirror.ts`（sha256/journal 校验，不另建可写 ledger，见 ADR-012）；Clipper 零 Zod `background.js` / `protocol-lite` 注入脚本 | `check:drizzle-immutability`、`check:orphans`、`check:fts-schema`、`verify:mobile-editor`、`check:artifacts`、`verify-bundles.ts` |

**Stage C/D 关键收敛里程碑**：
- **Stage C**：服务端通过 `0002_index_jobs.sql` 实现异步 FTS5 + I5 RYOW 并压降 RSS 平台；客户端限制 SQLite / QueryClient / Offscreen PDF Canvas 缓存；新增零 Zod `@inkade/core/pure` 子入口并将 `@inkade/sdk`（`.` / `./embed` / `./react`）与 `apps/clipper` `background.js` 从 Zod 与 `remark` 解耦。
- **Stage D / Slice 5.2 收口**：Web 收敛 DraftSafety 单例、移除 `lastAckedServerVersionRef` 并走 Replica-First 读路径；收敛 `jsonParseAs` 至 `2`、`asNeverEscapes` 至 `1`、必填化 `ArticleEditorHandle` 全部 13 个方法；在 Stage D 压降（`highComplexityFunctions: 20 -> 11`，`maxCyclomaticComplexity: 49 -> 40`）基础上经 Slice `5.2` 进一步锁定全仓函数 `CC <= 35`（`highComplexityFunctions: 0/0`、`maxCyclomaticComplexity: 35/35`、`highComplexityInlineCallbacks: 0/0` [max `34/35`]），退役 4 项噪声键与 `MAX_STRICT_NESTED_TERNARIES`（转为 report-only），并单调收紧 LCOV 覆盖率桶与变异靶标。

### 2.4 包依赖拓扑与目录地图

```text
packages/core         (零内部依赖、零 IO；导出 .、./pure、./contracts、./validators、./clipper-lite、./editor-lite、./protocol-lite、./worker-safe、./parity[test-only])
packages/i18n         (零内部依赖；i18next + react-i18next；zh-CN/en-US 对称)
packages/clipper-core (抽取 + Markdown + liquidjs；clipper 与 server 共用)
  ├── packages/db             (core + drizzle)
  ├── packages/migration-core (L1.5；仅依 core；跨端迁移拓扑/预检/对账编排)
  ├── packages/sync-engine    (core；导出 .、./sqlite-adapter、./browser [wa-sqlite])
  ├── packages/sdk            (L2；仅 core + eventsource-parser，零 sync-engine 依赖；. ./embed ./react)
  ├── packages/client-runtime (L2.5；core + sdk + sync-engine；controllers/react/sync/replica/adapters & SYNCED_ENTITY_CACHE_REGISTRY)
  ├── packages/ade-kit        (仅 core；不得引用 @inkade/sdk)
  ├── packages/cli            (core + sdk + ade-kit)
  ├── packages/ui             (i18n + Base UI + Tailwind v4 纯原语；不依赖 core/sdk)
  ├── packages/editor         (core + i18n + ui + tiptap + shiki + mermaid；含 ./katex-css、./task-embed 等子入口)
  └── packages/editor-host    (core + editor + ui + i18n；零 SDK/apps；dist 直接同步 apps/mobile/assets/web-dist)
        ├── apps/server     (core + clipper-core + db)
        ├── apps/web        (core + client-runtime + desktop + editor + editor-host + i18n + sdk + ui + ade-kit)
        ├── apps/desktop    (core + migration-core；Tauri v2 薄壳 + bridge)
        ├── apps/clipper    (core + clipper-core + editor 子路径 + i18n + sdk + ui)
        ├── apps/mobile     (core + client-runtime + migration-core + i18n + sdk)
        └── 外部宿主        (/mcp、Web embed、ade-kit + sdk / client-runtime)
```

`packages/*` 禁止 import `apps/*`。

- `packages/core`：`entity-registry.ts`、`query/`（统一查询编译器 `ObjectQueryAST -> SQLite SQL`、keyset 游标、`[custom:, custom;)`）、`sync/`（Sync V4 `protocolVersion=4`、`LOCAL_SYNC_STORAGE_VERSION=4`）、`contracts/parity/`（`@inkade/core/parity` 测试专用矩阵）与 `mcp/tools/*`。
- `packages/i18n`：`locales/{zh-CN,en-US}.ts` 单一文案源。
- `packages/db`：Drizzle 迁移、`InkadeDbKernel` + 领域 Stores、scope pushdown、FTS5。
- `packages/sync-engine`：统一 Web & Mobile SQLite 双区引擎（exports: `.`、`./sqlite-adapter`、`./browser`）；Outbox Zone（含 `local_rpc_dedup`）、Replica Zone（热列 + `local_replica_property_index` / `local_replica_tags` / `local_replica_fts` + `local_replica_fts_rowid_map`）、`@journeyapps/wa-sqlite` 分包同步 `wa-sqlite.wasm`（`OPFSCoopSyncVFS`）+ 隐私模式懒加载 `wa-sqlite-async.wasm`（`IDBBatchAtomicVFS`）、`ExternalBlobStorage` >1 MiB 侧车溢出（OPFS `inkade-blobs/${ns}/` / IDB `inkade-blobs-${ns}`）、SW `CacheStorage("inkade-att-${ns}")`、`memory-query-evaluator.ts`、D5 fail-closed 协议失配护栏、冲突与校验和。
- `packages/sdk`（L2）：纯 HTTP/SSE transport、`embed` 与轻量 `./react` provider/cache bounds（仅依赖 `@inkade/core` + `eventsource-parser`，**零 `@inkade/sync-engine` 依赖**）。
- `packages/migration-core`（L1.5）：仅依赖 `@inkade/core`，承载跨端迁移拓扑排序、checkpoint 校验、预检、计数对账与附件引用改写编排（供 Desktop / Mobile 共用）。
- `packages/client-runtime`（L2.5）：合流 `@inkade/core` + `@inkade/sdk` + `@inkade/sync-engine`，承载零 DOM `controllers/`（`session-lifecycle`、`object-replica`、`sync-runtime-coordinator`）、`queries/`、`mutations/`、`sync/`、`replica/`（含失效真源 `synced-entity-registry.ts` -> `SYNCED_ENTITY_CACHE_REGISTRY`）、`adapters/`、`sync-provider.tsx` 与 `realtime*.ts`（受 `tsconfig.react-headless.json` + `.dependency-cruiser.cjs` 约束）。
- `packages/ui`：`control-ui/`（canonical `control-ui.css` + `InkadeSkinBoundary`）、`appearance/`、`primitives/`、`composites/`、`icons/`（语义图标多包对称，由 `check:icons` 守护）、`vendor/skins/`。`data-skin` 仅作用于 app 子树，skin 对象不得含 `colorScheme`/`motion`。
- `packages/editor`：`article/`、`outline/`、`core/`（含 `katex-css.ts`）、`task-embed/`、`render/`；`@inkade/editor/*` 子路径按需加载。
- `packages/editor-host`：独立零路由嵌入式编辑器宿主（依赖 `core + editor + ui + i18n`，零 SDK/apps；产物 `packages/editor-host/dist` 直接同步 `apps/mobile/assets/web-dist`；安全加固 `src/bridge-contract.ts`、无条件 `sessionToken`、冷启动 KaTeX 动态水合）。
- `apps/server`：`routes/v1/**`（含 `routes/v1/objects.ts` 通用开放对象 REST）、`mcp/**`、`application/**`（`CommandPipeline` / `PostCommitQueue` / `pre-write-guards`）、`services/**`（`create-services.ts` 单组合根；`services/object/` 开放对象服务、`services/blob/processor-registry.ts` 无锁 `BlobProcessorRegistry`、单 SQL 零正文扫描隔离 GC）、`auth/**`、`realtime/**`。
- `apps/web` / `apps/clipper` / `apps/desktop` / `apps/mobile`：宿主壳；Clipper 注入脚本保持 lean（包体预算由 `apps/clipper/scripts/verify-bundles.ts` / `check:artifacts` 守护），本地页面共享 `@inkade/ui/appearance` 与语义图标包。

---

## 3. Enterprise Kernel V2 三层领域模型与数据库 Schema（67 张常规表 + `search_fts` 虚表）

所有内核实体强制从建表层携带 `workspace_id`，且所有支持标签、链接、评论、附件、自定义属性、分块检索与线程绑定的实体统一接入 `objects` 对象根（`id` 主键 + `UNIQUE(type_id, id)` 复合父键）；内置专表与零 DDL 的 `custom:*` 对象共享同一 Scope / FTS / 同步生命周期。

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

### Layer 2 · 统一对象根与多态横切内核层（`objects(type_id, id)` + 9 表 FK 级联）

`objects(id PRIMARY KEY, type_id, workspace_id, space_id, trust_tier, visibility, data_json, trashed_at, deleted_at, version, ...)` 升级自 `entity_roots`，以 `UNIQUE(type_id, id)` 作为多态父键；`documents` / `outline_nodes` / `tasks` / `projects` 以 `id REFERENCES objects(id) ON DELETE CASCADE` 挂接。基线 `0000_enterprise_kernel.sql` 内 9 张多态横切表（`entity_tags`、`entity_links`、`entity_comments`、`object_blobs`、`entity_property_index`、`entity_chunks`、`ade_thread_bindings`、`thread_wake_events`、`search_index`）及后续迁移新增的 `pending_index_jobs`（`0002_index_jobs.sql`）与 `worker_jobs`（`0003_worker_jobs_and_fts_leases.sql`）共 11 张表的外键 `(..., ...) REFERENCES objects(type_id, id)`（及 `entity_links` 的 `(src_type, src_id)`、`ade_thread_bindings`/`thread_wake_events` 的 `(target_type, target_id)`）统一强制声明 **`ON DELETE CASCADE`**，其中 10 张（含 `worker_jobs`）由静态/动态门禁 `bun run check:orphans` 执行真实 SQLite 删根后检查 `PRAGMA foreign_key_check = 0`。治理保护的 `object_types`（26 个内置类型种子 + 工作区 `custom:<slug>`，4-scope `entity_property_schemas` 为唯一字段源）驱动零 DDL 开放对象；`BlobBacked` 资产可直接以 `role: "primary"` 绑定 `object_blobs`，零伪伴随 `documents` 行：

| 表 / 实体 | 核心字段 | 设计意图 |
| :--- | :--- | :--- |
| `entity_tags` & `workspace_tags` | `(entity_type, entity_id, tag_key)`, `workspace_tags` (`color`, `icon`, `description`) | 统一全实体标签打标与 Workspace 级元标签管理（重命名联动站点由 `check:tag-sites` 静态审计） |
| `entity_links` | `id` (`lnk_*`), `src_{type,id,space_id}`, `dst_{type,id,space_id,unresolved_key}`, `relation_kind`, `anchor_json`, `reanchor_status` | 统一跨实体有向知识图谱与引用修复（`wikilink \| embeds \| blocks \| relates_to \| governs`） |
| `entity_comments` | `id` (`cmt_*`), `target_{type,id}`, `parent_id`, `root_id`, `anchor_kind`, `color`, `anchor_json`, `body_markdown`, `mention_binding_id`, `status`, `trust_tier` | **合并旧划线与评论域**：在单表内统一承载实体讨论（`entity`）、划词高亮批注（`text_quote`）、PDF 区域摘录（`pdf_region`）与结构化 `@agent` 唤醒锚点 |
| `object_blobs` & `blobs` & `blob_derivatives` & `pending_blob_unlinks` | `object_blobs` (`(object_type, object_id)` 绑定、`role`/`source`/`source_ref_id`、active partial unique)；`blobs` (`att_*` 内容寻址元数据 + 租约)；`blob_derivatives` (`bdv_*` 本地可重算派生，不入 Sync)；`pending_blob_unlinks` 隔离失败重试 | 物理-语义解耦：`draft -> live -> tombstone -> quarantine -> unlink`、单 SQL 零正文扫描隔离 GC 保护活跃/回收站对象与 cover/asset/lease；`BlobProcessorRegistry` 在 `kernel.withTx` 之外有界解析 PDF/图片/文本并只写闭集错误码 |
| `entity_property_schemas` & `entity_property_index` | `scope_type` (`workspace \| space \| project \| template`), `fields_json`; 派生索引 `value_{text,num,num_int,date,bool}` | 多实体强类型属性 Schema（`CHECK` 约束作用域合法性）与同步派生 EAV 查询索引（由 `bun run db:reindex:properties` 从主表重算，不走跨端 Sync） |
| `entity_chunks` & `chunk_embeddings` | `scope_root_{type,id}`, `space_id`, `trashed_at`, `trust_tier`, `heading_path`, `text`, `vector` | 向量语义召回分块表；直接携带冗余作用域与信任列以实现第 6 口 SQL Fail-Closed Scope Pushdown |

### Layer 3 · UDD 注册表、统一检索与支撑表

- **UDD 检索索引层（`search_index` + FTS5 `search_fts`）**：
  - `search_index` 通过 `(entity_type, entity_id)` 外键级联于 `objects(type_id, id)`，记录 `entity_key`、`scope_root_id`、`project_id`、`space_id`、`trust_tier` 与 `trashed_at`；
  - `search_fts`（`0001_fts5.sql`）使用 `unicode61` 分词器，包含 10 列与 **7 个 `UNINDEXED` 元数据列**（`entity_key`, `workspace_id`, `entity_type`, `entity_id`, `scope_root_id`, `space_id`, `entity_subtype`；检索列为 `title`, `body`, `tokens`），由 `bun run check:fts-schema` 守护 `MATCH` / `bm25` / `snippet` 合法列索引。
- **迁移目标种子身份**：`document_seed_identities` 由服务端播种时写入 `seed_key`、`seed_version` 与文档/大纲原始 SHA-256 指纹，任何正文、标题、标签、大纲节点或版本号变更都会让指纹永久失配；迁移预检仅据此区分 `truly_empty` / `pristine_seeded_only` / `has_user_content`，绝不按标题识别或删除用户文档。`INKADE_SKIP_SEED=true` 以结构-only 空库启动，供 `blank_remote` 直通。
- **审计、同步与支撑基础设施**：`document_revisions`、`audit_logs`（含 `audit_undo_payload_json` CHECK `<= 65536` 字节）、`document_templates`、`saved_views`、`context_packs`、`document_artifacts`、`document_assets`、`ade_thread_bindings`、`thread_wake_events`、`agent_briefing_jobs`、`agent_briefing_runs`、`bridge_sessions`、`document_triage`、`calendar_subscriptions`、`calendar_events_cache`、`sync_applied_mutations`、`sync_changelog`、`sync_client_id_aliases`、`sync_entity_checksums`、`sync_workspace_state`、`search_fts_rowid_map`（`0001_fts5.sql`）、`pending_index_jobs`（`0002_index_jobs.sql`）、`worker_jobs`（`0003_worker_jobs_and_fts_leases.sql`）等共 **67 张常规 SQLite 表**（含 Better Auth 认证表 `users`, `sessions`, `accounts`, `verifications`；另加 `search_fts` 虚表及 `0004_query_indexes.sql` 的 3 个小写查询索引）。

---

## 4. Sync V4 断代协议、统一查询编译器与多端状态机

同步引擎 wire 协议已演进为 **Breaking Sync V4**：硬拒绝任何 V1/V2/V3 握手（`SYNC_MIN_PROTOCOL_VERSION = 4`、`SYNC_MAX_PROTOCOL_VERSION = 4`、`SYNC_SCHEMA_VERSION = 4`、`PROTOCOL_LITE_SYNC_PROTOCOL_VERSION = 4`），客户端请求与服务端响应严格绑定 `protocolVersion: 4`；自 `B9e` 起本地持久化版本已正式切换为 **`LOCAL_SYNC_STORAGE_VERSION = 4`**（`LEGACY_LOCAL_SYNC_STORAGE_VERSION = 3` 与 `LEGACY_WIRE_PROTOCOL_VERSION = 3` 冻结留存至 GA+1，供五端单向一次性 `v3 -> v4` 原子迁移器使用）。本地读取启用严格 v4 校验：可重建副本（`replica-reader-primitives.ts`）拒绝缺显式 null 键/非法领域值的旧行并上报去重诊断，不可重建存储（Outbox / Tab RPC / Fence / Drafts / Clipper queue）严格 fail-closed 并保留逃生导出。Drizzle 基线（`0000_enterprise_kernel.sql`、`0001_fts5.sql`、`0002_index_jobs.sql`、`meta/0000_snapshot.json`）自 `B9e` 起永久冻结，仅允许末尾追加连续 `idx >= 3` 增量迁移（现已提交 `0003_worker_jobs_and_fts_leases.sql` 与 `0004_query_indexes.sql`，由 `bun run check:drizzle-immutability` CI 门禁守护）；GA 后 Sync 线协议维护 `[N-1, N]` 兼容窗口（`< N-1` 仍走 D5 fail-closed）。全工作区 ZIP 导出必含 `_inkade/backup-manifest.json`（`manifestVersion`、`syncProtocolVersion`、`dbSchemaJournalIdx`、`exportedAt`、`completeness`），导入校验版本与完整性并拒绝静默降级。`SyncPushMutationResult` 采用五分支判别联合（`rejected` 严禁携带 `entity`/`idempotentReplay`），`SyncPushResponse.workspaceSchemaVersion` 与 `SyncPullEntityRecord.spaceId: SpaceId | null` 均为必填，`SyncPullResponse` 按 `rebootstrapRequired` 判别并显式返回 `bootstrapStartSeq: number | null`；客户端由引擎四阶段 Zod-free 双向校验与主线程 `sdk-transport.ts` 响应 schema 双层守护。全部写操作收敛为 **7 大判别操作家族**（`SyncMutationOp`：`object.upsert`、`object.patch`、`object.lifecycle`、`relation.mutate`、`prose.patch`、`outline.batch`、`daily.append`），由 `SYNC_PROTECTED_SERVER_FIELDS`（21 个服务端主权字段）在 Schema 与 Push 服务层双重拦截。当结构注册表哈希（`entityTypeManifestHash`）失配时下发 `"manifest_mismatch"` 触发干净重水合；而动态 `custom:*` `object_type` DDL 仅推进 `workspaceSchemaVersion`（`sync_workspace_state.schema_version`），不重置客户端副本。

### 4.1 27 类实体分级（18 Class A / 8 Class B / 1 Derived）

| 同步分级 | 实体集合（来自 `ENTITY_REGISTRY`） | 同步与迁移策略 |
| :--- | :--- | :--- |
| **Class A (18 类)** | `workspace`, `object_type`, `space`, `workflow_state`, `project`, `project_milestone`, `document`, `outline_node`, `task`, `entity_tag`, `entity_comment`, `entity_link`, `object_blob`, `entity_property_schema`, `document_template`, `saved_view`, `workspace_tag`, `user_preferences` | 双向 Bootstrap / Delta / Push 全量同步，支持离线变更队列（注：ZIP 导入/导出独立契约保留 `"entity_attachment"`）；Desktop 端迁移按 Dependency Tier 0–6 拓扑落库并严格行数对齐 |
| **Class B (8 类)** | `attachment_meta`, `document_asset`, `document_artifact`, `thread_binding`, `calendar_event`, `context_pack`, `task_reminder`, `focus_session` | 按作用域下发至客户端只读副本或单向按需同步（其中 `attachment_meta`, `document_asset`, `document_artifact`, `task_reminder` 参与 Desktop `STRICT_CLASS_B_TYPES` 严格数量对账） |
| **Derived (1 类)** | `entity_property_index` | 严禁进入 Sync 账本；服务端与 SQLite 副本在实体写入或同批 schema/space 漂移后本地重算（服务端 `db:reindex:properties`，副本 `local_replica_property_index`） |

### 4.2 Mode C CVR、6 列别名隔离、D5 永久失配护栏与 12 不变量 TLA+

1. **Mode C CVR 泛化根切片（`cvrRoots.roots[]`）**：统一覆盖 `ENTITY_REGISTRY` 中声明 `cvrRoot: true` 的 4 类内置范围根（`space`, `project`, `document`, `task`）与动态 `custom:*` 根，确保 Scoped Token 权限收窄或跨空间移动后精准清理下属子实体。
2. **`groupId` 原子变更组、6 列多设备别名隔离与 `assignedFields` 回写**：
   - `SyncMutationEnvelope.groupId` 在服务端同事务按依赖拓扑落库或整组回滚；离线新建实体的服务端临时 ID 映射表 `sync_client_id_aliases` 按 **`(workspace_id, principal_key, device_client_id, scope_hash, entity_type, client_entity_id)` 6 列复合主键**隔离，杜绝跨账号/跨设备/跨 Scope 别名串扰；
   - 离线新建 `Task` 等由服务端在 Push 事务内分配单调序号与 `task_key`，经 `SyncPushMutationResult.assignedFields` 回写本地副本。
3. **D5 永久 Fail-Closed 协议失配护栏与 12 不变量形式化证明**：
   - 启动阶段由 `protocol-mismatch-guard.ts` 跨活跃与非活跃持久化命名空间扫描旧 V1/V2 未推送突变、未解决冲突、未提交草稿及待传 blob，发现脏状态或未认证旧版本即永久 fail-closed 阻断写入/同步，暴露逃生包导出（`exportAllNamespaceEscapeBundles`）与显式确认清理重置，严禁静默 `LEGACY_OP_DROPPED` 死信丢数据（仅已排空无脏数据的旧版本可抛弃副本自动重置副本区）；
   - `.agents/skills/verify-sync-protocol/spec/SyncProtocol.{tla,cfg}` 使用 TLA+ / TLC 形式化证明 **12 条永久不变量**（覆盖 Epoch/Scope Bootstrap 防漏、Push 不掩盖 Epoch 轮换、Watermark 单调、Bootstrap Gap 防漏、CVR 4+`custom:item` 根防漏、`manifest_mismatch` 不可绕过、动态 `object_type` 不引发重置死循环及 Tag/Trust 收窄撤回），保证零违例。

### 4.3 统一查询编译器与 SQLite 副本索引

- **`ObjectQueryAST -> SQLite SQL` 单一编译管线（`packages/core/src/query/{ast,compiler,compiler-clauses,operator-matrix}.ts`）**：统一服务服务端（`"server"`：`documents` / `tasks` / `objects`）与客户端 SQLite 副本（`"replica"`：`local_replica_entities`）。编译器强制必填 `scopeFilter`（空允许集 fail-closed 为 `0 = 1`）、全量 `?` 参数绑定、禁 `offset` 仅允许 keyset 游标（`encodeObjectQueryCursor` / `decodeObjectQueryCursor`）、`custom:*` 编译为 `[custom:, custom;)` 半开区间 B-Tree 范围查找，并通过 `OPERATOR_INDEX_MATRIX` 严格区分 `O(log N)` 索引操作符与有界扫描 `contains`（`MAX_IN_OPERATOR_PARAMS = 500`）。
- **SQLite 副本热列、派生索引与黄金对等（`packages/sync-engine/src/sqlite/` & `memory-query-evaluator.ts`）**：`local_replica_entities` 物化热查询列与复合覆盖索引（`idx_lre_*`），同步维护 **`local_replica_property_index`**、**`local_replica_tags`**（支持 `custom:*` `lastIndexOf(":")` 清理与 400 键分块删除，同批 schema/space 变更后自动重算早期实体）以及 **`local_replica_fts_rowid_map`**（O(1) FTS5 文档映射），并与 `MemoryReplicaStore.queryEntitiesByAst` 保持排序、空值与游标黄金对等。
- **Web & Mobile 统一客户端 SQLite 双区架构（`packages/sync-engine` + `apps/web/src/lib/sync-runtime/`）**：
  - 统一导出口收敛为 `.`（纯引擎核心 + 内存参考实现）、`./sqlite-adapter`（零浏览器/零 WASM 依赖的统一 SQLite Outbox/Replica/FTS5 适配器，由 Mobile `expo-sqlite` 与 Web Worker 共用）与 `./browser`（浏览器 Worker/VFS/Leader RPC/外部 Blob/诊断层）；物理退役 `./idb`、`./worker`、`dexie`、`minisearch` 与 `fake-indexeddb`。
  - **分包 WASM + 零 COOP/COEP 策略（`wa-sqlite-backend.ts` & `apps/web/vite.config.ts`）**：基于 `@journeyapps/wa-sqlite@2.0.11`（MIT），Web 端默认在 Dedicated Worker（`apps/web/src/lib/sync-sqlite.worker.ts` + `BrowserSqliteExecutor`）加载同步 `wa-sqlite.wasm` + `OPFSCoopSyncVFS`（`inkade-sync-${ns}.sqlite`，`journal_mode = DELETE`、`auto_vacuum = INCREMENTAL`、`foreign_keys = ON`、`temp_store = MEMORY`、`cache_size = -8000`、`synchronous = NORMAL`），不依赖 `SharedArrayBuffer`，从而保持**零 COOP/COEP 响应头**；当 OPFS 同步句柄探针不可用、处于隐私模式或抛出 `SecurityError`/`NotAllowedError` 时，按需懒加载异步 `wa-sqlite-async.wasm` + `IDBBatchAtomicVFS`（`inkade-idb-${ns}`），并通过 `vite.config.ts` `globIgnores` 将异步 WASM 排除出 SW 预缓存清单。
  - **>1 MiB 外部 Blob 侧车溢出（`SqliteOutboxStore` + `ExternalBlobStorage`）**：`local_pending_blobs` 对超过 `DEFAULT_EXTERNAL_BLOB_SPILLOVER_BYTES = 1 MiB`（`1_048_576` B）的待传附件在 SQLite 行仅保留元数据与 `blob_storage_ref`（`bytes_blob` 置零），实体载荷按当前 VFS 模式写入 OPFS 侧车目录 `inkade-blobs/${ns}/${attachmentId}`（`opfs:...`）或 IDB 侧车库 `inkade-blobs-${ns}`（`idb:...`），清理后执行 `PRAGMA incremental_vacuum` 回收空闲页。
  - **多标签 Leader RPC 幂等去重与 `bfcache` 生命周期（`WebLocksLeaderElector` + `BrowserTabRpcHost/Client` + `local_rpc_dedup`）**：通过 Web Locks（`inkade_sync_leader_${ns}`）+ `BroadcastChannel` 选主，Follower 写入统一经 `BrowserTabRpcClient` 携带 `requestId` 与 `sessionGeneration` 转发至 Leader，在 Outbox Zone **`local_rpc_dedup`** 表中原子执行并落账（`runWithRpcDedup`，默认 5 分钟窗口 + `local_outbox_meta` 单调 `rpc_dedup_pruned_before_ms` 截断水位），在 Leader 切换/重连重放时零重复提交并 fail-closed 拦截过期/旧代际请求（`RPC_REQUEST_EXPIRED` / `RPC_STALE_GENERATION`）；`pagehide`/`pageshow` 自动释放与重开 OPFS/RPC 句柄以兼容 `bfcache`。
  - **SW `CacheStorage` 离线附件链路（`apps/web/src/sw.ts` + `lib/sw-helpers.ts` + `lib/attachment-resolver.ts`）**：离线暂存附件经 `stageOfflineImageAttachment` 写入 Outbox 的同时镜像缓存至按命名空间隔离的 `CacheStorage("inkade-att-${ns}")`（强制附加 `X-Content-Type-Options: nosniff` 与 `Content-Security-Policy: sandbox`）；SW 拦截 `/api/v1/attachments/:id/download` 优先命中当前命名空间桶（`404 + X-Inkade-Attachment-Status: uploading` 不缓存，命中 `200` 在线响应同步回填），并在孤儿 GC 淘汰时同步清除对应缓存条目。

### 4.4 `@inkade/client-runtime` 零 DOM 生命周期控制器与多端隔离擦除

`@inkade/sdk`（L2）保持纯 HTTP/SSE、轻量 React provider 与 **`DraftSafetyController`**（`packages/sdk/src/controllers/draft-safety.ts`，由 `packages/sdk/src/index.ts` 导出；**零 `@inkade/sync-engine` 依赖**，已退役旧 `@inkade/sdk/offline`，重试状态码判定收敛至 `packages/sdk/src/errors.ts` `isRetryableOfflineStatus`，受 `.dependency-cruiser.cjs` `sdk-controllers-zero-dom-and-native` 守护）；其余运行时/同步生命周期控制器现收敛于 **`@inkade/client-runtime`（L2.5，`packages/client-runtime/src/controllers/`）**，由 `tsconfig.react-headless.json` 与 `.dependency-cruiser.cjs`（`client-runtime-controllers-zero-dom-and-native`）双重守护零 DOM / 零 RN / 零重量级存储库：

1. **四类零 DOM 生命周期控制器（`@inkade/sdk` `draft-safety.ts` + `@inkade/client-runtime` `controllers/{session-lifecycle,object-replica,sync-runtime-coordinator}.ts`）**：
   - **`SessionLifecycleController`（`packages/client-runtime/src/controllers/session-lifecycle.ts`，`sessionGeneration` 代际栅栏与物理擦除）**：以单调递增 `generation` 与持久化 `PersistedGenerationFence` 阻断休眠标签/旧会话的滞后写入及共享协调不可用时的非隔离写入；通过 `beginVoluntaryExit` / `completeVoluntaryExit`（含写入冻结、二次风险重检与经校验备份导出 `exportVerifiedBackup`）与 `handleAuthEvent` 强制吊销擦除，仅隔离纯本地 `local_standalone` 个人草稿供 `exportIsolatedPersonalDraftsZip` 逃生恢复，物理销毁受管控命名空间并记录 `quarantinedNamespaces` 与 `cleanup_failed` 重试围栏。
   - **`DraftSafetyController`（`packages/sdk/src/controllers/draft-safety.ts`，挂起刷盘与崩溃草稿恢复）**：保留在 `@inkade/sdk`（受 `sdk-controllers-zero-dom-and-native` 守护），以 `dirtyRevision` / `acknowledgedRevision` / `clearedRevision` 单调版本状态机追踪草稿，支持防抖写入、平台挂起/退出事件（`handlePlatformSuspend` 覆盖 `pagehide` / `visibilitychange` / `app_background` / `app_inactive` 与 `sign_out`）去重刷盘（`flushNow` / `flushEntityNow`），以及重启后 `recoverDraft` / `recoverAllDrafts` / `resolveRecoveredDraft` 恢复闭环。
   - **`ObjectReplicaController` & `SyncRuntimeCoordinator`（`packages/client-runtime/src/controllers/{object-replica,sync-runtime-coordinator}.ts`，遥测快照、作用域失效与 Store 协调）**：`ObjectReplicaController` 维护引用稳定的缓存快照 `ObjectReplicaSnapshot`（`cachedSnapshot`），仅保留零 DOM 遥测职责：从 outbox 别名与冲突状态收敛 `canonicalRedirects` / 冲突追踪（`syncFromOutboxState` / `recordConflict` / `resolveConflict`），并由 `handleSyncEngineState` / `handleReplicaChange` 驱动 `InvalidationSink` 的作用域查询失效；不再承载乐观创建、待推叠层读视图或规范 ID 结算等业务状态（`optimisticCreate` / `settleCanonicalId` / `rollbackOptimistic` / `applyPendingOverlay` / `readEntityWithOverlay` 已物理删除），并禁用 `Object.setPrototypeOf` 原型改写，改由 `SyncRuntimeCoordinator` 显式类型化委托全部必需与可选 Store 方法（`apps/{web,mobile}` 禁止绕过 `SyncRuntimeCoordinator` 直连 `ObjectReplicaController`）。
2. **Mobile 原生 `InkadeOfflineShellModule.releaseSqliteDbPath()` 5 步拆解（`apps/mobile/src/storage/sync-sqlite-store.ts` `deleteMobileSyncNamespacePhysically` + `InkadeOfflineShellModule.{swift,kt}`）**：
   - **Step 1**：`await releaseNativeSqlitePathForTeardown()` 递增 `nativePathGeneration` 栅栏滞后 `configure`，并串行调用原生 `releaseSqliteDbPath()` 释放 iOS `WKURLSchemeHandler` / Android `WebViewAssetLoader` 持有的只读 `sqliteDbPath` 句柄引用；
   - **Step 2**：`interruptSync()` 中断注册在目标命名空间上的活跃同步引擎；
   - **Step 3**：`settleInFlight()` 等待在途 `expo-sqlite` 查询/排他事务队列及同步循环彻底落定；
   - **Step 4**：`closeAsync()` 干净关闭数据库句柄（删前严禁执行 `VACUUM` 或 `PRAGMA secure_delete`）；
   - **Step 5**：`SQLite.deleteDatabaseAsync(dbName)` 物理删除主库并调用原生 `verifySqliteDatabaseFilesRemoved()` 校验 `.db` / `.db-wal` / `.db-shm` 全部清除后，方更新持久化命名空间注册表。
3. **Web `SyncNamespaceRegistry` 冷启动修复（`apps/web/src/lib/sync-runtime/{env-and-namespace,web-session-lifecycle}.ts`、`sync-session-purge.ts`、`AuthGate.tsx`）**：
   - 未取得已验证 `workspaceId`/`principalId` 的冷启动、账号切换窗口或过期会话，`resolveRuntimeNamespace` 严禁继承 `SyncNamespaceRegistry.getLastActiveNamespace()`，一律隔离至 `anonymous` 命名空间；
   - `AuthGate` 挂载即执行 `reconcileWebPersistedFenceOnBoot()` 补完上次中断的清理重试；即使在 `WebSyncProvider` 尚未挂载前收到确认吊销，`invokeRegisteredWebSyncSessionPurge` / `purgeWebSessionsFenced` 亦直接联合 `SyncNamespaceRegistry`（已知/末次活跃命名空间，含冷态 `tok:<16hex>` 哈希匹配）与持久化围栏隔离集合，经 `destroyBrowserNamespaceStorage` 与 `deleteNamespaceStoragePhysicallyWeb` 物理擦除 OPFS 主库及 `-wal`/`-shm`/`-journal` 文件、OPFS 外部 Blob 目录 `inkade-blobs/${ns}/`、IDB VFS/Blob 数据库（`inkade-idb-${ns}` / `inkade-blobs-${ns}`）、SW `CacheStorage("inkade-att-${ns}")`（`INKADE_SW_PURGE_NAMESPACE`）与 `inkade:sync:*` sidecar 键，并自动注销 `window.__INKADE_SYNC_DIAGNOSTICS__`。

### 4.5 Foundation V3 演进终态（V3.1 → V3.5 全部落地）

- **V3.1 · Kernel + CommandPipeline**（`d7fdeb95`）：33 个 `.port.ts` 与 7 层 `wiring/` 退役，`@inkade/db` 收敛为 concrete `InkadeDbKernel` + 领域聚合 Stores（现扩展为 **8 个**：新增 `workerJobs`）；REST / `/mcp` / Import Hub / Sync Push / Briefing / Calendar / Ingest / PDF / AuditRollback 全部写入收敛到 `apps/server/src/application/command-pipeline.ts`（无锁 `prepare` + 短事务 `commit` + 保留 `reason` 的 `PostCommitQueue`），`deadExports` 清零。
- **V3.1.1 · 副作用与事务卫生**（`bd4772ac`）：`PostCommitQueue.discard()` 防复活守卫与统一 `mergeFrom()` 阶段语义、内层回滚后外层重绑仍可下载原字节、正文/章节/大纲认领与写入同生共死、同步正文准备锁外执行并在锁内复核重放/别名/版本/权限。
- **V3.2 · 开放对象与内容寻址 Blob**（`573fd4a6`）：`entity_roots` 升级为 `objects` + `object_types`（27 类：18 Class A + 8 Class B + 1 Derived，零 DDL `custom:*` 与 `[custom:, custom;)` 区间查询）；物理 `blobs` / `blob_derivatives` / `object_blobs` / `pending_blob_unlinks` 与单 SQL 零正文扫描隔离 GC（保护活跃与可恢复回收站对象）；9 张多态表由 `objects(type_id,id)` 复合 FK `ON DELETE CASCADE`，`PRAGMA foreign_key_check=0`，`BlobProcessorRegistry` 严格锁外有界执行。
- **V3.3 · Sync V3 + 统一查询编译器 + 12 不变量 TLC**（`740ca554`）：`protocolVersion=3`、7 大判别操作家族（`object.{upsert,patch,lifecycle}` / `relation.mutate` / `prose.patch` / `outline.batch` / `daily.append`）、21 个受保护服务端字段、6 列 `sync_client_id_aliases` 隔离、Mode C `cvrRoots.roots[]`、64 桶校验和与 `workspaceSchemaVersion`、D5 永久 fail-closed 协议失配护栏；`ObjectQueryAST -> SQLite SQL` 单一编译器强制 `scopeFilter` 与 keyset 游标；`SyncProtocol.tla` 12 条永久不变量 TLC 0 违例。
- **V3.4a · 零 DOM SDK 控制器**（`b7aa0434`）：`@inkade/sdk/offline` 退役；`SessionLifecycleController` / `DraftSafetyController` / `ObjectReplicaController` 平台中立落地，受 `tsconfig.react-headless.json` 与 `.dependency-cruiser.cjs` `sdk-controllers-zero-dom-and-native` 守护；Web/Mobile 对称登出与隔离擦除。
- **V3.4b · `@journeyapps/wa-sqlite@2.0.11` 统一 Web/Mobile SQLite**（`09d7ebd7`）：Web 实际存储选型已落地为统一 SQLite（Dedicated Worker + `OPFSCoopSyncVFS` + 隐私模式懒加载 `wa-sqlite-async.wasm`/`IDBBatchAtomicVFS` + 零 COOP/COEP + >1 MiB 外部 Blob 侧车溢出 + Web Locks Leader RPC + `local_rpc_dedup` + SW `CacheStorage`）；`./idb`、`./worker`、Dexie、MiniSearch、fake-indexeddb 全部物理退役；Web 与 Mobile 共用 `@inkade/sync-engine/sqlite-adapter` 双区 schema。
- **V3.5 · 独立 `@inkade/editor-host` 与硬化质量门禁**：`packages/editor-host`（`@inkade/editor-host`，依赖 `core + editor + ui + i18n`，零 SDK/apps）承接移动离线编辑器，产物 `packages/editor-host/dist` 直接同步 `apps/mobile/assets/web-dist`；`bridge-contract.ts` 强制同源 `event.origin` + 无条件 `sessionToken` + 冷启动 KaTeX 动态水合；覆盖/变异桶支持 `retired: true` + `replacedBy` 等强替代校验与 CI `--ci-auto` / `--require-distinct-base` 防自比基线；`HEALTH_RATCHET_CEILINGS` 按 ~5% headroom 收紧（`silentCatches 213 -> 201`）。

#### `@inkade/sdk` 通用 HTTP/SSE Transport 运行时响应校验边界（`ARCH-PLAN.md` §8）

- **已做运行时校验**：`resources/bootstrap.ts`（`parseAuthEmailSessionResponse` 零 Zod 严格结构校验）、`resources/ai.ts`（`parseAiSseEvent` 校验顶层 plain record 与非空 `type`，payload 内部字段未校验）、`resources/sync.ts` 搭配 `@inkade/sync-engine`（Sync V4 协议/manifest/op 双层校验）。
- **未做运行时校验（不伪称全量响应校验）**：`http-transport.ts` 中的 `readResponseJsonWithDeadline`（`JSON.parse(...) as T`，仅保证 deadline/abort 与 JSON 语法）、`requestJson` / `requestContract`（透传至各通用 REST 资源方法，依赖服务端契约测试与 TypeScript 编译期类型）及错误体尽力提取（仅读取结构化错误信封字段）。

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

### 5.3 Streamable HTTP `/mcp` V2.5（40 工具 × 10 Toolsets × 5 Profiles × 7 资源端点 × 3 Prompts）

- **工具总量严格封顶**：共 **40 个**高内聚工具（由 `check:mcp-ssot` 硬封顶 `<= 42`，且支持 Zod `inputSchema` refined union 校验与 MCP `outputSchema` / `structuredContent`），只读 Token 经 `selectVisibleMcpTools` 仅暴露 **18 个只读工具**，越权 `tools/call` 二次拦截记录审计。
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
| **模式 A · 纯 MCP + SSE** | Cursor / Claude Code / Codex / OpenCode / Pi / Zed 等 | `POST /mcp?toolsets=...` + `ProjectScopeRule` + `GET /api/v1/events` + `@inkade/cli` | MCP V2.5（40 工具、Scope 动态裁剪 + 10 Toolsets / 5 Profiles、`outputSchema`、`discover_schema`、`manage_object_type` / `manage_object`）；`inkade.wake.v2` 防环唤醒；12 变体 `InkadeEventPayloadMap` 实时推流 |
| **模式 B · Web iframe / WebView** | 支持嵌入 Web 面板的桌面或云端 ADE | `apps/web` `?embed=1` + `embedTicket` + `inkade.embed.v1` + `@inkade/sdk/embed` | 双阶段来源锁定（`document.referrer` + 首个合法 `host.hello`）；4 标签 `DocumentInspectorPanel` 抽屉；`allowedEntityTypes` 与 `CSP frame-ancestors` 严格隔离 |
| **模式 C · 无 DOM 原生端与 Headless Kit** | React Native、终端 TUI、后台 Daemon / CLI | `@inkade/sdk` (`.`, `./embed`, `./react`，零 `sync-engine`) + `@inkade/client-runtime` (`.`/`./controllers`) + `@inkade/sync-engine` (`.`, `./sqlite-adapter`, `./browser`) + `@inkade/ade-kit` | `tsconfig.react-headless.json` 与 `sdk-controllers-zero-dom-and-native` 零 DOM 强验证；Typed Local-First V4 Sync 与双轨任务委派 Hooks |

---

## 7. 开放生态与多端部署演进

技术选型细节见 [`docs/TECH-STACK.md`](./TECH-STACK.md)，工程标准与 21 项静态防回潮门禁见 [`docs/DEVELOPMENT-STANDARDS.md`](./DEVELOPMENT-STANDARDS.md)，自托管与部署方案见 [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md)，Native-First 移动端架构见 [`docs/MOBILE-ARCHITECTURE.md`](./MOBILE-ARCHITECTURE.md)。

单仓原生涵盖 `apps/server`（SQLite WAL + FTS5 + `0002_index_jobs.sql` + `0003_worker_jobs_and_fts_leases.sql` + `0004_query_indexes.sql` + Enterprise Kernel V2 + `/api/v1/sync/*` V4）、`apps/web`（React 19 PWA + Web Worker `@journeyapps/wa-sqlite` [`OPFSCoopSyncVFS` / `IDBBatchAtomicVFS`] + SW `CacheStorage("inkade-att-${ns}")` + 全部一等任务/项目/图谱/Ask AI 工作台）、`apps/clipper`（MV3 严控注入脚本边界、零 Zod `background.js` 与 `@inkade/core/protocol-lite`）、`apps/desktop`（Tauri v2 + Sidecar + `markdown-mirror.ts` 严格校验镜像 + 18 Class A 全拓扑迁移对账引擎）与 `apps/mobile`（Native-First React Native + 一等 `/tasks` & 只读 `NativeProjectsList` + `expo-sqlite` V4 + `@inkade/editor-host` 产物 `packages/editor-host/dist` 直接同步 `apps/mobile/assets/web-dist`，`7.00 MiB advisory / 8.50 MiB hard ceiling`）。
