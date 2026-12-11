# Inkade Enterprise Kernel V2 — 零兼容企业级通用底座与 AI-Native 重构计划（FINAL v3.0 · 红队淬火冻结版）

> **文档状态**：**FINAL v3.0（全部拍板已锁定冻结）** — 经 4 路独立只读红队 `@thread:thr_7s896v3rzr` / `@thread:thr_8q3ajwkcub` / `@thread:thr_tp7jh245mu` / `@thread:thr_d3pbqi39sw` 逐行对照源码与 SQLite 3.54.0 实测淬火（22 项 P0 + 24 项 P1 + 3 处勘误全部吸收），并完成最后 3 项交叉权衡拍板（项目前缀冻结短编号、`dist-mobile-editor` 隔离 TaskEmbed + 动态上调硬安全阀至 8.50 MiB、`M1` 直接物理全删旧符号并沿 DAG 单调扩张绿编译边界）。  
> **红队原始报告存档**：[rt1-db.md](file:///Users/euanguo/.bb/thread-storage/thr_3ihg34viav/redteam/rt1-db.md) · [rt2-sync.md](file:///Users/euanguo/.bb/thread-storage/thr_3ihg34viav/redteam/rt2-sync.md) · [rt3-ai.md](file:///Users/euanguo/.bb/thread-storage/thr_3ihg34viav/redteam/rt3-ai.md) · [rt4-eng.md](file:///Users/euanguo/.bb/thread-storage/thr_3ihg34viav/redteam/rt4-eng.md)  
> **前置基线**：等待 `@thread:thr_nne5drrbaz` 完成 `feat/first-principles-convergence` Wave 5 终验并合入 `main` 后，基于干净 `main`（已含 `AGENTS.md` 零兼容铁律 `b64dff8c`）创建隔离 worktree `arch/enterprise-kernel-v2` 实施。  
> **最高工程纪律**：Inkade 处于未发布、零外部用户阶段（见 `AGENTS.md`）。**严禁保留任何运行时兼容层、双写桥接、旧表迁移 Shim 或伪装适配器**；交付合并到 `main` 时所有旧表、旧符号、旧序列化垃圾必须经机器门禁证明彻底归零。

---

## 0. 架构拍板、标杆融合与 v3.0 红队核心校准

### 0.1 四大标杆 + 2026 AI-Native 范式的融合定位
| 吸收来源 | 吸收的核心原语 | 坚决摒弃的反模式 |
| :--- | :--- | :--- |
| **Linear & Linear for Agents** | 强类型 SQL 核心表 + 复合索引；Local-First Replica + 单调 `syncSeq`；**人类 `assignee_id`（最终责任）与 AI `delegated_binding_id`（执行代理）分离** + `task_assignments` 交接历史；Agent Session 活动流、心跳续租与分档超时优雅中断 | Schema 封闭不可扩展；把 AI 塞进 `assignee_id` 模糊人类责任；无超时僵尸占用 |
| **Salesforce** | **UDD 元数据注册（`EntityRegistry`）** + 实体无关横切内核（`entity_roots` 引用完整性、Scope 权限、可逆审计、同步、检索、MCP 统一治理） | 极重云端耦合、无 Local-First 离线同步与现代写作体验 |
| **Fibery** | **Document（长文/大纲）与结构化业务实体（Task/Project/...）物理彻底解耦** + 通用有向关系图 `entity_links` + 统一多视图引擎；开放 MCP 接入外部顶级 Agent | 高频业务字段全丢进无索引 JSONB 导致 SQLite 排序/分页退化 |
| **Tana** | 写作期无摩擦流动性：在文章/大纲中**一键将行内清单升格为一等实体并嵌入双向活卡片（```` ```inkade-task ```` fenced block）** | 纯 EAV/Tuple 图存储导致 SQL 权限下推、严格状态机与海量分页失控；raw JSX 破坏 Markdown/Reader 往返 |
| **2026 Context Engineering & MCP** | **Owner-Attested 透明程序记忆**、**全实体 TrustTier 防间接提示词注入**、**多实体 1-hop 逐跳鉴权图谱 + BPE 计费 ContextPack**、**refined union MCP Schema + `discover_schema` 抗工具膨胀**与 OAuth 2.1 / RFC 8707 预留 | 黑盒不可审计 Agent Memory；扁平 30 字段超集工具引发 Context Rot；仅靠文字提示做"伪隔离" |

### 0.2 已锁定底座拍板 + v3.0 红队硬校准摘要
1. **文档清单边界（锁定方案 1 + 载体校准）**：
   - 文章与大纲内 `- [ ]` 回归纯粹本地 Checklist；需进任务系统时通过 `/task` 或一键「转为正式任务」落入一等 `tasks` 表。
   - **v3.0 载体校准（修正 RT4 P0-4）**：正文双向活嵌入改用与现有 `inkade-view` / `inkade-artifact` 同构的 **fenced code block**（```` ```inkade-task\nid: tsk_...\n``` ````），**弃用 raw JSX `<TaskEmbedNode />`**（raw HTML 会被 `InkadeRichText.tsx` 的 `SKIPPED_CITATION_NODES` 静默丢弃、污染 FTS 并被 `patch_document_section` 改坏）。同步保留 `tasks.source_kind ('native' | 'markdown_mirror')` 与 `entity_links.anchor_json` 预留口。
2. **UDD 扩展节奏（混合索引边界明确）**：
   - 高频固定单值字段（`status_id` / `priority` / `due_date` / `scheduled_date` / `assignee_id`）作为强类型一级 SQL 列；
   - 通用自定义字段（含 `multi_select` / `relation_doc` 等多值类型）以 `properties_json` 为权威源 + **`entity_property_index`（带 `value_index`）** 为派生索引表（SQLite 生成列无法索引数组元素，严禁退化为 `LIKE`），预留 `custom:*` 命名空间。
3. **首批领域模块 + 短编号语义对齐**：
   - `Document`（纯化）+ `Task`（滴答清单时间/提醒/专注 + Linear 状态机/短编号/子任务/双轨责任）+ `Project`（含 `project_milestones`，解放 `Space`）。
   - **v3.0 发号器校准（修正 RT1 P0-4 / RT2 P0-6）**：分离存储序号与展示短号——`sequence_number` 与 `task_key` 均为 **nullable**（离线创建时为空，服务端在 push 事务内通过原子表 `task_sequence_counters` 分配并用 `SyncPushMutationResult.assignedFields` 回灌客户端）；`task_key`（如 `INK-42`，无项目时工作区兜底 `TSK-42`）**创建时冻结，永不随跨项目移动或项目删除而改变**；`projects.key_prefix` 加工作区唯一索引。
4. **数据库单基线重置 + 真实引用完整性**：
   - 彻底重置为干净单基线 `0000_enterprise_kernel.sql` + `0001_fts5.sql`。
   - **v3.0 完整性校准（修正 RT1 P0-1 / RT3 P0-3）**：引入影子父表 **`entity_roots(entity_type, entity_id, workspace_id, trashed_at)`**，全部多态横切表挂复合 `FOREIGN KEY (entity_type, entity_id) REFERENCES entity_roots(entity_type, entity_id) ON DELETE CASCADE`，在保持零 `document_id` 硬编码的同时拿回 SQLite 原生真级联，彻底杜绝孤儿行。
5. **7 项 AI-Native 升级（v3.0 安全与事实全校准）**：
   - **Wake V2**：`inkade.wake.v2` 泛化至 `EntityRef`；**4 种 hook dialect + 7 个 harness profile**（`pi` 为 L3 纯轮询无 hook；修正 v2.0 笔误）；`poll_wake_events` 已有逐条 Scope 重验（`delivery.ts:120-133`），v3.0 将其泛化至 `EntityRef` 并**将清扫移出写事务热路径**；`@agent` 仅认结构化 Mention 节点、严格三档路由（严禁广播）、带 `root_wake_id + hop` 防环与按发送者限流。
   - **双轨责任与优雅中断**：`tasks` 保留 `assignee_id`（人）+ `delegated_binding_id`（当前 AI 代理，`ON DELETE RESTRICT`），新增 `task_assignments` 历史账本 + `ade_thread_bindings.lease_expires_at` 心跳续租 + 按 harness 等级分档的 `CANCEL_ACK_TIMEOUTS_BY_LEVEL`（L1=30s / L2=120s / L3=600s）超时自动收敛与状态回退。
   - **Owner-Attested 透明程序记忆（修正 RT3 P0-1/P0-2）**：`resolveUpdatedTrustTier` 补入 `isWorkspaceOwner`（非 owner 协作者写为 `collaborator_input`）；`documents` 新增 `owner_attested_at` / `owner_attested_by` / `owner_attested_hash` 与 `POST /api/v1/documents/:id/attest`（owner 复认证，解决 `pickLeastTrustedTier` 单向锁死）；任何写入自动失效 attestation 并受 DB 触发器兜底；继承上限 3 层 Space + 1 Project、单层预算、子层覆盖父层。
   - **多实体 Ask & ContextPack**：`ContextPack` 1-hop 扩展强制**逐跳 Scope 鉴权 + 默认 `allowedTrustTiers: ["owner_authored", "agent_authored"]`**；`AskCitation` 区分 `kind: "text"`（分块）与 `kind: "record"`（权威结构化字段）；**6 口同源 Fail-Closed**（补入第 6 口 `entity_chunks` SQL 下推向量检索）。
   - **全实体可逆审计与冲突雷达**：扩展现有 `audit_logs.undo_payload_json`（已存在，修正 v2.0 笔误）至全实体 `.strict()` discriminated union（DB CHECK `<= 64 KiB`）；冲突检测改用 `currentVersion !== audit.entityVersionAfter`，**删除 `!action.startsWith("get_")` 启发式**；`detectBindingConflicts` 按 `entityKey` 分组并新增 `delegate_race`。
   - **MCP V2.5 抗膨胀**：`apps/server/src/mcp/server.ts:363` 改为注册 refined `tool.inputSchema`（不再发扁平 raw shape）；独立 `delegate_task` / `cancel_task`；明确 **`+6 新增 / -6 下线` 净预算表**；`discover_schema` **严禁返回 guidance 正文**；`check-mcp-ssot.ts` 固化 `toolCount <= 42`、单工具可选参数 `<= 12`、schema JSON `<= 4000` 及缺失 `ID_PREFIXES` fail-closed 硬断言。
   - **Auth 预留**：抽离 `PrincipalResolver`，预留 OAuth 2.1 / RFC 8707。

---

## 1. 企业级底座 V2 完整数据库 Schema（零兼容单基线）

> **设计铁律**：
> 1. 所有业务与横切表统一携带 `workspace_id`；所有带空间边界的横切表（`entity_tags` / `entity_comments` / `entity_attachments` / `entity_property_*`）必须携带 `space_id NOT NULL`，`entity_links` 必须携带 `src_space_id` 与 `dst_space_id`（杜绝 `buildScopeWhereSql` 中 `space_id IS NULL` 放行泄漏）。
> 2. 所有多态横切表通过复合外键 `(entity_type, entity_id) REFERENCES entity_roots(entity_type, entity_id) ON DELETE CASCADE` 保证 SQLite 真级联，严禁出现"裸多态无外键"。
> 3. 所有可进入 Agent 上下文的实体（`documents` / `tasks` / `entity_comments` / `entity_chunks`）携带 `trust_tier`。

### 1.1 影子根表、租户、容器、工作流与安全治理表
1. **`entity_roots`（多态引用完整性唯一父表，v3.0 新增）**：
   ```sql
   CREATE TABLE `entity_roots` (
     `entity_type`  text NOT NULL, -- 受 ENTITY_REGISTRY 约束
     `entity_id`    text NOT NULL,
     `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `space_id`     text REFERENCES `spaces`(`id`) ON DELETE cascade,
     `trashed_at`   text,          -- 冗余供 FTS / entity_chunks / wake 单表过滤
     PRIMARY KEY (`entity_type`, `entity_id`)
   );
   CREATE INDEX `idx_entity_roots_ws` ON `entity_roots` (`workspace_id`, `entity_type`, `trashed_at`);
   ```
   > 强制由单点 `EntityKernelRegistry.registerRoot / markTrashed / deleteRoot` 在各实体仓储同一事务内维护，禁止散落 SQL。
2. **租户与鉴权表**：`workspaces`, `workspace_members`, `workspace_invitations`, `users`, `sessions`, `accounts`, `verifications`, `api_tokens`（`scope_json` 使用 `allowedEntityTypes`）, `project_scope_rules`, `idempotency_keys`, `user_preferences`, `ai_settings`, `workspace_tags`。
3. **`spaces`（纯净容器 + 防环 + DB 级防投毒触发器）**：
   - `parent_id text REFERENCES spaces(id) ON DELETE RESTRICT` + 应用层 `assertSpaceCycleSync`；
   - 新增 `guidance_doc_id text REFERENCES documents(id) ON DELETE set null`；
   - **DB 触发器 `trg_spaces_guidance_trust`**（插入/更新 `guidance_doc_id` 时强校验目标文档 `trust_tier = 'owner_authored' AND owner_attested_hash IS NOT NULL`）+ 文档写/降级反向触发器（清 `owner_attested_at/hash` 并置空引用或标记失效）。
4. **`workflow_states`（默认态唯一 + 两段式安全删除）**：
   ```sql
   CREATE TABLE `workflow_states` (
     `id` text PRIMARY KEY NOT NULL,                 -- wst_*
     `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `scope_type` text NOT NULL DEFAULT 'workspace', -- 'workspace' | 'space' | 'project'
     `scope_id` text,
     `name` text NOT NULL,
     `category` text NOT NULL,                       -- 'triage'|'backlog'|'unstarted'|'started'|'completed'|'canceled'
     `color` text NOT NULL DEFAULT 'slate',
     `position` integer NOT NULL DEFAULT 0,
     `is_default` integer NOT NULL DEFAULT 0 CHECK (`is_default` IN (0, 1)),
     `created_at` text NOT NULL,
     `updated_at` text NOT NULL,
     CHECK ((`scope_type` = 'workspace' AND `scope_id` IS NULL)
         OR (`scope_type` IN ('space', 'project') AND `scope_id` IS NOT NULL))
   );
   CREATE UNIQUE INDEX `idx_ws_default` ON `workflow_states` (`workspace_id`, `scope_type`, coalesce(`scope_id`, '')) WHERE `is_default` = 1;
   CREATE UNIQUE INDEX `idx_ws_name`    ON `workflow_states` (`workspace_id`, `scope_type`, coalesce(`scope_id`, ''), `name`);
   CREATE UNIQUE INDEX `idx_ws_pos`     ON `workflow_states` (`workspace_id`, `scope_type`, coalesce(`scope_id`, ''), `position`);
   ```
5. **`task_sequence_counters`（原子发号器，v3.0 新增）**：
   ```sql
   CREATE TABLE `task_sequence_counters` (
     `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `scope_key`    text NOT NULL, -- 'ws'（工作区兜底）或 project_id（如 'prj_...'）
     `next_seq`     integer NOT NULL DEFAULT 1,
     PRIMARY KEY (`workspace_id`, `scope_key`)
   );
   ```

### 1.2 实体无关横切内核表（全部带 `space_id` 与 `entity_roots` 复合外键）
1. **`entity_tags`（一等可同步实体，带代理主键 `etg_*` 与 `space_id`）**：
   ```sql
   CREATE TABLE `entity_tags` (
     `id`          text PRIMARY KEY NOT NULL, -- etg_*（支撑 sync_changelog 单实体的唯一键）
     `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `space_id`    text NOT NULL REFERENCES `spaces`(`id`) ON DELETE cascade,
     `entity_type` text NOT NULL,
     `entity_id`   text NOT NULL,
     `tag_key`     text NOT NULL,
     `created_at`  text NOT NULL,
     `deleted_at`  text,
     FOREIGN KEY (`entity_type`, `entity_id`) REFERENCES `entity_roots`(`entity_type`, `entity_id`) ON DELETE CASCADE
   );
   CREATE UNIQUE INDEX `idx_entity_tags_active` ON `entity_tags` (`workspace_id`, `entity_type`, `entity_id`, `tag_key`) WHERE `deleted_at` IS NULL;
   CREATE INDEX `idx_entity_tags_lookup` ON `entity_tags` (`workspace_id`, `tag_key`, `entity_type`, `entity_id`) WHERE `deleted_at` IS NULL;
   ```
2. **`entity_links`（双端 `space_id` + 乐观并发 `version` + 重锚状态）**：
   ```sql
   CREATE TABLE `entity_links` (
     `id` text PRIMARY KEY NOT NULL,                 -- lnk_*
     `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `src_type` text NOT NULL,
     `src_id` text NOT NULL,
     `src_space_id` text NOT NULL REFERENCES `spaces`(`id`) ON DELETE cascade,
     `dst_type` text NOT NULL,
     `dst_id` text,                                  -- 悬空 wikilink 可为 null
     `dst_space_id` text,                            -- dst_id 非空时必有值；双端可见才下发 dst_id/anchor
     `dst_unresolved_key` text,
     `relation_kind` text NOT NULL,                  -- 'wikilink'|'embeds'|'derived_from'|'blocks'|'duplicate'|'relates_to'|'mirrors_block'|'governs'
     `anchor_json` text,
     `reanchor_status` text NOT NULL DEFAULT 'anchored',
     `version` integer NOT NULL DEFAULT 1,
     `created_at` text NOT NULL,
     `updated_at` text NOT NULL,
     FOREIGN KEY (`src_type`, `src_id`) REFERENCES `entity_roots`(`entity_type`, `entity_id`) ON DELETE CASCADE
   );
   CREATE INDEX `idx_entity_links_src` ON `entity_links` (`workspace_id`, `src_type`, `src_id`, `relation_kind`);
   CREATE INDEX `idx_entity_links_dst` ON `entity_links` (`workspace_id`, `dst_type`, `dst_id`, `relation_kind`);
   CREATE INDEX `idx_entity_links_unresolved` ON `entity_links` (`workspace_id`, `src_space_id`, `dst_unresolved_key`);
   ```
   > `DocumentRepo.rename` / `create` 仅在**同 Space 内**重解析 `dst_unresolved_key`（防跨 Space 延迟泄漏），并对重解析行递增 `version` 与发 sync `put`。
3. **`attachments` & `entity_attachments` & `document_assets`**：
   - `attachments` 仅保存物理对象元数据；`document_assets` **保留**为 PDF/HTML 资产的 1:1 扩展属性表（以 `attachment_id` 为 FK，承载 `page_count` / `annotations_json` / `extracted_pages_json`）；
   - `entity_attachments (id [eat_*], workspace_id, space_id NOT NULL, entity_type, entity_id, attachment_id, role ['inline'|'cover'|'source_pdf'|'companion'], created_at, deleted_at)` 挂 `entity_roots` 复合 FK，支撑 `attachment.bind_entity / unbind_entity`。
4. **`entity_comments`（统一批注与评论，带 `space_id`、`color` 一级列、`trust_tier` 与完整索引）**：
   ```sql
   CREATE TABLE `entity_comments` (
     `id` text PRIMARY KEY NOT NULL,                 -- cmt_*
     `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `space_id` text NOT NULL REFERENCES `spaces`(`id`) ON DELETE cascade,
     `target_type` text NOT NULL,
     `target_id` text NOT NULL,
     `parent_id` text REFERENCES `entity_comments`(`id`) ON DELETE cascade,
     `anchor_kind` text NOT NULL DEFAULT 'entity',   -- 'entity' | 'text_quote' | 'pdf_region'
     `color` text NOT NULL DEFAULT 'amber',          -- 保留一级列保障批注面板颜色筛选索引
     `anchor_json` text,                             -- { quote, prefixContext, suffixContext, anchorStatus, ... }
     `body_markdown` text NOT NULL DEFAULT '',
     `status` text NOT NULL DEFAULT 'open',
     `trust_tier` text NOT NULL DEFAULT 'owner_authored',
     `author_type` text NOT NULL,
     `author_id` text,
     `author_name` text NOT NULL,
     `binding_id` text REFERENCES `ade_thread_bindings`(`id`) ON DELETE set null,
     `wake_event_id` text REFERENCES `thread_wake_events`(`id`) ON DELETE set null,
     `sent_to_agent_at` text,
     `resolved_at` text,
     `resolved_by_type` text,
     `version` integer NOT NULL DEFAULT 1,
     `created_at` text NOT NULL,
     `updated_at` text NOT NULL,
     `deleted_at` text,
     FOREIGN KEY (`target_type`, `target_id`) REFERENCES `entity_roots`(`entity_type`, `entity_id`) ON DELETE CASCADE
   );
   CREATE INDEX `idx_entity_comments_target` ON `entity_comments` (`workspace_id`, `target_type`, `target_id`, `parent_id`, `anchor_kind`, `status`, `created_at`);
   CREATE INDEX `idx_entity_comments_anchor` ON `entity_comments` (`workspace_id`, `anchor_kind`, `status`, `updated_at` DESC);
   CREATE INDEX `idx_entity_comments_color`  ON `entity_comments` (`workspace_id`, `color`, `updated_at` DESC);
   CREATE INDEX `idx_entity_comments_trust`  ON `entity_comments` (`workspace_id`, `trust_tier`);
   ```
5. **`entity_property_schemas` & `entity_property_index`（支持 `multi_select`、定点数、合法日期与重建）**：
   ```sql
   CREATE TABLE `entity_property_schemas` (
     `id` text PRIMARY KEY NOT NULL,                 -- eps_*
     `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `space_id` text REFERENCES `spaces`(`id`) ON DELETE cascade, -- scope_type='space'/'project' 时必填供下推
     `entity_type` text NOT NULL,
     `scope_type` text NOT NULL DEFAULT 'workspace', -- 'workspace' | 'space' | 'project' | 'template'
     `scope_id` text,
     `fields_json` text NOT NULL DEFAULT '[]',
     `schema_version` integer NOT NULL DEFAULT 1,
     `updated_at` text NOT NULL,
     CHECK ((`scope_type` = 'workspace' AND `scope_id` IS NULL)
         OR (`scope_type` IN ('space', 'project', 'template') AND `scope_id` IS NOT NULL))
   );
   CREATE UNIQUE INDEX `idx_eps_ws`    ON `entity_property_schemas` (`workspace_id`, `entity_type`) WHERE `scope_id` IS NULL;
   CREATE UNIQUE INDEX `idx_eps_scope` ON `entity_property_schemas` (`workspace_id`, `entity_type`, `scope_type`, `scope_id`) WHERE `scope_id` IS NOT NULL;

   CREATE TABLE `entity_property_index` (
     `workspace_id`   text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `space_id`       text NOT NULL REFERENCES `spaces`(`id`) ON DELETE cascade,
     `entity_type`    text NOT NULL,
     `entity_id`      text NOT NULL,
     `field_key`      text NOT NULL,
     `value_index`    integer NOT NULL DEFAULT 0,    -- 支持 multi_select / relation_doc 多值展开
     `value_text`     text,
     `value_num`      real,
     `value_num_int`  integer,                       -- 货币/百分比定点数（乘 10^4）防浮点漂移
     `value_date`     text CHECK (`value_date` IS NULL OR `value_date` GLOB '????-??-??*'),
     `value_bool`     integer CHECK (`value_bool` IS NULL OR `value_bool` IN (0, 1)),
     `schema_version` integer NOT NULL DEFAULT 1,
     `updated_at`     text NOT NULL,
     PRIMARY KEY (`workspace_id`, `entity_type`, `entity_id`, `field_key`, `value_index`),
     FOREIGN KEY (`entity_type`, `entity_id`) REFERENCES `entity_roots`(`entity_type`, `entity_id`) ON DELETE CASCADE
   );
   CREATE INDEX `idx_epi_text` ON `entity_property_index` (`workspace_id`, `entity_type`, `field_key`, `value_text`);
   CREATE INDEX `idx_epi_num`  ON `entity_property_index` (`workspace_id`, `entity_type`, `field_key`, `value_num_int`);
   CREATE INDEX `idx_epi_date` ON `entity_property_index` (`workspace_id`, `entity_type`, `field_key`, `value_date`);
   ```
   > 仅允许 `entity-property.repo.ts#replaceEntityProperties` 单一漏斗写（DELETE+INSERT 幂等），附 `bun run db:reindex:properties` 全量重建命令；客户端不将索引表入同步，而是由 SDK 纯函数 `derivePropertyIndex(entity, schemas)` 本地重建。
6. **`ade_thread_bindings`、`task_assignments` & `thread_wake_events`**：
   - `ade_thread_bindings`：删 `document_id`/`node_id`，改为 `target_type NOT NULL`、`target_id NOT NULL`、`space_id NOT NULL`、`anchor_json`、`activities_json`、`last_ack_at`、`cancel_requested_at`、`lease_expires_at`、`released_at`，外键 `REFERENCES entity_roots(entity_type, entity_id) ON DELETE CASCADE`；`idx_ade_bindings_external` 改为部分唯一索引 `UNIQUE(workspace_id, ade_kind, external_thread_id) WHERE released_at IS NULL`（支持一会话多任务接力）；`status` 新增 `'canceled'` / `'expired'`。
   - **`task_assignments`**（v3.0 新增）：`(id, workspace_id, task_id REFERENCES tasks(id) ON DELETE cascade, binding_id REFERENCES ade_thread_bindings(id) ON DELETE set null, assigned_at, released_at, release_reason)` 记录完整多会话交接与超时释放审计。
   - `thread_wake_events`：删 `document_id`，改为 `target_type NOT NULL`、`target_id NOT NULL`、`target_title NOT NULL`、`target_trashed_at`（从 `entity_roots` 冗余，支撑单表低频清扫）、`comment_id`、`root_wake_id`、`hop integer NOT NULL DEFAULT 0`（防 Agent 互唤醒死循环）、`sender_principal_id`（按发送者限流），挂 `entity_roots` 复合 FK。
7. **`saved_views`、`context_packs`、`agent_briefing_jobs/runs`**：
   - `saved_views` 新增 `target_entity_type NOT NULL`；
   - `context_packs` 支持多实体 `EntityRef[]`、`projectIds`、`includeLinkHops: 0 | 1`、`allowedTrustTiers`（默认 `['owner_authored', 'agent_authored']`）；
   - `agent_briefing_jobs` 新增 `target_entity_type/target_entity_id`、`creator_principal_id`（调度时强制重算当前用户角色并交集，彻底堵死离职/降权用户快照滞留）。
8. **检索（FTS5 + B-Tree 伴生表）、向量、同步与可逆审计内核**：
   - **`search_index`（B-Tree 伴生表，v3.0 新增）**：`(entity_key PRIMARY KEY, workspace_id, entity_type, entity_subtype, entity_id, project_id, space_id, trust_tier, trashed_at, updated_at)` + 复合索引 `idx_si_scope_recent (workspace_id, entity_type, project_id, trashed_at, updated_at DESC, entity_key)`，外键连 `entity_roots ON DELETE CASCADE`；与 `search_fts`（`0001_fts5.sql`）配对实现真 keyset 分页与 SQL Scope 下推，`bm25` 权重从列名映射表派生（严禁位置数组硬编码）。
   - **`entity_chunks` + `chunk_embeddings`**：增加 `scope_root_type`, `scope_root_id`, `space_id`, `trashed_at`, `trust_tier` 及 `entity_roots` 复合 FK；召回 SQL 强制 `WHERE trashed_at IS NULL` + `buildEntityScopeConditions` SQL 下推（**第 6 口 Fail-Closed**，禁止物化全量 ID 数组）。
   - **`sync_changelog` & `sync_entity_checksums`**：保留作用域根列 **`scope_root_type` + `scope_root_id`**（替代 `document_id`，支持文档/项目/任务删后子校验和批量清理），加 `space_id`, `entity_subtype`, `visibility`, `prev_space_ids_json`, `prev_subtypes_json`, `prev_tags_json`；`sync_applied_mutations` 与 `sync_client_id_aliases` 原样完整保留。
   - **`audit_logs` & `mutation_batches`**：`entity_type` + `entity_id` + `entity_version_before` + `entity_version_after` + 复用现有 `undo_payload_json`（加 `CHECK (undo_payload_json IS NULL OR length(undo_payload_json) <= 65536)`）。

### 1.3 首批 3 个强类型一等领域模块表
1. **Module 1 · `Document`（彻底纯化 + Owner Attestation）**：
   - `documents`：`visibility text NOT NULL DEFAULT 'user' CHECK (visibility IN ('user', 'system_hidden'))`（彻底删除 `'tasks_inbox'`）；新增 `owner_attested_at`、`owner_attested_by`、`owner_attested_hash`；保留 `document_revisions` / `document_triage` / `document_templates` / `document_assets` / `document_artifacts` / `document_yjs_states` / `share_links`。
   - `outline_nodes`：物理删除全部 9 个 `task_*` 列 + `source_doc_id` + `source_highlight_id`，新增 `embedded_entity_type` / `embedded_entity_id`。
2. **Module 2 · `Task`（滴答清单 + Linear for Agents 一等聚合根）**：
   ```sql
   CREATE TABLE `tasks` (
     `id` text PRIMARY KEY NOT NULL,                      -- tsk_*
     `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE cascade,
     `space_id` text NOT NULL REFERENCES `spaces`(`id`) ON DELETE cascade,
     `project_id` text REFERENCES `projects`(`id`) ON DELETE RESTRICT, -- 软归档优先，删除需显式迁移/解除
     `milestone_id` text REFERENCES `project_milestones`(`id`) ON DELETE set null,
     `parent_task_id` text REFERENCES `tasks`(`id`) ON DELETE RESTRICT, -- 显式 WITH RECURSIVE 删树+发墓碑
     `tree_depth` integer NOT NULL DEFAULT 0,
     `sequence_number` integer,                           -- 离线可空，服务端 push 事务内原子发号
     `task_key` text,                                     -- 如 'INK-42' / 'TSK-42'，创建时冻结永不漂移
     `order_key` text NOT NULL,
     `title` text NOT NULL,
     `description_markdown` text NOT NULL DEFAULT '',
     `description_text` text NOT NULL DEFAULT '',
     `status_id` text NOT NULL REFERENCES `workflow_states`(`id`) ON DELETE RESTRICT,
     `cancel_revert_status_id` text REFERENCES `workflow_states`(`id`) ON DELETE set null,
     `priority` text NOT NULL DEFAULT 'none',
     `assignee_id` text,                                  -- 人类责任人（Accountability）
     `delegated_binding_id` text REFERENCES `ade_thread_bindings`(`id`) ON DELETE RESTRICT, -- AI 代理人
     `reporter_id` text,
     `estimate` real,
     `scheduled_date` text,
     `scheduled_slot` text,
     `scheduled_start_min` integer,
     `duration_min` integer,
     `due_date` text,
     `due_time_min` integer,
     `timezone` text NOT NULL DEFAULT 'UTC',              -- 不可空，复用 calendar-service RRULE 展开
     `recurrence_rule` text,
     `recurrence_mode` text NOT NULL DEFAULT 'schedule',
     `spawned_next_task_id` text,
     `source_kind` text NOT NULL DEFAULT 'native',        -- 预留扩展口：'native' | 'markdown_mirror'
     `trust_tier` text NOT NULL DEFAULT 'owner_authored',
     `properties_json` text,
     `version` integer NOT NULL DEFAULT 1,
     `completed_at` text,
     `canceled_at` text,
     `trashed_at` text,
     `created_at` text NOT NULL,
     `updated_at` text NOT NULL,
     CHECK (`parent_task_id` IS NULL OR `parent_task_id` <> `id`),
     CHECK (`tree_depth` >= 0 AND `tree_depth` <= 64)
   );
   CREATE UNIQUE INDEX `idx_tasks_ws_seq` ON `tasks` (`workspace_id`, `sequence_number`) WHERE `sequence_number` IS NOT NULL;
   CREATE UNIQUE INDEX `idx_tasks_ws_key` ON `tasks` (`workspace_id`, `task_key`) WHERE `task_key` IS NOT NULL;
   CREATE INDEX `idx_tasks_ws_space_status` ON `tasks` (`workspace_id`, `space_id`, `trashed_at`, `status_id`, `order_key`);
   CREATE INDEX `idx_tasks_ws_project` ON `tasks` (`workspace_id`, `project_id`, `trashed_at`, `status_id`);
   CREATE INDEX `idx_tasks_ws_sched` ON `tasks` (`workspace_id`, `trashed_at`, `scheduled_date`, `scheduled_start_min`);
   CREATE INDEX `idx_tasks_ws_due` ON `tasks` (`workspace_id`, `trashed_at`, `due_date`);
   CREATE INDEX `idx_tasks_parent` ON `tasks` (`workspace_id`, `parent_task_id`, `order_key`);
   CREATE INDEX `idx_tasks_delegate` ON `tasks` (`workspace_id`, `delegated_binding_id`);
   CREATE INDEX `idx_tasks_trust` ON `tasks` (`workspace_id`, `trust_tier`);
   ```
   - 配套表：`task_reminders`（`rem_*`，存绝对 UTC `fire_at NOT NULL` + `fired_at`，Class B）、`focus_sessions`（`foc_*`，Class B）。
3. **Module 3 · `Project`（目标与周期容器）**：
   - `projects` 增加 **`CREATE UNIQUE INDEX idx_projects_ws_prefix ON projects (workspace_id, key_prefix)`**，增加 `trg_projects_guidance_trust` DB 触发器校验 `guidance_doc_id` 必须 `owner_attested`；配套 `project_milestones`（`mls_*`）。

### 1.4 现存 50 张表全量去留签字台账（消除 v2.0 遗漏 14 表的风险）
> Phase `M2-00a` 开工前必须跑 `SELECT name FROM sqlite_master WHERE type='table' ORDER BY name` 与下表 100% 核对，未登记表一律拒绝构建：
- **原样保留（24 张）**：`workspaces`, `workspace_members`, `workspace_invitations`, `users`, `sessions`, `accounts`, `verifications`, `project_scope_rules`, `idempotency_keys`, `user_preferences`, `ai_settings`, `workspace_tags`, `document_revisions`, `document_triage`, `document_templates`, `document_assets`, `document_artifacts`, `document_yjs_states`, `share_links`, `bridge_sessions`, `calendar_subscriptions`, `calendar_events_cache`, `rss_feeds`, `ingest_webhooks`, `public_sites`, `sync_applied_mutations`, `sync_client_id_aliases`, `mutation_batches`, `chunk_embeddings`（注：实际含 29 张底座/业务保留表，按基线实查清单核销）。
- **原地升级泛化（12 张）**：`spaces`, `api_tokens`, `documents`, `outline_nodes`, `attachments`, `ade_thread_bindings`, `thread_wake_events`, `saved_views`, `context_packs`, `agent_briefing_jobs`, `agent_briefing_runs`, `audit_logs`, `sync_changelog`, `sync_entity_checksums`, `search_fts`（虚拟表）。
- **物理删除并由 V2 替代（7 张）**：`document_tasks` → `tasks`；`document_tags` → `entity_tags`；`document_links` → `entity_links`；`document_highlights` + `highlight_comments` → `entity_comments`；`space_property_schemas` → `entity_property_schemas`；`document_chunks` → `entity_chunks`。
- **全新引入（11 张）**：`entity_roots`, `workflow_states`, `task_sequence_counters`, `projects`, `project_milestones`, `tasks`, `task_reminders`, `focus_sessions`, `task_assignments`, `entity_attachments`, `entity_property_index`, `search_index`（以及上列替代后的 `entity_tags/links/comments/property_schemas/chunks`）。

---

## 2. `@inkade/core` 通用内核、同步断代 v2 与 AI-Native 契约（SSOT）

1. **统一实体注册表（`packages/core/src/entity-registry.ts`）+ 极简子路径（`@inkade/core/protocol-lite`）**：
   - `EntityModuleDescriptor` 单源声明：`idPrefix`、`syncClass`（`"A" | "B" | "derived"`）、`dependencyTier`（`0..6` 供 CVR/Desktop/Outbox 拓扑排序）、`cvrRoot: boolean`、`spaceScoped: boolean`、`supportsTagScope: boolean`、`scopeAttributes(entity)`、`cascadeOnDelete` / `restoreChildScopes`、`tagReferenceSites`（覆盖 `api_tokens.scope_json.tagAllowlist` / `context_packs.rules_json` / `entity_property_index`）、`partitionKeyOf` / `dependsOnOf`、`filterDimensions` / `sortableFields`。
   - **极简子路径 `@inkade/core/protocol-lite`** 仅导出实体类型数组与 ID 前缀常量，专供 Clipper `content-loader.js`（`<= 15 KB`）与 `content-page-ui.js`（`<= 650 KB`），杜绝把全量注册表打进注入脚本。
   - 运行时注册表在服务端/客户端启动路径强制调用 `assertRegistryComplete()`（fail-closed，打破跨 Phase 编译期互锁）。
2. **泛化 Scope Fail-Closed 与认证契约（`packages/core/src/types/scope.ts`, `scope.ts`）**：
   - `TokenScope` 物理删除 `allowedKinds`，改用 `allowedEntityTypes?: readonly EntityTypePattern[]`；`buildEntityScopeConditions` 签名要求 `entityTypes` **必填**，空数组严格转译 `WHERE 0`；
   - `SCOPE_FIELDS` `satisfies` 穷尽性守卫确保 `evaluateScopeAccess`、`intersectTokenScopes`、`buildEntityScopeConditions` 三处同源；
   - `intersectTokenScopes` 实现通配符交集（`custom:* ∩ custom:invoice = custom:invoice`）并配 fast-check PBT；
   - `apps/mobile/src/store/whoami-cache.ts` 增加 `WHOAMI_CACHE_VERSION`，版本失配直接丢弃重拉，严禁回落为 `null`（fail-open）；
   - Auth 层抽离 `PrincipalResolver` 预留 OAuth 2.1 / RFC 8707。
3. **同步协议断代升级 V2（`packages/core/src/types/sync.ts`）**：
   - **`SYNC_MIN_PROTOCOL_VERSION = 2` / `SYNC_MAX_PROTOCOL_VERSION = 2`**，`negotiateProtocolVersion` 硬拒绝 v1 客户端；`SyncPullResponse/PushResponse` 携带 `entityTypeManifestHash`，`engine-pull-apply.ts` 遇到未知实体类型**硬失败并触发 `rebootstrapRequired`**（彻底删除静默 `continue`）。
   - **Class A（全量对账，17 类）**：`workspace`, `space`, `workflow_state`, `project`, `project_milestone`, `document`, `outline_node`, `task`, `entity_tag`, `entity_comment`, `entity_link`, `entity_attachment`, `entity_property_schema`, `document_template`, `saved_view`, `workspace_tag`, `user_preferences`（按 registry 权威清单自动导出）。
   - **Class B（按需拉取，明确归类）**：`attachment_meta`, `document_asset`, `document_artifact`, `thread_binding`, `calendar_event`, `context_pack`, `task_reminder`, `focus_session`（避免高频提醒/专注记录撑爆 `sync_entity_checksums`）。
   - **Derived（本地派生，不入同步）**：`entity_property_index`（客户端由 `derivePropertyIndex()` 本地重建）。
   - **CVR & Scope Tombstone 泛化**：`SyncPullCvrRoots` 改为 `{ roots: readonly { entityType: SyncEntityType; entityIds: readonly string[] }[] }`（由 registry 自动推导）；`apps/server/src/services/sync/pull/scope.ts` 四函数全部删除 `=== "document"` 硬门禁，改由 `prev_subtype` / `prev_tags_json` / `prev_space_ids_json` 通用判定。
   - **离线原子性与回写**：`SyncOutboxEntry` 增加 `groupId?: string`（保证"升格任务 + 写 `entity_link`"同批落库）；`SyncPushMutationResult` 增加 `assignedFields?: Record<string, unknown>` 回写 `sequence_number` 与 `task_key`；`computeSyncNamespace` 纳入 `SYNC_SCHEMA_VERSION`，Dexie 升 `version(2)` 将 `[entityType+documentId]` 替换为 `[entityType+scopeRootId]`。
4. **MCP V2.5 抗膨胀契约与净工具预算（`<= 42` 硬门禁）**：
   - **单点最高收益修复**：`apps/server/src/mcp/server.ts:363` 改为 `inputSchema: tool.inputSchema`（注册 refined discriminatedUnion JSON Schema，彻底消除扁平 20+ 可选字段反模式）。
   - **工具净预算表（现 36 → 新增 8 / 下线 6 = 38 `<= 42`，留 4 槽余量）**：
     - **新增（8）**：`discover_schema`（仅返回结构化元数据与 `guidanceDocId/title/trustTier/tokenEstimate`，**严禁返回正文**）、`query_entities`、`manage_task`、`delegate_task`、`cancel_task`、`manage_project`、`manage_entity_link`、`manage_comment`。
     - **下线（6）**：`list_tasks`、`upsert_task`、`create_highlight`、`list_highlights`、`get_space_schema`、`upsert_space_schema`。
   - **Toolsets & 覆盖**：`highlights` 被 `comments` 吸收，`knowledge`/`daily` profiles 与 `REST_OP_MCP_COVERAGE` 同步切向 `comments`；新增实体 Resources（`inkade://entity/{type}/{id}`、`inkade://project/{id}/context`、`inkade://tasks/focus`）。

---

## 3. 四类零兼容「物理删除黑名单」（Zero-Legacy Kill List v3.0）

> **v3.0 修复假门禁（RT1 P1-11 / RT4 P0-7）**：全部 `rg` 改用 `-e`（严禁误用 BRE `\|`），Phase `M0` 先记录当前基线命中数，Phase `M8` 对比归零；同时新增**序列化器、持久化形态、门禁自身**三类机器校验，封死"符号名归零但数据往返腐烂"。

| 类别 | 必须清理或替换的对象 | M0 基线实测（`HEAD = 8c6d5e06`） | 机器验收门禁（M8 必须全 PASS） |
| :--- | :--- | :--- | :--- |
| **1A · 旧表名** | `document_tasks`, `document_tags`, `document_links`, `document_highlights`, `highlight_comments`, `space_property_schemas`, `document_chunks` | **27 文件 / 176 命中** | `rg -n -e '\bdocument_tasks\b' -e '\bdocument_tags\b' -e '\bdocument_links\b' -e '\bdocument_highlights\b' -e '\bhighlight_comments\b' -e '\bspace_property_schemas\b' -e '\bdocument_chunks\b' packages/ apps/ e2e/` → **0** |
| **1B · 隐藏文档 Hack** | `tasks_inbox`, `getOrCreateTasksInboxDocument`, `tasksInbox` | **36 文件 / 72 命中** | `rg -n -e 'tasks_inbox' -e 'getOrCreateTasksInboxDocument' -e 'tasksInbox' packages/ apps/ e2e/` → **0** |
| **1C · 大纲任务列与双引擎** | `outline_nodes` 9 个 `task_*` 列、`task-sync-helpers.ts`、`services/task/{markdown-adapter,markdown-patch,outline-adapter,listing,mutations,types,recurrence}.ts` 旧双引擎代码、`packages/core/src/markdown-tasks.ts`、`toMarkdownOutlineNode`、`TaskTargetId`、`TASK_SOURCE_ENGINES`、`DocumentTaskRecord`、`markdown_task.patch`、`ID_PREFIXES.documentTask` | **39 文件 / 143 命中** | `rg -n -e 'toMarkdownOutlineNode' -e 'TaskTargetId' -e 'TASK_SOURCE_ENGINES' -e 'MarkdownTaskEngineAdapter' -e 'OutlineTaskEngineAdapter' -e 'DocumentTaskRecord' -e 'markdown_task\.patch' -e 'taskScheduledDate' -e 'taskSpawnedNextNodeId' packages/ apps/ e2e/` → **0**；`packages/core/src/tasks.ts` (`parseQuickTaskSyntax`) 明确重定向到一等 `Task` 形状 |
| **1D · 旧权限与单实体 AI** | `TokenScope.allowedKinds`、`inkade.wake.v1`、`attachment.bind_document`、`isDocumentSavedView` 硬拒 task 视图、`!action.startsWith("get_")` 审计启发式、`replica-{tasks,summary,readers,document-readers}.ts` 扫库逻辑 | **116 文件 / 287 命中**（另 `packages/db/src/repositories/` 非测 `document_id` **87 命中**） | `rg -n -e '\ballowedKinds\b' -e 'inkade\.wake\.v1' -e 'attachment\.bind_document' -e 'targets tasks, not documents' packages/ apps/` → **0** |
| **2 · 序列化器语义层** | `outline-markdown.ts` emoji `taskMetadataSuffix`（`📅`/`⏳`/`🔁`/`⏰`/`~Nm`）、`InkadeRichText`、`inkade-task` fenced block 往返 | M0 实测 `outline-markdown.ts` 1 处冻结白名单 | **`bun run check:serializers`**（断言大纲/Markdown 快照 0 遗留 emoji/sourceEngine，且每个 `markdownTokenName` 存在 fast-check 往返测试） |
| **3 · 持久化形态层** | `0000_enterprise_kernel.sql`、`ReplicaDexieDb` (`version(2)`)、`apps/mobile/src/storage/**` | M0 `phase=pre-v2` 迁移一致 + 级联探针 | **`bun run check:persisted-shape`** + **`bun run check:orphans`** + **`bun run check:fts-schema`** |
| **4 · 门禁自身同步层** | `EXPECTED_PARAM_ID_PREFIXES`、`DEFAULT_MUTATION_TARGETS`、`DEFAULT_COVERAGE_THRESHOLDS`、`HEALTH_RATCHET_CEILINGS`、`TLA+ Code-to-Model Mapping` | M0 锁死天花板只减不增 / 覆盖率只升不降 | **`bun run check:gate-integrity`**（禁止静默删映射、跳过缺失目标、或私自上调健康度/下调覆盖率门槛） |

---

## 4. 反偷懒机器化宪章（v3.0：6 道铁闸全部脚本化 + 按里程碑分级）

> **v3.0 升级**：把 v2.0 依赖"人工贴 `rg` 输出"的 G1/G2/G4/G5 全部升级为 **M0 落盘的可执行脚本**，消除所有在 180k 行重构中被绕过的空子，并明确各铁闸在不同里程碑的生效范围（消除阶段间自相矛盾）。

1. **铁闸 G1 · 生产真实接线（机器化：`scripts/check-production-wiring.ts`）**：
   - `M1–M3` 核验 Core/DB/SDK 单测 + 导出清单落盘；**`M4`（Server/MCP 挂载）与 `M5–M7`（UI 挂载）强制跑 `check-production-wiring.ts`**，断言 `wiring-manifest.json` 中每个新符号（含 `assertRegistryComplete()`）在排除 `*.test.*`/`*.spec.*` 后均被声明的真实生产消费者 import。
2. **铁闸 G2 · 四类归零与往返证明（机器化：`rg -e` + `check-serializers.ts` + `check-persisted-shape.ts`）**：
   - 含 i18n 同提交约束：新增 i18n key 必须与引用它的生产文件在同一 commit 落地（`check-i18n.ts` 排除 `*.test.*` 的 `dynamicPrefixes` 豁免）。
3. **铁闸 G3 · 8 维全链路矩阵（按里程碑分级验收）**：
   - ① SQL 真下推与真分页（ESLint `inkade-arch/no-memory-pagination` 封杀 `limit: Math.max(...) + .slice()`）；
   - ② **6 口同源 Fail-Closed**（REST + `/mcp` + SSE + Sync Pull + FTS5 + **`entity_chunks` 向量检索**）；
   - ③ Sync Changelog + Checksums + CVR 根撤销 + Scope Tombstone + TLA+ TLC（`0 violation`）；
   - ④ 客户端离线读写双闭环（Online + Replica Read Bridge + Outbox `groupId` 原子写 + `assignedFields` 回写 + 三 store 级联字节等价）；
   - ⑤ 跨端一致（Web + Mobile `expo-sqlite` + `dist-mobile-editor` `VIRTUAL_NOOP_TASK_EMBED` 与 SHA-256 校验 + Clipper `15 KB / 650 KB / 1250 KB` 归因 + Desktop 迁移全 tier 行数对账 + CLI）；
   - ⑥ 全视图与响应式收口（主视图、Space Hub、Project、Daily、PublicShare、Side Peek、4 视口截图）；
   - ⑦ **AI 原生安全与可逆闭环**（`owner_attested_hash` 触发器 + `trust_tier` 隔离 + 1-hop 逐跳鉴权 + `batchId` 全实体回滚 + `version` 冲突检测 + Wake `root/hop` 防环 + 分档取消超时）；
   - ⑧ **横切内核孤儿清零**（`entity_roots` 复合 FK + `bun run check:orphans` + `bun run check:tag-sites`）。
   - **分级生效**：`M2` 核 ①②③⑧；`M3` 核 ③④；`M4` 核 ①②③⑦⑧；`M5–M7` 核 ④⑤⑥⑦；`M8` 全 8 维归总。
4. **铁闸 G4 · 文件所有权矩阵（机器化：`scripts/check-ownership.ts` + `phase-ownership.json`）**：
   - 断言全仓 `*.ts/*.tsx` 被且仅被 1 个 owner 覆盖，本里程碑 `git diff` 严禁越界；所有子线程仍须提交五联表（增加"是否触碰共享文件"列）。
5. **铁闸 G5 · 门禁零降级与防篡改（机器化：`scripts/check-gate-integrity.ts`）**：
   - 修补 `run-mutation-tests.ts`（缺失源码/测试直接 FAIL，淘汰须显式 `retired: true`；校验 `--mutate` 列表中的**每一个**路径都在目标配置内）；
   - 修补 `check-coverage-ratchet.ts`（新增 `requireInstrumentedFiles` 强制登记 `task/project/guidance/entity-comment-service.ts`，杜绝新服务 0% 覆盖藏在聚合桶里）；
   - 修补 `check-code-health.ts`（`--assert-no-ceiling-increase` 封杀私自上调 `HEALTH_RATCHET_CEILINGS`）；
   - 修补 `check-mcp-ssot.ts`（`toolCount <= 42`、单工具可选参数 `<= 12`、schema `<= 4000`、缺失 `ID_PREFIXES` fail-closed、`/Id$/` 全覆盖）。
6. **铁闸 G6 · 独立只读审计线程背靠背验收（3 闸口升级为 4 闸口）**：
   - 在 **M2（Core+DB）**、**M3（Sync+SDK+TLA+）**、**M4（Server+MCP+AI 安全）**、**M8（全端终验+4 视口截图+TLA+ 行号映射）** 由独立只读审计线程出具 **0 P0 / 0 P1** 书面结论后放行。

---

## 5. M0 → M8 零死锁依赖拓扑执行计划

> **v3.0 拓扑重排与彻底零兼容编译策略（已拍板锁定）**：
> - 顺序按包依赖 DAG 严格单向推进：**`M0（门禁前置）→ M1（Core）→ M2（DB）→ M3（SyncEngine+SDK+CLI+ADE-Kit）→ M4（Server+MCP）→ M5（Editor）→ M6（Web 串行前置 + 拆两批）→ M7（Mobile/Clipper/Desktop）→ M8（全量清零与终审）`**；配合 M0 拆出 `apps/server/tsconfig.verify.json` 彻底切断 `server → sdk` 编译环。
> - **M1 直接物理全删（零 `@internal` 临时占位）**：不在分支内保留任何旧符号过渡；`M1–M6` 允许尚未迁移的下游包红编译，但**每个里程碑必须保证「当前包 + 全部上游已完成包」的 `--filter` 集合 100% 绿编译与测试通过**（编译绿区沿 DAG 单调扩张），到 **`M7` 恢复全仓 `bun run typecheck` 100% 全绿**。

### M0 · 门禁前置加固与隔离 Worktree 初始化（串行，开工前必过）
- `M0-01` 基于干净 `main` 创建隔离 worktree `arch/enterprise-kernel-v2`，将本计划落盘至 `docs/ENTERPRISE-KERNEL-V2-PLAN.md` 并记录 §3 各黑名单的**基线命中数**；
- `M0-02` 拆出 `apps/server/tsconfig.verify.json`（剥离 `apps/server/src/verify-e2e.ts`），打开 `tsconfig.base.json` 的 `noImplicitReturns` + `noFallthroughCasesInSwitch`；
- `M0-03` 修补 4 个现有门禁漏洞：`run-mutation-tests.ts`（缺失文件 fail-closed + `retired` + 逐路径检查）、`check-coverage-ratchet.ts`（`requireInstrumentedFiles`）、`check-code-health.ts`（`--assert-no-ceiling-increase`）、`check-i18n.ts`（`dynamicPrefixes` 排除测试文件）、`check-mcp-ssot.ts`（`<= 42` / 参数数 / 缺失前缀 fail-closed）；
- `M0-04` 落地 8 个新永久门禁脚本并接入 `check:static`：`check-production-wiring.ts`、`check-ownership.ts`（含 `phase-ownership.json` 全仓 100% 映射）、`check-serializers.ts`、`check-persisted-shape.ts`、`check-gate-integrity.ts`、`check-orphans.ts`、`check-fts-schema.ts`、`check-tag-sites.ts` + ESLint `inkade-arch/no-memory-pagination`。
- **退出门禁**：全仓现有 `check:static` + `typecheck` + 故意注入违反门禁的负向验证（证明新门禁真能拦红）。

### M1 · `@inkade/core` 企业级内核、同步 V2 与 AI 契约（串行，物理全删旧符号）
- **独占路径**：`packages/core/**`、`packages/i18n/src/locales/*/entities.ts`
- **原子交付**：
  - `M1-01` `entity-registry.ts`（全量元数据、级联、CVR 根、依赖层级、`tagReferenceSites`）+ `assertRegistryComplete()` + 极简子路径 `@inkade/core/protocol-lite`；
  - `M1-02` `types/{task,project,workflow,entity-link,entity-comment}.ts`（含项目前缀冻结 `task_key`、`cancelRevertStatusId`、`taskAssignments`、`ownerAttested*`、`color`、`version`）；
  - `M1-03` 纯化 `types/{document,outline}.ts`，**直接物理删除** `packages/core/src/markdown-tasks.ts`、`tasks_inbox`、`TaskTargetId`、`TASK_SOURCE_ENGINES`、`DocumentTaskRecord`、`ID_PREFIXES.documentTask` 与大纲 9 个 `task_*` 类型字段；`packages/core/src/tasks.ts`（`parseQuickTaskSyntax`）切向一等 `Task` 形状；
  - `M1-04` 泛化 `types/scope.ts`、`scope.ts`（物理删除 `allowedKinds` + `SCOPE_FIELDS` 穷尽守卫 + 通配符交集 PBT + `assertScopeDecoded`）、`events.ts`、`types/search.ts`、`types/saved-view.ts`、`types/property-schema.ts`（含 `resolveEffectivePropertySchema`）；
  - `M1-05` 协议断代：`SYNC_MIN/MAX_PROTOCOL_VERSION = 2`、`entityTypeManifestHash`、`SyncPullCvrRoots` 泛化、`SyncOutboxEntry.groupId`、`SyncPushMutationResult.assignedFields`、Class A/B/Derived 显式清单、`tag.attach/detach` 与 `attachment.bind_entity/unbind_entity`，物理删除 `markdown_task.patch` / `attachment.bind_document` / `highlight.*`；
  - `M1-06` AI 契约：`wake.ts`（`inkade.wake.v2` 物理删除 `v1` + `CANCEL_ACK_TIMEOUTS_BY_LEVEL` + `resolveMentionTarget` + `root/hop`）、`types/thread.ts`（`leaseExpiresAt` + `canceled/expired`）、`ai.ts` & `context-packs.ts`（双类 `AskCitation: text | record` + 1-hop `allowedTrustTiers`）、`types/audit.ts`（全实体 `.strict()` `auditUndoPayloadSchema`）、`guidance.ts`（`owner_attested_hash` + 深度/预算/覆盖裁决）；
  - `M1-07` MCP V2.5 定义（`discover_schema` 无正文 + `delegate_task`/`cancel_task` 拆分 + `+8/-6` 净表 + `comments` 吸收 `highlights` + `ID_PREFIXES` 同步）；
  - `M1-08` `packages/i18n/src/locales/*/entities.ts`（仅放 M1 立即消费的 key，保证 `check:i18n` 0 unused）。
- **硬退出门禁（上游单调绿边界）**：`bun run --filter @inkade/core typecheck` + `bun run check:i18n` + `bun test packages/core` + `bun run lint -- packages/core packages/i18n` + `bun run test:mutation -- --mutate packages/core/src/scope.ts,packages/core/src/filter-rules.ts,packages/core/src/agent-control.ts`（允许尚未迁移的下游 `db/sdk/server/web/mobile` 此时红编译）。

### M2 · `@inkade/db` 单基线重建、`entity_roots` 与通用横切仓储（串行前置 + 2 路互斥并发）
- **串行前置（主线程）**：
  - `M2-00a` 50 表全量 diff 签字核销（§1.4）；
  - `M2-00b` 拆分 `packages/db/src/repositories/sqlite/helpers.ts` → `helpers/{fts,tags,links,ids,slug}.ts`，拆分 `ports/index.ts` → `ports/{entity,kernel,doc}.ts`，新增 `visibility-sql.ts`（`buildVisibilityClause`）。
- **Worker 2A（单基线 DDL + 横切内核 + 检索/同步/审计）**：
  - `M2-01` 重建 `0000_enterprise_kernel.sql`（含 `entity_roots`、`task_sequence_counters`、`task_assignments`、`search_index`、`trg_*_guidance_trust`）+ `0001_fts5.sql` + `migrations-inline.ts`；
  - `M2-02` 通用 `buildEntityScopeConditions`（必填 `entityTypes`，空数组 `WHERE 0`，`tagAllowlist` 切至 `entity_tags`）；
  - `M2-03` `EntityRootRepo` + `EntityTagRepo`（含 registry 驱动 `TagRepo.renameOrMerge`）+ `EntityLinkRepo`（双端 `space_id` + 同空间重解析）+ `EntityAttachmentRepo` + `EntityCommentRepo`（`space_id` + `color` + `trust_tier`）+ `EntityPropertyRepo`（单漏斗 `replaceEntityProperties` + `bun run db:reindex:properties`）；
  - `M2-04` `SearchFtsRepo`（`search_index` 真 keyset 分页 + `FTS_COLUMN_WEIGHTS` + `entity_roots` 守卫）、`RagIndexRepo`（`entity_chunks` SQL 下推）、`SyncRepo` & `sync-tracker`（`scope_root_type/id` + `prev_*` registry 快照 + registry 驱动 `recordRestoredDocumentChildrenSync` + 泛化全部 6 个 `sync-hydrate-*.ts`）、`AuditRepo`、`WakeRepo`（`target_trashed_at` + `root_wake_id/hop`）；
  - `M2-05` 物理删除 `task-sync-helpers.ts`、`highlights.ts`、`highlight-comments.ts`、`links.ts`、`property-schema.repo.ts`。
- **Worker 2B（Document 纯化 + 一等 Task / Project / Workflow / Reminder / Focus / AgentSession 仓储）**：
  - `M2-06` 纯化 `DocumentRepo`（删 `tasks_inbox`、增 `owner_attested_*` 与写失效逻辑）、`OutlineRepo`（删 9 `task_*` 列）、`SpaceRepo`（`parent_id RESTRICT` + `assertSpaceCycleSync` + `guidance_doc_id`）；
  - `M2-07` `TaskRepo`（真 SQL 分页/排序、`task_sequence_counters` 原子发号 + 1000 轮并发 fuzz、`assertTaskParentCycleSync`、`WITH RECURSIVE` `deleteTaskTree` 逐节点发墓碑、`assertTaskStatusInScope`、`assertTaskSpaceMatchesProject`）、`ProjectRepo`（含 `Milestones` 与 `key_prefix` 唯一约束）、`WorkflowStateRepo`（两段式事务删除）、`TaskReminderRepo`、`FocusSessionRepo`、`TaskAssignmentRepo`；
  - `M2-08` 泛化 `ThreadBindingRepo`（活动流/心跳续租/释放/取消）、`SavedViewRepo`、`BriefingRepo`。
- **硬退出门禁 + 独立只读审计闸口 #1（铁闸 G6）**：
  - `bun run --filter @inkade/core --filter @inkade/db typecheck` + `bun test packages/db` + `bun run check:orphans` + `bun run check:fts-schema` + `bun run check:tag-sites` + `bun run lint -- packages/core packages/db` + `bun run test:mutation -- --mutate packages/db/src/repositories/sqlite/scope-pushdown.ts,packages/db/src/repositories/sqlite/task.repo.ts`。

### M3 · `@inkade/sync-engine` + `@inkade/sdk` + `@inkade/cli` + `@inkade/ade-kit` + TLA+ 形式化验证（2 路互斥并发）
- **Worker 3A（`@inkade/sync-engine` + TLA+ 模型）**：
  - `M3-01a` `replica-consistency.ts` 改为 registry 驱动两跳级联闭包 + **Memory / SQLite / IndexedDB 三 store 逐字节等价测试**；
  - `M3-01b` `partitioner.ts` / `dependency-graph.ts` / `alias-rewriter.ts` / `compactor.ts` 改为 registry 数据表驱动 + `resolveEntityRefAlias` + `groupId` 原子组 + `assignedFields` 回写；
  - `M3-01c` `engine-pull-phase.ts`（CVR 泛化 `roots[]`）+ `engine-pull-apply.ts`（`entityTypeManifestHash` 校验 + 未知实体硬失败，删静默 `continue`）+ 并发离线建 Task PBT + 每 Class A 实体撤销 0 残留 PBT；
  - `M3-01d` 本地库零兼容断代：`computeSyncNamespace` 纳入 `SYNC_SCHEMA_VERSION` + `ReplicaDexieDb version(2)`（`[entityType+scopeRootId]`）+ SQLite 二级索引 + 旧 outbox 未知 op dead-letter 清理与 UI 提示；
  - `M3-05` 升级 `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla`（纳入 `ScopedEntity` + `NoRevokedScopedEntityAfterSteadyPull` + `NoCvrRootOmissionLeak`），实跑 TLC 达到 `0 violations`。
- **Worker 3B（`@inkade/sdk` + `@inkade/ade-kit` + `@inkade/cli`）**：
  - `M3-02` 对称领域客户端与 React Hooks + `derivePropertyIndex(entity, schemas)` 纯函数；
  - `M3-03` 重写 `replica-{tasks,summary,readers,document-readers}.ts` 为纯 `replicaStore.listEntities(...)`；
  - `M3-04` CLI 与 `ade-kit` 适配 `inkade.wake.v2`、`discover_schema`、双轨委派与优雅取消。
- **硬退出门禁 + 独立只读审计闸口 #2（铁闸 G6）**：
  - `bun run --filter @inkade/core --filter @inkade/db --filter @inkade/sync-engine --filter @inkade/sdk --filter @inkade/ade-kit --filter @inkade/cli typecheck` + `bun test packages/sync-engine packages/sdk packages/cli packages/ade-kit` + **TLC 0 violations** + `bun run check:deps` + `bun run test:mutation -- --mutate packages/sync-engine/src/core/partitioner.ts,packages/sync-engine/src/core/dependency-graph.ts,packages/sync-engine/src/core/replica-consistency.ts`。

### M4 · `apps/server` 实体无关服务层、AI 安全闭环与 MCP V2.5（4 路互斥并发 + 串行收口）
- **Worker 4A（一等业务与横切服务）**：`TaskService`（真 SQL 分页、`delegateToAgent` / `releaseDelegate`、`deleteTaskTree`）、`ProjectService`、`WorkflowStateService`（两段式删除）、`EntityCommentService`（结构化 `@agent` Mention 唤醒）、`EntityLinkService`（双端空间脱敏）、`ViewQueryService`；物理删除 `services/task/{markdown-adapter,markdown-patch,outline-adapter}.ts` 及旧双引擎代码。
- **Worker 4B（Document 纯化 + AI 安全引擎 + `lib/**` + `realtime/**`）**：
  - 删除 `getOrCreateTasksInboxDocumentOp` 与 `outline-markdown.ts` emoji `taskMetadataSuffix`；
  - `resolveUpdatedTrustTier` 补入 `isWorkspaceOwner` + `POST /api/v1/documents/:id/attest`；
  - `GuidanceService`（校验 `owner_attested_hash` + 3+1 层级预算 + 返回 `GUIDANCE_UNATTESTED`）；
  - `AskService`（双类 citation）& `ContextPackService`（1-hop 逐跳鉴权 + 默认可信白名单 + `isPackAccessible` 修复）；
  - `SemanticSearchService`（`entity_chunks` SQL 下推，第 6 口 Fail-Closed）；
  - `ThreadBindingService` & `WakeService`（sweep 移出热路径至 30s 后台 job、`runInReadTx`、10s space cache、`root/hop` 防环、按发送者限流、分档超时强制收敛）；
  - `AuditRollbackService`（全实体 `undo_payload_json`、`version` 冲突雷达、删 `!action.startsWith("get_")`、`CREATED_ENTITY_ACTIONS`）；
  - `BriefingService`（`creatorPrincipalId` 调度重鉴权）；`auth/**` 抽离 `PrincipalResolver`。
- **Worker 4C（Sync Server + MCP V2.5 + 6 口权限矩阵）**：
  - `SyncPull/Push/Checksums/CVR` 全切 registry 驱动（`cvrPutTierRank`、`scope.ts` 4 函数泛化、`assignedFields` 回写、跨 Space `entity_link` 脱敏）；
  - `server.ts:363` 切 `tool.inputSchema` + `patch_document_section` fence 完整性守卫 + `discover_schema`（禁正文）+ 全部 MCP V2.5 Handlers + `REST_OP_MCP_COVERAGE`；
  - 6 口 Fail-Closed 权限矩阵与防投毒/无存在性预言机测试（含每 Class A 实体 tombstone 双向回归）。
- **Worker 4D（Composition Root & 20 无主 Service / 13 无主 Route / `scope-guard.ts`）**：
  - 独占 `services/index.ts`、`services/wiring/**`、`scope-guard.ts` 及 20 个辅助 service / 13 个 route 的契约适配，消除 3 路 DI 冲突。
- **串行收口 `M4-12`**：合并实现真 SQL 游标分页 `InboxFeedService`。
- **硬退出门禁 + 独立只读审计闸口 #3（铁闸 G6）**：
  - `bun run check:mcp-ssot` + `bun run check:production-wiring` + `bun run check:ownership` + `bun run --filter @inkade/core --filter @inkade/db --filter @inkade/sync-engine --filter @inkade/sdk --filter @inkade/server typecheck` + `bun test apps/server` + `bun run lint -- apps/server` + `bun run test:mutation -- --mutate <changed server files>`。

### M5 · `@inkade/editor` Fenced TaskEmbed 与 Marginalia 迁移（串行）
- **独占路径**：`packages/editor/**`、`packages/i18n/src/locales/*/editor.ts`
- **原子交付**：
  - `M5-01` 新增独立子路径 **`@inkade/editor/task-embed`**（```` ```inkade-task\nid: tsk_...\n``` ````，与 `inkade-view.ts` 同构，严禁引入 datepicker/calendar）+ `/task` 速建 + Checklist 一键升格（同 `groupId` 写 task + `entity_link`）+ fast-check 往返属性测试；
  - `M5-02a` Marginalia 锚点 1,000 用例等价往返测试；`M5-02b` `highlights-decoration` 迁至 `entity_comments` 并按 `target_type` 分支 + 结构化 `@agent` Mention 节点。
- **退出门禁**：`bun run --filter '@inkade/*' --filter @inkade/server typecheck` + `check:i18n` + `check:serializers` + `bun test packages/editor` + 对应编辑 E2E spec。

### M6 · `apps/web` 串行前置 + 分两批接入（先核心业务，后壳层与 AI 面板）
- **串行前置 `M6-00`**：迁移并冻结 `apps/web/src/features/shared/**`（如 `task-presenters.ts`），规避 `no-feature-cycle` 并发冲突。
- **M6a（Tasks + Projects + Space Hub + Docs 联动，独占 `features/{tasks,projects,spaces,library,inbox,daily,docs}/**` + `locales/*/{tasks,projects,workflows}.ts`）**：
  - 一等 Tasks（状态机/排期/时间轴/多级子任务/提醒/专注/依赖/评论/自定义字段/人类 Assignee + AI Delegate 双胶囊 + Stop 中断）；
  - 轻量 Projects（PRD 关联 + `owner_attested` 规则文档绑定与一键复认证）；文档待办胶囊改查 `entity_links`；全部列表走 `useViewFilterController`。
- **M6b（Settings + QuickCapture + Ask/ContextPack + Agent 面板 + Shell/Threads/Sync/Kanban + `packages/ui/**` + `locales/*/{settings,workspace}.ts`）**：
  - 工作流与字段 Schema 设置、Token Scope 切 `allowedEntityTypes`、`route-search.ts` 清除 `taskSourceEngineSchema`；
  - `AskInkadePanel` / `ContextPack` 多实体与 1-hop 图谱模式；Agent 面板与可逆审计支持跨实体 `batchId` 撤回与 `delegate_race` 告警；旧本地库迁移提示。
- **每批退出门禁**：M6b 完成后跑 `bun run --filter '@inkade/*' --filter @inkade/server --filter @inkade/web typecheck` + `check:i18n` + `bun run lint -- apps/web packages/ui` + `build:web` + 对应 Playwright E2E spec。

### M7 · `apps/mobile` + `apps/clipper` + `apps/desktop` 跨端闭环（3 路互斥并发，恢复全仓全绿）
- **Worker 7A（Mobile）**：`apps/mobile/**` + `apps/web/src/features/mobile-editor/**` + `vite.mobile-editor.config.ts` + `locales/*/mobile.ts`
  - `expo-sqlite` 同步新实体 + `whoami-cache.ts` `WHOAMI_CACHE_VERSION` fail-closed + Tasks 屏与只读 Projects 列表对齐；
  - `vite.mobile-editor.config.ts` 接入 `VIRTUAL_NOOP_TASK_EMBED`（移动 WebView 降级轻量任务芯片）+ `FORBIDDEN_MOBILE_EDITOR_TOKENS` 新增 `vendor-datepicker`；
  - **动态体积预算落盘（已拍板）**：遵循 `AGENTS.md` 体验优先策略，修改 `apps/mobile/scripts/mobile-editor-bundle-contract.ts`，将 `7.00 MiB` 设为软告警基线（`[WARN]`）、防构建事故硬天花板显式上调至 **`8.50 MiB`**，并执行 `sync:web-dist` 与 `auditMobileEditorAssetParity` SHA-256 全文件校验。
- **Worker 7B（Clipper）**：`apps/clipper/**` + `packages/clipper-core/**` + `locales/*/clipper.ts`
  - 注入脚本走 `@inkade/core/protocol-lite`（严守 `content-loader.js <= 15 KB`、`content-page-ui.js <= 650 KB`、`background.js <= 1250 KB`）+ `verify-bundles.ts` 增 per-chunk 体积归因。
- **Worker 7C（Desktop）**：`apps/desktop/**` + `locales/*/desktop.ts`
  - 重写 `apps/desktop/src/migration/**`（2,449 行）为 registry 驱动全 tier 迁移 + 源/目标行数双向对账硬断言。
- **退出门禁（全仓恢复 100% 绿编译）**：`bun run check:static` + **全仓 `bun run typecheck`** + **全仓 `bun run lint`** + `build:mobile-editor` + `sync:web-dist` + `apps/clipper/scripts/verify-bundles.ts` + Android 15 实机/模拟器冒烟。

### M8 · 四类归零验收、全链路 E2E、覆盖率拉升与独立终审（串行）
- `M8-01` 跑完 **§3 四类 Kill List 全部命令（0 命中 / 全 PASS）** + `bun run check:knip` 清理死导出；将 `packages/editor` 与 `apps/web/src/features/{tasks,projects}` 覆盖率门槛同步抬升至 **65%**；
- `M8-02` 全链路企业级 E2E（含：建 Project + 绑定 `owner_attested` 规则文档 + 协作者篡改触发失格/拒绝注入 + Owner 一键复认证恢复 → 自定义 Workflow State 两段式删除迁移 → 建一等 Task/子任务/依赖/自定义 `multi_select` 字段/人类 Assignee → Article 内一键升格 Checklist 为 ```` ```inkade-task ```` 双向改状态且 PublicShare 正常渲染 → 委派 AI Agent 自动流转 + 结构化 `@agent` 评论唤醒 + Stop 超时优雅收敛 + `batchId` 一键原子回滚 10 条 Task → 多实体 Ask & 1-hop ContextPack 拦截低信任/跨空间外链 → 双设备离线建 Task 撞号自愈与 `assignedFields` 回写 → Token 收窄后 CVR 彻底清空无权 Task → Desktop 快照迁移行数守恒）；
- `M8-03` 同步更新 `docs/{ARCHITECTURE,DEVELOPMENT-STANDARDS,CODE-HYGIENE-LIVING-SPEC,MOBILE-NATIVE-ARCHITECTURE-PLAN,INTEGRATION-GUIDE}.md` 与 `AGENTS.md`，并重新启用 `apps/server/tsconfig.verify.json`；
- `M8-04` **独立只读审计闸口 #4（铁闸 G6）**：核验全仓最终门禁、**TLA+ `Code-to-Model Mapping` 真实行号比对**、4 视口（`1440×900` / `1280×800` / `1024×768` / `390×844`）浏览器截图，**0 P0 / 0 P1 / 0 console error** 签字放行后合入 `main`。
- **全仓最终硬门禁（缺一不可）**：`check:static`（含新增 6 门禁全绿）+ `lint`（全仓非缓存）+ `typecheck`（含 `tsconfig.verify.json`）+ `test`（含 Phase B 性能）+ `test:mutation` + `test:e2e`（含 `a11y`）+ `TLC 0 violations` + `check:artifacts --strict-freshness`。
