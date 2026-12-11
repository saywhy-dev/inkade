# Inkade 工程与代码洁癖标准（Development Standards）

> 面向人类工程师与 AI 编码代理的可执行工程宪法。本文档中的所有约束均由仓库内 ESLint、Dependency Cruiser、TypeScript、Knip 与静态检查门禁自动强制执行。

---

## 1. 架构与代码洁癖十条红线

1. **单一真源（SSOT）**：
   - 领域实体 Schema、`ENTITY_REGISTRY`（26 种 `EntityType`：17 Class A + 8 Class B + 1 Derived，计算 `ENTITY_TYPE_MANIFEST_HASH` 并经 `assertRegistryComplete()` 校验）、零 Zod 精简子入口 `@inkade/core/protocol-lite`、Branded IDs（`ID_PREFIXES` 共 47 个实体前缀）、多工作区 RBAC（`WorkspaceRole` / `resolveScopeForWorkspaceRole`）、Scope 权限裁决（`scope.ts` / `scope-rules.ts`）、共享投影规则（`projections/*`）、日期与深链契约（`dates.ts` / `deep-link.ts`）统一收敛于 [`packages/core`](../packages/core/src/index.ts)。
   - MCP V2.5 工具元数据（38 个工具 `<= 42` 上限）、Server 8 个域处理器模块（`apps/server/src/mcp/handlers/*.ts`）、插件模板占位符、7 个导出宿主机型配置与 `*Id` 参数前缀由 `check:mcp-ssot` 强制 1:1 对齐。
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
   - 源码文件控制在 `<= 400` 行，函数/组件 `<= 120` 行，单文件 `useState + useEffect` 总数 `<= 8`，函数 AST 圈复杂度棘轮阈值 `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35`；移动端路由壳（`apps/mobile/app/**`）额外约束 `<= 220` 行（仅作声明式路由与组合层）。
   - `bun run check:health:strict`（`scripts/check-code-health.ts --strict`）已纳入 `bun run check:static`（19 项并发门禁之一）**CI 强阻断**，覆盖全部 15 个工作区（10 packages + 5 apps），对 `packages/sync-engine`、`packages/sdk`、`apps/web`、`apps/mobile` 锁定 `0` 超限收敛，其余工作区受只减不增棘轮上界约束。
   - `scripts/check-code-health.ts` 的 `SIZE_EXEMPT_FILES = new Set()` 已物理清空（**0 个豁免逻辑文件**），强制 `hardMaxLogicFileLines = 1000`；仅 `DECLARATIVE_DATA_FILE_RE` 命中的纯声明式翻译词典与图标目录免于 1000 行逻辑上限（仍受 400 行统计与圈复杂度约束）。
5. **配置驱动 UI（Two-Layer Config UI）**：
   - 同质化表单行、设置项（如 `apps/web/src/pages/settings/descriptors.ts` 的 `PreferenceSettingDescriptor`）与命令菜单条目（`workspace-commands.ts`、`VIEW_DISPLAY_WIDTH_CONTROL`）通过声明式配置描述驱动渲染与搜索。
   - 禁止在 JSX 中使用内联 IIFE `{(() => ...)()}`（`inkade-arch/no-jsx-iife`），禁止在业务界面手写原生 `<input>` / `<select>` / 原生 date-color-time Picker（`inkade-arch/no-native-form-controls`）。
6. **编译期穷尽注册表扩展（开闭原则）**：
   - 扩展内核实体能力、文档模式、收件箱分类、离线队列动作、桌面端迁移拓扑或 ADE 插件格式时，统一添加到类型收窄的策略字典（`ENTITY_REGISTRY`、`DOCUMENT_KIND_CAPABILITIES`、`CLASS_A_MIGRATION_MANIFEST`、`OFFLINE_ACTION_REGISTRY`、`MCP_FORMAT_BUILDERS` / `HOOK_FORMAT_BUILDERS`），由 `assertRegistryComplete()` 与静态检查保障跨文件完备性，避免散布重复分支。
7. **严格单向依赖 DAG、单传输栈、单轨 Local-First 与 37 窄接口 Ports**：
   - `@inkade/core`（`.`, `./clipper-lite`, `./protocol-lite`）/ `@inkade/i18n`（零内依）→ `@inkade/db` / `@inkade/sync-engine`（`.`, `./idb`, `./worker`, `./sqlite-adapter`）→ `@inkade/sdk`（`.`, `./offline`, `./embed`, `./react`，单向依赖 `core + sync-engine`） / `@inkade/ui` → `@inkade/editor`（含 `./core`, `./render`, `./composer`, `./template`, `./task-embed`, `./article`, `./outline`, `./reader`）→ `apps/*`。
   - `apps/mobile` 内部同样受 `.dependency-cruiser.cjs` 守护单向分层：`src/{api,storage,sync}` 禁止依赖 UI/`app/**`；`src/components/native` 禁止依赖业务 `features/**` 或 `app/**`；`app/**` 路由壳禁止直连底层 `sync-sqlite-store.ts`。
   - **单传输栈 & 单轨 Local-First V2 写路径**：Web 业务代码 0 裸 `fetch`；Mobile 统一经 `apps/mobile/src/api/mobile-http-transport.ts` 驱动 `InkadeClient` 与 `createSdkSyncTransport`；双端所有 Class A 同步实体写操作一律走 `@inkade/sdk/react` `useLocalFirst*`，严禁旁路 Outbox。
   - **Fail-Closed 凭证与对称登出**：Mobile `credentials.ts` 严禁在 Keychain/Keystore 不可用时静默明文降级到 SQLite（抛出 `SecureStorageUnavailableError`）；`WHOAMI_CACHE_VERSION = 2` fail-closed 拒绝旧版缓存；登出按“服务端撤回 → 全量清空本地凭证、QueryCache、SQLite/Dexie 副本与 KV”顺序收敛。
   - `apps/server` 保持 Transport → `PrincipalResolver` → Service → `@inkade/db` `InkadeRepositories`（`StorageDialect`, `TransactionRunner`, 及 37 个窄接口 Ports，含 `SyncRepo` 同事务写入 `sync_changelog` / `sync_entity_checksums`；Route 与 Service 禁止直导 `drizzle-orm`）；6 处服务端检索入口统一走 SQL Fail-Closed Scope Pushdown，严禁路由或 Service 拉回大集合后在内存分页（`inkade-arch/no-memory-pagination`）。
   - `@inkade/sdk/offline` 与 `@inkade/sync-engine` 保持严格分层：零 `yjs`/`idb`/`lib0` 依赖；`@inkade/sync-engine` 根入口 `./` 与 `./sqlite-adapter` 严禁依赖浏览器 `dexie` 或 `minisearch`；遵循 Breaking Sync V2（`SYNC_SCHEMA_VERSION = 2`、`entityTypeManifestHash`、Mode C `cvrRoots.roots[]`、Dexie `version(2)` `[entityType+scopeRootId]`）。
   - **离线引擎与 PWA 双防线不变量**：客户端必须物理隔离 `inkade_replica_<namespaceHash>`（可重建缓存，校验 `mobile_sync_schema_contract`）与 `inkade_outbox_<namespaceHash>`（受保护待推送账本），写入副本强制执行单调版本守护（`incomingVersion >= current.version`）；Web PWA 强制 `injectManifest` + `registerType: "prompt"`，由 `scripts/check-web-bundle-budget.ts` 校验。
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

---

## 2. 机器防回潮门禁总表（`check:static` 19 项并发 + ESLint / Coverage / Mutation / TLA+）

| 守护域 | 关键不变量 | 强制门禁（CI Blocking） | 正确替代模式 |
| :--- | :--- | :--- | :--- |
| **边界、接线与唯一归属** | 无环依赖、纯 Core/UI、`sync-engine`/`sdk/offline` 无重依赖、生产条目真消费不死链、全仓 3,151+ JS/TS 文件唯一归属 17 个 Owner | `bun run check:deps`、`check:production-wiring`、`check:ownership`、ESLint `boundaries/*` | 共享模型放 `@inkade/core`，并在接线清单内登记合法生产消费者 |
| **类型、序列化与禁止内存分页** | `types/` 无运行时函数、`db/` 无 `/api/v1/`、REST 参数必经 Zod 校验、无模块环、无遗留任务正则/内存切片分页 | `inkade-arch/no-runtime-in-types-file`、`no-http-path-in-db`、`require-zod-route-params`、`no-memory-pagination`、`no-service-cycle`、`no-feature-cycle`、`no-reexport-shim`、`check:serializers` | helper 放 `normalizers.ts`/`ids-pure.ts`；SQL 下推 `LIMIT/OFFSET` 或游标分页；任务嵌块走 ```` ```inkade-task ```` |
| **持久化形状、外键级联、FTS 与标签位点** | Drizzle SQL(`0000_enterprise_kernel.sql` + `0001_fts5.sql`)/Dexie `v2`/Mobile 契约同构；9 张多态表经 `entity_roots` 级联零孤儿（`PRAGMA foreign_key_check=0`）；`search_fts` 10 列 7 `UNINDEXED` 校验；`entity_tags` 重命名站点 100% 登记 | `check:persisted-shape`、`check:orphans`、`check:fts-schema`、`check:tag-sites`（全入 `check:static`） | 修改内核表同步更新 `0000_enterprise_kernel.sql`、`ENTITY_REGISTRY`、`ReplicaDexieDb` 与 Mobile SQLite 契约 |
| **门禁自举不可静默失效** | 门禁配置与注册门面受 `HEAD` 防篡改校验，禁止空转放水或悄悄缩小守护面 | `check:gate-integrity`（入 `check:static`） | 按新规范扩展门禁矩阵，不以放行/白名单掩盖结构违例 |
| **React 与样式工艺** | Split 视图禁套画布限宽、`SegmentedControlItem` 用 `pressed`、渲染期不写 ref、`useReactTable` 稳态、无 JSX IIFE/原生表单 | `inkade-arch/no-canvas-width-on-split`、`no-segmented-data-checked`、`no-render-ref-write`、`no-unstable-react-table-data`、`no-jsx-iife`、`no-native-form-controls` | `WidthScope` + `resolveWidthContainerClass`；`useLayoutEffect` 同步 ref；抽子组件/render helper |
| **状态、存储与控制流** | 无魔法哨兵、无裸 `localStorage`/`clipper` 键、无 `.slice(0, 10)` 切日期、无未处理异步/静默 `catch`、无深层三元 | `inkade-arch/no-raw-sentinel-literals`、`no-raw-storage-or-undo`、`no-raw-clipper-keys`、`no-inline-iso-slice`、`no-unhandled-mutate-async`、`no-silent-catch`、`no-deep-ternary` + 局部 `no-nested-ternary` | `OptionalSelect`；`lib/storage.ts` & `area.ts`；`formatLocalIsoDate`；显式处理或在 `catch` 内加简明 `/* 原因 */` |
| **MCP V2.5 与协议 SSOT** | `<= 42` 工具上限（现役 `38`）100% 键对称、全参数 `.describe()`、47 个 `ID_PREFIXES` 唯一无漂移、单工具 `<= 12` 可选参 & `<= 4000`B 膨胀上限（4 历史工具受 `LEGACY_MCP_BLOAT_BASELINE` 封顶）、7 宿主配置与 `SKILL.template` 对齐 | `bun run check:mcp-ssot`（入 `check:static`）+ `apps/server/src/mcp/drift-guard.test.ts` | 先改 `packages/core/src/mcp/tools/*` 与 `ID_PREFIXES`；新工具严格严守 Schema 体积封顶 |
| **i18n / Token / 动效 / 依赖** | 双语 key/插值 100% 对称 + `JSXText`/RN 无障碍/Toast 无裸文案；Skin 不覆盖 L1 `--inkade-*`；动效令牌化；100% 宽松协议；无未解析/失联依赖 | `check:i18n` + `inkade-i18n/no-hardcoded-ui-string`、`check:css-tokens`、`check:motion`、`check:licenses`、`check:knip`（`files<=1`, `deadExports<=75`, 其余 `0`）、`check:test-hygiene` | `t("...")`；`packages/ui/src/theme/tokens.css` 语义令牌；`knip.json` |
| **构建产物与跨端体积/迁移对账门禁** | Web PWA `injectManifest`；Mobile `dist-mobile-editor` `7.00 MiB` 软线 / `8.50 MiB` 硬天花板、`VIRTUAL_NOOP_TASK_EMBED` 隔离与禁 `vendor-datepicker` + 73 文件 SHA-256；Clipper `15 KB / 650 KB / 1250 KB` 预算 + Per-Chunk 闭包归因与非字符校验；Desktop 17 Class A Tier 0–6 拓扑与 4 Strict Class B 迁移数量双向对账 | `scripts/check-web-bundle-budget.ts`、`bun run verify:mobile-editor`、`apps/clipper/scripts/verify-bundles.ts`（含 `bundle-attribution.ts`）、`bun run check:artifacts`（`--strict-freshness`）、`apps/desktop/src/migration/{tiers,reconcile}.ts` | 更新移动端走 `build:mobile-editor && verify:mobile-editor && --cwd apps/mobile sync:web-dist`；扩展 Clipper 先看 `buildTargetBundleAttribution` |
| **模块健康与全仓圈复杂度棘轮** | `SIZE_EXEMPT_FILES` 为空（0 豁免逻辑文件，`hardMaxLogicFileLines = 1000`）；`sync-engine`/`sdk`/`web`/`mobile` 0 收敛突破；单函数 AST 圈复杂度 `<= 35` 只减不增 | `bun run check:health:strict`（入 `check:static` 19/19）+ `check:motion`（Web+RN AST） | 超过阈值先拆纯模块与展示组件，路由文件仅保留薄组合壳 |
| **核心与 UI 回归防线** | 21 核心目录 LCOV 棘轮（含 `apps/server/src/{routes,services}` 及 `requireInstrumentedFiles`: `scope-guard.ts`/`ask-service.ts`/`context-pack-service.ts`）；**36 个现役 AST 变异目标**（+1 退役，timeout `<= 10%` 且不计击杀，10 个 `PROTECTED_MUTATION_PREFIXES` 目录无匹配时 fail-closed）；TLA+ SyncProtocol 0 违例 | `bun run check:coverage`、`bun run test:mutation`、`bun run test:e2e`（含 `enterprise-kernel-v2.spec.ts` / `a11y`）、TLA+ TLC `SyncProtocol.tla`、`e2e/mobile/android-smoke.ts`、`.github/workflows/mobile-ios-smoke.yml` | 在对应领域 `*.test.ts`、`*.property.test.ts` 与 `apps/mobile/app/__tests__/*.test.tsx` 补充行为与边界测试 |

---

## 3. 反过度抽象准则（Explicitly Rejected）

以下场景禁止为了“视觉对齐”或“减少模板代码”强行引入重型抽象层：

1. **数据库 Schema 按高内聚域集中分模块（8 模块，不拆单表零碎文件）**：`packages/db/src/schema/sqlite.ts` 仅收敛导出 `packages/db/src/schema/sqlite/*.ts` 的 8 个域模块（`workspace-auth`, `documents`, `entities-kernel`, `agent-collab`, `document-intel`, `sync-ops`, `extensions`, `work-items`）及 `auth-sqlite.ts`，对应 `0000_enterprise_kernel.sql`（61 张表 + 5 触发器）与 `0001_fts5.sql` 单基线迁移；**禁止**为每张表拆成几十个零碎文件。
2. **保留领域语义色联合边界**：`HIGHLIGHT_COLORS` / `COMMENT_COLORS`、`HOST_BADGE_TONES`、`PROPERTY_OPTION_COLORS` 在 `@inkade/core` 各司其职，只共享 UI 视觉映射表，不合并成失真的超级枚举。
3. **MCP 顶层保持扁平 JSON Object（内层精化 union）**：对外部 LLM 宿主暴露的 `tools.ts` 顶层维持扁平 `object` Schema 避免宿主客户端拒绝，同时服务端通过 `inputSchema: tool.inputSchema` 注册并在参数及 Handler 边界严格执行 `.superRefine()` / 精细化约束。
4. **异构业务 CRUD 表单保持显式 React 组件**：`ScopeRules`、`Tokens`、`Templates`、`AuthGate`、`Projects`/`Tasks` 委派控件具有独特交互约束与状态校验，禁止发明通用的 Schema-to-Form 自动生成引擎。
5. **克制抽象的复用门槛**：仅在明确存在 `>= 2-3` 真实独立调用方、且能消解真实语义分叉时才抽取共享原语；最多保留 1 层薄适配层，严禁单用途 `*Factory` / `*Manager` 或透传包装。

---

## 4. 标准化测试架构规范

- **AST 门禁口径与 M0 永久防线**：`check:test-hygiene` 使用 TypeScript Compiler API AST 遍历（别名、下标、`.concurrent.skip`、`const { skip } = test` 全覆盖）；`check:code-health` 同时审计 `.ts` 与 `.tsx` 的 CJK 裸文案与 `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35`，且 `SIZE_EXEMPT_FILES` 保持空集；`check:artifacts` 以**最旧输出文件**判定目录新鲜度，并校验 `apps/web/dist-mobile-editor` ↔ `apps/mobile/assets/web-dist`（73 文件）与 7 套 ADE 插件桥接的 SHA-256 一致性；M0 落地的 `check:production-wiring`、`check:ownership`、`check:serializers`、`check:persisted-shape`、`check:gate-integrity`、`check:orphans`、`check:fts-schema`、`check:tag-sites` 全量随 `check:static`（19 项）并行阻断回潮。
- **Clipper 归因与 Desktop 对账机制**：`apps/clipper/scripts/verify-bundles.ts` 联合 `bundle-attribution.ts` 输出每个资源（`content-loader.js <= 15 KB`、`content-page-ui.js <= 650 KB`、`background.js <= 1250 KB`）的字节占比与入口闭环依赖；`apps/desktop/src/migration/{tiers,reconcile}.ts` 对 `CLASS_A_MIGRATION_MANIFEST`（17 Class A 实体 Tier 0–6）与 `STRICT_CLASS_B_TYPES` 执行严格行数与 SHA-256 校验。
- **测试命名与反考古纪律**：测试文件一律以领域能力命名（`*.test.ts` / `*.property.test.ts` / `e2e/*.spec.ts`），严禁 `pr99-*`、`phase12-*`、`w4-*`、`hygiene-*`、`*-v2` 等战役/临时命名（由 `check:test-hygiene` 阻断）。
- **七套共享测试夹具（直接复用，严禁手写重复 Mock / 环境变量污染）**：
  1. **DB SQLite 夹具**：[`packages/db/src/test-helpers/sqlite-harness.ts`](../packages/db/src/test-helpers/sqlite-harness.ts)（`createTestSqliteContext`、`withTestDb`）。
  2. **SDK 构造夹具**：[`packages/sdk/src/test-helpers.ts`](../packages/sdk/src/test-helpers.ts)（`makeTestDocument`、`makeTestEventBase`、`FIXED_TEST_ISO`）。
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
  - CPU 敏感性能测试统一在 `bun run test` Phase B 串行执行，避免并行抖动。
- **质量递增四层防线**：
  - **属性基测试（`fast-check` `*.property.test.ts`）**：覆盖 Scope 交集与安全边界、Markdown GFM 任务双向编辑、离线队列状态机、排序分片与 Deep Link 解析；
  - **覆盖率棘轮（`bun run check:coverage`）**：**21 个核心目录 LCOV 棘轮**（覆盖 `packages/core`、`packages/db/src/repositories`、`packages/sdk/src/`、`packages/sync-engine/src/core/`、`apps/server/src/{auth,routes,services,mcp,realtime}`、`packages/clipper-core`、`apps/web/src/{lib,components,features,features/mobile-editor,features/tasks,features/shell}`、`packages/editor/src/`、`apps/mobile/app/` 与 `apps/mobile/src/{,storage,theme}`）；其中 `apps/server/src/services/` 强制声明 `requireInstrumentedFiles`（`scope-guard.ts`、`ask-service.ts`、`context-pack-service.ts`）防止未插桩漏网；
  - **AST 变异测试（`bun run test:mutation`）**：针对 **36 个现役安全、核心注册表、同步、服务与移动状态机模块**（含 `entity-registry.ts`、`scope-pushdown.ts`、`task.repo.ts`、`guidance.ts`、`agent-control.ts`、`scope-guard.ts` 等；已退休 M1 删除的 `markdown-tasks.ts`）强制变异击杀率下限；**timeout 一律不计入 killed**（超过 `MAX_TARGET_TIMEOUT_RATE_PCT = 10%` 单独判失败），且 10 个受保护关键目录前缀（`PROTECTED_MUTATION_PREFIXES`: `apps/server/src/{routes,services,auth,mcp,realtime,security}`、`packages/{core,sync-engine,db,sdk}/src`）通过 `--mutate` 传入时若无匹配变异目标则 **fail-closed**；
  - **端到端工艺、无障碍与多端烟测门禁**：`bun run test:e2e`（含 `enterprise-kernel-v2.spec.ts`、`multi-workspace-saas-and-release-gates`、`mobile-editor-bridge`、`a11y-contrast-gates` 零豁免 WCAG 2.1 AA）、可复跑 Android 实机/模拟器套件 `e2e/mobile/android-smoke.ts` 与 `.github/workflows/mobile-ios-smoke.yml`（`macos-15` Xcode iOS Simulator CI）。

---

## 5. Web ↔ Native-First Mobile 双向同步开发与同步验证规范

> Inkade 采用 **“共享核心 + 分层原生壳 + 离线内置 `Editor-Only` 裸画布”** 架构：Web（含 Desktop Tauri / 移动浏览器 PWA）与 React Native（`apps/mobile`）必须长期保持领域模型、语法解析、外观令牌、交互契约与交付质量的严格对称，**严禁单端演进导致另一端默默漂移或回潮**。

### 5.1 变更联动触发矩阵（改动一方，必检并同步另一方）

| 变更来源 | 必须同步联动的目标位置 | 禁止的反模式 |
| :--- | :--- | :--- |
| **Markdown / 双链 / 标签 / 块引用 / 触发词 / Diff 语法**（`packages/core/src/{markdown,triggers,outline,track-changes}`） | 同步验证 Web `packages/editor` 与 Mobile `NativeInlineMarkdown` / `NativeRichText`（`enriched-markdown-adapter.ts`）解析及渲染行为 | 禁止在 `packages/editor` 或 `apps/mobile` 内私有拷贝分词器或正则 |
| **正文富文本渲染或双引擎编辑能力**（`packages/editor/src/{article,outline,reader,task-embed}`、`apps/web/src/index.css`） | 同步检查独立轻量裸画布 `apps/web/src/features/mobile-editor/**`（含 `VIRTUAL_NOOP_TASK_EMBED` 与 `html[data-mobile-editor="true"]` 样式），并**必须**重新执行 `bun run build:mobile-editor && bun run verify:mobile-editor && bun run --cwd apps/mobile sync:web-dist` 刷新内嵌产物（`7.00 MiB` 软基线 / `8.50 MiB` 硬天花板，0 `vendor-datepicker`/桌面 chunk） | 禁止只改桌面 Web 编辑器 CSS 导致移动裸画布滚动被吞、拖拽手柄外露或把 `vendor-datepicker` 打进移动 WebView |
| **Bridge v2 通信协议与编辑命令**（`packages/core/src/mobile-bridge.ts`） | 同批次双端对齐 `apps/web/src/features/mobile-editor/{mobile-editor-protocol,useMobileEditorBridge,MobileEditorCanvasPage}` 与 `apps/mobile/src/editor/{editor-canvas-protocol,EditorCanvasWebView,useDocumentDetailController}`；大纲编辑强制走 `outline_batch`（保 `nodeId`） | 禁止仅在一端新增/修改消息字段，或把大纲降级成 `save_markdown` 全量覆盖 |
| **主题 / Surface / Accent / 10 套皮肤 / 字体排版**（`packages/core/src/theme/appearance-tokens.ts`、`packages/ui/src/theme/tokens-surfaces.css`） | 同步校验 `appearance-tokens.test.ts` 与 CSS 令牌 100% 数值一致，核对 `apps/mobile/src/theme/tokens.ts`、`AppearanceSwatches.tsx`、`html[data-mobile-editor="true"]` 0-Delta-E 衔接，以及所有 `<LegendList>` 的 `extraData` 暗色重绘 | 禁止单端硬编码色值或遗漏 `<LegendList extraData>` 导致切暗色白卡冻结 |
| **路由、深链 Query 参数与认证/隔离边界**（`packages/core/src/deep-link.ts`、`apps/server/src/routes/v1/**`） | 同步核对 Web 路由（`apps/web/src/router*`）与 Mobile 深链映射（`apps/mobile/app/+native-intent.tsx`、`src/shell/web-shell-bridge.ts`、各页面 `useLocalSearchParams`）及跨主账号/跨服务器本地库清理 | 禁止新增深链参数或 API 路径只在 Web 接通、Mobile 忽略或漏清本地 SQLite/KV |
| **多端用户可见文案与功能操作**（`packages/i18n/src/locales/{zh-CN,en-US}/**`、核心功能如审批/撤销/剪藏/任务） | `zh-CN` / `en-US` 键与插值 100% 对称（`check:i18n` 0 未使用键）；若 Web 与 Mobile 共享核心业务动作（如线程审批、回收站恢复、搜索筛选），需在对应端同步提供原生入口或在 `docs/z2o/specs/` 显式记录裁剪边界 | 禁止硬编码中英文字符串或只给单端补齐审批/恢复闭环 |
| **离线同步与多端数据契约**（`packages/sync-engine`、`packages/sdk/src/react/sync-*`、`apps/server/src/services/sync/`） | 同步验证 Web（Dexie/IndexedDB）与 Mobile（`expo-sqlite` + `apps/mobile/src/api/mobile-sync-runtime.ts`）冷启断网、Outbox 恢复冲刷与冲突解决 | 禁止假设只有浏览器端存在副本或把浏览器全局对象泄漏进 `@inkade/sync-engine` 根入口 |

### 5.2 强制同步验证清单（双端改动交接门槛）

凡涉及 `packages/core`、`packages/editor`、`packages/sdk`、`packages/sync-engine`、`packages/i18n`、`apps/web/src/features/mobile-editor`、`apps/web/src/index.css` 或 `apps/mobile/**` 的改动，合并前必须按变更半径执行以下同步验证：

1. **静态与编译双端门禁（必跑）**：
   - `bun run check:static`（19/19：含 `licenses`, `i18n`, `motion`, `css-tokens`, `icons`, `test-hygiene`, `mcp-ssot`, `knip`, `deps`, `health:strict`, `artifacts`, `production-wiring`, `ownership`, `serializers`, `persisted-shape`, `gate-integrity`, `orphans`, `fts-schema`, `tag-sites`）
   - `bun run typecheck`（覆盖全 workspace 含 `@inkade/mobile` 与 `apps/server/tsconfig.verify.json`）
   - `bun run lint`（改动验证期可用 `bun run lint:changed`，合入前跑全仓无缓存 `bun run lint`）
2. **跨端自动化回归（必跑）**：
   - `bun run test`（全仓分片单测 + 4 项性能基准，覆盖 `packages/core`、`packages/editor`、`apps/web/src/features/mobile-editor`、`apps/mobile` 含 11 屏 RN 组件渲染测试）
   - `bun run test:e2e`（Web 桌面 + 多工作区 SaaS + `mobile-editor` Bridge + 移动浏览器 `390×844` + 零豁免 WCAG AA + Clipper 扩展回归）
3. **Mobile 内嵌产物同步与真机/模拟器闭环（凡触及 `apps/mobile`、`packages/editor`、`apps/web/src/features/mobile-editor`、`apps/web/src/index.css` 或 `packages/core/src/{mobile-bridge,theme}` 必跑）**：
   - 刷新独立移动编辑器产物并构建实机包：`bun run build:web && bun run scripts/check-web-bundle-budget.ts && bun run build:mobile-editor && bun run verify:mobile-editor && bun run --cwd apps/mobile sync:web-dist && (cd apps/mobile/android && ./gradlew assembleRelease)`
   - 在隔离 Android 15 模拟器（严禁触碰物理测试机）运行 `bun run e2e/mobile/android-smoke.ts --apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk` 验证全链路 14 步（含 Scoped Token 鉴权、4 主 Tab、Tasks/Search/Capture、Read/Edit/Revisions Sheet、Dark/Light 实时切肤、Shell 诊断、多工作区切换与 0 logcat 崩溃），并对截图执行委托式视觉检查（`0 P0 / 0 P1`）。
   - iOS 侧本地执行 `bun run --cwd apps/mobile export:ios`，并由 `.github/workflows/mobile-ios-smoke.yml` 在 `macos-15` GitHub Actions 运行 Xcode iOS Simulator 冒烟；若本机缺少 Xcode Simulator 运行时，须在本地验收记录中诚实标注。

### 5.4 多端交付契约（Wave 2 · W2-B 沉淀）

以下 5 条把「日期文案 / 内嵌产物 / Android 发布安全 / 明文流量 / 死协议」从人工约定升级为**机器门禁**，任何触及对应模块的改动都必须保持：

1. **Daily 日期文案 SSOT**：Daily 标题、紧凑标题、星期与月日短格式一律委托 `packages/core/src/dates.ts`（`formatDailyHeading` / `formatDailyCompactHeading` / `formatDailyHeaderDate` / `formatDailyShortCalendarDate` / `formatDailyWeekdayShort` / `formatDailyMonthYearLabel` / `formatDailyWeekRange` / `shiftIsoCalendarDate`）。该模块以**纯 TS 查表**实现（不依赖 `Intl`/ICU），保证 Android Hermes、iOS JSC 与 V8 对同一「日期 + locale」输出**字节一致**。禁止在 `apps/web` 或 `apps/mobile` 内私建 `ZH_WEEKDAYS` / `EN_MONTHS_*` 分叉表；`scripts/daily-date-parity.test.ts` 以 370 天 × 2 locale 矩阵断言双端与 SSOT 输出 100% 相等。
2. **内嵌产物契约 fail-closed**：`apps/mobile/scripts/sync-web-dist.ts` 在复制前用 `mobile-editor-bundle-contract.ts` 预检源目录，命中 `sw.js` / `manifest.webmanifest` / `prewarm-manifest.json`、桌面专用或禁止 chunk 令牌（`vendor-pdf`、`pdf.worker`、`vendor-graph`、`vendor-calendar`、`vendor-temporal`、`vendor-datepicker` 等）、PWA `index.html` 标记（`registerSW` / `serviceWorker`）或总量 `> 8.50 MiB`（`MOBILE_EDITOR_MAX_BYTES`）时**直接抛错拒绝同步**（超出 `7.00 MiB` `MOBILE_EDITOR_ADVISORY_BYTES` 软基线打印 `[WARN]`）；`vite.mobile-editor.config.ts` 通过 `VIRTUAL_NOOP_TASK_EMBED` 剥离重型任务嵌入式编辑器组件；`bun run verify:mobile-editor` 同时审计源与资产目录。
3. **Android 发布签名 fail-closed**：`apps/mobile/plugins/with-android-release-signing.js` 在 prebuild 时删除模板默认的 `release { signingConfig signingConfigs.debug }`，改为读取 `INKADE_ANDROID_UPLOAD_STORE_FILE` / `_STORE_PASSWORD` / `_KEY_ALIAS` / `_KEY_PASSWORD`（兼容 `gradle.properties`）；未配置正式 keystore 时**抛 `GradleException` 拒绝签名发布版**，仅 `INKADE_ALLOW_DEBUG_RELEASE_SIGNING=true`（本地 QA 逃生门）才回退 debug keystore 并打印醒目告警。prebuild 后由 `bun run --cwd apps/mobile verify:android-security` 复核生成物。
4. **明文流量最小化**：Android 侧彻底移除全局 `android:usesCleartextTraffic="true"`，改为 `android:networkSecurityConfig="@xml/network_security_config"`：`<base-config cleartextTrafficPermitted="false">` 默认拒绝公网明文，仅在 `<domain-config>` 精确放通 `localhost` / `127.0.0.1` / `10.0.2.2` 及通过插件 `cleartextDomains` 或 `INKADE_ANDROID_CLEARTEXT_DOMAINS` 显式注入的自托管局域网主机（域名白名单校验，拒绝 scheme / 通配符 / 路径）。
5. **零消费者协议即刻删除**：`packages/core/src/mobile-bridge.ts` 只保留有真实双端消费者的 Bridge v2 消息（host↔canvas + capture targets）。不得保留「只有单测在测」的死协议（如已删除的 `mobileShellWebToHostMessageSchema` / `parseMobileShellWebMessage`）；新增消息必须同时接入 Web `features/mobile-editor` 与 Mobile `src/editor`。

### 5.3 离线同步状态机不变量（Wave 1 · W1-B 沉淀）

以下 7 条是「客户端副本 == 服务端权威」的**永久不变量**，任何触及 `apps/server/src/services/sync/**`、`packages/db/src/repositories/sqlite/sync.repo.ts`、`packages/sync-engine/**` 或 `apps/server/src/{realtime,routes/v1/realtime.ts}` 的改动都必须保持：

1. **双引擎写守卫对齐**：`document.update_content`（Sync Push）与 REST/MCP `DocumentService.updateDocument` 必须同样拒绝 `kind === "outline"` 的正文覆写（`VALIDATION_ERROR`），禁止出现「写入被接受为 merged 但节点一字未变、留下 `outline_snapshot_json = null` 非法 revision + 脏 FTS」的静默丢失。
2. **`result.syncSeq` 必须是实体自身 `entity_seq`**：Push 响应回填的是 `sync_entity_checksums.entity_seq`（按 op 推断的实体），不是工作区全局 `currentSeq`。多实体写入（`outline.batch` 的 N 节点 + 文档、`document.patch_meta` 的回链重命名）必须在同事务内为**文档自身**写入 `put` changelog/checksum，否则客户端本地 `syncSeq` 与服务端桶哈希（`xxhash64(entityId:entity_seq)`）永久失配且 `verifyAndRepairReplica` 无法收敛。
3. **分页只允许确定性键集游标**：`bootstrap_hot` / `bootstrap_full` / `bucketFilter` 一律以稳定 `(entity_type, entity_id)` 键集锚点续传（cursor 里的 `offset` 仅供观测/向后兼容），禁止在计划缓存丢失（服务端重启、多副本 LB、15min TTL、32 条淘汰）后把裸 offset 套用到重新排序的候选列表上。
4. **桶内排序不得随写入漂移**：`listEntityIdsInBuckets` / `getBootstrapSnapshot` 一律 `ORDER BY entity_type ASC, entity_id ASC`，禁止按会随更新变化的 `entity_seq` 排序分页。
5. **越界必须下发 tombstone**：scoped token 的 delta pull 与 Mode C CVR（`cvrRoots.roots[]` 覆盖 `space`, `project`, `document`, `task` 根范围）遇到「已复制实体移出允许范围」时必须下发**无内容泄露**的 `del`（仅 `entityType + entityId + syncSeq`，`spaceId = null`），客户端当轮即清副本与本地检索条目；`allowedEntityTypes` / `tagAllowlist` 收窄仍 fail-closed。
6. **副本 tombstone 必须级联**：`LocalReplicaStore.applyEntriesMonotonic` 的 `space` / `project` / `document` / `task` / `entity_comment` 删除必须在同一事务内按 `scopeRootType`/`scopeRootId` 级联子实体，Memory / SQLite(Mobile) / IndexedDB(Web `version(2)`) 三实现语义 100% 一致。
7. **SSE 重放零丢事件 + 显式 gap**：`/events` 必须「先订阅进暂存队列 → 再异步过滤 live 重放窗口 → 按 seq 去重冲刷」，环形缓冲按 `workspaceId` 独立分区，`lastEventId` 落后于本工作区已淘汰水位时主动下发 `sync.gap` 帧。
