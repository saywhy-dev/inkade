# Inkade Sync Engine & 可选单机桌面端：详细协议 RFC 与 M1–M6 实施计划

> **文档状态**：`EXECUTION_PLAN_AND_RFC_V2.1_FINAL`（已历经 2 轮共 6 路独立 Subagent 红队对抗收敛，并已对齐最新基线 `main @ 93ab0942`）  
> **前置架构蓝图**：[`docs/OFFLINE-SYNC-ENDSTATE-ARCHITECTURE.md`](./OFFLINE-SYNC-ENDSTATE-ARCHITECTURE.md)  
> **关联工程规范**：[`AGENTS.md`](../AGENTS.md) · [`docs/DEVELOPMENT-STANDARDS.md`](./DEVELOPMENT-STANDARDS.md) · [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md) · [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md)  
> **施工原则**：**直接落地终态契约与引擎，零短期过渡垫片（Zero Throwaway Shims）**；严格遵循仓库分层纯度、Server-Enforced Scope、MIT/Apache-2.0 许可与 CI 门禁防回潮约束。

---

## 1. 包依赖拓扑与架构合规约束

### 1.1 Monorepo 包拓扑（新增 `@inkade/sync-engine`）

```text
packages/core            (新增 src/sync/ 纯协议类型、Zod Schema、ulidx 确定性 ID、@noble/hashes 纯 JS SHA-256/xxHash、node-diff3 + remark AST 3-Way Merge 门禁；零 IO)
  ├── packages/db        (新增 0005_sync_engine.sql 5 表迁移 + SyncRepo 第 24 个窄接口 + SqliteRepoContext 同事务 sync_changelog/checksums 钩子 + Drizzle SQL 静态内联)
  ├── packages/sdk       (新增 client.sync.{push,pull,checksums,uploadBlobChunk}；./react 桥接 SyncEngine；扩展 realtime.ts sync.poke)
  └── packages/sync-engine (依赖 core + sdk；按子路径严格隔离运行时，严禁依赖 @inkade/ui / @inkade/editor / apps/*)
        ├── ./                 (纯同步状态机、OutboxCompactor、聚合根分区与 dependsOn 拓扑调度、RebaseOverlay、AttachmentResolver 接口、MemoryLocalStore)
        ├── ./idb              (基于 Dexie.js 的物理双库 inkade_outbox / inkade_replica、LeaderTab [Web Locks + BroadcastChannel + bfcache/versionchange 保护])
        ├── ./worker           (基于 minisearch + 驼峰/下划线/Intl.Segmenter/CJK 2-gram 混合分词的 20k 检索 Worker，不存正文)
        └── ./sqlite-adapter   (零 DOM 双区 SqliteLocalStore + 原生 FTS5 桥接，供 apps/mobile 与 Bun/Node 测试复用)
              ├── apps/web      (Web PWA：./idb + ./worker + SW AttachmentResolver + prompt 安全换代)
              ├── apps/desktop  (Tauri v2：远程模式走 ./idb + ./worker + 鉴权 Blob URL AttachmentResolver；本地模式内嵌编译版 apps/server Sidecar)
              ├── apps/mobile   (随原生发版内置 apps/web/dist + Expo Native Module [WKURLSchemeHandler/WebViewAssetLoader 仅 GET/HEAD] + 原生 HTTP 桥接全量 API + 共享 expo-sqlite 双区库与原生 FTS5)
              └── apps/clipper  (仅消费根入口 ./ 确定性 ID 与幂等 push 契约，零 DOM 通过 assertServiceWorkerBootsWithoutDom；严禁漏入 content-*.js 注入脚本及拉入 Dexie/minisearch/diffArrays，严格遵守 Clipper Runtime Split 门禁)
```

### 1.2 依赖许可与门禁合规清单

- **新增三方依赖（100% MIT / Apache-2.0）**：
  - `dexie`（Apache-2.0，仅核心库，严禁 Dexie Cloud）；
  - `node-diff3`（MIT，~4KB gz，替代已删 `merge()` 的 `diff` v9）；
  - `minisearch`（MIT，~7KB gz，用于 Web/Desktop Worker 词法检索）；
  - `ulidx`（MIT，<1KB，确定性单调 ULID；Mobile 确认 `expo-crypto` `getRandomValues` polyfill）；
  - `@noble/hashes`（MIT，零安全上下文依赖的纯 JS SHA-256，解决 iOS 自定义 Scheme WebView 无 `crypto.subtle` 问题）。
- **`.dependency-cruiser.cjs` & `knip.json` & Docker 裁剪**：
  - 禁止 `packages/sync-engine` 导入 `apps/*`、`packages/ui`、`packages/editor`、`drizzle-orm`；禁止根入口 `@inkade/sync-engine` 导入 `dexie` / DOM / Worker API。
  - 在 `scripts/prune-docker-runner-modules.ts`（L30–40）追加 `packages/sync-engine`。
  - 严格遵守 `inkade-arch/no-runtime-in-types-file`：纯类型放 `packages/core/src/types/sync.ts`，Zod Schema 与纯算法放 `packages/core/src/sync/`。

---

## 2. `SyncProtocolV1` 完整线协议与核心算法 RFC

### 2.1 客户端确定性 ID 与自然键去重规则

基于 [`packages/core/src/ids.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/core/src/ids.ts) 现有 39 个 `ID_PREFIXES`：
- **读取/更新/路由参数**：继续沿用现仓 `idSchema`（`^${prefix}_[A-Za-z0-9_-]+$`），100% 兼容既有 12 位 `nanoid` 与种子 ID（`ws_default`、`spc_daily`、`spc__system`）。
- **客户端新建确定性 ID**：`createClientDeterministicId(prefix)` → `${prefix}_${monotonicUlid26}`；服务端仅在 `sync/push` 的 `create` 类操作校验前缀与后缀长度 `>= 16` 位；落库时按 `(workspace_id, id)` 归属校验（属他工作区返 `403 FORBIDDEN`，同工作区同源重放由业务主键保证**永久二级幂等**）。
- **离线 Daily 模板确定性节点 ID（防双端模板翻倍）**：离线首次打开今日 Daily 渲染默认模板时，模板节点一律生成 `nod_dtpl_${sha256(workspaceId + ":" + date + ":" + templateId + ":" + index).slice(0, 20)}`；双端离线各自渲染同一模板后上线合并时，未改模板节点自动按主键幂等去重，零重复条目。

### 2.2 同步实体契约与可见性范围

- **锁定同步可见性范围**：文档严格同步 `visibility IN ('user', 'tasks_inbox') AND trashed_at IS NULL`；任何文档被移入回收站（`trashed_at IS NOT NULL`）在 `sync_changelog` 中映射为客户端 `op: "del"`（回收站恢复视图明示仅在线），彻底消除 Mode A/B 回收站口径矛盾。

```ts
// packages/core/src/types/sync.ts
export const SYNC_MIN_PROTOCOL_VERSION = 1 as const;
export const SYNC_MAX_PROTOCOL_VERSION = 1 as const;

export type SyncEntityType =
  // A 类：双向核心同步（10 聚合实体，覆盖 12 张核心表）
  | "workspace"
  | "space"
  | "document"               // 内嵌聚合 document_tags + document_triage（visibility IN user/tasks_inbox）
  | "outline_node"
  | "document_highlight"     // 含 anchorStatus: "anchored" | "orphaned"
  | "highlight_comment"
  | "document_template"
  | "saved_view"
  | "space_property_schema"
  | "user_preferences"       // 严格按当前 principalKey 过滤，绝不跨主体下发
  // B 类：单向按需只读同步（6 表）
  | "attachment_meta"        // 仅元数据（二进制走 /api/v1/attachments/:id/download）
  | "document_asset"         // 同步时剥离无上限 extractedPagesJson（纯服务端 FTS/AI 缓存）
  | "document_artifact"      // 超 400KB htmlSource 走流式指针，保留 fallbackMarkdown
  | "thread_binding"
  | "calendar_event"
  | "context_pack";
```

### 2.3 全量语义写操作信封、聚合根分区与因果依赖（根治 R8 / R12）

- **聚合根共分区法则（彻底消灭跨分区 FK 死锁）**：
  - 所有 Space 拓扑与属性模式操作（`space.*`、`space_property_schema.*`）统一串行归入单一低频分区 **`topo:spaces`**；
  - 所有文档及其全部子实体操作（`document.*`、`outline.batch`、`markdown_task.patch`、`highlight.*`、`highlight_comment.*`、`pdf_annotation.*`）统一归入 **`doc:<documentId>`**（Daily 文档归入 **`daily:<YYYY-MM-DD>`**，`tasks_inbox` 归入 **`singleton:tasks_inbox`**）；
  - 模板与保存视图归入 **`tpl:<id>`** / **`view:<id>`**。
- **显式 `dependsOn` + 批内分层装箱**：当文档创建引用了尚未 ACK 的新 Space（或跨文档引用/模板依赖）时，信封显式携带 `dependsOn?: readonly MutationId[]`；调度器仅在依赖全已 ACK 或位于**同批数组更前位**时放行，每批装箱强制按 **`Tier 1 (space/schema) → Tier 2 (template) → Tier 3 (doc/daily/inbox) → Tier 4 (child/view/prefs)` + `clientSeq`** 拓扑排序；上游入死信时，下游自动转 `status: "blocked_by_dependency"` 暂停重试，绝不产生级联假死信。

```ts
export type SyncMutationOp =
  // 文档生命周期、正文与元数据
  | { readonly kind: "document.create"; readonly entityId: DocumentId; readonly dailyDate?: string; readonly singletonKind?: "tasks_inbox"; readonly referencedAttachmentIds?: readonly AttachmentId[]; readonly contentBlobSha256?: string; readonly input: CreateDocumentInput }
  | { readonly kind: "document.update_content"; readonly entityId: DocumentId; readonly baseVersion: number; readonly contentMarkdown?: string; readonly contentBlobSha256?: string; readonly contentSha256: string; readonly referencedAttachmentIds?: readonly AttachmentId[] }
  | { readonly kind: "document.patch_meta"; readonly entityId: DocumentId; readonly patch: {
      readonly title?: string; readonly spaceId?: SpaceId; readonly pinned?: boolean;
      readonly addTags?: readonly string[]; readonly removeTags?: readonly string[];
      readonly propertiesPatch?: Record<string, unknown | null>;
      readonly triagePatch?: Partial<DocumentTriageInput>;
      readonly syncBacklinks?: boolean;
    } }
  | { readonly kind: "document.trash"; readonly entityId: DocumentId }
  | { readonly kind: "document.restore"; readonly entityId: DocumentId }
  // 文章内 Markdown 任务独立语义操作（归 doc:<docId>，服务端走 MarkdownTaskEngineAdapter 派生重复任务）
  | { readonly kind: "markdown_task.patch"; readonly entityId: DocumentId; readonly selector: { readonly blockKey: string; readonly title: string; readonly lineIndex?: number }; readonly patch: UpdateTaskInput }
  // 大纲原子操作（含确定性 nodeId、降级定位、祖先环检测与删除态容错）
  | { readonly kind: "outline.batch"; readonly entityId: DocumentId; readonly dailyDate?: string; readonly operations: readonly SyncOutlineBatchOperation[] }
  | { readonly kind: "daily.append"; readonly entityId: string; readonly date: string; readonly nodeId: OutlineNodeId; readonly input: DailyAppendInput }
  // 划线与批注（含 baseDocVersion 复核锚点）
  | { readonly kind: "highlight.create"; readonly entityId: HighlightId; readonly documentId: DocumentId; readonly baseDocVersion: number; readonly input: CreateHighlightInput }
  | { readonly kind: "highlight.patch"; readonly entityId: HighlightId; readonly documentId: DocumentId; readonly patch: UpdateHighlightInput }
  | { readonly kind: "highlight.delete"; readonly entityId: HighlightId; readonly documentId: DocumentId }
  | { readonly kind: "highlight_comment.create"; readonly entityId: HighlightCommentId; readonly highlightId: HighlightId; readonly documentId: DocumentId; readonly bodyMarkdown: string }
  | { readonly kind: "highlight_comment.delete"; readonly entityId: HighlightCommentId; readonly highlightId: HighlightId; readonly documentId: DocumentId }
  // 空间、属性模式、模板、视图、偏好与 PDF 注释（补齐全部 A 类 op）
  | { readonly kind: "space.upsert"; readonly entityId: SpaceId; readonly input: UpsertSpaceInput }
  | { readonly kind: "space.archive"; readonly entityId: SpaceId; readonly archived: boolean }
  | { readonly kind: "space.delete"; readonly entityId: SpaceId }
  | { readonly kind: "space_property_schema.upsert"; readonly entityId: SpacePropertySchemaId; readonly spaceId?: SpaceId; readonly templateId?: TemplateId; readonly fields: readonly PropertySchemaField[] }
  | { readonly kind: "document_template.upsert"; readonly entityId: TemplateId; readonly input: UpsertTemplateInput }
  | { readonly kind: "document_template.delete"; readonly entityId: TemplateId }
  | { readonly kind: "saved_view.upsert"; readonly entityId: SavedViewId; readonly input: UpsertSavedViewInput }
  | { readonly kind: "saved_view.delete"; readonly entityId: SavedViewId }
  | { readonly kind: "preferences.patch"; readonly entityId: string; readonly patch: Partial<UserPreferences> }
  | { readonly kind: "pdf_annotation.upsert"; readonly entityId: PdfAnnotationId; readonly assetId: DocumentAssetId; readonly documentId: DocumentId; readonly noteNodeId?: OutlineNodeId; readonly input: PdfAnnotationInput }
  | { readonly kind: "pdf_annotation.delete"; readonly entityId: PdfAnnotationId; readonly assetId: DocumentAssetId; readonly documentId: DocumentId };

export interface SyncMutationEnvelope {
  readonly mutationId: string;
  readonly clientId: string;
  readonly clientSeq: number;
  readonly partitionKey: string;
  readonly derivedFromMutationId?: string; // 供 in_flight A 确认后安全推进 B 的 baseVersion
  readonly dependsOn?: readonly string[];  // 跨分区前置依赖 mutationId
  readonly createdAt: string;
  readonly op: SyncMutationOp;
}
```

### 2.4 `POST /api/v1/sync/push` & 超大正文分片上传（根治 R8 / R9 / R11 / R12）

- **单批与超大内容防护**：客户端每批 `<= 100` 条且 JSON 字节数 `<= 512KB`；若单篇文档正文 `> 400KB`，先按 `<= 384KB` 分片幂等上传至 **`POST /api/v1/sync/blobs/:sha256/chunks/:index`**（服务端重组校验 SHA-256 存入临时分片区，TTL 24h），随后 `sync/push` 仅传 `contentBlobSha256`，彻底消除任何 413 死循环。
- **逐条独立事务执行核心规则**：
  1. **别名透明重写 + 两级幂等**：先查 `sync_client_id_aliases(workspace_id, client_id, client_entity_id)` 将在途包中的旧 ID 透明映射至权威 `canonical_entity_id`；再查 `sync_applied_mutations` 幂等去重；`document.update_content` 若 `contentSha256 === sha256(serverDoc.contentMarkdown)` 直接免冲突快进返 `applied`。
  2. **自然键重定向（根治双离线设备 Daily / `tasks_inbox` / `space_property_schemas` 唯一索引碰撞）**：
     - `document.create` 带 `dailyDate` 或 `singletonKind === "tasks_inbox"` 时，若服务端已存在同日活跃 Daily（`doc_A`）或已存在收件箱文档：服务端写入 `sync_client_id_aliases(clientDocId -> doc_A)` 并返回 `{ status: "redirected", canonicalDocumentId: doc_A }`；客户端在 `inkade_outbox` **单事务**内将剩余排队 op（大纲、附件、划线）中的 `doc_B` 重写为 `doc_A` 后继续推送，节点凭 ULID 主键与确定性模板 ID 自动无损并入 `doc_A`！
     - `space_property_schema.upsert` 按 `(workspace_id, space_id)` / `(workspace_id, template_id)` 自然键 Upsert 并返回权威 `canonicalId`。
  3. **长文 `document.update_content` 三路合并 + `remark` AST 门禁 + 划线锚点复核**：
     - 同步修复 [`wikilink-rebind.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/server/src/services/import/commit/wikilink-rebind.ts#L40-L45) `skipRevision: true` 保证导入文档 `v1` 祖先准确；
     - `serverDoc.version > op.baseVersion` → 从 `document_revisions` 取 `baseVersion` 祖先执行 `mergeMarkdownSafely(ancestor, local, server)`：① 双方均触及 YAML Frontmatter 或 `extractTypedFenceBlocks` 专有块（`inkade-view`/`inkade-artifact`/`inkade-pending`）直接降级 `conflict`；② `node-diff3` (`excludeFalseConflicts: true`) 合并；③ 用 `remark-parse` 校验代码围栏闭合、表格列数一致、Frontmatter 唯一性，任一破损即降级 `conflict`；
     - 合并落库后，自动对文档下全部 `open` 的 `document_highlights` 跑现仓 `matchHighlightAnchorContextualWithIndex` 复核：**唯一高置信命中刷新上下文，失配则标记 `anchorStatus: "orphaned"`**（绝不退化 `indexOf(quote)` 错贴他段），并写入新 Revision（`changeSummary: "offline_auto_merge"`），驱动前端展示**持久「自动合并回顾条」（支持 Diff、一键撤回合并前双版本、以及游离划线提示）**。
  4. **大纲 `outline.batch` 完整并发容错与树不变量**：
     - 排序确定性决胜键统一升级为 **`(order_key ASC, id ASC)`**；
     - `create`：支持客户端确定性 `id`；若目标 `parentNodeId` 已删则回退文档根，若 `afterNodeId`/`beforeNodeId` 已删不抛 404，降级按 `explicitOrderKey` 安全定位；
     - `move`：事务内强制执行**祖先环检测**与父节点存活检查，成环或父已删安全回退文档根并返回结构化 `warnings`；
     - `delete`：节点已软删直接幂等跳过；
     - `update`：若目标节点已被另一端软删，**纯折叠态（仅 `collapsed`）跳过；含内容/任务修改按「编辑优先复活（取消 `deletedAt`，挂回最近存活祖先或文档根）+ 告警」处理**，绝不因 404 回滚整批；
     - 重复任务由服务端 `outline/recurrence.ts` 权威派生下一期 `taskSpawnedNextNodeId`；镜像跨文档越权跳过并记审计告警；`pdf_annotation.upsert` 与伴生 `outline_node` 合入单事务并支持确定性 `noteNodeId`。
  5. **Markdown 任务 `markdown_task.patch`**：在服务端事务内走 `MarkdownTaskEngineAdapter` 按 `(blockKey, title, lineIndex)` 精准定位并更新单行 `- [ ]`，自动处理重复任务下一期生成并升级文档版本，彻底解决任务页离线勾选引发全文冲突的断层。

### 2.5 `POST /api/v1/sync/pull` & `POST /api/v1/sync/checksums`

- **协议协商**：`minProtocolVersion` / `maxProtocolVersion` 协商，客户端静默忽略未知 `entityType`。
- **单批 `<= 512KB` 且保底 `>= 1` 条 + 超大实体流式指针**：Pull 序列化循环保证每批至少装入 1 条；若单实体序列化后 `> 400KB`（如超长剪藏或大型 `document_artifact.htmlSource`），列表仅返回 `{ entityType, entityId, op: "put", oversize: true, contentUrl, contentSha256, meta }`，客户端单独按流式 HTTP 下载该实体写入 `replica`，彻底消灭“单篇超 512KB 陷入 `0 条 + hasMore:true` 死循环”。
- **四种模式**：
  1. **Mode A · Two-Stage Bootstrap**：第 1 页前先在快照事务中锁定 **`bootstrapStartSeq` 与 `syncEpoch`**；Stage 1 (`hot`) `<800ms` 拉取核心与近期 100 篇；Stage 2 (`full`) 分页（持久化断点续传游标）拉齐其余全量；收口时将 `lastSyncSeq` 置为 **`bootstrapStartSeq`**，立刻再发一次 Mode B 追平分页期间并发变更。
  2. **Mode B · 常态增量 Pull**：若 `lastSyncEpoch !== serverEpoch` 或 `lastSyncSeq > serverCurrentSeq`（备份回滚）或 `lastSyncSeq < minRetainedSeq` → 返 `rebootstrap_required`（保 `inkade_outbox`、重建 `inkade_replica`）；否则查询已做同实体覆盖压缩的 `sync_changelog`，经 `ScopeGuard` 输出 `put`/`del`（客户端收到 `document`/`highlight` `del` 统一级联清理本地子实体与命名空间附件缓存）。
  3. **Mode C · 根容器轻量 CVR 权限对账（`lastScopeHash !== currentScopeHash`）**：客户端仅上报 `{ spaceIds, documentIds }` 根容器 ID（2 万篇 `<80KB`），服务端差集输出失权根容器 `del` 与新放权实体 `put`，客户端按 `documentId` 本地级联清盘子实体与附件缓存。
  4. **1C1G VPS 高性能分桶校验自愈（`POST /api/v1/sync/checksums`）**：仅在 `clientSyncSeq === serverCurrentSeq` 时执行，带 **15 分钟冷却 + 服务端并发度 `<= 2` 限流**；直接在 SQLite 窄表 `sync_entity_checksums` 上按覆盖索引 + 现行 Scope SQL 下推计算每个 `(entity_type, bucket [0..63])` 的 `COUNT(*), SUM(hash_hi), SUM(hash_lo)`（加法交换律、零正文读取、`<15ms / <1MB RAM`），发现分桶漂移仅定向重拉该异常分桶。
- **SSE `sync.poke` + 三重兜底**：`packages/core/src/events.ts` 扩展第 12 变体 `sync.poke`；[`sse-hub.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/server/src/realtime/sse-hub.ts#L111-L145) 显式放行有效订阅者（不走文档 `allowedKinds`/`tagAllowlist` fail-closed）；`packages/sdk/src/react/realtime.ts` 注册该分支；客户端配 `60s` 低频心跳 + `visibilitychange` + `online` 兜底 Pull。

---

## 3. 数据库迁移 `0005_sync_engine.sql` 与 Repo 同事务原子写入

### 3.1 增量迁移 SQL（`packages/db/drizzle/0005_sync_engine.sql`）

```sql
-- 1. 工作区单调同步序列与备份回滚纪元
CREATE TABLE IF NOT EXISTS `sync_workspace_state` (
  `workspace_id` TEXT PRIMARY KEY NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `sync_epoch` TEXT NOT NULL,
  `current_seq` INTEGER NOT NULL DEFAULT 0,
  `min_retained_seq` INTEGER NOT NULL DEFAULT 0,
  `updated_at` TEXT NOT NULL
);

-- 2. 全局顺序变更日志（按同实体覆盖压缩仅保留最大 sync_seq，总量恒定 O(实体数)）
CREATE TABLE IF NOT EXISTS `sync_changelog` (
  `workspace_id` TEXT NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `entity_type` TEXT NOT NULL,
  `entity_id` TEXT NOT NULL,
  `sync_seq` INTEGER NOT NULL,
  `space_id` TEXT,
  `op` TEXT NOT NULL, -- 'put' | 'del'
  `occurred_at` TEXT NOT NULL,
  PRIMARY KEY (`workspace_id`, `entity_type`, `entity_id`)
);
CREATE UNIQUE INDEX IF NOT EXISTS `idx_sync_changelog_ws_seq`
  ON `sync_changelog` (`workspace_id`, `sync_seq`);
CREATE INDEX IF NOT EXISTS `idx_sync_changelog_occurred`
  ON `sync_changelog` (`workspace_id`, `occurred_at`);

-- 3. 幂等写操作结果缓存（30 天滑动裁剪；create 类操作另由业务主键永久二级幂等）
CREATE TABLE IF NOT EXISTS `sync_applied_mutations` (
  `workspace_id` TEXT NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `client_id` TEXT NOT NULL,
  `mutation_id` TEXT NOT NULL,
  `client_seq` INTEGER NOT NULL,
  `status` TEXT NOT NULL, -- 'applied' | 'merged' | 'redirected' | 'conflict' | 'rejected'
  `result_json` TEXT NOT NULL,
  `applied_at` TEXT NOT NULL,
  PRIMARY KEY (`workspace_id`, `client_id`, `mutation_id`)
);
CREATE INDEX IF NOT EXISTS `idx_sync_applied_mutations_at`
  ON `sync_applied_mutations` (`workspace_id`, `applied_at`);

-- 4. 自然键重定向别名表（双离线设备同日 Daily / tasks_inbox 透明重写在途包）
CREATE TABLE IF NOT EXISTS `sync_client_id_aliases` (
  `workspace_id` TEXT NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `client_id` TEXT NOT NULL,
  `entity_type` TEXT NOT NULL,
  `client_entity_id` TEXT NOT NULL,
  `canonical_entity_id` TEXT NOT NULL,
  `created_at` TEXT NOT NULL,
  PRIMARY KEY (`workspace_id`, `client_id`, `entity_type`, `client_entity_id`)
);

-- 5. 低内存分桶校验窄表（12 万实体 ~18MB，零正文，支持 1C1G VPS <15ms Scope 下推聚合）
CREATE TABLE IF NOT EXISTS `sync_entity_checksums` (
  `workspace_id` TEXT NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `entity_type` TEXT NOT NULL,
  `entity_id` TEXT NOT NULL,
  `document_id` TEXT,
  `space_id` TEXT,
  `kind` TEXT,
  `visibility` TEXT,
  `bucket` INTEGER NOT NULL, -- 0..63
  `entity_seq` INTEGER NOT NULL,
  `hash_hi` INTEGER NOT NULL, -- xxhash64(entity_id + ":" + entity_seq) 高 32 位
  `hash_lo` INTEGER NOT NULL, -- 低 32 位
  PRIMARY KEY (`workspace_id`, `entity_type`, `entity_id`)
);
CREATE INDEX IF NOT EXISTS `idx_sync_checksums_scope_bucket`
  ON `sync_entity_checksums` (`workspace_id`, `entity_type`, `bucket`, `space_id`, `kind`, `visibility`);
CREATE INDEX IF NOT EXISTS `idx_sync_checksums_doc`
  ON `sync_entity_checksums` (`workspace_id`, `document_id`);
```

*(注：同步为 `document_highlights` 补加 `anchor_status TEXT NOT NULL DEFAULT 'anchored'` 列，供 3-Way Merge 锚点失配标记。)*

### 3.2 Repo 同事务写入、批量导入让锁与 `YjsSyncHub` 路由解绑

- **`sync_changelog` & `sync_entity_checksums` 下沉 Repo 同事务**：在 `packages/db/src/repositories/sqlite/helpers.ts` 的 `SqliteRepoContext` 提供 `recordSyncChange(txDb, workspaceId, entries)`，对同 `(workspace_id, entity_type, entity_id)` 执行 `ON CONFLICT DO UPDATE SET sync_seq = excluded.sync_seq, op = excluded.op, ...`（**数学级覆盖压缩，对单调游标严格等价且总行数恒定 `O(实体数)`**），同时维护 `sync_entity_checksums`（硬删文档时显式清理全部子行 `WHERE workspace_id = ? AND document_id = ?`，防止 `ON DELETE CASCADE` 漏日志）。
- **批量导入分块让锁**：改造 `apps/server/src/services/import/commit/doc-writer.ts` 与 `wikilink-rebind.ts`，按 **50 篇/事务**分块并在块间 `setImmediate` 释放 `transaction.ts` `mutexTail`（单事务 `<150ms`，彻底防止饿死并发同步触发 8s 超时），收尾仅发 1 次 `sync.poke`。
- **M1 前置收紧 `YjsSyncHub`**：修改 [`yjs-protocol.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/server/src/realtime/yjs-protocol.ts#L160-L167) 与 [`yjs-authz.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/server/src/realtime/yjs-authz.ts#L228-L295)，`parseSyncRouteDocumentId` 仅匹配 `isPrefixedId("doc", decoded)` 且 `handleHttpUpgrade` 仅放行 `GET` + `upgrade: websocket`。

---

## 4. 客户端统一同步内核 `@inkade/sync-engine` 关键状态机与跨端方案

### 4.1 物理双 IDB 库、跨库崩溃单调守卫与实例迁移（根治 R1 / R4 / R5）

- **物理双库（Dexie.js Apache-2.0）**：
  - `inkade_outbox_${ns}`（强制 `durability: "strict"`，含 `outbox_mutations`、`dead_letters`、`local_pending_blobs`、`sync_diagnostics_log` [50 条环缓冲]）——**永不自动删除**；
  - `inkade_replica_${ns}`（含 `sync_meta`、`entities`、`search_index_chunks`）——损坏时独立 `Dexie.delete` 自愈重建，0 伤及 Outbox。
- **跨库确认严格顺序（杜绝崩溃版本倒退）**：
  1. `A` 进入 `in_flight` 前冻结不可变 `sentContentSnapshot`；
  2. Push 返回确认后：**先写 `inkade_replica_${ns}`（强制单调守卫：仅当 `incomingVersion >= current.version` 时更新，防旧缓存重放覆盖已 Pull 新版）** → **再在 `inkade_outbox_${ns}` 单事务内原子完成「删 `A` + 重定向/Rebase 后继 `B`」**；
  3. 万一两步之间崩溃重启，重发 `A` 命中的服务端幂等缓存返回相同结果，经 `replica` 单调守卫安全收敛。
- **防开库死锁与防改域名丢草稿**：`/api/v1/whoami` 新增稳定 `serverInstanceId`；命名空间基于 `hash((serverInstanceId ?? serverOrigin) + workspaceId + principalId)`，并落盘极轻 `lastActiveNamespace` 支撑 0ms 离线冷启；换域名但 `serverInstanceId` 相同自动提示迁入旧 Outbox；切账号/切实例前检测非空 Outbox 强制弹出「先同步 / 导出逃生包 / 丢弃切换」。
- **401 严格分层**：服务端 401 响应明确携带错误码 **`SESSION_EXPIRED`**（暂停队列、弹内联重登、保留全部本地库，重登同主体无缝续传）vs **`TOKEN_REVOKED`**（立即清空 `inkade_replica_${ns}`、搜索索引与 `inkade-att-${ns}`，将未发 Outbox 隔离至受限逃生导出视图）。

### 4.2 跨操作压缩、`A→B→C` 连续 Rebase 与活跃编辑器同步（根治 R11）

- **`OutboxCompactor` 强不变量**：**跨 `patch_meta` / `highlight.*` 强制同分区最多存在 1 条 `pending` `document.update_content`**（记录 `derivedFromMutationId`），杜绝中间夹杂元数据更新导致压缩断裂；
- **状态机完整闭合**：
  - `A` 返回 `applied(newVersion)`：仅当 `B.derivedFromMutationId === A.mutationId` 时推进 `B.baseVersion = newVersion`；
  - `A` 返回 `merged(newVersion, mergedDoc)`：在 `inkade_outbox` 单事务中本地执行 `mergeMarkdownSafely(A.sentContentSnapshot, B.contentMarkdown, mergedDoc.contentMarkdown)` 更新 `B`，并**向当前挂载的 TipTap 编辑器发送非破坏性 Rebase 事件（编辑器校验 `editorBaseSha256` 一致后静默更新非光标段落，防止 250ms 后编辑器落盘把远端改动 `R` 反向擦除！）**；
  - `A` 返回 `conflict`：在 `inkade_outbox` 单事务中将排队 `B` 的最新正文直接折叠进 `A` 的待解冲突草稿并暂停该分区（其他分区照常同步），避免弹窗丢掉用户 `A` 之后刚打的新字。
- **本地落盘与网络解耦**：本地写入 `inkade_outbox` 防抖 **`<= 250ms`** + `visibilitychange`/`pagehide` 强刷；网络 Push/Pull 设 **8s `AbortSignal.timeout` Lie-Fi 熔断** + 指数退避。

### 4.3 三端统一 `AttachmentResolver`、半态 404 自愈与 24h Mark-and-Sweep GC（根治 R6 / R10）

- **解除 FK/非 admin 死锁 + 半态 404 自愈**：
  - 离线贴图生成确定性 `att_<ulid>`，正文直接写 `/api/v1/attachments/att_<ulid>/download`；
  - 连网推送严格按 **先 `document.create`（附带 `referencedAttachmentIds`）→ 再 `POST /api/v1/attachments`（携带 `id`、`documentId`、`sha256` 幂等上传）**；
  - 若文档已上云但 Blob 尚未到达，服务端下载接口对“文档已引用且创建 `< 24h` 未落盘”返回 `404` + **`X-Inkade-Attachment-Status: uploading`**；前端 `AttachmentResolver` **严禁缓存该 404**，渲染“等待图片上传中”占位，收到该附件 `attachment_meta put` 推送即刻热重载 `<img>`；
  - **孤儿 Blob 垃圾回收**：上传前核对最新文档正文与未发 Outbox，跳过已被删的图片；脱离引用且离开活跃编辑器撤销栈的 `local_pending_blobs` 标记 `orphanedAt`，满 **24 小时宽限期**后由后台 GC 物理回收（既防白传又绝不破坏 `Ctrl+Z`）。
- **三端实现矩阵 + PWA 安全换代**：
  - **Web PWA**：`apps/web/vite.config.ts` 切 **`injectManifest` + `registerType: "prompt"`**（**禁用自动 `skipWaiting + clientsClaim` 及移除 `apps/web/src/main.tsx:25-29` `controllerchange` 无条件 `reload()`**，杜绝复网强刷杀写稿！）；仅在零脏草稿与零 `in_flight` 时响应用户点击更新（先 `flushOutboxStrict()` + 关闭 Dexie），保留上版 chunk 缓存 1 个周期并捕获 `vite:preloadError`；SW 拦截 `/api/v1/attachments/:id/download` 查 `local_pending_blobs` → `CacheStorage("inkade-att-" + ns)` → 网络，本地吐出强制附带 `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox`；后台空闲预热 `vendor-tiptap`/`vendor-markdown` 并解除 `main.tsx:17` 子路径 SW 禁用。
  - **Desktop (Tauri v2)**：Windows 维持默认 `http://tauri.localhost`（**严禁开启 `useHttpsScheme`** 防 Mixed Content 阻断 Mode A）；附件统一由 `AttachmentResolver` 走**鉴权 `fetch` → 引用计数 `Blob URL`**（释放组件时 `revokeObjectURL`）；同步补齐 `apps/web/index.html` 与 `tauri.conf.json` 的 `worker-src 'self' blob:`、`media-src 'self' blob: https: http:`；`PdfStudyViewer.tsx` 改为静态 `pdf.worker.min.mjs?url` 导入。
  - **Mobile (Expo)**：静态前端包**随原生发版内置（零自托管热更，100% 合规 App Store 2.5.2 / 4.7.2）**；通过轻量化 Expo Native Module 封装原生 WebView 子类注入 **iOS `WKURLSchemeHandler`（固定 `inkade-app://localhost`，用 `load(URLRequest)` + `WKWebsiteDataStore.default()`）** 与 **Android `WebViewAssetLoader`（`https://appassets.androidplatform.net`）**——**严格仅拦截 `GET/HEAD` 静态壳资产与 `/api/v1/attachments/:id/download`**；**所有 API 写/同步请求全部走原生 HTTP 桥接（`URLSession` / `OkHttp` + Keychain Bearer）**，一步绕开 CORS、`sandbox-host.ts` `Sec-Fetch-Site` 403、`httpBodyStream` POST 丢体与 JS 暴露 Token；WebView 与原生快记共享单一 `expo-sqlite` 双区库与原生 **SQLite FTS5**；客户端 SHA-256 走 `@noble/hashes` / `expo-crypto`。
- **服务端同源与安全策略对齐**：更新 [`origin-policy.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/server/src/auth/origin-policy.ts#L3-L56) 与 [`sandbox-host.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/server/src/routes/sandbox-host.ts#L122-L175)，对携带已验签 `Authorization: Bearer` 且来自受信原生壳 Origin（`tauri://localhost`、`http://tauri.localhost`、`https://appassets.androidplatform.net`、`inkade-app://localhost`）的请求放行 API 访问，并在 `buildSandboxCspHeader` 中纳入原生壳 `frame-ancestors`。

### 4.4 Web / Desktop 20k 混合分词检索 Worker（根治 R14）

- 使用 **`minisearch` (MIT)**，**必须覆盖自定义 `tokenize`**（绝不可只配 `processTerm`）：
  1. 拉丁/代码词先按驼峰（`useDocumentDraft` → `use`, `document`, `draft`）、下划线与连字符切分并同时保留小写完整原词；
  2. 中英数字边界强制拆词；
  3. 中文正文走 `Intl.Segmenter("zh-CN", { granularity: "word" })`，且对 **`>= 3` 字词补重叠 2-gram**（不建单字 unigram，兼顾子串召回与 `<45MB` RAM 上限），标题与标签追加 2-gram；无 `Intl.Segmenter` 环境优雅降级为 **CJK 2-gram 滑窗**；
  4. 查询默认开启 `prefix: true` 并统一支持 `{ signal?: AbortSignal }` 取消竞态（与 `packages/sdk/src/resources/search.ts` 最新契约对齐）；`storeFields` 仅留 `["id", "spaceId", "updatedAt"]` 严禁存正文，快照分片 `<= 2–5MB` 空闲节流持久化 + `loadJSONAsync` 加载。

---

## 5. Desktop 可选纯本地单机模式（Tauri Sidecar · M6 详细工程设计）

1. **编译内联与启动冒烟**：将 `packages/db/drizzle/*.sql` 改为编译期静态文本映射（`packages/db/src/migrations-inline.ts`），彻底消除 `$bunfs` 读不到迁移目录崩溃；M6 首周完成跨平台 `Bun.build({ compile: true })` 冒烟（验证 `shiki`/`unpdf` 资源与 `bun:sqlite` 静态链接），禁止引入 `pino.transport` Worker。
2. **独占锁、网络安全与无孤儿停机**：
   - Sidecar 启动先抢占 `<dataDir>/sidecar.lock` OS 独占文件锁（防退出与秒速双击重开争抢 `inkade.db`）；
   - 优先绑定 **`127.0.0.1:3456`（仅端口被占用时优雅回退 `127.0.0.1:0`）**，绝不绑 `localhost`（防 `::1` 与防火墙弹窗）：`/api/v1/health` 保持无敏感信息公开，使 `apps/clipper/src/core/local-probe.ts` 的并发探测能直接发现本机单机 Sidecar 并通过标准配对流程签发 Scoped Bearer Token；同时 Tauri WebView 使用 256-bit `INKADE_SIDECAR_SECRET`（`app.ts` `allowHeaders` 注册 `X-Inkade-Sidecar-Secret`）防本机普通网页 CSRF/SSRF；显式启用 **`INKADE_SANDBOX_SAME_SITE=true`** 彻底绕过 macOS `WKWebView` 不支持通配 `*.sandbox.localhost` DNS（`CFNetwork -1003`）问题；
   - 优雅停机主路径走鉴权 **`POST /internal/shutdown`**（触发 `PRAGMA wal_checkpoint(TRUNCATE)` 自退）+ **stdin EOF 心跳看门狗** + **Windows Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)**；SQLite 开启 `PRAGMA busy_timeout = 5000` 缓解杀软扫锁。
3. **预迁移热备、安全回滚与防云盘毁库**：
   - 启动检测数据目录及软链目标位于 iCloud / OneDrive / Dropbox / Google Drive / Syncthing 时**红牌阻断告警**；
   - 每次检测有待执行 Drizzle 迁移前（及日常启动轮转保留 3 份）执行 `VACUUM INTO` 生成 `pre-migrate-vN.db`；回滚恢复时严格执行 **「关库 → 移走原 `.db/.db-wal/.db-shm` 至 `corrupted/` → 确保无残留 `-wal`/`-shm` → 原子复制恢复备份」**，杜绝旧 WAL 重放二次毁库；提供可选定时纯 Markdown 逃生镜像导出。
4. **签名公证与 Mode C 迁云**：
   - `Cargo.toml` & `capabilities/default.json` 补 `tauri-plugin-shell` 白名单；macOS 拆 `arm64`/`x64` 独立包，预配 Bun Hardened Runtime entitlements (`allow-jit` + `allow-unsigned-executable-memory`)，CI 强制 `codesign --verify --strict`；Windows 配 Authenticode 签名；
   - 启动写入 `~/.config/inkade/local-server.json`（`0600`）供 `inkade mcp` 自动发现；Mode C 明确分「迁往空白远端工作区」与「合并导入已有远端工作区（重映射 `workspaceId`、ID 冲突重分配与附件断点续传）」。

---

## 6. M1–M6 垂直切片实施路线图与硬验收门禁

总工期估算 **8.5–10 周**（完整覆盖两轮红队全部加固项 + M6 可选纯本地单机桌面端），每里程碑均独立可合并、独立门禁验真：

### M1 · 同步协议契约 + 服务端权威 Push/Pull/Checksums/Blobs（2 周）
- **核心交付**：
  1. 收紧 `YjsSyncHub` 路由正则与 `GET + Upgrade: websocket` 检查；更新 `origin-policy.ts` / `sandbox-host.ts` 放行已验签 Bearer + 原生壳 Origin 与 `frame-ancestors`；`/api/v1/whoami` 新增稳定 `serverInstanceId`；401 响应显式区分 `SESSION_EXPIRED` 与 `TOKEN_REVOKED`；
  2. `packages/core`：新增 `ulidx`、`@noble/hashes`、`node-diff3`；实现 `types/sync.ts`、`sync/{schemas,scope-hash,merge3,deterministic-ids}.ts`（含 `remark` AST + 专有围栏安全门禁）；
  3. `packages/db`：`0005_sync_engine.sql`（5 张同步表 + `document_highlights.anchor_status`）、`SyncRepo`、`SqliteRepoContext` 同事务 `recordSyncChange`（覆盖压缩 + `sync_entity_checksums` 维护 + 硬删清理子校验行）、`AttachmentRepo.bindDocumentId`；修复 `wikilink-rebind.ts` `skipRevision: true` 与导入 50 篇分块让锁；
  4. `apps/server`：`POST /api/v1/sync/{push,pull,checksums}`、`POST /api/v1/sync/blobs/:sha256/chunks/:index`（完整支持自然键 Daily/Inbox 重定向、3-Way Merge + 划线锚点复核、`markdown_task.patch`、大纲环检测与三态容错、PDF 注释单事务伴生节点、单实体 `>400KB` 流式指针与 512KB 字节上限、先锁 `bootstrapStartSeq`、Mode C 根容器 CVR、`sync_epoch`）；`SseHub` `sync.poke` 显式放行；登记 `mcp/coverage.ts`。
- **硬验收门禁**：23 Repo 全路径 `sync_changelog` 原子覆写测试；`mergeMarkdownSafely` 属性测试；双端同日 Daily/模板碰撞重定向测试；单篇 1.5MB 大文档分片推拉与 2,000 篇导入不饿死并发测试；1C1G 等效 `POST /sync/checksums` `<15ms / <1MB RAM` 基准；权限吊销与 `user_preferences` 隔离安全矩阵测试。

### M2 · 统一客户端同步内核 `@inkade/sync-engine`（1.5–2 周）
- **核心交付**：
  1. 构建四子路径 `./`、`./idb`（Dexie 物理双库 `inkade_outbox` + `inkade_replica`、单调版本守卫、跨 `patch_meta` 压缩、`A→B→C` 状态机、聚合根共分区 + `dependsOn` 拓扑装箱、`lastActiveNamespace`、401 分层处理、`QuotaExceededError` 降级链、Web Locks Leader + `bfcache`/`versionchange` 保护）、`./worker`（`minisearch` 混合分词 20k Worker）、`./sqlite-adapter`（双区 SQLite + 原生 FTS5）；
  2. 实现 250ms 本地落盘解耦、8s Lie-Fi 熔断、60s/`visibilitychange` 兜底 Pull、50 条诊断环日志；
  3. 更新 `.dependency-cruiser.cjs`、`knip.json`、`scripts/prune-docker-runner-modules.ts`。
- **硬验收门禁**：1,000 轮乱序 Outbox + 跨分区 `dependsOn` + `A→B→C` 交织 `merged/conflict` + 双库崩溃重放 **Property-Based Test**；20k 文档基准（热集 `<800ms`、驼峰/中英混合搜索 `<15ms` & RAM `<45MB`、`replica` 损坏自愈 0 丢 Outbox）。

### M3 · Web / Desktop 本地优先读写、冲突/自动合并回顾 UI 与安全 PWA 换代（1.5–2 周）
- **核心交付**：
  1. `@inkade/sdk/react` 接入 `SyncEngineProvider` 与 Local-First Query/Mutation 桥接（含活跃 TipTap 编辑器 `editorBaseSha256` 非破坏 Rebase 通道），扩展 `realtime.ts` `sync.poke`；
  2. 全站 Article、Outline/Daily、Markdown Task、Highlight、NewDoc、QuickCapture 切入 `SyncEngine`，清淤 `quick-capture-offline.ts` / `new-doc-draft.ts` 旧手写队列；
  3. 落地**持久「自动合并回顾条」（Diff + 一键撤回 + 游离划线提示）**、桌面并排 / 移动 390px 堆叠冲突抽屉（支持 `duplicateOf`）、顶部克制状态胶囊、Safari ITP 引导、一键导出 `.md/.zip` 逃生包与真实 `OfflineSyncSettings.tsx`（含 50 条明文日志）；
  4. `vite.config.ts` 切 `registerType: "prompt"` 并废除 `main.tsx:25-29` 无条件 `reload()`，保留上版 chunk 1 周期 + 空闲预热 `vendor-tiptap`/`vendor-markdown` + 解除子路径 SW 限制；`?embed=1` 强制 `MemoryLocalStore`；`api.ts` 支持远端 `serverBaseUrl`。
- **硬验收门禁**：真实 CDP `setOffline(true)` 全链路 E2E（含新建 Space → 建文/Daily/任务/划线/搜索 → 强刷不丢 → 复网收敛）；人离线 + MCP 并发改文自动合并（含活跃输入 Rebase）与同段冲突 E2E；PWA 换代不丢 250ms 尾字 E2E；`401 SESSION_EXPIRED` 保库续传 vs `TOKEN_REVOKED` 清盘 E2E；`check:i18n` / `lint` / `test:e2e:a11y` 全绿。

### M4 · 三端 `AttachmentResolver`、Mobile 原生离线壳与 Clipper 统一（2 周）
- **核心交付**：
  1. 服务端 `/api/v1/attachments` 支持确定性 `att_<ulid>` 幂等上传与 `X-Inkade-Attachment-Status: uploading` 半态响应；客户端实现“先建文再传 Blob”+ 24h Mark-and-Sweep 孤儿 Blob GC；
  2. Web `sw.ts`（`injectManifest` + 加固 `check-web-bundle-budget.ts`）：拦截 `/api/v1/attachments/:id/download`，命名空间缓存 `inkade-att-${ns}` + `nosniff` + `CSP: sandbox` + 联动 401/Scope 吊销清理；
  3. Desktop 落地鉴权 `fetch -> 引用计数 Blob URL` `AttachmentResolver` + 同步补齐 `index.html` & `tauri.conf.json` `worker-src`/`media-src` + `PdfStudyViewer.tsx` 静态 `pdf.worker`；
  4. Mobile 随原生发版内置 `apps/web/dist`（无热更）+ Expo Native Module 封装 `WKURLSchemeHandler`/`WebViewAssetLoader`（仅 `GET/HEAD`）+ 全量 API 走原生 HTTP 桥接（Keychain Bearer）+ 共享 `expo-sqlite` 双区表与原生 SQLite FTS5 + `fetchStatus` 状态机；
  5. Clipper 对接确定性 ID 与 `/api/v1/sync/push`。
- **硬验收门禁**：Web/Desktop/Mobile 三端离线贴图（含非 admin Scoped Token）、半态 `uploading` 热重载与 24h 孤儿 GC 验证；Mobile 飞行模式冷启动 0.5s 进全工作区与原生 FTS5 检索验证；Clipper `verify-bundles.ts` 绿灯。

### M5 · 混沌演练与历史半接线资产彻底清淤（1 周）
- **核心交付**：
  1. 全量混沌 E2E：Lie-Fi 8s 熔断、反代 413 切分、备份回滚 `sync_epoch`、离线 Token 吊销全清盘、Scope 收窄根容器级联吊销、双 Tab Leader 关闭切换、`replica` 损坏自愈保 Outbox、双离线设备同日 Daily 合并；
  2. 按 **ADR-SYNC-002** 彻底清淤半接线 Yjs 与旧离线适配器（见第 7 节清单），同步更新 Mutation 靶点、Coverage 棘轮与文档。
- **硬验收门禁**：全仓 14 项 CI 门禁（`check:static` / `lint` / `typecheck` / `test` / `check:coverage` / `test:mutation >=85%` / `test:e2e` / `build:web` / `clipper` / `build:plugins`）100% 全绿。

### M6 · Desktop 可选纯本地单机 Sidecar & Local→Remote 迁云（1.5–2 周，可与 M4/M5 解耦）
- **核心交付**：
  1. Drizzle SQL 静态内联 + 首周跨平台 `Bun.build({ compile: true })` 冒烟 + CI `codesign --verify --strict`；
  2. `apps/desktop/src-tauri/` 补 `tauri-plugin-shell` + `sidecar.rs`（`<dataDir>/sidecar.lock` + 优先 `127.0.0.1:3456` 回退 `127.0.0.1:0` 兼容 Clipper 本地探测 + `INKADE_SIDECAR_SECRET` + `INKADE_SANDBOX_SAME_SITE=true` + `POST /internal/shutdown` + stdin EOF + Win32 Job Object + `PRAGMA busy_timeout=5000` + 云盘路径红牌检测 + 预迁移 `VACUUM INTO` 热备与清 `-wal`/`-shm` 安全回滚）；
  3. 写入 `~/.config/inkade/local-server.json`（`0600`）对接 `inkade mcp` 自动发现；
  4. Desktop 首次启动双模式引导页 + Mode C「迁往空库 / 合并导入」向导 + 定时纯 Markdown 逃生镜像导出。
- **硬验收门禁**：干净 macOS (`arm64`/`x64`) / Windows / Linux 双击 0 配置启动；跨站 CSRF 拦截 401/403；强杀/退出零孤儿与 WAL 完整；模拟迁移失败自动清 `-wal`/`-shm` 回滚热备验真；云盘路径红牌阻断测试；本地迁云双场景 100% 一致性验真。

---

## 7. 全量废弃清淤与隐性 CI 门禁同步清单（零 Shim 铁律）

| 清淤 / 同步项 | 涉及精确文件与位置 | 执行时机 |
| :--- | :--- | :---: |
| 旧 Web 分散队列与假设置扫描 | `apps/web/src/features/capture/quick-capture-offline.ts`、`apps/web/src/features/shell/new-doc-draft.ts`、`apps/web/src/pages/settings/sync/offline-storage.ts` | M3 |
| 旧 Mobile 单表离线队列 | `apps/mobile/src/storage/sqlite-offline-backend.ts`（替换为 `@inkade/sync-engine/sqlite-adapter`） | M4 |
| 旧 SDK 未接线离线适配器 | `packages/sdk/src/indexeddb-offline-backend.ts`、`packages/sdk/src/offline-adapter.ts`、`packages/sdk/src/yjs-sync-client.ts`、`packages/sdk/src/sync.ts`、`packages/sdk/package.json`（移除 `y-indexeddb`/`y-protocols`/`yjs`） | M5 |
| 半接线 Yjs 服务端与表 | `apps/server/src/realtime/yjs-*.ts`、`packages/db/src/repositories/{ports,sqlite}/yjs-state.*`、`apps/server/src/index.ts:51`、`apps/server/src/test/harness.ts:178`、`e2e/server.ts:209`、`e2e/realtime-offline-auth-journeys.spec.ts` | M5 |
| Editor 与偏好设置 Yjs 残留 | `packages/editor/package.json:59`、`packages/editor/src/core/yjs-prosemirror.ts`、`article/extensions/create-extensions.ts`、`useArticleEditor*.ts`、`outline/outline-editor/useOutlineEditorView.ts`、`packages/core/src/preferences.ts:131,144` (`yjsOfflineEnabled`)、`apps/web/src/features/shell/preferences/{preferences-types,preferences-merge,use-preferences-hooks}.ts`、`apps/web/src/features/shell/preferences-store.ts:211`、`apps/web/vite.config.ts:267-268` | M5 |
| CI 隐性门禁同步更新 | `apps/server/src/mcp/coverage.ts:364`（M1 增 `/sync/*`，M5 删 `/sync/:docId/ticket`）；`scripts/run-mutation-tests.ts:93-150`（换新同步靶点）；`scripts/check-coverage-ratchet.ts:23-31`（调 `realtime/` 棘轮）；`scripts/check-web-bundle-budget.ts:115,239`（加固 `injectManifest`）；`scripts/prune-docker-runner-modules.ts:30-40`；`scripts/capture-showcase.ts` & `scripts/fixtures/showcase/showcase-manifest.json` | M1 / M4 / M5 |
