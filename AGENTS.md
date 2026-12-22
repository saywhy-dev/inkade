# AGENTS.md — Inkade 施工规则

## 兼容政策与适用期（GA 切换）

- **首次对外发布前（历史内部期）**：曾采用零兼容策略，不保留 deprecated schema、旧 URL/API、双写桥或永久 fallback shim。
- **首次对外发布（GA）生效期**（自 Stage B `B9e` 切换起执行）：
  - **Drizzle 数据库基线冻结**：`packages/db/drizzle/0000_enterprise_kernel.sql`、`0001_fts5.sql`、`0002_index_jobs.sql` 与 `meta/0000_snapshot.json` 永久冻结，仅允许末尾追加连续 `idx >= 3` 增量迁移；由 CI 门禁 `bun run check:drizzle-immutability` 强制禁改/禁删已提交迁移并通过真实内存 SQLite 增量升级探针验证。
  - **Sync N/N-1 兼容窗口**：线协议在 GA 后维护 `[N-1, N]` 双向兼容窗口（当前 `protocolVersion = 4`、`LOCAL_SYNC_STORAGE_VERSION = 4`）；低于 `N-1` 的陈旧协议继续走 D5 永久 fail-closed 护栏并保留逃生导出，严禁静默丢数据。五端单向一次性 `v3 -> v4` 迁移器留存至 GA+1 窗口，确保旧 v3 设备首次启动原子升级不变砖；严格 v4 读取拒绝未迁移/缺显式 null 键的旧格式记录。
  - **跨版本备份恢复清单**：全工作区 ZIP 导出必含 `_inkade/backup-manifest.json`（`manifestVersion`、`syncProtocolVersion`、`dbSchemaJournalIdx`、`exportedAt`、`completeness`），导入校验未知/未来版本或损坏清单并明确标记 `partial` 与结构化诊断。
  - **内部无用户代码**：仍坚持零死代码、零双写桥、零永久宽容 shim；变更一次性迁移内部调用方与测试。

## 非协商约束

1. **许可证**：新依赖/ vendored 组件仅 MIT / Apache-2.0 / BSD / ISC；文件级 MPL-2.0 需人工批准；禁止引入 AGPL/GPL/BSL。
2. **单一事实源**：领域类型、校验 schema、scope 授权规则在 `packages/core`；`apps/*` 与外部宿主不得复制实体形状或权限判断。
3. **服务端强制 Scope**：`spaceIds` / `tagAllowlist` / `allowedEntityTypes` / `allowedTrustTiers` / `permission` / `denyHardDelete` 必须在 server/core 业务层以 fail-closed SQL Scope Pushdown（`buildEntityScopeConditions` / `buildSqlEntityScopePushdown`）覆盖 REST、`/mcp`、`/events`、Sync V4 `/api/v1/sync/{pull,checksums,push,blobs}`、FTS5 `search_fts`、`RagIndexRepo` 向量检索与统一查询编译器 `compileObjectQueryToSql`（强制 `scopeFilter`，空允许集 fail-closed 为 `0 = 1`）。system prompt 只作引导，不是安全边界。
4. **Kernel 与写入口分层**：`@inkade/db` 暴露具体 SQLite `InkadeDbKernel`（`createInkadeDbKernel`，`packages/db/src/repositories/sqlite/kernel.ts`）与领域聚合 Stores（`object` / `work` / `proseTree` / `blob` / `searchRag` / `syncAudit` / `workspaceAuth`，`packages/db/src/repositories/sqlite/stores/`），实例级 `spaceTreeCache` 同步失效与 `withCommandLabel` 慢事务遥测，基于已冻结 Drizzle SQLite 基线 `packages/db/drizzle/0000_enterprise_kernel.sql`（含 `object_types` / `objects` / `blobs` / `blob_derivatives` / `object_blobs` / `pending_blob_unlinks`）+ `packages/db/drizzle/0001_fts5.sql`、`0002_index_jobs.sql` 与 `0003_worker_jobs_and_fts_leases.sql`（仅允许末尾追加 `idx >= 3` 增量迁移）。`apps/server/src/{routes,mcp}/**` 禁止 import `drizzle-orm` / `@inkade/db` 原始 schema，也禁止直接调用变更类 `kernel.*` 写方法（ESLint + `.dependency-cruiser.cjs` `server-routes-and-mcp-no-drizzle` + 架构测试强制）；REST、`/mcp`、Import Hub、Sync V4 Push（`protocolVersion=4`、`LOCAL_SYNC_STORAGE_VERSION=4`、判别操作家族 `object.{upsert,patch,lifecycle}`/`relation.mutate`/`prose.patch`/`outline.batch`/`daily.append`、`object_type`/`object_blob`、`workspaceSchemaVersion`、受保护服务端字段、`sync_client_id_aliases` 隔离、D5 永久 fail-closed 协议失配护栏及 TLC 形式化证明）与 Briefing/Calendar/Ingest/PDF/AuditRollback 全部写入口统一收敛到去中心化 `CommandPipeline`（`apps/server/src/application/command-pipeline.ts`：无锁 `prepare` + 短事务 `commit` + 保留 `reason` 的 `PostCommitQueue`）。列表端点默认返回轻量 `DocumentSummary`（不含 `contentMarkdown`/`contentJson`/`contentText`）。
5. **双引擎与结构化写入**：`outline` 通过稳定 `nodeId` 增量操作变更，禁止整篇文本覆写丢失 `AdeThreadBinding`；`article`/`clip` 以干净 Markdown 为 canonical，更新留 revision 快照，用 ```` ```inkade-task ```` 嵌块（`packages/editor/task-embed`）引用一等 `TaskRecord`，禁止影子正则任务表。Markdown 扩展单一源 `ARTICLE_MARKDOWN_EXTENSIONS` 由编辑器与自动往返测试共用，不得输出旧 emoji/`sourceEngine` 标记。
6. **ADE 无关内核**：domain、API transport、UI 模块与 embed 协议保持宿主中立（`packages/*`、`apps/*`）。宿主插件（Cursor/Claude Code/Codex/OpenCode 等）在独立仓库或 `dist/ade-plugins` 清单中通过 `/mcp`、Web embed + `inkade.embed.v1` 或 `@inkade/ade-kit` + `@inkade/sdk/react` 消费。
7. **强制 i18n**：`packages/ui`、`packages/editor`、`packages/editor-host`、`apps/{web,clipper,desktop,mobile}` 所有用户可见文案（JSX text、placeholder、title、aria-label、label、description、Toast）必须走 `@inkade/i18n`（`useInkadeTranslation` / `t(...)`）；禁止硬编码中英文、locale 分支双语或 `labelZh`/`labelEn` 旁路字段；`zh-CN`/`en-US` 必须 100% key 对称（`bun run lint`、`bun run check:i18n`）。
8. **结构健康**：逻辑文件软墙 `<= 1000` 行 / 硬顶 `HARD_CAP_LOGIC_FILE_LINES`（声明式字典/SVG 目录豁免），`apps/mobile/app/**` 路由壳 `<= 220` 行，函数圈复杂度软墙 `<= 35` / 硬顶 `HARD_CAP_CC`（存量函数冻结在 `LEGACY_HIGH_COMPLEXITY_FREEZE_LIST`，只减不增）；`intentionalFallbackCatches` 单调只降不升（禁新增自由文本 `intentional-fallback:` 注释，改用 `ignoreExpectedError(err, reasonCode)`），`asNeverEscapes` 只降不升（禁将 `as never` 转为 `as unknown as`，禁恒 `true` 类型谓词体）。`SIZE_EXEMPT_FILES` 保持为空。具体数值上限以 `scripts/check-code-health.ts` 与 `scripts/static-guardrails.test.ts` 为单一事实源。
9. **内核结构**：禁 legacy DDL/shim 列；多态表必须由 `objects(type_id,id)` 复合 FK `ON DELETE CASCADE`（含 `object_blobs`），零 `entity_roots` / `attachments` / `entity_attachments` 残留，`PRAGMA foreign_key_check=0`；跨实体标签重命名必须原子覆盖 `entity_tags`、saved view 与 API token `tagAllowlist`；`search_fts` 列结构与查询安全保持契约一致。孤儿 GC 为单 SQL 零正文表扫描并保护活跃与可恢复回收站对象（`objects.deleted_at IS NULL`）；`BlobProcessorRegistry` 严格在 `kernel.withTx` 之外执行。由 `check:orphans`、`check:fts-schema` 与行为测试守护。
10. **棘轮只收紧**：`HEALTH_RATCHET_CEILINGS`、`DEFAULT_COVERAGE_THRESHOLDS`、`DEFAULT_MUTATION_TARGETS`、`MAX_MCP_TOOL_COUNT`、`ID_PREFIXES` 只有收紧没有放宽（具体数值与现役计数以对应脚本/测试为单一事实源，不在本文重复记录）；已迁移目录/靶标须显式标记 `retired: true` + `replacedBy` 等强替代校验（旧路径必须已删除且替代项满足原阈值）；`check:ratchet-lock` 对比 `--base-ref`（默认 `HEAD`）与工作树，支持 `--ci-auto` / `--require-distinct-base` 拒绝缺失或自比基线。
11. **同构性能防腐蚀四铁律**：(a) `.dependency-cruiser.cjs` `apps-sync-via-runtime-coordinator` + ESLint `no-restricted-imports` 禁止 `apps/{web,mobile}` 直接 import `ObjectReplicaController` 绕开 `SyncRuntimeCoordinator`；(b) `packages/sdk/src/react/replica/synced-entity-registry.ts` `SYNCED_ENTITY_CACHE_REGISTRY`（TS 穷举 `satisfies Record<...>`）为在线 Replica-First 白名单与 Delta 活性/非活性（`refetchType: "none"`）水合唯一事实源；(c) ESLint `inkade-arch/{no-app-n-plus-one-search,no-mobile-hot-path-secure-token,no-router-react-lazy}` 禁止双端搜索 N+1、Mobile 热路径裸调 `getSecureToken()`/`loadCredentials()` 与 `apps/web/src/router*` 使用 `React.lazy`/`lazy`/`lazyNamed`；(d) 客户端量化性能预算回归单测纳入 `bun run test` 常驻守护。

## 包依赖方向

```text
packages/core        (零内部依赖、零 IO；导出 .、./pure、./contracts、./validators、./clipper-lite、./protocol-lite、./worker-safe)
packages/i18n        (零内部依赖；i18next + react-i18next；zh-CN/en-US 对称)
packages/clipper-core (抽取 + Markdown + liquidjs；clipper 与 server 共用)
  ├── packages/db       (core + drizzle)
  ├── packages/sync-engine (core；导出 .、./sqlite-adapter、./browser [wa-sqlite])
  ├── packages/sdk      (core + sync-engine + fetch/SSE + 零 DOM controllers & react hooks)
  ├── packages/ade-kit  (仅 core；不得引用 @inkade/sdk)
  ├── packages/cli      (core + sdk + ade-kit)
  ├── packages/ui       (i18n + Base UI + Tailwind v4 纯原语；不依赖 core/sdk)
  ├── packages/editor   (core + i18n + ui + tiptap + shiki + mermaid；含 ./katex-css、./task-embed 等子入口)
  └── packages/editor-host (core + editor + ui + i18n；零 SDK/apps；Vite 产物 packages/editor-host/dist 直接同步 apps/mobile/assets/web-dist)
        ├── apps/server    (core + clipper-core + db)
        ├── apps/web       (core + desktop + editor + editor-host + i18n + sdk + ui + ade-kit)
        ├── apps/desktop   (core；Tauri v2 薄壳 + bridge)
        ├── apps/clipper   (core + clipper-core + editor 子路径 + i18n + sdk + ui)
        ├── apps/mobile    (core + i18n + sdk)
        └── 外部宿主 (/mcp、Web embed、ade-kit + sdk/react)
```

`packages/*` 禁止 import `apps/*`。

## 目录地图

- `packages/core`：`entity-registry.ts`、`query/`（统一查询编译器 `ObjectQueryAST -> SQLite SQL`、keyset 游标、`[custom:, custom;)`）、`sync/`（Sync V4 `protocolVersion=4`，`LOCAL_SYNC_STORAGE_VERSION=4`）与 `mcp/tools/*`。
- `packages/i18n`：`locales/{zh-CN,en-US}.ts` 单一文案源。
- `packages/db`：Drizzle 迁移、`InkadeDbKernel` + 领域 Stores、scope pushdown、FTS5。
- `packages/sync-engine`：统一 Web & Mobile SQLite 双区引擎（exports: `.`、`./sqlite-adapter`、`./browser`）；SQLite 双区 schema（Outbox Zone 含 `local_rpc_dedup`，Replica Zone 含热列 + `local_replica_property_index` / `local_replica_tags` / `local_replica_fts` + `local_replica_fts_rowid_map`）、`@journeyapps/wa-sqlite`（MIT）分包同步 `wa-sqlite.wasm`（`OPFSCoopSyncVFS`）+ 隐私模式懒加载 `wa-sqlite-async.wasm`（`IDBBatchAtomicVFS`）、`ExternalBlobStorage` >1 MiB 侧车溢出（OPFS `inkade-blobs/${ns}/` / IDB `inkade-blobs-${ns}`）、SW `CacheStorage("inkade-att-${ns}")`、`memory-query-evaluator.ts`、D5 永久 fail-closed 协议失配护栏、冲突与校验和。
- `packages/sdk`：fetch/SSE transport、embed、零 DOM `controllers/{session-lifecycle,draft-safety,object-replica}.ts` 与 `./react` hooks（受 `tsconfig.react-headless.json` + `.dependency-cruiser.cjs` 约束）。
- `packages/ui`：`control-ui/`（canonical `control-ui.css` + `InkadeSkinBoundary`）、`appearance/`、`primitives/`、`composites/`、`icons/`（语义图标多包对称，由 `check:icons` 守护）、`vendor/skins/`。`data-skin` 仅作用于 app 子树，skin 对象不得含 `colorScheme`/`motion`。
- `packages/editor`：`article/`、`outline/`、`core/`（含 `katex-css.ts`）、`task-embed/`、`render/`；`@inkade/editor/*` 子路径按需加载。
- `packages/editor-host`：独立零路由嵌入式编辑器宿主 `@inkade/editor-host`（依赖 `core + editor + ui + i18n`，零 SDK/apps；产物 `packages/editor-host/dist` 直接同步 `apps/mobile/assets/web-dist`；安全加固 `src/bridge-contract.ts`、无条件 `sessionToken`、冷启动 KaTeX 动态水合）。
- `apps/server`：`routes/v1/**`（含 `routes/v1/objects.ts` 通用开放对象 REST）、`mcp/**`、`application/**`（`CommandPipeline` / `PostCommitQueue` / `pre-write-guards`）、`services/**`（`create-services.ts` 单组合根；`services/object/` 开放对象服务、`services/blob/processor-registry.ts` 无锁 `BlobProcessorRegistry`、单 SQL 零正文扫描隔离 GC）、`auth/**`、`realtime/**`。
- `apps/web` / `apps/clipper` / `apps/desktop` / `apps/mobile`：宿主壳；Clipper 注入脚本保持 lean（包体预算由 `verify:clipper-bundles` / `check:artifacts` 守护），本地页面共享 `@inkade/ui/appearance` 与语义图标包。

## UI 工艺不变量

Split 视图不套 `workspaceCanvasWidth`；断点只用 `INKADE_BREAKPOINTS`（`packages/ui/src/lib/breakpoints.ts`）；`<1440px` split-pane 与 right-rail 互斥；`SegmentedControlItem` 用 `pressed={boolean}`；L1 `--inkade-*` token 不被 skin 覆盖；无渲染期 ref 写入、裸 `localStorage`/clipper 键、静默 catch、深层嵌套三元、内联 `.toISOString().slice(0, 10)` 日期截断、不稳定依赖数组；循环依赖统一由 `.dependency-cruiser.cjs` `no-circular` 覆盖。由 ESLint `inkade-arch/*`、E2E `layout-craft-gates.spec.ts`、`check:css-tokens`、`check:icons`、`check:motion` 执行。

## 研发节奏与执行轨道纪律

1. **WIP=1 与 Worktree 节制规则（单线复用，并发才建）**：主仓 `main` 保持干净可验；**单线串行多切片/连续里程碑共用 1 个工作分支或 1 棵工作树**顺序提交，严禁每个串行切片新建一棵 worktree 或反复切换目录重装依赖；**只读调研与盲审禁止新建 worktree**。仅在**同一时刻多路写线程真并发**或**主仓有脏改动需临时隔离**时新建 worktree：并发写子线程首选 BB 原生 `bb thread spawn --new-environment worktree --base-branch <ref>`（归档后自动 teardown，避免裸 `git worktree add` 残留幽灵环境）；仅需克隆未提交快照合并时才用 `wh_workspace(worktree_create)` 并在合入后立即 `worktree_cleanup`。波次合流过门禁即当场归档/清理，常态保持 `worktree <= 1 + 当前并发泳道数`。
2. **单次交付粒度控在 ≤40–60 生产文件**：大重构按契约基座或垂直能力拆分为可独立验证、独立归档提交的小里程碑，杜绝单次 300–500 文件巨型变更。
3. **跨 ≥3 包大改前置对抗 Spec Review**：凡跨越 ≥3 个 workspace 包或触及核心契约/存储/同步状态机的改造，写第一行代码前先跑一轮独立只读对抗式 Spec Review，钉死跨层契约、类型边界与包体预算后再开工。
4. **执行轨道分工（防 `openspec-apply-change` 与 `workflow-harness` 冲突）**：需要宿主门禁、诚实审计与异构盲审归档时统一走 **Workflow Harness**（`wh_session` / `wh_gate` / `wh_review` / `wh_workspace`，OpenSpec 优先外置避免仓内路径污染）；高频人机交互微调可直接配合 `wh_gate` + 独立只读盲审，不再启用已退役的 `spec-harness`。
5. **棘轮持续偿还而非贴顶挂靠**：健康棘轮接近上限时安排定向小清理单压降余量，禁止用静默注释或放宽上限绕过。

## 命令

```bash
bun install
bun run check:static    # 全套静态门禁并发（见 scripts/ 与 package.json）
bun run check:licenses  # 仅宽松协议依赖
bun run check:privacy-hygiene # 文档与技能提示零个人路径/内部线程引用
bun run check:version-parity  # 全仓版本一致性
bun run check:i18n      # 双语 key/插值对称
bun run check:motion    # UI 动效令牌
bun run check:css-tokens # CSS token 契约与 skin 隔离
bun run check:icons     # 图标包语义对称与懒加载隔离
bun run check:test-hygiene # 新建测试禁考古命名；skip/only/todo/skipIf/waitForTimeout/bun-e 统一由 ESLint 守护
bun run check:mcp-ssot  # MCP 工具/handler 1:1 及工具数/ID 前缀棘轮
bun run check:knip      # 未列出/未解析依赖及死文件/死导出棘轮（零死导出）
bun run check:deps      # 零循环、层边界、MPL 隔离
bun run check:coverage  # LCOV/源文件行覆盖率棘轮 + 必需 instrumented 文件（支持 retired + replacedBy）
bun run check:health:strict # 文件/路由壳体积墙 + 健康棘轮
bun run check:ratchet-lock  # 棘轮基线防篡改（支持 retired: true + replacedBy 与 CI --ci-auto / --require-distinct-base）
bun run check:orphans   # 多态表级联探针 + legacy DDL 扫描
bun run check:fts-schema # FTS5 列与查询安全
bun run check:drizzle-immutability # 冻结 Drizzle 基线与已提交增量迁移不可变 + 内存 SQLite 升级探针
bun run check:domain-literals -- --strict # 领域字面量收口守卫
bun run release:gate -- --list --stage B --json # 校验发布门禁契约完整性（仅清单校验，非签收；真机场景见 --stage A/B）
bun run check:artifacts # 构建产物 SHA-256/新鲜度
bun run verify:mobile-editor # 审计 packages/editor-host/dist ↔ apps/mobile/assets/web-dist 闭包与 SHA-256 parity
bun run prepare:mobile-editor # build:mobile-editor + sync:web-dist + verify:mobile-editor
bun run lint            # 全仓 uncached ESLint（-- <paths> 可传参）
bun run lint:fast       # 缓存 ESLint（-- <paths>）
bun run lint:changed    # 仅本次改动
bun run typecheck       # 增量 TS 检查
bun run test            # 分片并行测试 + 隔离 perf 套件
bun run test:mutation   # AST 变异测试（timeout 不算击杀）
bun run test:e2e        # Playwright E2E（含 a11y）
bun run build:plugins   # ADE 插件产物
bun run db:reset        # 重建 Drizzle 基线
bun run db:reindex:properties
```

## 快速验证纪律

- 禁止裸 `bunx eslint` / `eslint` / 无缓存 `tsc`；一律 `bun run lint`（或 `lint:fast` / `lint:changed`）与 `bun run typecheck`。跨文件 API 变更用 uncached `bun run lint`。
- 迭代时先定点验证（`lint:changed`、`check:static`、目标 `bun test`），里程碑再跑完整 `lint`、`typecheck`、`test`、`test:e2e`。
- latency 断言测试（`perf-1000-docs.test.ts`）独占运行，不并发重构建/E2E。
- 禁止前台阻塞服务器与 `sleep`/`schedule`/`bb thread wait` 轮询；子线程保持 `parentNotifications=auto` 派完即 `idle` 等系统唤醒，长报告写 `$BB_THREAD_STORAGE` 且终态回执限 ≤15 行（仅截断/报错时再查 `bb thread output`/日志）；卡住先 `bb thread tell --mode steer` 自纠，彻底死锁再 `stop`。
- 修改 UI 需同步 Web ↔ Mobile parity 与 `prepare:mobile-editor` / `verify:mobile-editor`、APK/视觉 QA；更新 `docs/ui-baseline/` 受影响截图。

## 目录与文档指针

- 开发/反腐标准：`docs/DEVELOPMENT-STANDARDS.md`
- 架构蓝图：`docs/ARCHITECTURE.md`
- 历史门禁归档账本：`GATES.md`
- 代码卫生规范：`docs/CODE-HYGIENE-LIVING-SPEC.md`
- ADR：`docs/TECH-STACK.md`；自托管：`docs/DEPLOYMENT.md`；宿主集成：`docs/INTEGRATION-GUIDE.md`
- 设计系统：`docs/UX-DESIGN-SYSTEM.md`；UI 基线：`docs/ui-baseline/INDEX.md`
