# Inkade 工程与代码洁癖标准（Development Standards）

> 面向人类工程师与 AI 编码代理的可执行工程宪法。本文档中的所有约束均由仓库内 ESLint、Dependency Cruiser、TypeScript、Knip 与静态检查门禁自动强制执行。

---

架构治理的当前排期、行为验收清单和预算锁说明见 [架构调整总计划](./ARCH-PLAN.md)。

## 1. 架构与代码洁癖十条红线

1. **单一真源（SSOT）**：
   - 领域实体 Schema、`ENTITY_REGISTRY`（27 种 `EntityType`：18 Class A + 8 Class B + 1 Derived，计算 `ENTITY_TYPE_MANIFEST_HASH` 并经 `assertRegistryComplete()` 校验）、零 Zod 子入口 `@inkade/core/pure`、`@inkade/core/protocol-lite`（`PROTOCOL_LITE_SYNC_PROTOCOL_VERSION = 4`）与 Worker 纯原语子入口 `@inkade/core/worker-safe`、Branded IDs（`ID_PREFIXES` 共 49 个实体前缀）、多工作区 RBAC（`WorkspaceRole` / `resolveScopeForWorkspaceRole`）、Scope 权限裁决（`scope.ts` / `scope-rules.ts`）、统一查询编译器（`packages/core/src/query/`）、Sync V4 7 大家族与 21 个受保护字段（`packages/core/src/sync/`）、共享投影规则（`projections/*`）、日期与深链契约（`dates.ts` / `deep-link.ts`）统一收敛于 [`packages/core`](../packages/core/src/index.ts)。
   - MCP V2.5 工具元数据（40 个工具 `<= 42` 上限）、Server 8 个域处理器模块（`apps/server/src/mcp/handlers/*.ts`）、插件模板占位符、7 个导出宿主机型配置与 `*Id` 参数前缀由 `check:mcp-ssot` 强制 1:1 对齐。
   - 设计令牌（`packages/ui/src/theme/tokens.css`）、Skin 列表（`INKADE_SKIN_IDS`）与国际化词典（`@inkade/i18n` `zh-CN` / `en-US`）严禁手工拷贝多份。
2. **Pure Core / ViewModel 与 IO 隔离**：
   - `packages/core/src/**` 与 `packages/ui/src/**` 不允许任何 Node/Bun 文件/网络 IO 或业务状态库依赖。
   - `packages/core/src/types/**` 与 `apps/web/src/features/*/types.ts` 只允许存放类型、接口、常量与 Zod Schema，严禁声明运行时函数（由 `inkade-arch/no-runtime-in-types-file` 拦截）。
   - 复杂视图计算、排序与过滤逻辑抽离至纯 ViewModel / 辅助模块，React 组件只负责声明式绑定与交互触发。
3. **边界 Normalizer 与 Fail-Closed 校验**：
   - 外部输入（REST JSON、`:id` 路径参数、URL Query、MCP 参数、WebSocket 帧、剪切板/网页提取内容）必须在系统边界通过 Zod Schema 或 `normalizers.ts` 解析清洗后才进入核心领域函数。
   - 服务端 `routes/v1/**` 中所有带 `:id` / `:docId` 等路径参数的路由必须挂载 `zValidate("param", ...)` 中间件（`inkade-arch/require-zod-route-params`）。
   - 外部抓取统一走 `apps/server/src/lib/ssrf-fetch.ts`（DNS Pinning + 云元数据 IP 拦截），`@inkade/db` 内严禁硬编码 `/api/v1/` 路由字面量（`inkade-arch/no-http-path-in-db`）。
4. **文件、函数与圈复杂度阈值（Structural Zeroing · CI 强阻断）**：
   - 逻辑文件硬墙 `<= 1000` 行（硬顶 `HARD_CAP_LOGIC_FILE_LINES = 1500`，声明式数据文件豁免），移动端路由壳（`apps/mobile/app/**`）额外约束 `<= 220` 行；函数与内联回调 AST 圈复杂度棘轮阈值均锁死为 `CC <= 35`（`highComplexityFunctions = 0/0`、`maxCyclomaticComplexity = 35/35`、`highComplexityInlineCallbacks = 0/0` [max `34/35`]、硬顶 `HARD_CAP_CC = 60`、`LEGACY_HIGH_COMPLEXITY_FREEZE_LIST` 为空）。旧的 400L 文件墙 / 120L 函数墙 / 8 hooks 墙已退役，不再阻断。
   - `bun run check:health:strict`（`scripts/check-code-health.ts --strict`）已纳入 `bun run check:static`（21 项并发门禁之一）**CI 强阻断**，动态扫描全部 **18 个工作区（13 packages + 5 apps，含 `packages/client-runtime`、`packages/migration-core`、`packages/editor-host`）**：1000L 墙、220L 路由壳与只减不增棘轮（`silentCatches` [146]、`intentionalFallbackCatches` [246，禁新增自由文本 `intentional-fallback:` 注释，改用 `ignoreExpectedError(err, reasonCode)`]、`hardcodedCjkStrings` [95]、`typeAssertionEscapes` [220]、`asNeverEscapes` [1，禁将 `as never` 转为 `as unknown as`，禁恒 `true` 类型谓词体]、`highComplexityFunctions` [0]、`maxCyclomaticComplexity` [35]、`highComplexityInlineCallbacks` [0]、`jsonParseAs` [2]、`loggedOnlyCatches` [93]、`dotCatchEmpty` [150]、`expectedErrorCalls` [248]、`unhandledCatches` [433]、`eslintDisableDirectives` [19] 等）同时生效；Slice `5.2` 已将 4 项噪声键（`nestedTernaries`、`domainFallbackHits`、`displayFallbackHits`、`residualFallbackHits`）与 `MAX_STRICT_NESTED_TERNARIES` 退役为 report-only。
   - `scripts/check-code-health.ts` 的 `SIZE_EXEMPT_FILES = new Set()` 保持空集；`DECLARATIVE_DATA_FILE_RE` 命中的纯声明式翻译词典与图标目录仅免于 1000 行逻辑上限，圈复杂度等棘轮仍然生效。具体数值上限以 `scripts/check-code-health.ts` 与 `scripts/static-guardrails.test.ts` 为单一事实源。
5. **配置驱动 UI（Two-Layer Config UI）**：
   - 同质化表单行、设置项（如 `apps/web/src/pages/settings/descriptors.ts` 的 `PreferenceSettingDescriptor`）与命令菜单条目（`workspace-commands.ts`、`VIEW_DISPLAY_WIDTH_CONTROL`）通过声明式配置描述驱动渲染与搜索。
   - 禁止在业务界面手写原生 `<input>` / `<select>` / 原生 date-color-time Picker（`inkade-arch/no-native-form-controls`）；循环依赖由 `.dependency-cruiser.cjs` 的 `no-circular` 全局覆盖，不再使用专用 ESLint 规则。
6. **编译期穷尽注册表扩展（开闭原则）**：
   - 扩展内核实体能力、文档模式、收件箱分类、离线队列动作、桌面端迁移拓扑或 ADE 插件格式时，统一添加到类型收窄的策略字典（`ENTITY_REGISTRY`、`DOCUMENT_KIND_CAPABILITIES`、`CLASS_A_MIGRATION_MANIFEST`、`OFFLINE_ACTION_REGISTRY`、`MCP_FORMAT_BUILDERS` / `HOOK_FORMAT_BUILDERS`），由 `assertRegistryComplete()` 与静态检查保障跨文件完备性，避免散布重复分支。
7. **严格单向依赖 DAG、单传输栈、单轨 Local-First 与 Kernel/CommandPipeline 单写入口**：
   - **18 Workspaces（13 packages + 5 apps）单向 DAG**：`@inkade/core`（`.`, `./clipper-lite`, `./protocol-lite`, `./worker-safe`）/ `@inkade/i18n`（零内依）→ `@inkade/migration-core`（L1.5，仅依 `@inkade/core`，承载跨端迁移编排）| `@inkade/db` / `@inkade/sync-engine`（`.`, `./sqlite-adapter`, `./browser`；已退役 `./idb`, `./worker`）→ `@inkade/sdk`（L2：`.`, `./embed`, `./react`，含 `DraftSafetyController` [`packages/sdk/src/controllers/draft-safety.ts`]，仅依 `core + eventsource-parser`，**零 `@inkade/sync-engine` 依赖**，已退役 `./offline`，受 `.dependency-cruiser.cjs` `sdk-controllers-zero-dom-and-native` 守护）→ `@inkade/client-runtime`（L2.5：`.`/`./controllers`，合流 `core + sdk + sync-engine`，收敛 `controllers/{session-lifecycle,object-replica,sync-runtime-coordinator}.ts`、`queries/`、`mutations/`、`sync/`、`replica/` 与 `SYNCED_ENTITY_CACHE_REGISTRY`；受 `tsconfig.react-headless.json` 与 `.dependency-cruiser.cjs` `client-runtime-controllers-zero-dom-and-native` 守护） / `@inkade/ui` → `@inkade/editor`（含 `./core`, `./render`, `./composer`, `./template`, `./task-embed`, `./article`, `./outline`, `./reader`, `./katex-css`）→ `@inkade/editor-host`（`.`, `./styles.css`, `./zod-jitless`；仅依赖 `core + editor + ui + i18n`，零 SDK/apps；受 `.dependency-cruiser.cjs` `editor-host-layer-purity` 与 ESLint boundaries 守护）→ `apps/*`。
   - **`packages/editor-host` 9 处门禁边界注册**：`.dependency-cruiser.cjs`（`editor-host-layer-purity` 禁 `apps/*`、`packages/sdk`、`packages/db`、`packages/sync-engine`）、`eslint.config.mjs`（`editor-host` boundary、显式 `editor-host -> @inkade/{core,editor,editor/*,ui,ui/*,i18n,i18n/*}` allowlist、`vite.config.ts` `node:*` 例外、`web -> @inkade/editor-host` 与 `@inkade/editor-host/*`、`UI_I18N_FILES`）、`scripts/check-motion.ts`、`scripts/check-css-tokens.ts`（含左边框规则扫描根）、`knip.json`（显式 `entry` 含 `src/**/*.test.{ts,tsx}`；`project` 覆盖 `src/**/*.{ts,tsx,css}`）、`scripts/check-artifacts.ts`（`packages/editor-host/dist` ↔ `apps/mobile/assets/web-dist` 全量文件 SHA-256 parity）、`scripts/check-mobile-editor-closure.ts`、`scripts/check-coverage-ratchet.ts`（`packages/editor-host/src/` 桶）与 `scripts/run-mutation-tests.ts`（`bridge-contract.ts` 靶标）。
   - `apps/mobile` 内部同样受 `.dependency-cruiser.cjs` 守护单向分层：`src/{api,storage,sync}` 禁止依赖 UI/`app/**`；`src/components/native` 禁止依赖业务 `features/**` 或 `app/**`；`app/**` 路由壳禁止直连底层 `sync-sqlite-store.ts`。
   - **单传输栈 & 单轨 Local-First V3 写路径**：Web 业务代码 0 裸 `fetch`；Mobile 统一经 `apps/mobile/src/api/mobile-http-transport.ts` 驱动 `InkadeClient` 与 `createSdkSyncTransport`；双端所有 Class A 同步实体写操作一律走 `@inkade/sdk/react` `useLocalFirst*`，严禁旁路 Outbox。
   - **Fail-Closed 凭证与对称登出**：Mobile `credentials.ts` 严禁在 Keychain/Keystore 不可用时静默明文降级到 SQLite（抛出 `SecureStorageUnavailableError`）；`WHOAMI_CACHE_VERSION = 2` fail-closed 拒绝旧版缓存；登出按“服务端撤回 → 全量清空本地凭证、QueryCache、SQLite 副本/Outbox（Mobile `expo-sqlite`；Web OPFS/IDB VFS、外部 Blob `inkade-blobs/${ns}`/`inkade-blobs-${ns}` 与 SW `CacheStorage("inkade-att-${ns}")`）与 KV”顺序收敛。
   - `apps/server` 保持 Transport → `PrincipalResolver` → `CommandPipeline` → `@inkade/db` `InkadeDbKernel`（`packages/db/src/repositories/sqlite/kernel.ts`：**8 个领域 Stores** `object`/`work`/`proseTree`/`blob`/`searchRag`/`workerJobs`/`syncAudit`/`workspaceAuth`，实例级 `spaceTreeCache` 同步失效与 `withCommandLabel` 慢事务遥测，`syncAudit` 同事务写入 `sync_changelog` / `sync_entity_checksums`；服务装配单一组合根 `apps/server/src/services/create-services.ts`；全部写入口经 `apps/server/src/application/command-pipeline.ts` 的 `run`/`runGroup`/`runBulkChunked` 执行无锁 `prepare` + 短事务 `commit` + 保留 `reason` 的 `PostCommitQueue`；`routes/**` 与 `mcp/**` 禁止直导 `drizzle-orm`、原始 `@inkade/db` schema 或变更类 `kernel.*` 写方法，由 `server-routes-and-mcp-no-drizzle` + ESLint + 架构测试强制）；列表端点默认返回轻量 `DocumentSummary`（不含 `contentMarkdown`/`contentJson`/`contentText`）；6 处服务端检索入口统一走 SQL Fail-Closed Scope Pushdown，严禁路由或 Service 拉回大集合后在内存分页（`inkade-arch/no-memory-pagination`）。
   - `@inkade/sdk`（L2，零 `@inkade/sync-engine`）、`@inkade/client-runtime`（L2.5，含 `src/controllers/` 与 `src/replica/`）与 `@inkade/sync-engine` 保持严格分层与 **Worker 边界**（由 `.dependency-cruiser.cjs` 强制守护）：
     - `@inkade/sdk` 零 `yjs`/`idb`/`lib0`/`@inkade/sync-engine` 与 DOM/RN 依赖：`packages/sdk/src/controllers/`（`DraftSafetyController`）受 `sdk-controllers-zero-dom-and-native` 守护，`packages/client-runtime/src/controllers/`（`SessionLifecycleController`、`ObjectReplicaController`、`SyncRuntimeCoordinator`）受 `client-runtime-controllers-zero-dom-and-native` 守护，两者均严禁导入 `@journeyapps/wa-sqlite`、`packages/sync-engine/src/browser`、`dexie`、`minisearch`（已退役 `@inkade/sdk/offline`，离线队列策略由各端自有模块如 `apps/clipper/src/core/offline-queue-policy.ts` 与上述控制器承担）；
     - `@inkade/sync-engine` 根入口 `./`（`src/index.ts`、`src/core/*`）与 `./sqlite-adapter`（`src/sqlite-adapter.ts`、`src/sqlite/*`）严禁导入 `@journeyapps/wa-sqlite`、`src/browser*`、`dexie` 或 `minisearch`（`sync-engine-root-and-sqlite-no-dexie-or-minisearch`），确保 React Native 与零 DOM 引擎测试可直接加载；
     - `packages/sync-engine/src/browser.ts` 与 `src/browser/**` 严禁非 `type-only` 导入 `@inkade/core` 根 barrel（`sync-engine-worker-no-core-dom-barrel`），Worker/浏览器端所需的运行时原语必须从 `@inkade/core/clipper-lite`、`@inkade/core/protocol-lite` 或 `@inkade/core/worker-safe` 导入，防止 Vite 开发期把 DOM-only markdown 依赖打入 Web Worker；
     - 遵循 Breaking Sync V4（`protocolVersion = 4`、`SYNC_SCHEMA_VERSION = 4`、`LOCAL_SYNC_STORAGE_VERSION = 4`、`entityTypeManifestHash`、`workspaceSchemaVersion`、7 大判别操作家族、6 列 `sync_client_id_aliases` 隔离、Mode C `cvrRoots.roots[]`、Web/Mobile 统一 SQLite 双区 schema）。
   - **离线引擎与 PWA 双防线不变量**：Web 与 Mobile 共享统一 SQLite 双区结构——Outbox Zone（含 `local_outbox_mutations` / `local_dead_letters` / `local_pending_blobs` / `local_rpc_dedup`）与 Replica Zone（`local_replica_entities` / `local_replica_fts` / `local_replica_property_index` / `local_replica_tags`，可安全重置重建而不伤及 Outbox）；写入副本强制执行单调版本守护（`incomingVersion >= current.version`）；Web 端保持零 COOP/COEP，SW `injectManifest` + `registerType: "prompt"` 仅预缓存同步 `wa-sqlite.wasm` + `OPFSCoopSyncVFS` + `sync-sqlite.worker`，严禁预缓存异步 `wa-sqlite-async.wasm` / `IDBBatchAtomicVFS`（由 `apps/web/vite.config.ts` 与 `scripts/check-web-bundle-budget.ts` 校验）。
8. **判别联合建模与禁止魔法哨兵**：
   - 优先以判别联合（如 `ConnectionState`、`OfflineQueuedMutation`、`WidthScope`）表达状态机，让非法状态在编译期不可表示。
   - 禁止在业务组件/Hook 中散落 `"__none__"` / `"__all__"` / `"__unassigned__"` / `"__unspecified__"` 字符串字面量（统一使用 `@inkade/ui/composites` 中的 `OptionalSelect`，由 `inkade-arch/no-raw-sentinel-literals` 守护）。
   - 禁止 depth `>= 4` 深层嵌套三元表达式（`inkade-arch/no-deep-ternary` 全局拦截；`scripts/**` 与 `apps/mobile/{app,src}/**` 直接启用内置 `"no-nested-ternary": "error"`）。
9. **React 副作用、存储与异步错误处理卫生**：
   - 严禁在组件/Hook 渲染体中直接写 `fooRef.current = ...`（必须放入 `useLayoutEffect` / `useEffect` 或事件回调，由 `inkade-arch/no-render-ref-write` 拦截）。
   - `useReactTable` 必须使用稳定的 `useMemo` `data` 引用与 `autoResetPageIndex: false`（`inkade-arch/no-unstable-react-table-data`）。
   - `apps/web/src/**` 访问持久化必须经 `apps/web/src/lib/storage.ts` 或 `preferences-store.ts`，禁止导入已废弃的 `lib/undo`（`inkade-arch/no-raw-storage-or-undo`）；`apps/clipper/src/**` 存储键必须集中定义在 `apps/clipper/src/shared/storage/area.ts`（`inkade-arch/no-raw-clipper-keys`）。
   - 日期前缀禁止内联 `.toISOString().slice(0, 10)` 或日期变量 `.slice(0, 10)`，统一复用 `@inkade/core` `formatLocalIsoDate` / `todayLocalDateString` 或 `features/shell/dates.ts`（`inkade-arch/no-inline-iso-slice`）；异步调用与 `catch` 禁止静默吞错（`inkade-arch/no-unhandled-mutate-async`、`inkade-arch/no-silent-catch`）；`<SegmentedControlItem>` 强制使用 `pressed={boolean}`（`inkade-arch/no-segmented-data-checked`）。
10. **零 Shim 激进减法与宽松许可底线**：
    - 在无存量外部兼容约束下，重构旧接口时同步迁移全仓调用方并原子删除旧导出/文件，严禁留存 `.mjs` 过渡垫片或非入口 barrel 的纯透传转发文件（`inkade-arch/no-reexport-shim`）。
    - 全仓依赖严格仅限 MIT / Apache-2.0 / BSD / ISC / CC0-1.0 / Zlib 等宽松开源协议，严禁 GPL/AGPL/LGPL/BSL/SSPL；人工审批的构建/E2E 专用 MPL-2.0 包（`lightningcss`、`axe-core`、`@axe-core/playwright`）绝不可进入运行时源码导入图（`check:licenses` + `no-runtime-axe-import`）。
11. **同构性能防腐蚀四铁律**：
    - (a) `.dependency-cruiser.cjs` `apps-sync-via-runtime-coordinator` + ESLint `no-restricted-imports` 禁止 `apps/{web,mobile}` 直接 import `ObjectReplicaController` 绕开 `SyncRuntimeCoordinator`；
    - (b) `packages/client-runtime/src/replica/synced-entity-registry.ts` `SYNCED_ENTITY_CACHE_REGISTRY`（TS 穷举 `satisfies Record<...>`）为在线 Replica-First 白名单与 Delta 活性/非活性（`refetchType: "none"`）水合唯一事实源；
    - (c) ESLint `inkade-arch/{no-app-n-plus-one-search,no-mobile-hot-path-secure-token,no-router-react-lazy}` 禁止双端搜索 N+1、Mobile 热路径裸调 `getSecureToken()`/`loadCredentials()` 与 `apps/web/src/router*` 使用 `React.lazy`/`lazy`/`lazyNamed`；
    - (d) 客户端量化性能预算回归单测纳入 `bun run test` 常驻守护。

---

## 2. 机器防回潮门禁总表（`check:static` 21 项并发 + `release:gate` + ESLint / Coverage / Mutation / TLA+）

| 守护域 | 关键不变量 | 强制门禁（CI Blocking） | 正确替代模式 |
| :--- | :--- | :--- | :--- |
| **边界与依赖方向** | 无环依赖、纯 Core/UI、`sync-engine`/`sdk/controllers` 无重依赖、生产模块不反向 import `apps/*` | `bun run check:deps`、ESLint `boundaries/*`、`inkade-arch/no-reexport-shim` | 共享模型放 `@inkade/core`；循环依赖由 `dependency-cruiser no-circular` 捕获 |
| **类型、序列化与禁止内存分页** | `types/` 无运行时函数、`db/` 无 `/api/v1/`、REST 参数必经 Zod 校验、无遗留任务正则/内存切片分页；`outline` 禁整篇覆写丢 `AdeThreadBinding`，禁输出旧 emoji/`sourceEngine` 标记 | `inkade-arch/no-runtime-in-types-file`、`no-http-path-in-db`、`require-zod-route-params`、`no-memory-pagination`；`ARTICLE_MARKDOWN_EXTENSIONS` 自动往返测试 | helper 放 `normalizers.ts`/`ids-pure.ts`；SQL 下推 `LIMIT/OFFSET` 或游标分页；任务嵌块走 ```` ```inkade-task ```` |
| **持久化形状、外键级联与 FTS** | 已冻结 GA Drizzle SQL 基线（`0000_enterprise_kernel.sql` 64 表 + `0001_fts5.sql` [`search_fts_rowid_map` + `search_fts` 虚表] + `0002_index_jobs.sql` [`pending_index_jobs`] + `meta/0000_snapshot.json`，仅允许末尾追加连续 `idx >= 3` 增量迁移，现已提交 `0003_worker_jobs_and_fts_leases.sql` [`worker_jobs`] 与 `0004_query_indexes.sql` [3 小写查询索引]，共 **67 张常规表 + 1 张虚表**）与客户端统一 SQLite 双区 Schema（Outbox Zone + Replica Zone + `local_replica_fts` + `local_rpc_dedup`）契约同构；11 张多态表（含 `pending_index_jobs`、`worker_jobs`、`object_blobs`）经 `objects(type_id, id)` 复合 FK 级联零孤儿（`check:orphans` 探针覆盖 10 张并验 `PRAGMA foreign_key_check=0`），禁止 `entity_roots` / `attachments` / `entity_attachments` 残留；禁 legacy DDL/shim 列；跨实体标签重命名原子覆盖 `entity_tags`、saved view 与 API token `tagAllowlist`；`search_fts` 10 列 7 `UNINDEXED`；单 SQL 零正文扫描隔离 GC 保护活跃/可恢复回收站对象（`objects.deleted_at IS NULL`）；`BlobProcessorRegistry` 无锁严格锁外有界执行 | `check:drizzle-immutability`、`check:orphans`、`check:fts-schema`（全入 `check:static` 21 项）+ SQLite/Browser 存储行为测试 | 修改内核表追加新 Drizzle 增量迁移并同步更新 `ENTITY_REGISTRY`、`packages/sync-engine/src/sqlite/schema.ts` 与 Web/Mobile 适配层 |
| **门禁棘轮不可静默失效** | 健康度、覆盖率、变异目标与 MCP 工具上限四处基线只收紧不放宽；迁移桶/靶标必须 `retired: true` + `replacedBy` 等强替代（旧路径删除、替代项不弱于原阈值、修复锁定 live 检查），工作树同时受 `--base-ref` 与 `HEAD` 校验；CI 用 `--ci-auto` 解析 PR merge-base / push before / 新分支 `origin/main` 且拒绝自比或缺失基线，`--require-distinct-base` 拒绝 base 等于 HEAD | `check:ratchet-lock`（入 `check:static`）、`.github/workflows/ci.yml` | 按新规范扩展门禁矩阵，不以放行/白名单掩盖结构违例 |
| **React 与样式工艺** | Split 视图禁套画布限宽、`SegmentedControlItem` 用 `pressed`、渲染期不写 ref、`useReactTable` 稳态、原生表单禁用 | `inkade-arch/no-canvas-width-on-split`、`no-segmented-data-checked`、`no-render-ref-write`、`no-unstable-react-table-data`、`no-native-form-controls` | `WidthScope` + `resolveWidthContainerClass`；`useLayoutEffect` 同步 ref；抽子组件/render helper |
| **状态、存储与控制流** | 无魔法哨兵、无裸 `localStorage`/`clipper` 键、无 `.slice(0, 10)` 切日期、无未处理异步/静默 `catch`、无深层三元 | `inkade-arch/no-raw-sentinel-literals`、`no-raw-storage-or-undo`、`no-raw-clipper-keys`、`no-inline-iso-slice`、`no-unhandled-mutate-async`、`no-silent-catch`、`no-deep-ternary` + 局部 `no-nested-ternary` | `OptionalSelect`；`lib/storage.ts` & `area.ts`；`formatLocalIsoDate`；显式处理或在 `catch` 内加简明 `/* 原因 */` |
| **MCP V2.5 与协议 SSOT** | `<= 42` 工具上限（现役 `40`）100% 键对称、全参数 `.describe()`、49 个 `ID_PREFIXES` 唯一无漂移、单工具 `<= 12` 可选参 & `<= 4000`B 膨胀上限（4 历史工具受 `LEGACY_MCP_BLOAT_BASELINE` 封顶）、7 宿主配置与 `SKILL.template` 对齐 | `bun run check:mcp-ssot`（入 `check:static`）+ `apps/server/src/mcp/drift-guard.test.ts` | 先改 `packages/core/src/mcp/tools/*` 与 `ID_PREFIXES`；新工具严格严守 Schema 体积封顶 |
| **i18n / Token / 动效 / 依赖** | 双语 key/插值 100% 对称 + `JSXText`/RN 无障碍/Toast 无裸文案；Skin 不覆盖 L1 `--inkade-*`；动效令牌化；100% 宽松协议；无未解析/失联依赖且零死导出 | `check:i18n` + `inkade-i18n/no-hardcoded-ui-string`、`check:css-tokens`、`check:motion`、`check:licenses`、`check:knip`（`files<=1`, `deadExports=0`, 其余 `0`）、`check:test-hygiene` | `t("...")`；`packages/ui/src/theme/tokens.css` 语义令牌；`knip.json` |
| **构建产物与跨端体积/迁移对账门禁** | Web PWA `injectManifest`；Mobile 独立 `packages/editor-host/dist` `7.00 MiB` 软线 / `8.50 MiB` 硬天花板、`VIRTUAL_NOOP_TASK_EMBED` 隔离与禁 `vendor-datepicker` + 直接同步 `apps/mobile/assets/web-dist` 全量文件 SHA-256；Clipper `15 KB / 650 KB / 1250 KB` 预算 + Per-Chunk 闭包归因与非字符校验；Desktop 18 Class A Tier 0–6 拓扑与 4 Strict Class B 迁移数量双向对账 | `scripts/check-web-bundle-budget.ts`、`bun run prepare:mobile-editor` / `verify:mobile-editor`（`scripts/check-mobile-editor-closure.ts` 审 `packages/editor-host/dist`）、`apps/clipper/scripts/verify-bundles.ts`（含 `bundle-attribution.ts`）、`bun run check:artifacts`（`--strict-freshness`）、`apps/desktop/src/migration/{tiers,reconcile}.ts` | 更新移动端走 `prepare:mobile-editor`（即 `build:mobile-editor && --cwd apps/mobile sync:web-dist && verify:mobile-editor`）；扩展 Clipper 先看 `buildTargetBundleAttribution` |
| **模块健康与全仓圈复杂度棘轮** | `SIZE_EXEMPT_FILES` 为空（0 豁免逻辑文件，`hardMaxLogicFileLines = 1000`）；`apps/mobile/app/**` 路由壳 `<= 220L`；单函数 AST 圈复杂度 `<= 35` 只减不增 | `bun run check:health:strict`（入 `check:static` 21/21）+ `check:motion`（Web+RN AST） | 超过阈值先拆纯模块与展示组件，路由文件仅保留薄组合壳 |
| **核心与 UI 回归防线** | **24 桶** LCOV 棘轮（**23 现役**含 `packages/client-runtime/src/` 与 `packages/editor-host/src/` + **1 退役** `apps/web/src/features/mobile-editor/` 的 `replacedBy` 等强替代校验；含 `apps/server/src/{routes,services}` 与 `requireInstrumentedFiles` 防漏插）；AST 变异目标以 `scripts/run-mutation-tests.ts` 为单一事实源（当前口径：**422 现役 / 54 退役 / 476 总 / 234 core / 188 advisory**；timeout `<= 10%` 且不计击杀，受保护前缀无匹配时 fail-closed）；`release:gate` 行为证据门禁（Linux CI 跑 `--list --stage B --json` 契约校验，真机场景须 `--mobile-evidence`）；TLA+ SyncProtocol 0 违例 | `bun run check:coverage`、`bun run test:mutation`、`bun run release:gate`、`bun run test:e2e`（含 `offline-sqlite-chaos.spec.ts` / `enterprise-kernel-v2.spec.ts` / `a11y`）、TLA+ TLC `SyncProtocol.tla`、`e2e/mobile/android-smoke.ts`、`.github/workflows/mobile-ios-smoke.yml` | 在对应领域 `*.test.ts`、`*.property.test.ts` 与 `apps/mobile/app/__tests__/*.test.tsx` 补充行为与边界测试 |

### 2.1 新增治理能力与常用命令速查

**本轮治理防漂移新增能力**：

| 治理门禁 / 工具 | 路径 / 命令 | 强制约束与作用 |
| :--- | :--- | :--- |
| **受保护路径考官隔离** | `bun run check:protected-paths`（入 `check:static`） | `Tier G2`（冻结 Drizzle 基线 `0000`/`0001`/`0002` + `meta/0000_snapshot.json`）全模式不可变；`Tier G1`（门禁脚本、ESLint 配置与 `.eslint-suppressions/`、CI 工作流、`contracts/parity/` 等）仅限受信 `INKADE_TASK_KIND=governance`（PR 须带 `governance` 标签且获批）或受限单调增补例外改动。 |
| **生产 Diff 体积预算** | `bun run check:diff-budget`（入 `check:static`） | 排除测试、快照、`locales/`、`docs/`、`.eslint-suppressions/`、`.github/`；生产文件 `> 40` 告警、`> 60` 或净增逻辑行 `> 1500` 在 PR fail-closed（除非获批 `governance`）。 |
| **ESLint 5 分片抑制基线修剪** | `bun run lint:prune-suppressions` | `.eslint-suppressions/{packages-core,packages-ui,apps-web,apps-server,apps-other-root}.json` 分片隔离；仅允许单调清零/修剪，禁新增抑制。 |
| **核心实体字段对等矩阵** | `@inkade/core/parity`（`packages/core/src/contracts/parity/entity-field-matrix.ts`） | 仅测试可读（`.dependency-cruiser.cjs` `parity-test-only` 禁生产代码值导入）；枚举 `Space`/`Document`/`OutlineNode`/`Project`/`Task`/`EntityLink` 在 4 大持久化/备份/迁移平面上的字段处置，新增字段必在此显式登记。 |
| **Expo 原生插件契约核验** | `bun run verify:native-plugins`（入 `check:static`） | 内存渲染 3 套 Expo 配置插件（14 份产物），校验无未展开占位符、原生安全正则、Android Manifest/XML 与 iOS Info.plist/Entitlements 契约及 Swift `try?` 单调白名单。 |
| **熵增热点 GC 只读报表** | `bun run report:entropy-gc`（支持 `-- --json`） | 输出 `> 750L` 文件、`> 180L` 函数、`CC >= 28` 热点、ESLint suppressions 分布、开放字符串登记与领域字面量计数 Top 10，供定向小清理单消费。 |
| **UI ↔ Core 镜像枚举对等单测** | `scripts/ui-core-mirror-parity.test.ts` | 强制校验 `@inkade/ui` 外观/皮肤/图标/领域徽章常量集与 `@inkade/core`（`pure`/`hosts-pure`）的集合/顺序/子集完全对等。 |
| **领域字面量全 0 门禁** | `bun run check:domain-literals -- --strict`（入 `check:static`） | 四项零松弛棘轮上限全部锁死为 `0`（`MAX_DOMAIN_TYPE_UNION_HITS` / `MAX_AMBIGUOUS_TYPE_UNION_HITS` / `MAX_CORE_RAW_ENUM_HITS` / `MAX_DOMAIN_WRITE_SITE_HITS` = `0/0`）。 |

**常用命令总表**（自根 `AGENTS.md` 归位，根文件仅保留高频入口）：

```bash
bun install
bun run check:static                       # 21 项并发静态门禁（含 privacy/protected-paths/diff-budget/domain-literals/verify:native-plugins/ratchet-lock）
bun run check:licenses                     # 仅宽松协议依赖
bun run check:privacy-hygiene              # 递归扫描 docs/openspec/.agents/skills/.github/根账本及全部 **/AGENTS.md
bun run check:version-parity               # 全仓版本一致性
bun run check:i18n                         # 双语 key/插值对称
bun run check:motion                       # UI 动效令牌
bun run check:css-tokens                   # CSS token 契约与 skin 隔离
bun run check:icons                        # 图标包语义对称与懒加载隔离
bun run check:test-hygiene                 # 新建测试禁考古命名；skip/only/todo/skipIf/waitForTimeout/bun-e 统一由 ESLint 守护
bun run check:protected-paths              # Tier G1/G2 考官隔离与抑制单调性
bun run check:diff-budget                  # 生产 Diff 体积预算（40 告警 / 60 或 +1500 净逻辑行 PR 阻断）
bun run check:mcp-ssot                     # MCP 工具/handler 1:1 及工具数/ID 前缀棘轮
bun run check:knip                         # 未列出/未解析依赖及死文件/死导出棘轮（零死导出）
bun run check:deps                         # 零循环、层边界、MPL 隔离、parity-test-only
bun run check:coverage                     # LCOV/源文件行覆盖率棘轮 + 必需 instrumented 文件（支持 retired + replacedBy）
bun run check:health:strict                # 文件/路由壳体积墙 + 健康棘轮
bun run check:ratchet-lock                 # 棘轮基线防篡改（支持 --ci-auto / --require-distinct-base）
bun run check:orphans                      # 多态表级联探针 + legacy DDL 扫描
bun run check:fts-schema                   # FTS5 列与查询安全
bun run check:drizzle-immutability         # 冻结 Drizzle 基线与已提交增量迁移不可变 + 内存 SQLite 升级探针
bun run check:domain-literals -- --strict  # 领域字面量收口守卫（全 0/0）
bun run verify:native-plugins              # Expo 3 插件 14 份渲染产物契约与安全校验
bun run report:entropy-gc                  # 技术债熵增热点只读报表（支持 -- --json）
bun run release:gate -- --list --stage B --json # 校验发布门禁契约完整性（非真机签收）
bun run check:artifacts                    # 构建产物 SHA-256/新鲜度
bun run verify:mobile-editor               # 审计 packages/editor-host/dist ↔ apps/mobile/assets/web-dist parity
bun run prepare:mobile-editor              # build:mobile-editor + sync:web-dist + verify:mobile-editor
bun run lint                               # 全仓 5 分片 uncached ESLint（-- <paths> 可传参）
bun run lint:fast                          # 缓存 ESLint（-- <paths>）
bun run lint:changed                       # 仅本次改动
bun run lint:prune-suppressions            # 修剪已消除的 ESLint 抑制基线
bun run typecheck                          # 增量 TS 检查
bun run test                               # 分片并行测试 + 隔离 perf 套件
bun run test:mutation                      # AST 变异测试（timeout 不算击杀）
bun run test:e2e                           # Playwright E2E（含 a11y）
bun run build:plugins                      # ADE 插件产物
bun run db:reset                           # 重建 Drizzle 基线
bun run db:reindex:properties
```

---

## 3. 反过度抽象准则（Explicitly Rejected）

以下场景禁止为了“视觉对齐”或“减少模板代码”强行引入重型抽象层：

1. **数据库 Schema 按高内聚域集中分模块（8 模块，不拆单表零碎文件）**：`packages/db/src/schema/sqlite.ts` 仅收敛导出 `packages/db/src/schema/sqlite/*.ts` 的 8 个域模块（`workspace-auth`, `documents`, `entities-kernel`, `agent-collab`, `document-intel`, `sync-ops`, `extensions`, `work-items`）及 `packages/db/src/schema/auth-sqlite.ts`，对应冻结基线 `0000_enterprise_kernel.sql`（64 张表 + 5 触发器）与 `0001_fts5.sql`（含 `search_fts` 虚表）+ `0002_index_jobs.sql` 及增量 `0003`/`0004`（共 67 张常规表 + 1 张虚表）；**禁止**为每张表拆成几十个零碎文件。
2. **保留领域语义色联合边界**：`HIGHLIGHT_COLORS` / `COMMENT_COLORS`、`HOST_BADGE_TONES`、`PROPERTY_OPTION_COLORS` 在 `@inkade/core` 各司其职，只共享 UI 视觉映射表，不合并成失真的超级枚举。
3. **MCP 顶层保持扁平 JSON Object（内层精化 union）**：对外部 LLM 宿主暴露的 `tools.ts` 顶层维持扁平 `object` Schema 避免宿主客户端拒绝，同时服务端通过 `inputSchema: tool.inputSchema` 注册并在参数及 Handler 边界严格执行 `.superRefine()` / 精细化约束。
4. **异构业务 CRUD 表单保持显式 React 组件**：`ScopeRules`、`Tokens`、`Templates`、`AuthGate`、`Projects`/`Tasks` 委派控件具有独特交互约束与状态校验，禁止发明通用的 Schema-to-Form 自动生成引擎。
5. **克制抽象的复用门槛**：仅在明确存在 `>= 2-3` 真实独立调用方、且能消解真实语义分叉时才抽取共享原语；最多保留 1 层薄适配层，严禁单用途 `*Factory` / `*Manager` 或透传包装。

---

## 4. 标准化测试架构规范

- **AST 门禁口径与永久防线**：`check:test-hygiene` 使用 TypeScript Compiler API AST 遍历（别名、下标、`.concurrent.skip`、`const { skip } = test` 全覆盖）；`check:code-health` 同时审计 `.ts` 与 `.tsx` 的 CJK 裸文案、函数与内联回调均锁死 `CC <= 35`（`highComplexityFunctions = 0/0`、`highComplexityInlineCallbacks = 0/0` [max `34/35`]），`SIZE_EXEMPT_FILES` 保持空集，1000L 逻辑墙/220L 路由壳零容忍；Slice `5.2` 已将 4 项噪声键（`nestedTernaries`、`domainFallbackHits`、`displayFallbackHits`、`residualFallbackHits`）与 `MAX_STRICT_NESTED_TERNARIES` 退役为 report-only；`check:ratchet-lock` 用 AST 快照锁定健康度、覆盖率、变异目标与 MCP 上限（支持 `retired: true` + `replacedBy` 等强替代校验与 `--ci-auto` / `--require-distinct-base`）；`check:orphans` 除 10 张多态表（含 `worker_jobs`）级联探针外接管 legacy DDL 扫描；`check:artifacts` 以**最旧输出文件**判定目录新鲜度，并校验 `packages/editor-host/dist` ↔ `apps/mobile/assets/web-dist`（全量文件）与 7 套 ADE 插件桥接的 SHA-256 一致性；保留的 `check:ratchet-lock`、`check:orphans`、`check:fts-schema`、`check:drizzle-immutability` 与 `check:domain-literals` 随 `check:static`（21 项，含 `check:protected-paths`、`check:diff-budget`、`verify:native-plugins`）并行阻断回潮。
- **Clipper 归因与 Desktop 对账机制**：`apps/clipper/scripts/verify-bundles.ts` 联合 `bundle-attribution.ts` 输出每个资源（`content-loader.js <= 15 KB`、`content-page-ui.js <= 650 KB`、`background.js <= 1250 KB`）的字节占比与入口闭环依赖；`apps/desktop/src/migration/{tiers,reconcile}.ts` 对 `CLASS_A_MIGRATION_MANIFEST`（18 Class A 实体 Tier 0–6）与 `STRICT_CLASS_B_TYPES` 执行严格行数与 SHA-256 校验。
- **测试命名与反考古纪律**：测试文件一律以领域能力命名（`*.test.ts` / `*.property.test.ts` / `e2e/*.spec.ts`），严禁 `pr99-*`、`phase12-*`、`w4-*`、`hygiene-*`、`*-v2` 等战役/临时命名（由 `check:test-hygiene` 阻断）。
- **七套共享测试夹具（直接复用，严禁手写重复 Mock / 环境变量污染）**：
  1. **DB SQLite 夹具**：[`packages/db/src/test-helpers/sqlite-harness.ts`](../packages/db/src/test-helpers/sqlite-harness.ts)（`createTestSqliteContext`、`withTestDb`）。
  2. **SDK / Client-Runtime 构造夹具**：[`packages/sdk/src/test-helpers/index.ts`](../packages/sdk/src/test-helpers/index.ts)（`makeTestEventBase`、`FIXED_TEST_ISO`、`jsonResponse`）与 [`packages/client-runtime/src/test-helpers/index.ts`](../packages/client-runtime/src/test-helpers/index.ts)（`makeTestDocument`、`makeTestEventBase`、`FIXED_TEST_ISO`）。
  3. **Editor JSDOM + Base UI 兼容夹具**：[`packages/editor/src/test-utils/dom-env.ts`](../packages/editor/src/test-utils/dom-env.ts) 与全局 [`scripts/test-preload.ts`](../scripts/test-preload.ts)。
  4. **Server 集成与错误断言夹具**：[`apps/server/src/test/harness.ts`](../apps/server/src/test/harness.ts)（`startTestServer`、`createCookieFetch`、`makeOwnerPrincipal`、`registerAutoCleanup`、`expectInkadeError`）。
  5. **Web DOM 与异步条件夹具**：[`apps/web/src/test-utils/dom-harness.ts`](../apps/web/src/test-utils/dom-harness.ts)（`dom-harness`、`waitForCondition`）。
  6. **Clipper WebExtension 内存夹具**：[`apps/clipper/src/test-helpers/mock-webext.ts`](../apps/clipper/src/test-helpers/mock-webext.ts)（`installWebExtMock`、`createMemoryStorageArea`）。
  7. **Mobile Headless RN 屏幕测试夹具**：[`apps/mobile/src/test-utils/rn-screen-harness.tsx`](../apps/mobile/src/test-utils/rn-screen-harness.tsx)（零新增第三方测试库，覆盖全 11 个原生页面真实组件渲染与交互断言）。
- **测试防腐红线**（由 `eslint.config.mjs` 与 `check:test-hygiene` 双重拦截）：
  - 严禁 `.only()` 提交；
  - 严禁单元测试使用 `Bun.spawnSync(["bun", "-e", ...])` 拉起子进程（改用进程内夹具与 `test-preload.ts`）；
  - 严禁 `e2e/` 使用 `page.waitForTimeout(...)` 或吞错式 `.isVisible().catch(...)`；
  - 严禁单测用 `readFileSync` 正则扫描生产源码（6 个既有结构/合约白名单测试除外，新增结构规约一律编写 ESLint 规则或 `check:*` 脚本）；
  - 组件单测禁止断言具体 Tailwind 间距/字号/定位工具类（如 `-top-*` / `size-*` / `px-*`），应测语义属性（`data-slot` / `aria-label` / `role` / `data-inkade-surface`）与交互行为；
  - CPU 敏感性能测试统一在 `bun run test` Phase B 串行执行，避免并行抖动。
- **质量递增四层防线**：
  - **属性基测试（`fast-check` `*.property.test.ts`）**：覆盖 Scope 交集与安全边界、Markdown GFM 任务双向编辑、离线队列状态机、排序分片与 Deep Link 解析；
  - **覆盖率棘轮（`bun run check:coverage`）**：**24 桶 LCOV 棘轮（23 现役 + 1 退役）**（覆盖 `packages/core`、`packages/db/src/repositories`、`packages/sdk/src/`、`packages/client-runtime/src/`、`packages/sync-engine/src/core/`、`apps/server/src/{auth,routes,services,mcp,realtime}`、`packages/clipper-core`、`apps/web/src/{lib,components,features,features/tasks,features/projects,features/shell}`、`packages/editor/src/`、`packages/editor-host/src/`、`apps/mobile/app/` 与 `apps/mobile/src/{,storage,theme}`）；已退役 `apps/web/src/features/mobile-editor/` 保留历史阈值并声明 `retired: true` + `replacedBy: ["packages/editor-host/src/"]`，`auditCoverageRatchet` 强制旧路径磁盘零文件、替代桶非空且 LCOV 实测与阈值不弱于原基线；其中 `apps/server/src/services/` 强制声明 `requireInstrumentedFiles`（`scope-guard.ts`、`ask-service.ts`、`context-pack-service.ts` 等 7 个关键服务文件）防止未插桩漏网；
  - **AST 变异测试（`bun run test:mutation`）**：以 [`scripts/run-mutation-tests.ts`](../scripts/run-mutation-tests.ts) 为单一事实源（当前口径：**422 个现役 / 54 个退役 / 共 476 条 / 234 个 core / 188 个 advisory**，覆盖安全、核心注册表、同步、Web/Mobile SQLite 存储与 Worker RPC、查询编译器、服务、客户端运行时控制器与移动状态机模块）；**timeout 一律不计入 killed**（超过 `MAX_TARGET_TIMEOUT_RATE_PCT = 10%` 单独判失败），且受保护关键目录前缀（`PROTECTED_MUTATION_PREFIXES`）通过 `--mutate` 传入时若无匹配变异目标则 **fail-closed**；
  - **端到端工艺、SQLite 诊断约束、无障碍与多端烟测门禁**：`bun run test:e2e`（含 `offline-sqlite-chaos.spec.ts`、`enterprise-kernel-v2.spec.ts`、`multi-workspace-saas-and-release-gates`、`mobile-editor-bridge`、`a11y-contrast-gates` 零豁免 WCAG 2.1 AA）、可复跑 Android 实机/模拟器套件 `e2e/mobile/android-smoke.ts` 与 `.github/workflows/mobile-ios-smoke.yml`（`macos-15` Xcode iOS Simulator CI）。其中 Web 离线 SQLite E2E **必须遵守以下诊断与隔离约束**：
    - 仅通过 `e2e/helpers/sqlite-diagnostics.ts`（`inspectSyncSqlite`、`inspectPhysicalBrowserStorage`、`waitForReplicaReady`、`waitForSwControl`）读取受控只读接口 `window.__INKADE_SYNC_DIAGNOSTICS__` 与真实 OPFS / IDB / `CacheStorage` 状态，严禁引入直写生产内部库的后门或回引已退役 IndexedDB `inkade_replica_*`/`inkade_outbox_*` 命名；
    - `window.__INKADE_SYNC_DIAGNOSTICS__` 返回对象须经 `deepFreeze` 深度冻结、随运行时卸载自动注销，且通过 `summarizeOutboxDiagnosticRow` 严格脱敏（仅暴露 `mutationId`/`entityId`/`entityType`/`opKind`/`attachmentIds`/`referencedIds`/`byteSize` 等结构摘要，严禁泄露 `op_json` 原始明文与标题/正文）。

---

## 5. Web ↔ Native-First Mobile 双向同步开发与同步验证规范

> Inkade 采用 **“共享核心 + 分层原生壳 + 离线内置 `Editor-Only` 裸画布”** 架构：Web（含 Desktop Tauri / 移动浏览器 PWA）与 React Native（`apps/mobile`）必须长期保持领域模型、语法解析、外观令牌、交互契约与交付质量的严格对称，**严禁单端演进导致另一端默默漂移或回潮**。

### 5.1 变更联动触发矩阵（改动一方，必检并同步另一方）

| 变更来源 | 必须同步联动的目标位置 | 禁止的反模式 |
| :--- | :--- | :--- |
| **Markdown / 双链 / 标签 / 块引用 / 触发词 / Diff 语法**（`packages/core/src/{markdown,triggers,outline,track-changes}`） | 同步验证 Web `packages/editor` 与 Mobile `NativeInlineMarkdown` / `NativeRichText`（`enriched-markdown-adapter.ts`）解析及渲染行为 | 禁止在 `packages/editor` 或 `apps/mobile` 内私有拷贝分词器或正则 |
| **正文富文本渲染或双引擎编辑能力**（`packages/editor/src/{article,outline,reader,task-embed}`、`apps/web/src/index.css`） | 同步检查独立轻量裸画布 `packages/editor-host/src/**`（含 `VIRTUAL_NOOP_TASK_EMBED`、冷启动 KaTeX 动态水合与 `html[data-mobile-editor="true"]` 样式），并**必须**重新执行 `bun run prepare:mobile-editor`（`build:mobile-editor && --cwd apps/mobile sync:web-dist && verify:mobile-editor`）刷新 `packages/editor-host/dist` → `apps/mobile/assets/web-dist` 内嵌产物（`7.00 MiB` 软基线 / `8.50 MiB` 硬天花板，0 `vendor-datepicker`/桌面 chunk） | 禁止只改桌面 Web 编辑器 CSS 导致移动裸画布滚动被吞、拖拽手柄外露或把 `vendor-datepicker` 打进移动 WebView |
| **Bridge v2 通信协议与编辑命令**（`packages/core/src/mobile-bridge.ts`） | 同批次双端对齐 `packages/editor-host/src/bridge-contract.ts`、`packages/editor-host/src/useMobileEditorBridge.ts`、`packages/editor-host/src/MobileEditorCanvasPage.tsx` 与 `apps/mobile/src/editor/{editor-canvas-protocol.ts,EditorCanvasWebView.tsx,useDocumentDetailController.ts}`；大纲编辑强制走 `outline_batch`（保 `nodeId`）；`bridge-contract.ts` 强制同源 `event.origin` 与无条件 `sessionToken`（零 UA/mock 旁路） | 禁止仅在一端新增/修改消息字段，或把大纲降级成 `save_markdown` 全量覆盖 |
| **主题 / Surface / Accent / 10 套皮肤 / 字体排版**（`packages/core/src/theme/appearance-tokens.ts`、`packages/ui/src/theme/tokens-surfaces.css`） | 同步校验 `appearance-tokens.test.ts` 与 CSS 令牌 100% 数值一致，核对 `apps/mobile/src/theme/tokens.ts`、`AppearanceSwatches.tsx`、`html[data-mobile-editor="true"]` 0-Delta-E 衔接，以及所有 `<LegendList>` 的 `extraData` 暗色重绘 | 禁止单端硬编码色值或遗漏 `<LegendList extraData>` 导致切暗色白卡冻结 |
| **路由、深链 Query 参数与认证/隔离边界**（`packages/core/src/deep-link.ts`、`apps/server/src/routes/v1/**`） | 同步核对 Web 路由（`apps/web/src/router*`）与 Mobile 深链映射（`apps/mobile/app/+native-intent.tsx`、`src/shell/web-shell-bridge.ts`、各页面 `useLocalSearchParams`）及跨主账号/跨服务器本地库清理 | 禁止新增深链参数或 API 路径只在 Web 接通、Mobile 忽略或漏清本地 SQLite/KV |
| **多端用户可见文案与功能操作**（`packages/i18n/src/locales/{zh-CN,en-US}/**`、核心功能如审批/撤销/剪藏/任务） | `zh-CN` / `en-US` 键与插值 100% 对称（`check:i18n` 0 未使用键）；若 Web 与 Mobile 共享核心业务动作（如线程审批、回收站恢复、搜索筛选），需在对应端同步提供原生入口或在 `docs/z2o/specs/` 显式记录裁剪边界 | 禁止硬编码中英文字符串或只给单端补齐审批/恢复闭环 |
| **离线同步与多端数据契约**（`packages/sync-engine`、`packages/client-runtime/src/sync/`、`apps/server/src/services/sync/`） | 同步验证 Web（Worker `@journeyapps/wa-sqlite` `OPFSCoopSyncVFS` / `IDBBatchAtomicVFS` + 外部 Blob + SW `CacheStorage`）与 Mobile（`expo-sqlite` + `apps/mobile/src/api/mobile-sync-runtime.ts`）共享 `@inkade/sync-engine/sqlite-adapter`，冷启断网、多标签 Leader RPC 切换、Outbox 恢复冲刷与冲突解决 | 禁止在 `./` 或 `./sqlite-adapter` 入口引入 `@journeyapps/wa-sqlite` / `browser/`，或将 `@inkade/core` 根 barrel 泄入 `browser/` Worker |

### 5.2 强制同步验证清单（双端改动交接门槛）

凡涉及 `packages/core`、`packages/editor`、`packages/editor-host`、`packages/sdk`、`packages/sync-engine`、`packages/i18n`、`apps/web/src/index.css` 或 `apps/mobile/**` 的改动，合并前必须按变更半径执行以下同步验证：

1. **静态与编译双端门禁（必跑）**：
   - `bun run check:static`（21/21：`licenses`, `privacy-hygiene`, `version-parity`, `i18n`, `motion`, `css-tokens`, `icons`, `test-hygiene`, `protected-paths`, `diff-budget`, `mcp-ssot`, `knip`, `deps`, `health:strict`, `artifacts`, `orphans`, `fts-schema`, `drizzle-immutability`, `domain-literals`, `verify:native-plugins`, `ratchet-lock`）
   - `bun run typecheck`（覆盖全 workspace 含 `@inkade/mobile` 与 `apps/server/tsconfig.verify.json`）
   - `bun run lint`（改动验证期可用 `bun run lint:changed`，合入前跑全仓无缓存 `bun run lint`）
2. **跨端自动化回归（必跑）**：
   - `bun run test`（全仓分片单测 + 4 项性能基准，覆盖 `packages/core`、`packages/editor`、`packages/editor-host`、`apps/mobile` 含 11 屏 RN 组件渲染测试）
   - `bun run test:e2e`（Web 桌面 + 多工作区 SaaS + `mobile-editor` Bridge + 移动浏览器 `390×844` + 零豁免 WCAG AA + Clipper 扩展回归）
3. **Mobile 内嵌产物同步与真机/模拟器闭环（凡触及 `apps/mobile`、`packages/editor`、`packages/editor-host`、`apps/web/src/index.css` 或 `packages/core/src/{mobile-bridge.ts,theme}` 必跑）**：
   - 刷新独立移动编辑器产物并构建实机包：`bun run build:web && bun run scripts/check-web-bundle-budget.ts && bun run prepare:mobile-editor && (cd apps/mobile/android && ./gradlew assembleRelease)`
   - 在隔离 Android 15 模拟器（严禁触碰物理测试机）运行 `bun run e2e/mobile/android-smoke.ts --apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk` 验证全链路 14 步（含 Scoped Token 鉴权、4 主 Tab、Tasks/Search/Capture、Read/Edit/Revisions Sheet、Dark/Light 实时切肤、Settings 同步健康抽屉与危区长按切换服务器、多工作区切换与 0 logcat 崩溃），并对截图执行委托式视觉检查（`0 P0 / 0 P1`）。
   - iOS 侧本地执行 `bun run --cwd apps/mobile export:ios`，并由 `.github/workflows/mobile-ios-smoke.yml` 在 `macos-15` GitHub Actions 运行 Xcode iOS Simulator 冒烟；若本机缺少 Xcode Simulator 运行时，须在本地验收记录中诚实标注。

### 5.4 多端交付契约（Wave 2 · W2-B 沉淀）

以下 5 条把「日期文案 / 内嵌产物 / Android 发布安全 / 明文流量 / 死协议」从人工约定升级为**机器门禁**，任何触及对应模块的改动都必须保持：

1. **Daily 日期文案 SSOT**：Daily 标题、紧凑标题、星期与月日短格式一律委托 `packages/core/src/dates.ts`（`formatDailyHeading` / `formatDailyCompactHeading` / `formatDailyHeaderDate` / `formatDailyShortCalendarDate` / `formatDailyWeekdayShort` / `formatDailyMonthYearLabel` / `formatDailyWeekRange` / `shiftIsoCalendarDate`）。该模块以**纯 TS 查表**实现（不依赖 `Intl`/ICU），保证 Android Hermes、iOS JSC 与 V8 对同一「日期 + locale」输出**字节一致**。禁止在 `apps/web` 或 `apps/mobile` 内私建 `ZH_WEEKDAYS` / `EN_MONTHS_*` 分叉表；`scripts/daily-date-parity.test.ts` 以 370 天 × 2 locale 矩阵断言双端与 SSOT 输出 100% 相等。
2. **内嵌产物契约 fail-closed**：`apps/mobile/scripts/sync-web-dist.ts` 在复制前用 `mobile-editor-bundle-contract.ts` 预检源目录 `packages/editor-host/dist`，命中 `sw.js` / `manifest.webmanifest` / `prewarm-manifest.json`、桌面专用或禁止 chunk 令牌（`vendor-pdf`、`pdf.worker`、`vendor-graph`、`vendor-calendar`、`vendor-temporal`、`vendor-datepicker` 等）、PWA `index.html` 标记（`registerSW` / `serviceWorker`）或总量 `> 8.50 MiB`（`MOBILE_EDITOR_MAX_BYTES`）时**直接抛错拒绝同步**（超出 `7.00 MiB` `MOBILE_EDITOR_ADVISORY_BYTES` 软基线打印 `[WARN]`）；`packages/editor-host/vite.config.ts` 通过 `VIRTUAL_NOOP_TASK_EMBED` 剥离重型任务嵌入式编辑器组件；`bun run verify:mobile-editor` 同时审计源与 `apps/mobile/assets/web-dist` 资产目录。
3. **Android 发布签名 fail-closed**：`apps/mobile/plugins/with-android-release-signing.js` 在 prebuild 时删除模板默认的 `release { signingConfig signingConfigs.debug }`，改为读取 `INKADE_ANDROID_UPLOAD_STORE_FILE` / `_STORE_PASSWORD` / `_KEY_ALIAS` / `_KEY_PASSWORD`（兼容 `gradle.properties`）；未配置正式 keystore 时**抛 `GradleException` 拒绝签名发布版**，仅 `INKADE_ALLOW_DEBUG_RELEASE_SIGNING=true`（本地 QA 逃生门）才回退 debug keystore 并打印醒目告警。prebuild 后由 `bun run --cwd apps/mobile verify:android-security` 复核生成物。
4. **明文流量最小化**：Android 侧彻底移除全局 `android:usesCleartextTraffic="true"`，改为 `android:networkSecurityConfig="@xml/network_security_config"`：`<base-config cleartextTrafficPermitted="false">` 默认拒绝公网明文，仅在 `<domain-config>` 精确放通 `localhost` / `127.0.0.1` / `10.0.2.2` 及通过插件 `cleartextDomains` 或 `INKADE_ANDROID_CLEARTEXT_DOMAINS` 显式注入的自托管局域网主机（域名白名单校验，拒绝 scheme / 通配符 / 路径）。
5. **零消费者协议即刻删除**：`packages/core/src/mobile-bridge.ts` 只保留有真实双端消费者的 Bridge v2 消息（host↔canvas + capture targets）。不得保留「只有单测在测」的死协议（如已删除的 `mobileShellWebToHostMessageSchema` / `parseMobileShellWebMessage`）；新增消息必须同时接入 `packages/editor-host/src`（`bridge-contract.ts`）与 Mobile `src/editor`。

### 5.3 离线同步状态机不变量（Wave 1 · W1-B 沉淀）

以下 7 条是「客户端副本 == 服务端权威」的**永久不变量**，任何触及 `apps/server/src/services/sync/**`、`packages/db/src/repositories/sqlite/stores/sync-audit/sync-ops.ts`、`packages/sync-engine/**` 或 `apps/server/src/{realtime,routes/v1/realtime.ts}` 的改动都必须保持：

1. **双引擎写守卫对齐**：`document.update_content`（Sync Push）与 REST/MCP `DocumentService.updateDocument` 必须同样拒绝 `kind === "outline"` 的正文覆写（`VALIDATION_ERROR`），禁止出现「写入被接受为 merged 但节点一字未变、留下 `outline_snapshot_json = null` 非法 revision + 脏 FTS」的静默丢失。
2. **`result.syncSeq` 必须是实体自身 `entity_seq`**：Push 响应回填的是 `sync_entity_checksums.entity_seq`（按 op 推断的实体），不是工作区全局 `currentSeq`。多实体写入（`outline.batch` 的 N 节点 + 文档、`document.patch_meta` 的回链重命名）必须在同事务内为**文档自身**写入 `put` changelog/checksum，否则客户端本地 `syncSeq` 与服务端桶哈希（`xxhash64(entityId:entity_seq)`）永久失配且 `verifyAndRepairReplica` 无法收敛。
3. **分页只允许确定性键集游标**：`bootstrap_hot` / `bootstrap_full` / `bucketFilter` 一律以稳定 `(entity_type, entity_id)` 键集锚点续传（cursor 里的 `offset` 仅供观测/向后兼容），禁止在计划缓存丢失（服务端重启、多副本 LB、15min TTL、32 条淘汰）后把裸 offset 套用到重新排序的候选列表上。
4. **桶内排序不得随写入漂移**：`listEntityIdsInBuckets` / `getBootstrapSnapshot` 一律 `ORDER BY entity_type ASC, entity_id ASC`，禁止按会随更新变化的 `entity_seq` 排序分页。
5. **越界必须下发 tombstone**：scoped token 的 delta pull 与 Mode C CVR（`cvrRoots.roots[]` 覆盖 `space`, `project`, `document`, `task` 根范围）遇到「已复制实体移出允许范围」时必须下发**无内容泄露**的 `del`（仅 `entityType + entityId + syncSeq`，`spaceId = null`），客户端当轮即清副本与本地检索条目；`allowedEntityTypes` / `tagAllowlist` 收窄仍 fail-closed。
6. **副本 tombstone 必须级联**：`LocalReplicaStore.applyEntriesMonotonic` 的 `space` / `project` / `document` / `task` / `entity_comment` 删除必须在同一事务内按 `scopeRootType`/`scopeRootId` 级联子实体，Memory（`MemoryReplicaStore`）与统一 SQLite（`SqliteReplicaStore`，Web `@journeyapps/wa-sqlite` OPFS/IDB VFS 与 Mobile `expo-sqlite` 共用）跨实现语义 100% 一致。
7. **SSE 重放零丢事件 + 显式 gap**：`/events` 必须「先订阅进暂存队列 → 再异步过滤 live 重放窗口 → 按 seq 去重冲刷」，环形缓冲按 `workspaceId` 独立分区，`lastEventId` 落后于本工作区已淘汰水位时主动下发 `sync.gap` 帧。
8. **Sync V4 受保护字段矩阵与治理边界（D1）**：`SYNC_PROTECTED_SERVER_FIELDS`（21 个服务端主权字段：`trustTier` / `visibility` / `ownerAttested*` / `syncSeq` / `sequenceNumber` / `version` / `builtIn` / `built_in` / `workspaceId` / `deletedAt` / `createdAt` / `updatedAt` / `author*` / `taskKey` / `treeDepth` / `lastEditedByType` / `unreadAgentUpdate`）必须在 `@inkade/core` `schemas-ops.ts` 与 `apps/server/src/services/sync/protected-fields.ts`（根对象 + 嵌套 `payload/patch/input/transitionParams` + 别名重写后）双重拒收；`object_type` 写入严格限 owner/admin 或 `allowGovernanceMutation`，未注册 `custom:*` 统一返回 `VALIDATION_ERROR`。
9. **统一查询编译器强制 `scopeFilter` 与 Keyset 规范**：服务端与副本结构化查询统一走 `compileObjectQueryToSql`（`"server"`/`"replica"`）与 `evaluateMemoryQueryByAst`；调用方必须传入有效 `scopeFilter`（空允许集 fail-closed 编译为 `0 = 1`），`custom:*` 走 `[custom:, custom;)` 半开区间 B-Tree 范围，严禁 `offset` 键与未参数化字面值，一律通过 `encodeObjectQueryCursor` / `decodeObjectQueryCursor` keyset 游标与 `?` 参数绑定分页。
10. **D5 永久 Fail-Closed 协议失配护栏（禁静默 `LEGACY_OP_DROPPED` 死信）**：启动或恢复时若在活跃或非活跃持久化命名空间发现旧协议 V1/V2 未推送变更、冲突、未提交草稿、待传 blob，或无版本标记且存在已同步状态的旧副本，必须经 `protocol-mismatch-guard.ts` 永久 fail-closed 阻断同步与本地写入，并仅提供旧端同步、逃生包导出（`exportAllNamespaceEscapeBundles`）或用户显式确认丢弃重置路径（仅已排空无脏数据的可抛弃旧副本可自动重置副本区）；**严禁**静默丢弃或降级写入 `LEGACY_OP_DROPPED` 死信。


---

## 6. 研发节奏与验证纪律

1. **WIP=1 与 Worktree 节制规则（单线复用，并发才建）**：主仓 `main` 保持干净可验；单线串行多切片/连续里程碑共用 1 个工作分支或 1 棵工作树顺序提交，严禁每个串行切片新建一棵 worktree 或反复切换目录重装依赖；只读调研与盲审禁止新建 worktree。仅在同一时刻多路写线程真并发或主仓有脏改动需临时隔离时新建 worktree（优先采用宿主/VCS 托管可自动回收的 worktree，避免裸 `git worktree add` 残留）；波次合流过门禁即当场归档/清理，常态保持 `worktree <= 1 + 当前并发泳道数`。
2. **单次交付粒度控在 `<= 40–60` 生产文件**：大重构按契约基座或垂直能力拆分为可独立验证、独立归档提交的小里程碑，由 `check:diff-budget` 强制守护（`> 40` 告警、`> 60` 或净逻辑行 `> 1500` 在 PR 阻断）。
3. **跨 `>= 3` 包大改前置对抗 Spec Review**：凡跨越 `>= 3` 个 workspace 包或触及核心契约/存储/同步状态机的改造，写第一行代码前先跑一轮独立只读对抗式 Spec Review，钉死跨层契约、类型边界与包体预算后再开工。
4. **宿主中立执行轨道**：需要门禁、诚实审计与独立只读盲审归档时保持统一轨道，避免混用冲突的自动/手动应用流程；编排器或工作流工具配置置于各自宿主/插件层，不写入仓库 `AGENTS.md`。
5. **棘轮持续偿还而非贴顶挂靠**：健康棘轮接近上限时借 `bun run report:entropy-gc` 安排定向小清理单压降余量，禁止用静默注释、抑制基线膨胀或放宽上限绕过。
6. **快速验证纪律**：
   - 禁止裸 `bunx eslint` / `eslint` / 无缓存 `tsc`；一律走 `bun run lint`（跨文件 API 变更用 uncached）、`lint:fast`、`lint:changed` 与 `bun run typecheck`。
   - 迭代时先定点验证（`lint:changed`、`check:static`、目标 `bun test`），里程碑再跑完整 `lint`、`typecheck`、`test`、`test:e2e`。
   - latency 断言测试（`perf-1000-docs.test.ts`）独占运行，不并发重构建或 E2E；禁止前台阻塞服务器与无界轮询。
   - 修改 UI 需同步 Web ↔ Mobile parity 与 `prepare:mobile-editor` / `verify:mobile-editor`、APK/视觉 QA，并更新 `docs/ui-baseline/` 受影响截图。
