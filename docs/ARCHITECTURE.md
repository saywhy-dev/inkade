# Inkade 长期整体架构设计（Architecture Blueprint）

> 目标：打造一个**纯 MIT / 宽松开源协议、全栈 TypeScript、面向多 ADE 生态（Claude Code / Codex / Cursor / OpenCode / MCP Agents）的跨平台个人与通用知识中枢**——同时承载「每日大纲与会话派发」与「Agent 长文调研报告沉浸式文章阅读」两大核心体验，并支持从个人零配置单机自托管平滑演进到多租户云托管。

---

## 1. 产品定位与不可妥协的架构原则

### 1.1 我们解决什么断层？

当前 AI 编程与研究工作流存在两个割裂世界：
1. **IDE / ADE 内置笔记**：离会话极近、context switch 极低，但数据锁死在单一工具内部，缺少网页剪藏入口，也缺少结构化长文调研知识库。
2. **传统多端笔记与知识库**：要么协议受限（AGPL/BSL/闭源），要么只暴露被动 MCP 工具，缺少常驻大纲工作台、条目级「一键转会话」以及会话状态双向同步。

**Inkade 的定位**：数据与权限中立的笔记底座 + 一等公民的 ADE 会话总线 + 宿主中立的开放集成协议。

### 1.2 五条架构铁律

1. **纯宽松开源栈（MIT / Apache-2.0 / BSD / ISC / CC0-1.0）**：核心代码与所有传递依赖禁止引入 AGPL/GPL/BSL，并由自动化 `bun run check:licenses` 门禁守护。
2. **双引擎内容模型，杜绝人写与 Agent 写互毁**：
   - `outline`（每日大纲）：基于稳定 `nodeId` 与 `fractional-indexing` 的节点树，按节点增量操作，绝不整篇覆盖，保证绑定在任意条目上的 ADE 会话永不断链；
   - `article` / `clip`（调研报告 & 网页剪藏）：以干净 Markdown + Heading 锚点为核心，基于 `remark` AST 偏移量做章节级 Patch，并自动生成完整版本历史与行级 Diff。
3. **服务端硬执行 Scoped 权限**：按 `Space`（支持子空间继承）、`Tag`（文档级操作严格校验）、`DocumentKind` 与权限级别（`read | append | write | admin` + 默认 `denyHardDelete`）在服务端强校验，REST、`/mcp`、FTS5 搜索与 SSE 订阅共用同一套授权核心。
4. **全栈 TypeScript 单仓单一真相源**：`packages/core` 定义全部领域契约（纯类型/Schema `types/` 契约层，严禁在 `types/` 内混入运行时函数）、名义 Branded IDs（`ids.ts` 共 40 个 `ID_PREFIXES`，含多工作区邀请 `winv_*`）、多工作区 RBAC 权限映射（`WorkspaceRole` / `resolveScopeForWorkspaceRole` / `assertWorkspaceRole`）、**10 大业务域纯投影规则（`projections/*`：Inbox 4 桶、Library/Daily/Task 投影、搜索结果融合）**、**11 变体判别联合 `InkadeEvent`（`events.ts`：泛型 `entity.changed` + 10 个专项实时事件）**、单一来源 **MCP V2 契约层（`mcp/{tools/*,toolsets,schemas,instructions}.ts`：36 个高内聚工具、`outputSchema`、`McpToolset` 分片、全局 `INKADE_MCP_INSTRUCTIONS` 与 3 个内置 Prompts）**、统一阅读排版常量与外观纯逻辑（`preferences.ts` / `theme/appearance-tokens.ts`）、Bridge v2 协议、Zod Schema-First 校验（`z.input` / `z.output`）、Markdown/Diff/排序纯算法与权限判定逻辑，后端、Web、移动端、剪藏扩展及外部 ADE 插件共享同一套强类型协议。
5. **五层严格单向共享与多端收敛**：`L0 (@inkade/core + @inkade/i18n)` → `L1 (@inkade/sync-engine -> @inkade/sdk)` → `L2 (@inkade/sdk/react 零 DOM 单轨 Local-First Hooks & 跨端控制器)` → `L3 (@inkade/editor 稳定 ArticleEditorHandle / @inkade/ui 按需皮肤 / 独立轻量 dist-mobile-editor <=7 MiB)` → `L4 (apps/web SaaS + Desktop Tauri + PWA + Embed / apps/mobile Native-First + 2026 Liquid Craft 单 HTTP 传输栈 / apps/clipper MV3)`；彻底消除 `sdk <-> sync-engine` 双向依赖、僵尸 RPC 与双轨写路径。

---

## 2. 系统总体分层与依赖方向

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  L4 Surfaces (apps/)                 │  Open Host & External Adapters   │
│  • apps/web     (SaaS + Embed + PWA) │  • Mode A: Pure /mcp + SSE + CLI │
│  • apps/desktop (Tauri v2 thin shell)│  • Mode B: Web iframe ?embed=1   │
│  • apps/clipper (MIT MV3 Clipper)    │           + @inkade/sdk/embed    │
│  • apps/mobile  (Native-First RN +   │  • Mode C: Zero-DOM @inkade/sdk  │
│      2026 Liquid Craft + 唯一轻量    │           /react + @inkade/ade-kit│
│      dist-mobile-editor WebView)     │                                  │
└──────────────────┬───────────────────┴──────────────────┬───────────────┘
                   │                                      │
                   ▼                                      ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  L2–L3 Shared Client, UI & Editor Layer (严格单向 DAG，0/0/0 模块健康)   │
│  • packages/clipper-core (defuddle + turndown + liquidjs shared core)   │
│  • packages/editor  (Tiptap ArticleEditorHandle/Outline, Reader, Shiki) │
│  • packages/ui      (Base UI + Tailwind v4; 9 皮肤按需懒加载 + 5 图标包) │
│  • apps/web/mobile-editor.html -> dist-mobile-editor (<=7 MiB 纯编辑包) │
│  • packages/i18n    (i18next + react-i18next, zh-CN & en-US 对称词典)   │
│  • packages/ade-kit (Project→Space routing, Thread state sync, prompts) │
│  • packages/cli     (mcp / hook / watch / profile / doctor / auth reset)│
│  • packages/sdk     (单向依赖 core + sync-engine; 统一单轨 Local-First  │
│                      ./react Hooks, X-Inkade-Workspace, createSdkSync)  │
│  • packages/sync-engine (./ 核心状态机, ./idb Dexie, ./worker, ./sqlite)│
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │ HTTP / SSE / Streamable HTTP MCP
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  apps/server (Hono 分层：Transport -> Tenant/Scope -> Services -> Ports)│
│  • REST (/api/v1/* incl. workspaces/invitations/account) + /mcp + /sync │
│  • 默认 frame-ancestors 'self' + X-Frame-Options: SAMEORIGIN + OG Meta  │
│  • Better Auth + Workspace RBAC Fail-Closed 隔离 + TokenScopeCache      │
└──────────────────────────────────┬──────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  packages/db (Drizzle ORM + 25 窄接口 Ports) + packages/core             │
│  • Single-source Migrations: 0000_init.sql .. 0009_first_principles    │
│    (45+ 业务/租户/标签/同步表 + search_fts FTS5 虚表)                        │
│  • Storage: SQLite (WAL + FTS5) [v1.0] ─▶ PostgreSQL + pgvector [SaaS]  │
│  • Blobs:   Local FS [v1.0]            ─▶ S3 / Cloudflare R2   [SaaS]   │
└─────────────────────────────────────────────────────────────────────────┘
```

### 2.1 服务端四层架构（杜绝 REST 与 `/mcp` 逻辑分叉）

1. **Transport 层**：
   - REST `/api/v1/*`（按业务域拆分为 `routes/v1/*.ts`，含标签 `/tags`、附件 `/attachments/:id`、Space 聚合 `/spaces/:id/summary`、统一收件箱 `/inbox/feed` 及按需知识库体检 `maintenance.ts`，由 `routes/api-v1.ts` 总装；Hono + `@hono/zod-validator`，默认监听端口 `3456`）；
   - 原生 Streamable HTTP `/mcp`（`@modelcontextprotocol/sdk`）；
   - SSE `/api/v1/events`（支持断线 `Last-Event-ID` 补推）；
   - WebSocket `/api/v1/sync/:docId`（基于 `y-protocols/sync` 与 `y-protocols/awareness`，支持 500ms 防抖 / 3s maxWait 持久化、最后一连接退出及停机同步 flush、房间清理时销毁 `ydoc`/`awareness`）；
   - 结构化日志采用 `pino` + `X-Request-Id` 请求相关性追踪中间件；
   - 所有 Transport 仅负责参数反序列化、带 `:id` 路径的 `zValidate("param", ...)` 校验与响应映射，严禁直接导入 `drizzle-orm`、`InkadeSqliteDb` 或内联业务/权限判断。
2. **Principal、多工作区 SaaS 租户隔离 & Hot-Reload Scoped Auth 中间件**：
   - 支持 Better Auth 浏览器会话与 `Bearer ink_...` Scoped Token；废除单工作区默认回退，按请求头 `X-Inkade-Workspace`（或 `inkade_workspace_id` Cookie）在 `workspace_members` 中执行 **Fail-Closed 成员资格强校验**（非成员直接返回 `403 FORBIDDEN`），并按 `WorkspaceRole`（`owner | admin | editor | viewer`）经 `resolveScopeForWorkspaceRole` 映射为统一 `TokenScope`；
   - 首位真实注册用户认领既有默认工作区，后续新注册用户自动在事务内创建独立个人工作区（含默认 `Inbox`/`Notes`/`Daily` Spaces）；SSE 与长连接实时重验成员资格，踢出成员或吊销 Token 下一条事件立即热断流；
   - 提供完整多工作区与账号治理端点：`/api/v1/workspaces/*`（CRUD / 成员角色 / 邀请签发与撤销）、`/api/v1/invitations/:token`（预览与接受）、`/api/v1/account/{sessions,sessions/:id,change-password}` 及离线紧急 CLI `inkade auth reset-password`。
   - Web 默认响应头输出 `Content-Security-Policy: frame-ancestors 'self'` 与 `X-Frame-Options: SAMEORIGIN`（仅显式配置白名单时放行特定宿主）；`static-spa.ts` 零内联脚本并为 `/share/:token` 与 `/site/:slug(/:docSlug)` 注入服务端动态 `<title>` 与 OG/Twitter 元数据。
3. **领域 Service 层（含 SQL Scope 下推与事务编排）**：
   - 包含核心业务 Service（`services/index.ts` 汇总、`lib/*` 隔离纯无 DB 编解码库如 `docx` / `safe-unzip` / `ssrf-fetch`）及独立拆分的 `BootstrapService`、`AuditService`（提供 `runSuppressed` 捕获抑制）、`AuditRollbackService`；通过 `application/audit-runner.ts` 统一收口审计日志执行骨架；
   - 跨实体原子编排（大纲批量变更、未完成任务顺延、大纲修订回滚、标题重命名 `syncBacklinks` 联动重写）在 Service 层通过 `TransactionRunner.runInTx()` 事务原子执行，与单一数据源 `DocumentRepo` / `OutlineRepo` / `RevisionLinkRepo` 协同完成：`Scope 硬校验 → 乐观锁 expectedVersion 检查 → 数据写入 → document_revisions 快照 → document_links 双链图更新 → search_fts FTS5 同步 → SSE 广播`；
   - 列表检索（`GET /api/v1/documents`、`searchFts`、`WorkspaceService`）将空间子孙展开、`allowedKinds`、`tagAllowlist` 与真 `LIMIT/OFFSET` 直接下推至 SQL，并默认返回剔除 `contentMarkdown` / `contentJson` / `contentText` 的轻量 `DocumentSummary`。
4. **Repository 层 (`@inkade/db`)**：
   - 将仓储拆分为 `StorageDialect`、`TransactionRunner` 与 25 个细粒度窄接口（`InkadeRepositories`：`WorkspaceRepo`、`SpaceRepo`、`ShareRepo`、`PublicSiteRepo`、`PropertySchemaRepo`、`DocumentRepo`、`IdempotencyRepo`、`OutlineRepo`、`RevisionLinkRepo`、`ThreadBindingRepo`、`BriefingRepo`、`WakeRepo`、`TokenRuleRepo`、`AuditRepo`、`StorageStatsRepo`、`SyncRepo`、`TagRepo`、`AttachmentRepo`、`SearchFtsRepo`、`RagIndexRepo`、`YjsStateRepo`、`AiConfigRepo`、`PreferencesRepo`、`CalendarRepo`、`ContextPackRepo`、`IngestRepo`），由 `createSqliteRepositories` 组装，JSON 列解析统一通过 `@inkade/core` Zod `parseJsonWithSchema` 校验；
   - 数据库结构由单仓迁移序列 `drizzle/0000_init.sql`（核心业务与认证表）、`0001_fts5.sql`（`search_fts` FTS5 虚表）演进至 `0009_first_principles_foundations.sql`：
     - `0009_first_principles_foundations.sql`：为 `document_highlights` 增加 `anchor_kind`（`'quote' | 'document'`），新建一等工作区标签元数据表 `workspace_tags`，为 `document_tasks` 与 `outline_nodes` 增加任务溯源外键 `source_doc_id` / `source_highlight_id`，并为 `documents` 增加可选身份图标 `icon` 与成熟度状态 `doc_status`；服务端启动与 root 脚本 `bun run db:reset` 复用同一 baseline 流程。

### 2.2 前端状态、表单、交互基础设施与按需分包

1. **统一客户端偏好存储（Zustand `inkade:preferences:v1`）**：
   - `apps/web/src/features/shell/preferences-store.ts` 基于 `zustand/middleware`（`persist` + `createJSONStorage`）与 `useShallow` 选择器 Hooks 统一托管主题、强调色、纸张模式、排印密度、阅读字体/字号/行距/栏宽、侧栏样式与任务/列表偏好；
   - `apps/web/index.html` 首屏防闪烁脚本直接读取 `inkade:preferences:v1` 预注入类名与排版 CSS 变量；跨标签 `storage` 监听、`PreferencesServerSyncBridge` 与受控 `ArticleReader` 保持多端及宿主双向同步，彻底淘汰零散 `localStorage` 多键与 `CustomEvent` 总线。
2. **声明式表单校验与浏览器 Hook 收口**：
   - `@inkade/ui`（纯粹设计原语包，仅依赖 `@inkade/i18n` 与基础 React/Base UI 生态，零 `@inkade/core`/`@inkade/sdk` 依赖）提供 `<Form>` / `<FormField>` / `<FormItem>` / `<FormLabel>` / `<FormControl>` / `<FormDescription>` / `<FormMessage>` 适配层，配合 `react-hook-form` + `@hookform/resolvers/zod` 与 `@inkade/i18n` `validation.*` 双语提示统一 Web 与 Clipper 表单验证（保证 `<form>` 仍作为 `DialogPopup` / `DrawerPopup` 直接子元素以维持弹性滚动约束）；
   - 响应断点与通用浏览器监听统一经由 `packages/ui/src/lib/breakpoints.ts`（`INKADE_BREAKPOINTS` / `INKADE_MEDIA_QUERIES`）和 `usehooks-ts` 收口；所有 TipTap / ProseMirror 编辑器、Outliner、Shiki、Mermaid 与 `ArticleReader`（含 `@inkade/editor/katex.css`）收敛于独立 `@inkade/editor` 包（由 `.dependency-cruiser.cjs` 守护单向 5 层内部 DAG：`markdown -> core -> render -> composer -> article`），并细分导出 `@inkade/editor/core`、`@inkade/editor/article`、`@inkade/editor/outline`、`@inkade/editor/reader`、共享轻量子入口 `@inkade/editor/composer`（`RichMarkdownComposer`，统一承接 QuickCapture / AgentComposerPanel / Inbox 分拣备注等全站富文本输入）与统一富文本渲染子入口 `@inkade/editor/render`（`InkadeRichText` 在检测到 `$` 时联动动态加载 `remark-math` + `rehype-katex`，隔离 `vendor-katex` 防止首屏静态泄漏；`InkadeInlineMarkdown` 显式复用 `@inkade/core` 安全 URL 白名单并支持 `interactive={false}` 避免交互祖先嵌套）。`@inkade/sdk/offline*` 同步维持 Zero-DOM、Zero-`yjs`/Zero-`idb` 纯净隔离。
3. **强类型路由搜索、规范化筛选契约、状态机与防回潮门禁**：
   - **`CanonicalFilterRule` 单一筛选真源（`packages/core/src/filter-rules.ts`）**：定义 `FILTER_RULE_OPERATORS`（`is | is_any_of | is_not`）、`normalizeFilterRules`、`encodeFilterRulesToParam` / `decodeFilterRulesFromParam`（紧凑 Base64URL）与 `mergeLegacyScalarParams`，统一 URL 查询参数、`SavedViewFilter.rules` / `SavedViewTaskFilter.rules` 与 `useViewFilterController`；
   - **`SessionConnectivityStore` 有限状态机（`apps/web/src/lib/session-connectivity-store.ts`）**：基于 `useSyncExternalStore` 将网络在线态、鉴权离线回退、服务端可达性、SSE `RealtimeConnectivityState`、Sync 鉴权吊销/过期、存储配额、PWA 更新、Safari ITP 与域名迁移收敛为 6 态 `ConnectivityPhase`（`online | reconnecting | offline_local | server_unreachable | auth_expired | auth_revoked`），驱动 `useTopGlobalBanner`（Budget = 1）与 `GlobalStatusBannerHost`；
   - **Space Hub 四实体模型（`apps/web/src/features/spaces/SpaceHubView.tsx`）**：每个 Space 聚合 **Documents · Tasks · Threads · Highlights** 四类实体，通过 `GET /api/v1/spaces/:id/summary`（`SpaceSummaryResponse`）在 `docs | tasks | collab` 三标签与 `SpaceOverviewDrawer` 间统一呈现；
   - **`SYNC_CLASS_A_ENTITY_TYPES` 同步覆盖**：`packages/core/src/types/sync.ts` 纳入 `workspace_tag`（增量操作 `tag.upsert_meta`），与 `document`（含 `icon`/`docStatus`）、`outline_node`（含 `sourceDocId`/`sourceHighlightId`）、`document_highlight`（含 `anchorKind`）一并参与 Bootstrap/Delta 同步与桌面端迁移；
   - `apps/web/src/router.tsx` 将 `apps/web/src/features/shell/route-search.ts` 的 Zod Schema 直接传入 TanStack Router `validateSearch`（经 `schema.parse` 保持严格类型推导），在 `/docs` 父路由挂载 `DocumentWorkspaceHost` 维持 `/docs/new` → `/docs/$docId` 无闪烁编辑态与 IME/光标/撤销栈连续性（覆盖 `article` 与 `outline` 两种引擎，并配 `materializeDraft` 单飞锁、`offlineQueue` 及 `beforeunload` 防丢稿兜底），配合按域组织的 `apps/web/src/features/*` 与三大配置/行为注册表以及 Vite 按需分包加载；
   - **四区页面骨架与四标签 Inspector**：所有工作台视图复用 `ViewHeaderBar`、`MasterListPane` + `MasterListRow` 与 `RightRailManager`，文档详情页收敛为 `DocumentHeaderBar` + `DocumentCanvasFrame` + `OutlineTickScrubber` + 四标签 `DocumentInspectorPanel`（`outline` · `annotations` · `relations` · `activity`）；
   - **自动化工艺与防回潮门禁**（详规见 [`docs/DEVELOPMENT-STANDARDS.md`](./DEVELOPMENT-STANDARDS.md)）：`scripts/eslint-plugins/architecture/*`、`scripts/eslint-plugins/i18n.ts`、`.dependency-cruiser.cjs`、`bun run check:static`（11 项并发静态门禁）、`check:coverage`（21 核心目录 LCOV 棘轮）与 `test:mutation`（含 `filter-rules.ts`/`tag-service.ts`/`inbox-feed-service.ts`/`sync-push-tag-attachment.ts` 等受保护变异目标）。

---

## 3. 核心领域模型与数据库 Schema（42 张业务/认证表 + `search_fts` 虚表）

所有实体从 Day 1 携带 `workspaceId`，保证单机自托管（默认单 workspace）未来可零重构扩展为多租户 SaaS。

| 表 / 实体 | 核心字段 | 设计意图 |
| :--- | :--- | :--- |
| `workspaces` | `id`, `slug`, `name`, `ownerUserId`, `createdAt`, `updatedAt` | 多租户隔离边界；单机模式下默认初始化个人 workspace，公网 SaaS 为每位新注册用户自动供给独立个人 workspace |
| `workspace_members` & `workspace_invitations` | `workspace_id`, `user_id`, `role` (`owner` \| `admin` \| `editor` \| `viewer`); `token_hash`, `token_prefix`, `expires_at`, `accepted_at`, `revoked_at` | `0006_multi_workspace_saas.sql` 多工作区 RBAC 成员资格表与一次性 SHA-256 邀请令牌表；支撑 Fail-Closed 跨租户隔离与热撤销 |
| `spaces` | `id`, `workspaceId`, `parentId`, `slug`, `name`, `icon`, `color`, `defaultKind`, `sortOrder`, `archivedAt`, `createdAt`, `updatedAt` | 多级目录树（如 `Daily` / `Inbox` / `Research` / `Projects/inkade`），同时作为 Scoped Token 的核心授权单元 |
| `documents` | `id`, `workspaceId`, `spaceId`, `kind`, `title`, `slug`, `icon`, `docStatus`, `dailyDate`, `contentMarkdown`, `contentJson`, `contentText`, `excerpt`, `sourceUrl`, `sourceMetaJson`, `propertiesJson`, `version`, `pinned`, `unreadAgentUpdate`, `lastEditedByType`, `trashedAt`, `createdAt`, `updatedAt` | 统一承载每日大纲、长文调研报告与网页剪藏（Migration `0009` 新增可选 `icon` 与 `doc_status`: `draft` \| `active` \| `evergreen` \| `archived`）；允许空标题 `""` 配合 `resolveDocumentDisplayTitle` 动态展示；`unreadAgentUpdate` 精准驱动静默动态与变更对比提示 |
| `workspace_tags` | `workspaceId`, `tagKey`, `displayName`, `color`, `icon`, `description`, `createdAt`, `updatedAt` | Migration `0009` 新增一等标签元数据表；归属 `SYNC_CLASS_A_ENTITY_TYPES` 并经 `/api/v1/tags` 与 `tag.upsert_meta` 全端同步 |
| `document_highlights` | `id`, `workspaceId`, `documentId`, `anchorKind` (`quote` \| `document`), `quote`, `prefixContext`, `suffixContext`, `color`, `noteMarkdown`, `bindingId`, `status`, `createdAt`, `updatedAt` | Migration `0009` 增加 `anchor_kind` 以在同一表中原生支撑划线摘录与整篇讨论（`anchorKind = "document"` 时不要求 `quote`） |
| `saved_views` | `id`, `workspaceId`, `name`, `filter` (`target`: `"documents"` \| `"tasks"`, `rules`: `CanonicalFilterRule[]`, `taskFilter`), `displayMode`, `sortRules` | 统一持久化文档库与待办中心保存视图；支持 `@inkade/core/filter-rules` 通用筛选规则并经 `isDocumentSavedView` / `isTaskSavedView` 区分 |
| `outline_nodes` | `id`, `documentId`, `parentNodeId`, `orderKey`, `contentMarkdown`, `checked`, `collapsed`, `priority`, `scheduledDate`, `dueDate`, `sourceBindingId`, `sourceDocId?`, `sourceHighlightId?`, `deletedAt` | 每日大纲的原子条目表；Migration `0009` 新增 `source_doc_id` / `source_highlight_id` 记录从文章/划词摘录回大纲的任务溯源链接 |
| `document_tasks` | `id` (`tsk_*`), `workspaceId`, `documentId`, `text`, `checked`, `priority`, `scheduledDate`, `dueDate`, `sourceDocId?`, `sourceHighlightId?`, `lineNumber`, `updatedAt` | 跨引擎文章/剪藏任务索引表；Migration `0009` 对齐追加 `source_doc_id` / `source_highlight_id` 溯源外键并支持 SQL Scope 下推 |
| `calendar_subscriptions` | `id` (`csub_*`), `workspaceId`, `name`, `url`, `color`, `enabled`, `etag`, `lastModified`, `lastSyncedAt`, `lastError`, `createdAt`, `updatedAt` | Phase 41 外部 ICS 只读日历订阅源与条件同步元数据（SSRF 校验、`ETag`/`Last-Modified`） |
| `calendar_events_cache` | `id` (`cevt_*`), `subscriptionId`, `workspaceId`, `uid`, `title`, `startAt`, `endAt`, `allDay`, `timezone`, `rrule`, `exdatesJson`, `updatedAt` | Phase 41 外部 ICS VEVENT/RRULE 缓存表，为 FullCalendar 时间轴提供 DST-aware 只读外部日程叠加 |
| `document_revisions` | `id`, `documentId`, `version`, `contentMarkdown`, `changeSummary`, `actorType`, `actorId`, `batchId`, `executionMode`, `reversedByAuditId`, `createdAt` | 每次长文/Agent 修订留痕，支持行级 Diff 审阅、Quiet Autonomy 批次归组与原子回滚（`drizzle/0000_init.sql`） |
| `document_tags` | `documentId`, `tag` | 跨 Space 组织专题与次级 Scope 过滤 |
| `document_links` | `id`, `workspaceId`, `sourceDocumentId`, `sourceNodeId?`, `targetDocumentId?`, `targetSlugOrTitle`, `anchorText`, `contextSnippet`, `createdAt` | 在事务内自动提取与维护 `[[wikilink]]` 图谱，直接支撑双链悬停 `PreviewCard` 与反向链接面板 |
| `ade_thread_bindings` | `id`, `workspaceId`, `documentId`, `nodeId?`, `selectionAnchorJson?`, `adeKind` (open slug, e.g. `claude-code` \| `codex` \| `cursor` \| `any`), `externalWorkspaceId`, `externalThreadId`, `deepLink`, `title`, `status` (`queued` \| `running` \| `waiting_input` \| `completed` \| `failed` \| `archived`), `lastSummary`, `unreadResult`, `parentBindingId?`, `progress_steps_json`, `pending_approval_json`, `steering_queue_json`, `lastSyncedAt`, `createdAt` | **核心协作实体**：把任意大纲条目、文章或文章划词锚点与外部 ADE 会话双向绑定，支持实时步骤进度、结构化阻塞决策请求（`blocking_question`）与在线纠偏队列 |
| `api_tokens` | `id`, `workspaceId`, `name`, `tokenHash`, `tokenPrefix`, `scopeJson`, `expiresAt`, `revokedAt`, `lastUsedAt`, `createdAt`, `updatedAt` | 细粒度权限凭证（支持随时热修改 Scope 与 Quiet Autonomy 执行档位联动，`denyHardDelete` 服务端硬锁定） |
| `audit_logs` | `id`, `workspaceId`, `principalKind`, `tokenId`, `transport`, `action`, `resource`, `spaceId`, `documentId`, `decision`, `before_revision_id`, `after_revision_id`, `diff_preview_json`, `batch_id`, `execution_mode`, `reversed_by_audit_id`, `reversible`, `irreversible_reason`, `createdAt` | **可逆操作账本**：完整记录 Agent 与人类写入前后修订指纹、批次归组（`batchId`）与执行模式，支撑下游级联影响分析、单步与整批（`rollbackBatch`）安全回滚 |
| `project_scope_rules` | `id`, `workspaceId`, `matchType` (`git_remote` \| `repo_name` \| `path_glob`), `pattern`, `writableSpaceIdsJson`, `readonlySpaceIdsJson`, `defaultInboxSpaceId`, `defaultResearchSpaceId`, `extraInstructions`, `priority`, `createdAt`, `updatedAt` | ADE 插件进入某代码库时按优先级自动切换对应笔记作用域与 Agent 上下文提示 |
| `attachments` | `id`, `workspaceId`, `documentId?`, `mimeType`, `byteSize`, `sha256`, `storageKey`, `filename`, `extractedText`, `extractionStatus`, `createdAt` | 统一本地/S3/R2 附件管理，支持 Agent 分步上传、内容去重与静默 OCR/PDF 文本抽取直入 `search_fts`（零污染正文 Markdown） |
| `search_fts` (SQLite FTS5) | `entity_key`, `workspace_id`, `entity_type`, `document_id`, `node_id`, `space_id`, `kind`, `title`, `body` | 使用 `unicode61` 分词器的全文检索虚表；查询结果返回前强过 Scope 引擎过滤 |
| Better Auth 认证表 | `users`, `sessions`, `accounts`, `verifications` | 由 Better Auth + Drizzle 管理单机与多租户账号、会话、Passkey/OAuth 扩展底座 |

---

## 4. 双引擎内容与无损协作协议

### 4.1 每日大纲（`outline`）操作原语
- 每天自动幂等生成或打开 `Daily / YYYY-MM-DD`（`kind = 'outline'`，匹配 `dailyDate`）。
- 所有修改走节点原语：`create_outline_node`、`update_outline_node`、`move_outline_node`、`append_child_node`、`toggle_node_checked`、`rollover_unchecked_nodes`、`promote_node_to_article`。
- **条目级闭环**：
  1. 用户在 Web、手机 PWA 快记或嵌入大纲写下一条节点 `nod_xxx`；
  2. 点击「派发给 Agent」→ 选择目标项目与外部 Agent → 创建 `AdeThreadBinding`；
  3. 外部会话监听状态变化，实时回写 `status`、`lastSummary` 与 `unreadResult`，所有有权限的端通过 SSE 立即刷新状态胶囊；
  4. 任务结束后，Agent 调用 `append_outline_node(parentNodeId = nod_xxx)` 写回结论，或调用 `upsert_document(kind: 'article')` 幂等生成/更新完整调研报告并把 `[[文档]]` 链接挂到该节点下。

### 4.2 长文调研与文章视图（`article` / `clip`）
- 调研 Agent 每天产出或迭代报告时：
  - 建目录与幂等建/更报告：`ensure_space_path(path: ['Research', '01-Board'])` → `upsert_document(spaceId: 'research/01-board', slug: '...', kind: 'article', title, contentMarkdown, tags)`（默认返回紧凑回执，不回吐冗余正文与 `contentText`）；
  - 增量更新：`patch_document_section(documentId, headingPath, mode: 'replace' | 'append' | 'prepend', markdown, expectedVersion)`（基于 `remark` AST 仅替换目标标题片段、乐观锁防并发覆盖、自动落库 `document_revisions` 并标记 `unreadAgentUpdate = true`）。
- 阅读、输入与渲染对称性：
  - Web、PWA 与嵌入面板均提供**默认沉浸式文章阅读视图**（右侧/抽屉同步 TOC、宽表横向滚动、Shiki 代码高亮、Mermaid 渲染与灯箱、Agent 修订 Diff 审阅条、划词追问 Agent / 摘录回今日大纲、以及正文底部的 `EmbeddedDocumentBacklinks` 与块级就地拆出子文档）；
  - Ask AI 回答（`CitedAnswerCard`）、Inbox 动态摘要与时间轴、待办任务条、看板卡片、Inspector 关联与公开花园页面统一由 `@inkade/editor/render` 渲染（保留标识符内 `snake_case` 字面下划线），QuickCapture / AgentComposerPanel / Inbox 分拣备注统一经 `@inkade/editor/composer` 驱动。

---

## 5. Scoped 安全模型与原生 MCP 契约

### 5.1 Scope 结构（定义于 `packages/core`）

```ts
interface TokenScope {
  permission: "read" | "append" | "write" | "admin";
  spaceIds: readonly SpaceId[] | "*"; // "*" 表示全空间；数组表示 Branded SpaceId 白名单（默认继承所有子 Space）
  includeDescendants: boolean;       // 默认 true
  tagAllowlist?: readonly string[];  // 非空时文档级操作必须命中至少一个允许标签
  allowedKinds?: readonly DocumentKind[];
  denyHardDelete: boolean;           // 默认 true，Agent 删除仅允许进入回收站
}
```

### 5.2 Streamable HTTP `/mcp` V2 架构（36 工具 × 7 Toolsets × 4 Resources × 3 Prompts）

REST `/api/v1/*` 内部用例分发层（`apps/server/src/application/dispatcher.ts`，`RestUseCaseOp`）与面向 Agent 的 **MCP V2 协议层**（`packages/core/src/mcp/*` + `apps/server/src/mcp/{http-handler,server,handlers,resolvers,projections,prompts,errors}.ts` 与 `handlers/{core-spaces,docs-packs,outline-tasks,highlights,ade-wake,artifacts-admin,types}.ts` 6 域处理器模块）已彻底架构解耦，共用同一套领域 Service 与服务端 Scope 边界（`check:mcp-ssot` 与 `drift-guard.test.ts` 守护 36 工具、39 `ID_PREFIXES`、处理器注册表及参数描述 100% 同步），同时为 Agent 做了端到端协议优化：

- **按 Scope 动态裁剪 + 防御纵深**：`tools/list` 通过 `selectVisibleMcpTools(principal.scope, activeToolsets)` 按权限等级与 `allowedKinds` 仅暴露可调用工具（只读 Token 仅见 17 个工具）；对原始 `tools/call` 绕过发现层调用被隐藏工具的请求，`http-handler.ts` 二次硬拦截并返回带审计日志的 `FORBIDDEN`。
- **Toolsets 按需分片（`?toolsets=` / `X-Inkade-Toolsets` / CLI `--toolsets`）**：支持 4 个预设 Profile（`knowledge` = `core+docs+highlights`、`daily` = `core+docs+outline+highlights`、`ade` = `core+docs+outline+ade`、`all` 默认）或逗号组合，按 `mcp-session-id` 持久化；研究/知识库同步场景使用 `?toolsets=knowledge` 可将 Schema Token 压缩 **50%–82%**。
- **结构化输出与紧凑投影**：全量 36 工具 100% 参数 `.describe()`（221/221）、`title` + `whenToUse`、全局 `McpServer.instructions` 与 MCP 2025/2026 `outputSchema` + `structuredContent`；`projections.ts` 剥离重复 `contentText` / `workspaceId`，写操作默认返回 `<1 KB` 紧凑回执（可选 `returnContent: true`），`get_document` 带标题目录 `headings` 与 `maxChars` 截断护栏，`list_documents` / `list_tasks` 返回 `total` / `hasMore` / `nextOffset` 分页元数据。
- **7 个 Toolset 共 36 个高内聚工具**（支持语义化 `spaceId` [`spc_*` / slug / `a/b` 路径] 与 `documentId` [`doc_*` / `spaceSlug/docSlug`]）：
  - `core` (4)：`whoami_scope`、`list_spaces`、`ensure_space_path`（多级幂等建目录）、`update_space`
  - `docs` (15)：`search_documents`（`hybrid` / `keyword` / `semantic` 统一入口）、`list_documents`、`get_document`、`upsert_document`（按 `documentId` 或 `(spaceId, slug)` 幂等建/更）、`scaffold_document`、`patch_document_section`、`trash_document`、`inspect_document_revisions`（列表与 Diff 合一）、`clip_url`、`create_upload_url`、`get_space_schema`、`upsert_space_schema`、`get_context_pack`（列表与渲染合一）、`list_templates`、`create_from_template`
  - `outline` (5)：`get_daily_outline`、`append_outline_node`（支持 `parentNodeId` 回复）、`batch_mutate_outline`、`list_tasks`、`upsert_task`（含重排期）
  - `highlights` (3)：`list_highlights`（含 `includeComments: true` 评论线程）、`create_highlight`、`reply_comment_thread`
  - `ade` (6)：`list_bound_threads`、`get_thread_binding`、`manage_thread_binding`（`bind` / `claim` / `update` 合一）、`request_human_decision`、`poll_wake_events`、`get_viewer_context`
  - `artifacts` (2)：`validate_document_artifact`、`upsert_document_artifact`
  - `admin` (1)：`get_audit_logs`
- **收件箱四桶模型（Unified 4-Bucket Inbox）**：`exceptions`（阻塞决策 / 并发冲突 / 运行失败，唯一触发红点角标）、`digest`（静默背景变更摘要与整批撤回）、`clips`（待整理剪藏/草稿）、`snoozed`（延后处理）
- **MCP Resources (4)**：`inkade://scope`、`inkade://daily/today`、`inkade://doc/{id}`、`inkade://pack/{slug}`（Scope 交集过滤 + `gpt-tokenizer` BPE 预算裁剪上下文包）
- **MCP Prompts (3)**：`sync_research_round`、`daily_triage_and_plan`、`review_document_marginalia`

---

## 6. 开放 ADE 无关集成架构（Three Integration Modes）

Inkade 主仓不内置特定第三方 ADE 代码。所有外部 Agent 开发者环境（Cursor、Claude Code、Codex、Windsurf、OpenCode、Cline、Zed 及任意自定义宿主插件）均通过开放 `AdeKind`（`@inkade/core`）与统一契约接入，完整配置示例见 [`docs/INTEGRATION-GUIDE.md`](./INTEGRATION-GUIDE.md)：

| 接入模式 | 适用宿主形态 | 复用层 / 协议 | 关键能力与边界保证 |
| :--- | :--- | :--- | :--- |
| **模式 A · 纯 MCP + SSE** | Cursor / Claude Code / Codex / OpenCode / Cline 等纯客户端 | `POST /mcp?toolsets=...` + `ProjectScopeRule` + `GET /api/v1/events` + `@inkade/cli` | `@inkade/core` MCP V2（36 工具、Scope 动态裁剪 + Toolsets 分片、`outputSchema`/`structuredContent`、3 个内置 Prompts）；`manage_thread_binding` 与 `get_thread_binding` 认领回写；11 变体判别联合 `InkadeEvent` 经 `isEventVisibleToScope` 权限裁剪后实时推流 |
| **模式 B · Web iframe / WebView** | 支持嵌入 Web 面板的桌面或云端 ADE | `apps/web` `?embed=1` + `embedTicket` + `inkade.embed.v1` + `@inkade/sdk/embed` | URL `chrome` / `hide` / `theme` / `density` / `readonly` 裁剪；`X-Forwarded-Prefix` 动态 `<base>` 与条件 SW 抑制；60s 单次消费 `embedTicket` 兑换短期会话 Token；`@inkade/sdk/embed` `createInkadeEmbedHost` 锁定 origin 完成双向导航、主题同步与线程派发委托；无宿主顶栏/右轨时文档视图内置右滑 `Drawer` 运行同一三标签 `DocumentInspectorPanel` |
| **模式 C · 无 DOM 原生端与 Headless Kit** | React Native、终端 TUI、后台 Daemon / CLI | `@inkade/sdk` + `./offline` + `./react` + `@inkade/ade-kit` | 由 `tsconfig.react-headless.json` 与根包纯净测试强制校验零 DOM / 零 Yjs / 零 Zod；领域命名空间客户端（`client.documents.*` 等）+ `inkadeQueries` + Typed Mutations 与离线队列直接共享 |

---

## 7. 开放生态与多端部署演进

技术选型与决策细节见 [`docs/TECH-STACK.md`](./TECH-STACK.md)，代码洁癖与自动化防回潮标准见 [`docs/DEVELOPMENT-STANDARDS.md`](./DEVELOPMENT-STANDARDS.md)，自托管与云端部署指南见 [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md)，开放宿主集成规范见 [`docs/INTEGRATION-GUIDE.md`](./INTEGRATION-GUIDE.md)。

单仓原生涵盖 `apps/server`（SQLite WAL + FTS5 + 多工作区 SaaS 租户鉴权 + Inkade Sync Engine `/api/v1/sync/*`，默认端口 `3456`）、`apps/web`（React 19 `injectManifest` PWA + `@inkade/sync-engine/idb` + `/quick-capture` + 多工作区管理与 `/invite/$token`）、`apps/clipper`（Chrome/Firefox MV3）、`apps/desktop`（Tauri v2 全局快记 + 可选 Local Standalone Sidecar 模式 `127.0.0.1:3456` 与 MCP 自动发现 `~/.config/inkade/local-server.json`）与 `apps/mobile`（Native-First React Native + 2026 Liquid Craft + 唯一轻量 `dist-mobile-editor` `<= 7 MiB` + `inkade-offline-shell` + `expo-sqlite` `@inkade/sync-engine/sqlite-adapter`），同时保持清晰仓储 Port 与存储抽象以支持向 PostgreSQL + S3/R2 云端集群平滑扩展。
