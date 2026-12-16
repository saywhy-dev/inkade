# Inkade 基座演进与验收计划（Foundation V3）

> **成功标准**：新增业务可以建自己的表、改自己的规则、独立测试和迁移，不用改写文档、大纲、任务等无关领域。人和 Agent 都能查到、理解、撤销自己的操作；换设备、离线升级、恢复回收站和历史后内容与文件依然完整。不是保证以后零重构，而是把下一次变化限制在负责它的模块内。
>
> **执行入口（2026-12-14 校准版）**：先读第 5 节，再按相应 OpenSpec 的 `tasks.md` 及行为规格验收。本文是目标，不是完成报告；现状见 [架构文档](./ARCHITECTURE.md)。第 1 节是 V3.1 前的调查快照，不能当作当前基线。遵循 `AGENTS.md` 未发布、零外部用户的零兼容原则：**守住上线后的数据与安全底线，砍掉零外部用户阶段的一次性迁移脚手架**；先用提前的 V3.4b Gate 0 实验定 Web 存储选型，再推进后续共享查询与同步。

---

## 1. 历史背景：哪些变化曾经牵连无关模块？

### 1.1 现状体检（2026-12-13 实测数据）

当前仓库经过 Enterprise Kernel V2（`5519c29b`）及后续加固（`a1b4e97d..94476bb4`），核心数据一致性、安全边界和产品功能已经非常完整，但**全仓体量已膨胀到 495,085 行生产代码（2,547 个文件）+ 225,196 行测试代码（709 个文件），合计 720,281 行**。继续沿现有底架叠加新功能，将面临持续的修改放大效应（Change Amplification）和“修一处漏四处”的维护税。

| 维度 | 现状实测事实 | 结构性病根（为什么以后还会逼你重构） |
| :--- | :--- | :--- |
| **封闭对象枚举墙** | `packages/core/src/types/common.ts` 已预留 `custom:*`，`scope-pushdown.ts` 已写 `LIKE 'custom:%'`，但 `entity_roots.entity_type` 死锁 26 项静态 `CORE_ENTITY_TYPES`，`SYNC_OP_METADATA` 枚举 40 个手写 op | 每新增一种业务概念（资产、书签、联系人、数据集、用户自定义对象），必须横穿 Schema → Port → Repo → Service → Route → MCP → Sync 40-op → Alias → Desktop 迁移 → SDK → UI 改十余层 |
| **物理层与语义层混杂** | `entity-registry.ts` 中 `attachment_meta` 是 Class B 且**无** `spaceScoped`/`tags`/`customProperties`/`search`；PDF/Audio 靠 `document_assets.companionDocumentId` 寄生在假文档下 | 未来任何媒体/文件/外部富对象无法原生享受空间隔离、标签、属性、检索与同步，只能被迫复制“伴生文档”套娃 |
| **假多库虚抽象** | `StorageDialect = "sqlite" \| "postgres"` 全仓**零 Postgres 实现**（且多处直写 `sqlite.query` / `FTS5` / `instr()`），却为此养了 **33 个 `.port.ts`（3,008 行）+ 76 个 SQLite repo（19,763 行）+ 7 层 `wiring/`（55+ Service）** | 禁止 Service 写 Drizzle 迫使跨实体批量鉴权退化为 50 并发逐条查（`batchLoadEntityTargets`）、附件 GC 退化为 4 探针循环（`attachment.repo.ts` A4 悬案），形成典型浅模块“类炎症（Classitis）” |
| **4 条并行写入口漂移** | REST（35 路由）、MCP（38 工具）、Import Hub、Sync Push 各自独立编排校验与落库 | 权限、信任分级、内联 `#tag`、属性 schema 校验分散四处，导致“REST 修好了、Sync/Import/Outline 还在漏”的安全洞反复出现 |
| **端侧存储与查询裂脑** | Server 用关系表 SQLite，Mobile 用 Expo-SQLite 双区 JSON 表，Web 用 Dexie IDB，SDK 还残留旧 `offline-queue.ts`；客户端靠 JS 手写过滤排序再跑 600-run PBT 对赌与 SQL 等价 | 同一个业务查询写两套逻辑（SQL + JS）、同一个登出防丢写两套检查（Web vs Mobile），任何新实体都要双倍维护 |
| **跨 App 拷贝编辑器** | 原 `apps/web` 内嵌编辑器构建配置（已退役，迁至 `packages/editor-host/vite.config.ts`）产物经脚本拷贝 75 文件（~7.04 MiB）到 `apps/mobile/assets/web-dist`，再外挂 `check-mobile-editor-closure` 与 SHA-256 parity 门禁 | 表现层构建拓扑倒置，Web 路由/词库改动极易意外污染移动端启动闭包 |
| **补丁式外挂门禁膨胀** | 14 项并发 `check:static` + `check:ratchet-lock` 锁着存量坏账上限（历史 `70/75` deadExports、`213` silentCatch、`297` typeEscapes） | 用事后静态脚本和棘轮放水去遮盖底层架构允许写歪的漏洞，而非靠结构让错误“写不出来” |

### 1.2 外部标杆架构调研与核心取舍

结合 2025–2026 年主流 Local-First 与开放式对象知识系统的生产演进经验，提炼出 Inkade 必须吸收和避开的 5 条硬结论：

1. **对象与类型分离（Anytype Object/Type/Relation/Layout + Tana Supertags）**：
   - Anytype 将一切抽象为 `Object(id, spaceId, type, layout, relations)`，使文档、类型、集合、文件、媒体共享同一套创建、权限、关联、检索与同步管线；Tana 用 Supertag 将“类型/字段模板/集合视图”解耦为可组合特征。
   - **Inkade 吸收点**：以**统一的 `objects` 头表 + 声明式 `ObjectTypeDefinition` + 正交 Trait（能力积木）**承载一切通用对象与未来 `custom:*` 概念；但**保留高频强性能专用子表**（`outline_nodes` 稳定树、`tasks` 单调序号与状态机、`document_revisions` 版本流、`blobs` 内容寻址字节层），绝不为了抽象把树形大纲或任务序号退化成慢 JSON。
2. **混合存储避开两大经典陷阱（Hybrid Relational Core + Typed JSON Payload vs 纯 EAV / 动态 DDL）**：
   - 行业实践反复证实：**纯 EAV** 会让多条件组合筛选陷入大量 self-join 且破坏查询优化器；**运行时动态 `ALTER TABLE` DDL** 会让迁移、备份、Sync 与跨端 Schema 一致性灾难化。
   - **Inkade 取舍**：公共字段用 SQL 列，动态属性用经校验的 `data_json` 和派生索引。需要关系约束、强类型、高频范围查询或独立生命周期的领域使用自己的表与迁移。
3. **Sync 引擎收敛到“模型元数据驱动 + 通用原语”（Linear Sync Engine 启示）**：
   - Linear 的对象图由模型元数据统一驱动局部加载、增量同步、观察者更新与冲突收敛，而非为每个业务操作手写几十套平行分发管道。
   - **Inkade 取舍**：传输、重放和冲突反馈共用；合并、授权与业务不变量由具体命令定义。协议变更重新验证 Push-Before-Pull、Mode C CVR、64 桶校验与组原子性。
4. **浏览器端 SQLite-WASM 2026 生产现实（PowerSync 2026-05 实测 + Notion `opfs-sahpool`/SharedWorker 教训）**：
   - 2026 年浏览器持久化 SQLite 的最佳实践已明确分化：
     - **`wa-sqlite` + `OPFSCoopSyncVFS`**：**不需要 COOP/COEP 响应头**（不破坏第三方嵌入/OAuth/iframe），支持 Chrome 108+ / Safari 16.4+ / Firefox 111+，1GB+ 数据库下性能稳定；
     - **真实坑与解法**：① OPFS 仅支持 Dedicated Worker（不支持 SharedWorker 直接开 OPFS），跨标签页必须由 **Web Locks (`navigator.locks`) 选主单 Worker** 持库，从标签页通过 `BroadcastChannel` 转发请求并接收变更广播（且主 Worker 保持 Web Lock 防止 Chrome/Edge 挂起标签页）；② **Safari 无痕模式不支持 OPFS**，自动降级为同一 SQLite API 下的 **`IDBBatchAtomicVFS`**，上层 SQL/FTS5 业务零改动。
5. **深模块设计哲学（Ousterhout *A Philosophy of Software Design*）**：
   - 衡量抽象好坏的标准是 **Depth = 隐藏的复杂度 / 暴露的接口成本**。把 33 个 `.port.ts` + 76 个碎片 repo + 7 层 `wiring/` 合并成 **6–8 个高内聚深模块**，并把复杂度下沉到单一内核（Push Complexity Downward），才是根治“每加功能改十处”的正道。

---

## 2. 目标架构（Inkade Kernel V3）

### 2.1 六条不可妥协的新基座铁律

1. **按能力接入**：有独立身份、权限和生命周期的业务对象才需要对象头。历史记录、物理字节、内部明细不因有表就成为用户对象。只接入实际需要的横切能力，未知能力默认拒绝。
2. **物理存储与语义实体解耦（Blob ≠ Object）**：二进制文件存储（去重、GC、提取器）只管物理字节，语义对象只管权限、分类、属性、关系与协作。
3. **单点强制命令与查询管线（Single Funnel）**：REST、MCP、Import、Sync Push 只是薄协议适配器，严禁绕过统一 `CommandPipeline` 与 `QueryCompiler` 自行拼接校验或落库。
4. **先实验定底座，再统一行为**：相同授权、相同同步水位与相同查询必须得到相同结果、排序和游标。在进入 V3.3 之前先执行务实版 V3.4b Gate 0（20,000 篇预算 + 跨浏览器兼容性实测）：达标则 Web 采用 SQLite 与服务端/Mobile 共享一套 SQL 编译器，彻底消除双端查询维护税；不达标则果断保留 Dexie 并对齐查询契约。客户端裁剪不能替代服务端六口 SQL Scope 下推。
5. **Headless 逻辑全端统一，宿主外壳各自原生**：业务状态机、同步与防丢逻辑 100% 沉淀在零 DOM 的 `@inkade/sdk`；UI 布局、原生手势、生命周期刷盘、系统文件对话框与 WebView 桥接通过极薄 `PlatformAdapter` 注入。
6. **结构与门禁并存**：类型、事务、复合外键、行为测试和形式化验证各有职责。迁移检查须证明等价或更强，棘轮只收紧。

### 2.2 总体分层架构图

```mermaid
flowchart TB
  subgraph Surfaces["L4 宿主壳（纯表现层 + 极薄 PlatformAdapter）"]
    Web["apps/web (Web SPA / PWA / Embed)"]
    Desktop["apps/desktop (Tauri 壳 + 本地 Mirror / Dialog)"]
    Mobile["apps/mobile (Native-First RN + WebView Bridge)"]
    Clipper["apps/clipper (MV3 轻量注入 + 封存恢复)"]
    ExtADE["外部 ADE / MCP 宿主 (Claude / Codex / Cursor / Pi)"]
  end

  subgraph SharedClient["L2–L3 全端共享无 DOM 内核与独立编辑器包"]
    SDK["@inkade/sdk (Headless Controllers: Session / Draft / Conflict / ObjectHooks)"]
    EditorHost["@inkade/editor-host (独立无路由嵌入式编辑包，Web/Mobile 平级消费)"]
    SyncClient["@inkade/sync-engine (统一 Outbox 语义 + 平台存储适配)"]
    UI["@inkade/ui + @inkade/editor + @inkade/i18n"]
  end

  subgraph Core["L0 全栈单一事实源 (@inkade/core)"]
    Registry["ObjectType & Trait Registry (内置类型 + custom:* + Schema)"]
    QueryAST["ObjectQueryAST 查询语义 + SQLite 参数化编译器"]
    Proto["Sync V3 原语 + 6-Mouth Scope + Wake V2 + MCP 契约"]
  end

  subgraph Server["L1 服务端单核 (apps/server + @inkade/db Concrete Kernel)"]
    Adapters["薄协议适配层：REST / MCP / Import / Sync Push / SSE"]
    CmdPipe["唯一 CommandPipeline (6口鉴权 + Trait校验 + 单事务落库 + 审计/Changelog)"]
    DbKernel["InkadeDbKernel (6~8 深模块 DAO + 统一 SQLite WAL/FTS5 + BlobProcessor)"]
  end

  Web & Desktop & Mobile --> SDK
  Web & Mobile --> EditorHost
  Clipper --> SyncClient
  SDK --> SyncClient
  SDK & SyncClient & EditorHost --> Core
  Adapters --> CmdPipe --> DbKernel
  ExtADE & SyncClient --> Adapters
  DbKernel --> Core
```

---

## 3. 五大核心支柱详细设计

### 支柱一：开放式对象元模型（Object + Type + Trait + Blob 解耦）

#### 3.1 四元正交模型

为了让未来**任意新概念**（例如图片资产、文件库、音视频素材、网页书签、闪卡、联系人、发票、结构化数据集、画板、甚至用户在 UI 中自建的数据类型 `custom:*`）无需重构底层即可无缝接入，将原 Enterprise Kernel V2 的 26 项静态实体收拢为 **4 个正交层**：

1. **统一一等对象头表 `objects`（升级 `entity_roots`）**：
   - 解除 `entity_type` 的静态 26 项 enum 锁，改为开放 `type_id TEXT NOT NULL`（引用 `object_types.id`，包含内置核心类型与 `custom:<slug>` 动态类型）。
   - 将所有高频安全与生命周期字段提升为 `objects` 一等 SQL 列：
     - `id`, `workspace_id`, `type_id`, `space_id`, `parent_id`
     - `title`, `summary`, `icon`, `cover_blob_id`
     - `trust_tier`, `visibility`, `trashed_at`, `deleted_at`
     - `version`, `sync_seq`, `created_at`, `updated_at`
     - `data_json`（经对应 Type Schema 校验的扩展字段）
   - **架构红利**：全系统 6 口 SQL Scope Pushdown（`workspace` / `space` / `type_id` / `trust_tier` / `visibility` / `trashed_at` + `entity_tags`）从此只需针对 **`objects` 单表** 编译一次；所有跨实体列表、回收站、图谱节点预览、全局搜索入口、批量鉴权（单条 `WHERE id IN (...)`）全部天然覆盖所有当前与未来实体。

2. **可组合能力特征（`object_types` + 11 个正交 Trait）**：
   不再按业务名写死 `if (type === "document" || type === "task")`，一切内核横切行为只检查 **Type 声明的 Trait 集合**：

| Trait 类别 | Trait 名称 | 赋予对象的内核能力（零业务代码自动生效） | 底层承载 |
| :--- | :--- | :--- | :--- |
| **通用横切 Trait** | `Scoped` | 空间归属、6 口 Fail-Closed 权限隔离、5 级 `ContentTrustTier` | `objects` 一等列 |
| | `Taggable` | 多态标签、工作区标签重命名原子联动、标签作用域过滤 | `entity_tags` (FK → `objects`) |
| | `Linkable` | 双向链接、反向链接、关系图谱、引用失效修复 | `entity_links` (FK → `objects`) |
| | `Commentable` | 实体讨论、文本/区域批注、`@agent` 防环唤醒 | `entity_comments` (FK → `objects`) |
| | `Propertied` | 工作区/空间级自定义字段 Schema、类型校验与范围检索 | `entity_property_schemas` + `entity_property_index` |
| | `Searchable` | FTS5 关键字检索 + `entity_chunks` 向量语义召回 | `search_fts` + `entity_chunks` |
| | `Bindable` | 挂载 ADE AI 线程会话、双轨责任委派与防环唤醒 | `ade_thread_bindings` + `thread_wake_events` |
| | `BlobBacked` | 关联不可变物理文件、去重、自动按 MIME 触发衍生提取 | `object_blobs` → `blobs` + `blob_derivatives` |
| **专用高性能 Trait** | `ProseBody` | Markdown 正文、章节 Patch、版本快照 `document_revisions`、`` ```inkade-task `` 嵌块、Yjs 实时协同 | `document_bodies` / `document_revisions` |
| | `TreeBody` | 稳定 `nodeId` + `fractional-indexing` 增量大纲树、镜像节点、跨日顺延 | `outline_nodes` |
| | `WorkItem` | 工作流状态机、项目冻结前缀单调序号（`KEY-123`）、人类/AI 双轨责任、排期与提醒 | `tasks` / `projects` / `workflow_states` |

> **唯一写权**：对象头负责身份、工作区、空间、可见性、信任、回收状态和对象版本。专表负责正文、树结构、序号、状态机与自身约束。每个字段只允许一个权威写入者；冗余查询列必须注明来源、同事务投影、重建和漂移校验。通用 patch 不得绕过专表命令。没有实际消费者的 Trait 不提前建设。

3. **物理文件与语义彻底分离：`blobs` + `blob_derivatives` + `BlobProcessor`**：
   - **`blobs`（纯物理内容寻址层）**：只保存 `id`, `workspace_id`, `sha256`, `byte_size`, `mime_type`, `storage_key`, `lease_expires_at`, `deleted_at`。它不关心这个文件是文档插图、任务附件、录音源还是独立资产，没有 `space_id` 和标签负担。
   - **`blob_derivatives`（可重算衍生缓存）**：存放缩略图、尺寸/页数/时长/EXIF 等结构化元信息、以及 OCR/PDF/ASR 提取的纯文本（供 `Searchable` 索引消费，不走跨端 Sync）。
   - **`object_blobs(object_id, blob_id, role)`**：唯一的引用边（`role`: `primary | inline | cover | source | attachment`）。
   - **`BlobProcessor` 插件注册表**：按 `mime_type` 匹配异步处理器（`application/pdf`、`audio/*`、`image/*`、`text/*`...），替代当前分散在 `pdf-service.ts`、`ingest/audio.ts`、`document_assets` 里的专用伴生壳逻辑。
   - **可见性不等于可回收性**：V3.2 单条索引 SQL 孤儿 GC 必须保护活跃对象与可恢复的回收站对象（`objects.deleted_at IS NULL`，绝不把回收站变成半永久删除）；保留期历史修订与可逆审计的全量字节 pin 拆分至后续独立切片。确认不存在未过期租约与有效引用后，持久化待删除记录并按物理键串行复核、隔离、重试。禁止因本次视图不可见而删文件。

4. **视图与对象完全解耦（View / Renderer Registry）**：
   - `saved_views` 面向统一 `ObjectQueryAST`，内置通用视图容器：`List` / `Table` / `Board` / `Gallery` / `Calendar` / `Graph`。
   - 任何拥有对应 Trait 的对象（例如带 `BlobBacked` 的对象自动在 `Gallery` 展示缩略图、带日期属性的对象自动进 `Calendar`、带 `WorkItem` 或状态枚举属性的对象自动进 `Board`）开箱即用，不再为新实体手写一套独立列表页与筛选条。

---

### 支柱二：单 SQLite 内核与唯一命令/查询管线

#### 3.2 打破“37 Port + 禁 Drizzle”虚抽象

- **明确存储选型 ADR**：放弃无实际实现的 `"postgres"` 方言壳；Inkade 以 **SQLite WAL + FTS5** 为唯一一等数据库引擎。未来若提供多租户云托管 SaaS，采用行业成熟的 **Database-per-Workspace（每工作区独立 SQLite / LibSQL / LiteFS）** 物理隔离架构——既保持 100% SQLite 原生特性与单租户极低延迟，又天然消除跨租户数据泄漏风险。
- **`@inkade/db` 收敛为 1 个深内核（`InkadeDbKernel`）+ 7 个高内聚 Store**：
  1. `ObjectStore`（统一 `objects` 读写、Trait 投影、`IN` 批量鉴权加载、软删/回收站/级联）
  2. `WorkStore`（`tasks`、`projects`、`milestones`、`workflow_states`、单调序号与提醒）
  3. `ProseTreeStore`（`document_bodies`、`document_revisions`、`outline_nodes` 原子树操作）
  4. `BlobStore`（`blobs`、`blob_derivatives`、`object_blobs`、租约与单 SQL 孤儿 GC）
  5. `SearchRagStore`（`search_fts`、`entity_chunks`、`chunk_embeddings` + 统一 6 口 Scope 下推）
  6. `SyncAuditStore`（`sync_changelog`、`sync_entity_checksums`、`sync_applied_mutations`、`audit_logs` 批次撤销）
  7. `WorkspaceAuthStore`（`workspaces`、`members`、`spaces`、`api_tokens`、`project_scope_rules`、`preferences`、`ai_settings`）
- **删除内容**：全部 33 个 `.port.ts` 镜像文件、37 个细碎单表 repo 外壳、已删除的 7 层 `wiring/` 手工依赖注入拼装（改为直接注入 `InkadeDbKernel`）。

#### 3.3 单一领域命令管线（`CommandPipeline`）

将当前 REST、MCP、Import、Sync Push 四套分散的写入编排全部合并为唯一的 **`executeCommand(ctx, principal, command)`**（支持单个命令与 `groupId` 原子命令组）：

```text
Ingress (REST Route / MCP Tool / Import Commit / Sync Push)
  │  [1. 仅做传输解码与基础格式校验，严禁直接写库或手写权限判断]
  ▼
CommandPipeline.execute(principal, command):
  ├─ Stage 1 · Identity & 6-Mouth Scope Guard
  │    • 单条 SQL 批量加载目标 object(s) 与空间树（取代 50 并发逐条查）
  │    • 统一判定 spaceIds / allowedEntityTypes (含 custom:*) / tagAllowlist /
  │      allowedTrustTiers / permission / denyHardDelete
  ├─ Stage 2 · Type Schema & Trait Invariant Validation
  │    • 校验 data_json 符合 ObjectTypeDefinition + entity_property_schemas
  │    • 若带 ProseBody / TreeBody：统一提取 inline #tag 并二次验 tagAllowlist，
  │      提取内联 blob 引用与 wikilink（彻底封死 outline/import/sync 旁路）
  │    • 自动维护 owner_attested_hash 降级失效与防篡改规则
  ├─ Stage 3 · Single SQLite Atomic Transaction (kernel.withTx)
  │    • 写入 objects + 对应专用扩展表（如有）
  │    • 同事务更新 object_blobs / entity_tags / entity_links / entity_property_index / search_fts
  │    • 同事务追加 sync_changelog（含 prev_trust_tiers / scopeRoot）+ sync_entity_checksums
  │    • 同事务记录 audit_logs（带 batchId 可逆回滚载荷）
  └─ Stage 4 · Post-Commit Out-of-Tx Side Effects
       • 发布 SSE sync.poke & 实时事件（Workspace 隔离）
       • 触发 inkade.wake.v2 防环唤醒与异步 BlobProcessor 队列
```

#### 3.4 前后端共享的 `ObjectQueryAST → SQLite SQL` 编译器

- 在 `packages/core` 定义唯一的 `ObjectQueryAST`（支持对象类型集合、空间子树、标签、TrustTier、自定义属性比较运算符、全文关键词、关联边过滤、排序键、Keyset 游标分页）。
- 在 `packages/core` 提供纯函数 **`compileObjectQueryToSql(ast, scopeFilter, dialectProfile)`**（输出标准 SQLite 参数化 SQL）：
  - **服务端**直接针对 `objects` + 扩展表 + `search_fts` 执行；
  - **客户端**按已落地的 V3.4b Gate 0 Go 终态运行：Web（`@journeyapps/wa-sqlite@2.0.11` 统一 SQLite）与 Mobile（`expo-sqlite`）复用同一套 SQLite SQL 编译器，不维护 Dexie AST 执行器（Dexie/MiniSearch 已物理退役）；
  - **验收**使用相同数据、授权和水位跑确定性黄金样例测试（含中文、空值、同值排序、keyset 分页、权限收缩与本地待发覆盖层）。

---

### 支柱三：共用同步传输与可验证的多端语义

#### 3.5 Sync V3：先证明语义无损，再决定哪些操作可以合并

下表是候选分类，不是操作数上限。逐项映射现有操作的身份、幂等、授权、依赖、冲突、合并和撤销；差异无法无损表达时保留强类型领域命令。禁止以任意 JSON 或把命令名藏进 `action` 的方式完成数量指标。

| 原语 | 覆盖范围 | 冲突与合并策略 |
| :--- | :--- | :--- |
| `object.upsert` | 创建或全量更新任意内置/自定义一等对象（含 `object_types`、`saved_views`、`spaces`、未来新类型） | 幂等客户端 ID 映射 + 服务端 `assignedFields` 回写（如 `task_key`） |
| `object.patch` | 任意对象的头字段或 `data_json` 属性级增量补丁 | 乐观锁 `baseVersion` + 字段级 LWW/三路合并 |
| `object.lifecycle` | 任意对象的 `trash` / `restore` / `hard_delete` | 单调级联关闭 + `entity_roots/objects` 外键清理 |
| `relation.mutate` | 通用边增删改：`entity_tag` / `entity_link` / `object_blob` / `entity_comment` / `thread_binding` | 确定性稳定 ID 原位 Upsert，零重复衍生边 |
| `prose.patch` | 具有 `ProseBody` Trait 的正文修改 | 章节级 / Markdown 三路合并 + `document_revisions` + ManualMerge 审阅 |
| `outline.batch` | 具有 `TreeBody` Trait 的节点树操作 | 稳定 `nodeId` 增量操作 + `baseDeletedAt` 复活契约（禁用 0 节点空大纲复制） |

**防静默丢数据护栏（面向未来发布的永久机制）**：未发布、零外部用户阶段不编写用完即扔的一次性 V2→V3 Outbox 转换器；改为永久修复 `engine-lifecycle.ts` 的 `deadLetterLegacyOutboxMutations`——当协议版本不匹配且本地任意命名空间仍有未排空的待发操作、冲突、草稿或待传附件时，**fail-closed 阻断新协议启动并引导用户先同步或导出逃生包**，严禁把未识别的待发编辑静默丢入不可重试死信；仅在确认本地待发已排空（或用户显式放弃）后重建可再生副本。

#### 3.6 各端存储策略

| 运行端 | 本地存储引擎 | 并发与生命周期协调 | 特殊说明 |
| :--- | :--- | :--- | :--- |
| **Server** | 原生 SQLite (WAL + FTS5) | 进程内写串行事务队列 | 单一权威数据库（云托管按 Workspace 分库） |
| **Desktop** | 同构内嵌 `apps/server` Sidecar SQLite | 本地 Loopback + Tauri 进程守卫 | 无需浏览器 OPFS；直接提供本地 Markdown 镜像目录与导入导出 |
| **Mobile (RN)** | 原生 `expo-sqlite`（Outbox / Replica 双区表） | 单实例进程 + 严格 FIFO 事务互斥锁（`runInSqliteTransaction`，无嵌套猜测） | 切后台（`AppState`）触发即时草稿刷盘；本地大文件按配额走沙盒文件缓存 |
| **Web (Browser/PWA)** | **已落地 V3.4b**：`@journeyapps/wa-sqlite@2.0.11` 统一 SQLite双区（Dedicated Worker + 同步 `wa-sqlite.wasm` `OPFSCoopSyncVFS`；隐私模式/不可用 OPFS 懒加载异步 `wa-sqlite-async.wasm` `IDBBatchAtomicVFS`）；Dexie/MiniSearch/`./idb`/`./worker` 已物理退役 | Dedicated Worker 持库 + Web Locks 选主 + BroadcastChannel RPC（`local_rpc_dedup` 幂等去重）+ 零 COOP/COEP；>1 MiB 外部 Blob 侧车溢出（OPFS/IDB）+ SW `CacheStorage` 离线附件；多标签/崩溃恢复/登出隔离已测 | 不部署双写桥；与 Mobile 共用 `@inkade/sync-engine/sqlite-adapter` 双区 schema |
| **Clipper (MV3)** | 轻量 Chrome/Firefox Storage（`content-loader <= 15KB`） | `withClipperConnectionLock` + 封存槽上限 fail-closed | 不在扩展里塞 WASM SQLite；仅复用统一的 `CommandEnvelope` 与跨 token 验证恢复协议 |

---

### 支柱四：多端行为一致性契约与移动端清晰边界

为防止再次出现“Web 修了某个防丢逻辑、Mobile 漏掉”的割裂，划清 **Headless Core（强制一致）** 与 **PlatformAdapter（允许且必须差异化）** 的绝对红线：

#### 3.7 必须 100% 统一在 `@inkade/sdk`（无 DOM）的行为

1. **会话与登出防丢守卫（`SessionLifecycleController`）**：任何端执行 `signOut` / 切换账号 / 切换工作区前，统一调用同一个 `assertNoPendingLocalWork(outboxStore)` 检查所有持久 namespace 的待发队列、死信与未上传 Blob，彻底根除类似 `[P0-01]` 的端间分叉。
2. **对象读写与乐观更新状态机（`ObjectReplicaController`）**：Web、Desktop、Mobile 共享副本订阅与服务端 Delta 语义，统一冲突裁决、ManualMerge 写回与乐观创建回滚。
3. **草稿防丢核心机（`DraftSafetyController`）**：统一的脏状态追踪、节流写盘与崩溃草稿恢复；宿主只负责把平台生命周期信号喂给它（Web 喂 `pagehide`/`visibilitychange`，Mobile 喂 `AppState`）。
4. **查询与权限裁剪**：共用 `ObjectQueryAST` 语义，按 3.4 节对账。明确区分普通 `401`（暂停同步、保留全部本地工作）、单资源 `403`（仅阻断该资源）与显式当前会话 `TOKEN_REVOKED`（隔离纯个人本地新建未推送草稿供逃生导出，物理清空受限副本、缓存与凭证）。

#### 3.8 必须按平台差异化保留的 4 个极薄 `PlatformAdapter`

1. **`EditorHostAdapter`（独立 `@inkade/editor-host` 包，V3.5 已落地）**：
   - 原 `apps/web` 内嵌编辑器构建配置（已退役）已彻底剥离为独立的零路由、零全局状态包 **`packages/editor-host`**（依赖 `@inkade/core` + `@inkade/editor` + `@inkade/ui` + `@inkade/i18n`，零 `@inkade/sdk`/`apps/*`）。
   - 定义强类型 **`EditorBridgeContract`**（`packages/editor-host/src/bridge-contract.ts`：文档加载、大纲节点增删、任务嵌块点击、Undo/Redo 栈状态、草稿脏标记、动态按需加载 Mermaid/KaTeX/当前语言包），强制同源 `event.origin`、无条件 `sessionToken` 与冷启动 KaTeX 动态水合。
   - **Web 端**：同进程直接挂载并内存调用；**Mobile 端**：RN WebView 加载 `packages/editor-host/dist`（直接同步 `apps/mobile/assets/web-dist`，`<= 8.50 MiB`）并通过桥接同步至 Native 顶栏与原生弹窗，继续严守启动闭包体积预算（消除跨 App 拷贝脚本和 Web 路由泄漏风险）。
2. **`LifecycleAndStorageAdapter`**：Web 走多标签页 Web Locks 选主；Mobile 走单进程 `AppState` 切后台立即落盘与原生沙盒文件缓存淘汰。
3. **`FileAndMirrorAdapter`**：Desktop 走 Tauri `mirror_fs.rs` 双向本地文件夹镜像 + 原生对话框；Web 走按账号隔离的增量 Markdown ZIP 下载；Mobile 走系统相册/文件/录音选择器与 Share Sheet。
4. **`NavigationAndChrome`（UI 外壳）**：Web 保留桌面级 Split-Pane、Right Rail（`<1440px` 互斥）、`⌘K` 命令面板与快捷键；Mobile 坚持 Native-First 单列堆栈、原生 Tab Bar、Bottom Sheet 与触控手势规范——**共用同一个 Headless ViewModel，不强求两端像素长得一样**。

---

### 支柱五：以变更范围验收扩展能力

回答最核心的长期问题：**“以后如果再增加图片资产、文件中心、阅读稍后、闪卡、联系人、白板、甚至用户自定义实体，需要改哪些代码？”**

| 扩展类型 | 举例 | 允许变更 | 必须证明 |
| :--- | :--- | :--- | :--- |
| 纯字段 | 书签、联系人 | 注册类型与字段 | 不加专用 SQL 表、权限分支和 MCP 工具；未声明能力不可调用 |
| 强约束业务 | 有独立版本、唯一约束或高频查询的文件资产 | 本域专表、索引、命令、展示和必要的注册 | 不改文档、任务、大纲的表或写逻辑，不造假文档；删除本域后原业务仍通过 |
| 新语义 | 不同合并规则的画板 | 本域命令、合并与渲染器；必要时单独评审协议扩展 | 给出通用命令无法无损表达的反例，再扩展最小共用接口，不预建插件框架 |

**验收方法**：在 V3.2 Wave 5 集成测试中同时用 1 份纯字段样例（`custom:media_asset`）和 1 份带独立专表及唯一约束的领域样例验证——两者均不得修改文档、大纲、任务既有写路径，也不得造假文档。新增入口复用 `query_entities`、`manage_object_type`、`manage_object` 等已规划契约，保留大纲、任务委派等专用语义；工具总数不超过 42。**安全默认**：尚无对应人类可见管理/撤销入口的 `custom:*` 类型，默认拒绝外部 Agent 静默写入（直至后续管理 UI 切片落地或工作区显式开启）。

---

## 4. 质量约束与门禁迁移

以下是设计取舍，不授权绕过仓库 `AGENTS.md`。迁移前后必须能逐项对照验证范围和阈值。

| 拟废除的旧规则 / 禁区 | 废除原因 | 替代的新架构不变量 |
| :--- | :--- | :--- |
| 禁止 `apps/server/src/services` import `drizzle-orm` | 单一存储引擎就是 SQLite；硬隔离制造了 33 个虚 Port 与循环 N+1 查 | 禁止的是**“绕过 `ScopeSqlCompiler` 的裸表读写”**，而不是 Drizzle 本身 |
| 保留 37 个窄端口与 `task.*.repo.ts` 四拆壳 | 极高的样板与 `wiring/` 维护税，零多库收益 | 按深模块边界收敛为 `InkadeDbKernel` 下的 7 个聚合 Store |
| 以相同数据库判断跨端一致 | 引擎相同不保证查询、冲突、草稿一致 | 对照行为契约，换库单独举证 |
| 保留绑定旧实现细节的性能单测（如 `maxRowsPerStatement <= 1`） | 锁死了 SQL 优化（直接导致 A4 附件探针合并被迫回滚） | 改为行为契约断言（`O(1)` 查询次数、走索引/无正文下沉 JS、真实延迟预算） |
| 用棘轮永久容忍存量坏账（历史 `75 deadExports` / `213 silentCatch` / `297 escapes`） | 把历史债固化为永久基线 | V3 收尾已清零 `deadExports`；V3.5 按 ~5% headroom 收紧健康度棘轮（`silentCatches 213 -> 201`，`hardcodedCjkStrings 97`，`typeAssertionEscapes 297`，`highComplexityFunctions 32`，`maxCyclomaticComplexity 54`），只降不升 |

**五类验证职责（不是删减现有 14 项静态检查的理由）**：
1. **类型与代码卫生**：`bun run typecheck` + 全量 `bun run lint`。移动代码时同步迁移检查范围、实测覆盖与变异目标；旧路径消失或标记退休不能代替新路径的等强验证。
2. **依赖图与许可证**：`bun run check:deps`（严格五层单向 DAG、零循环依赖）+ `bun run check:licenses`（纯 MIT / 宽松协议）+ `check:knip`（`deadExports = 0`）。
3. **内核安全与数据契约测试**：6 口 Fail-Closed SQL Scope Pushdown 矩阵、单命令管线防绕过测试、SQLite 外键级联 `PRAGMA foreign_key_check = 0`、FTS5 Schema 校验。
4. **同步协议形式化验证**：TLA+ / TLC（`.agents/skills/verify-sync-protocol/`）覆盖 Sync V3 通用原语、CVR 范围收敛与多端冲突复活。
5. **真实端到端验证**：`verify-inkade` 全栈驱动 + Playwright E2E/A11y + `@inkade/editor-host` 独立闭包体积门禁。

---

## 5. 执行顺序与放行条件

主线顺序：**V3.1（已落地 `d7fdeb95`）→ V3.1.1 收口（已落地 `bd4772ac`）→ 提前跑 V3.4b Gate 0 实验定 Web 存储选型（Go）→ V3.2 瘦身版（已落地 `573fd4a6`）→ V3.3（已落地 `740ca554`）→ V3.4a（已落地 `b7aa0434`）/ V3.4b（已按 Go 落地 `09d7ebd7`）→ V3.5（已落地，工作树待归档提交）**。V3.4a 的会话与草稿安全切片在 V3.1.1 后即可穿插推进；V3.5 的编辑器拆包不依赖换库，也可独立验证。独立表示无技术依赖，不表示多人并发改同一工作树——始终坚持一个执行负责人、每次一个可验证切片。

### 执行终态记录（V3.5 封版）

| 阶段 | 提交 | 终态 |
| :--- | :--- | :--- |
| **V3.1 Kernel + CommandPipeline** | `d7fdeb95` | **已落地**：concrete `InkadeDbKernel` + 7 Stores，REST/MCP/Import/Sync 统一 `CommandPipeline`，`deadExports` 清零 |
| **V3.1.1 副作用与事务卫生** | `bd4772ac` | **已落地**：`PostCommitQueue.discard()` 防复活、`mergeFrom()` 阶段语义、内层回滚重绑可下载原字节、正文/大纲认领同生共死 |
| **V3.2 开放对象与内容寻址 Blob** | `573fd4a6` | **已落地**：`objects`/`object_types` + 零 DDL `custom:*`；纯物理 `blobs`+`blob_derivatives`+`object_blobs`+`pending_blob_unlinks`；单 SQL 零正文扫描隔离 GC；9 表复合 FK 级联 |
| **V3.3 Sync V3 + 统一查询编译器 + 12 不变量 TLC** | `740ca554` | **已落地**：`protocolVersion=3`、7 大家族、21 保护字段、6 列别名隔离、D5 护栏、Mode C CVR、64 桶校验和；`compileObjectQueryToSql` 强制 `scopeFilter` + keyset；TLC 12 不变量 0 违例 |
| **V3.4a 零 DOM SDK 控制器** | `b7aa0434` | **已落地**：`@inkade/sdk/offline` 退役；`SessionLifecycleController` / `DraftSafetyController` / `ObjectReplicaController` 平台中立落地并受零 DOM/零 RN 守护 |
| **V3.4b 统一 Web/Mobile SQLite** | `09d7ebd7` | **已落地（Gate 0 Go）**：实际 Web 存储选型为 **`@journeyapps/wa-sqlite@2.0.11` 统一 SQLite**（`OPFSCoopSyncVFS` + 隐私模式懒加载 `wa-sqlite-async.wasm`/`IDBBatchAtomicVFS` + 零 COOP/COEP + >1 MiB 侧车溢出 + Leader RPC/`local_rpc_dedup` + SW `CacheStorage`）；`./idb`、`./worker`、Dexie、MiniSearch、fake-indexeddb 已物理退役；Web 与 Mobile 共用 `sqlite-adapter` 双区 schema |
| **V3.5 独立 `@inkade/editor-host` 与硬化质量门禁** | 待归档提交（本轮工作树） | **已落地**：`packages/editor-host`（依赖 `core + editor + ui + i18n`，零 SDK/apps；`dist` 直接同步 `apps/mobile/assets/web-dist`）；`bridge-contract.ts` 同源 + 无条件 `sessionToken` + 冷启动 KaTeX 动态水合；`katex-css`/`zod-jitless` 下沉；覆盖桶 23（22 现役 + 1 退役 `apps/web/src/features/mobile-editor/` `replacedBy` 等强替代）、变异目标 359 现役 + 10 退役 = 369、CI `--ci-auto`/`--require-distinct-base` 防自比基线；`HEALTH_RATCHET_CEILINGS` 按 5% headroom 收紧（`silentCatches 213 -> 201`） |

**平台验收真实边界**：Web、Desktop、Clipper、CLI、ADE 插件与 `@inkade/editor-host` 离线包均已构建/校验；**Android/iOS 物理真机轮次本轮记录为 `untested`**（本机无物理真机硬件，不以浏览器 E2E、模拟器或匹配的构建产物冒充真机通过），**必须在公开发布前补齐真机签收**（离线编辑、挂起、强杀、重启、重连、冲突与未发草稿对照）。

**每次交接**记录基线、受影响路径、实测命令与结果、未测端与下一条未完成任务。旧计划中的文件行号是定位提示，实际契约以行为规格为准。遵循 `AGENTS.md` 未发布零外部用户的单基线策略：每期一次性切换所有调用方与测试，**不为零外部用户编写用完即扔的过渡迁移器**，同时绝不以静默丢数据、放宽检查或跳过实测换绿。未完成不得勾选、归档或宣称发布。

**执行索引**：从 [V3.1.1 接管清单](../openspec/changes/v3-1-1-pipeline-stabilization/tasks.md) 第 0 节收口，随即执行 [V3.4b Gate 0 务实实验](../openspec/changes/v3-4b-web-sqlite-storage/tasks.md) 第 0 节拍板 Web 存储选型，再沿主线推进 [对象与文件（V3.2）](../openspec/changes/v3-2-open-objects-and-blob-decoupling/tasks.md) → [查询与同步（V3.3）](../openspec/changes/v3-3-sync-v3-and-unified-query-compiler/tasks.md) → [会话、草稿与副本（V3.4a）](../openspec/changes/v3-4a-headless-sdk-lifecycle/tasks.md) / [Web SQLite 落地（V3.4b，仅 Gate 0 Go）](../openspec/changes/v3-4b-web-sqlite-storage/tasks.md) → [编辑器与发布（V3.5）](../openspec/changes/v3-5-editor-host-decoupling-and-gate-streamlining/tasks.md)。归档时同步更新链接；清单里的提交、归档和发布步骤不构成额外操作授权。

### Phase V3.1 · 后端单核拆墙与单一命令管线（已落地 `d7fdeb95`）
- **目标**：废除 33 个 `.port.ts` 与 `wiring/` 胶水，建立 concrete `InkadeDbKernel`（7 个深模块 Store）与唯一 `CommandPipeline`；将 REST / MCP / Import / Sync Push 四条写入全部收口到同一条鉴权/校验/事务管线。
- **顺手收尾历史遗留**：同步将 `batchLoadEntityTargets` 改为 SQL `IN (...)` 批量鉴权、清理 `70` 条基线 `deadExports`。
- **验收标准**：`typecheck`、`lint`、全部服务端集成/安全矩阵测试（SZ-10 / `allowedTrustTiers` / inline `#tag`）、`check:knip (deadExports=0)` 全绿；REST/MCP/Import/Sync 外部契约零破坏。

### Phase V3.1.1 · 先证明写入不会损坏数据（已落地 `bd4772ac`）
- **先跑反例并修补小瑕疵**：`apps/server/src/application/command-effects.test.ts`、`apps/server/src/services/sync/sync-push-pipeline.test.ts`。验证内层回滚后外层重绑仍能下载原字节；给 `PostCommitQueue.discard()` 增加防复活守卫并统一 `mergeFrom()` 阶段语义；正文、章节和大纲的认领与写入同生共死；同步正文准备在锁外，锁内复核重放、别名、版本和权限。清掉 W3C2 遗留的 5 个 `*.tmp.*` 文件和 `command-effects.test.ts` 的 5 处 lint 错误。
- **再收尾**：核对未完的 REST 接入、导入部分提交、审计与变异目标，跑完全量里程碑门禁并归档。内存队列只保证进程内提交顺序，跨崩溃的文件删除由 V3.2 持久化处理。

### 提前决策门：Phase V3.4b Gate 0 · 1 天务实实验定 Web 存储选型（已判 Go）
- **为什么提前**：先确定 Web 是切 `wa-sqlite` 还是留 Dexie，避免 V3.3 白写或反复返工双端查询适配。
- **务实 Go/No-Go 标准**：在隔离原型上对比 1k / 5k / 20k 文档、中英文检索召回、Chromium/Firefox/WebKit（含隐私模式 `IDBBatchAtomicVFS`）、20 MiB 溢出、强杀 `PRAGMA integrity_check` 与 SW 4 MiB 包预算。**只要满足既有 20,000 篇用户体验预算（`OFFLINE-SYNC-ENDSTATE-ARCHITECTURE.md` §6）且无致命兼容性/正确性缺陷即判 Go**——消除双端查询维护税本身就是核心长期收益；任一预算或兼容性不达标则果断 No-Go 留 Dexie，绝不阻塞 V3.5 或发布。

### Phase V3.2 · 瘦身自洽的开放对象内核与 Blob 物理/语义解耦（已落地 `573fd4a6`）
- **目标**：升级 `entity_roots` → `objects` + `object_types`（对象头与专表单一写权，同时支持零 DDL `custom:*` 与未来独立专表挂接）；建立纯物理 `blobs` + `blob_derivatives` + `object_blobs` + `pending_blob_unlinks` + `BlobProcessorRegistry`；单条索引 SQL 孤儿 GC **保护活跃对象与可恢复回收站对象**（`objects.deleted_at IS NULL`，零正文扫描、绝不回收站丢图）；扩展独立对象 ZIP 导出契约脱离 `documentPath`；对尚无人类可见管理界面的 `custom:*` 类型默认禁止外部 Agent 静默写入。
- **明确瘦身边界（不塞进 V3.2）**：零外部用户阶段按单基线 SQL 重建，**不做**一次性旧 dev 库满载原地迁移与断点注入演练；**拆出**“历史修订/可逆审计全量 blob pin”与“Web/Mobile 动态对象管理 UI”到后续独立小切片。
- **验收标准**：单基线重建、`PRAGMA foreign_key_check = 0`、Wave 5 同测 1 个纯字段 `custom:media_asset` + 1 个独立专表样例证明不改无关领域、独立资产 ZIP 往返、回收站恢复下载原字节、1-SQL 隔离 GC 与安全矩阵全绿。

### Phase V3.3 · 统一 Query-to-SQL 编译器与语义无损 Sync V3（已落地 `740ca554`）
- **先验收查询，再切换协议**：在 `packages/core` 实现 `ObjectQueryAST -> SQLite SQL` 编译器与 SQLite 副本热列/`local_replica_property_index`。若提前的 V3.4b Gate 0 为 Go，则跳过完整 Dexie 查询适配（直接由 V3.4b 切向 SQLite）；若为 No-Go，则补齐 Dexie 操作符矩阵与显式报错契约。
- **语义无损同步**：以 6 类原语为候选分组但不设数量硬指标，保留 `prose.patch`（必填 `baseVersion` + `baseContentSha256` + `contentMarkdown XOR contentBlobSha256`）、`outline.batch` 及必要的 `daily.append` 强语义；完成受保护字段矩阵、混凝土 `custom:*` CVR、`workspaceSchemaVersion` 与 12 条 TLC 不变量。
- **永久升级护栏取代一次性转换器**：不为零外部用户造用完即扔的 V2→V3 Outbox 转换器；将 `deadLetterLegacyOutboxMutations` 改造为永久 fail-closed 协议不匹配守卫（本地仍有未排空待发数据时阻断启动并引导同步或导出逃生包），单次切换所有发射端与消费端。

### Phase V3.4a · 零 DOM Headless SDK 会话、草稿与副本收敛（已落地 `b7aa0434`）
- 会话与草稿安全控制器可在 V3.1.1 后独立落地；副本控制器在 V3.3 后接入。
- 严格区分主动退出、普通 `401`（暂停同步保工作）、单资源 `403`（仅阻断该资源）与显式当前会话 `TOKEN_REVOKED`（隔离纯个人本地新建未推送草稿供逃生导出以兑现中英文文案承诺，物理擦除受限副本、附件缓存与凭证）。

### Phase V3.4b · Web `wa-sqlite` 落地（已按 Gate 0 Go 落地 `09d7ebd7`）
- 已实施浏览器 `@journeyapps/wa-sqlite@2.0.11` Dedicated Worker、OPFS/IDB VFS 懒加载、>1 MiB 溢出、幂等跨 Tab RPC（`local_rpc_dedup`）、删除 Dexie/MiniSearch/`./idb`/`./worker` 及混沌 E2E；Web 实际存储终态即统一 SQLite。

### Phase V3.5 · 独立 `@inkade/editor-host` 脱耦与等强门禁封版（已落地，工作树待归档提交）
- **目标**：将嵌入式编辑器从 `apps/web` 独立拆包为 `packages/editor-host`，确立无条件 `sessionToken` 的 `EditorBridgeContract` 供 Web 与 Mobile 平级消费；落地防偷降覆盖/变异门槛的 `retired?: true` + `replacedBy` 等强替代校验与 CI `--ci-auto`/`--require-distinct-base` 真实基线对比；刷新 `AGENTS.md`、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT-STANDARDS.md` 与本文。
- **验收标准**：Web / Mobile / Desktop / Clipper / CLI / ADE 插件全量构建通过、`@inkade/editor-host` 独立闭包预算与冷加载数学渲染通过、全套 `verify-inkade` + Playwright E2E + A11y 全绿；**Android/iOS 物理真机轮次当前如实记录为 `untested`**（不伪造通过也不阻断独立包集成，公开发布前必须补齐真机签收）。

---

## 6. 明确的非目标与防过度设计红线

为了让后续重构能局部完成，明确 **5 条绝不做的事**：
1. **不把 `outline_nodes`、`tasks`、`document_revisions` 强行揉进无类型 JSON**：重结构、高并发、强序号约束的核心域继续享受关系表索引与外键保障，通过 `objects.id` 挂接而非消灭关系表。
2. **不引入运行时动态 `ALTER TABLE` 或纯 EAV 全拆行**：动态属性统一走 `data_json` + 派生索引表，保证迁移文件永远只有一份清晰可控的基线 SQL。
3. **不在浏览器插件 Clipper 注入脚本里强塞 SQLite-WASM**：尊重 MV3 注入体积极限（`<= 15KB` loader），Clipper 只共用协议信封与认证恢复契约。
4. **不追求 Web 与 Mobile 的像素级 UI 趋同**：统一的是 Headless 数据/同步/安全/编辑协议，UI 壳与交互手感坚持各自平台原生。
5. **不保留任何 V2→V3 兼容垫片或双写桥**：遵循 Inkade 零外部用户、零兼容策略，每个阶段内一次性迁移全部调用方与测试，当期删净旧代码。

---

## 7. 参考依据与工程来源

- **仓库实测依据**：`packages/core/src/entity-registry.ts`、`packages/core/src/types/common.ts`、`packages/core/src/sync/op-metadata.ts`、`packages/db/src/schema/sqlite/entities-kernel.ts`、`packages/db/src/repositories/sqlite/kernel.ts`、`packages/db/src/repositories/sqlite/{scope-pushdown.ts,stores}`、`packages/sync-engine/src/{core,sqlite,browser}`、`apps/server/src/services/{create-services.ts,entity-target-auth.ts}`、`docs/ARCHITECTURE.md`。
- **行业架构参考**：
  - Notion — *The Data Model Behind Notion's Flexibility* & *How We Sped Up Notion in the Browser with WASM SQLite*（OPFS + 单主 Worker 协调）
  - PowerSync — *The Current State Of SQLite Persistence On The Web (May 2026 Update)* & *JavaScript Web SDK VFS and Multi-Tab Support*（`wa-sqlite` `OPFSCoopSyncVFS` + `IDBBatchAtomicVFS` 无痕降级 + Web Locks 防标签页挂起实测）
  - Anytype (`anytype-heart` / `anytype-ts`) — Object / Type / Relation / Layout 四元对象系统
  - Tana — Supertags 与可组合字段/视图模型
  - Linear Sync Engine — 模型元数据驱动的对象图与局部同步机制
  - John Ousterhout — *A Philosophy of Software Design*（深模块、信息隐藏、消除浅封装与变更放大）
