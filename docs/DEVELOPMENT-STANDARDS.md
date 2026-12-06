# Inkade 工程与代码洁癖标准（Development Standards）

> 面向人类工程师与 AI 编码代理的可执行工程宪法。本文档中的所有约束均由仓库内 ESLint、Dependency Cruiser、TypeScript、Knip 与静态检查门禁自动强制执行。

---

## 1. 架构与代码洁癖十条红线

1. **单一真源（SSOT）**：
   - 领域实体 Schema、Branded IDs（`ID_PREFIXES` 共 39 个实体前缀）、Scope 权限裁决（`scope.ts` / `scope-rules.ts`）、日期与深链契约（`dates.ts` / `deep-link.ts`）统一收敛于 [`packages/core`](file:///Users/euanguo/Documents/projects/personal/inkade-worktrees/hyg-w4-gates-docs/packages/core/src/index.ts)。
   - MCP 工具元数据、Server 6 模块处理器（`apps/server/src/mcp/handlers/*.ts`）、插件模板占位符与 `*Id` 参数前缀由 `check:mcp-ssot` 强制 1:1 对齐。
   - 设计令牌（`packages/ui/src/theme/tokens.css`）、Skin 列表（`INKADE_SKIN_IDS`）与国际化词典（`@inkade/i18n` `zh-CN` / `en-US`）严禁手工拷贝多份。
2. **Pure Core / ViewModel 与 IO 隔离**：
   - `packages/core/src/**` 与 `packages/ui/src/**` 不允许任何 Node/Bun 文件/网络 IO 或业务状态库依赖。
   - `packages/core/src/types/**` 与 `apps/web/src/features/*/types.ts` 只允许存放类型、接口、常量与 Zod Schema，严禁声明运行时函数（由 `inkade-arch/no-runtime-in-types-file` 拦截）。
   - 复杂视图计算、排序与过滤逻辑抽离至纯 ViewModel / 辅助模块，React 组件只负责声明式绑定与交互触发。
3. **边界 Normalizer 与 Fail-Closed 校验**：
   - 外部输入（REST JSON、`:id` 路径参数、URL Query、MCP 参数、WebSocket 帧、剪切板/网页提取内容）必须在系统边界通过 Zod Schema 或 `normalizers.ts` 解析清洗后才进入核心领域函数。
   - 服务端 `routes/v1/**` 中所有带 `:id` / `:docId` 等路径参数的路由必须挂载 `zValidate("param", ...)` 中间件（`inkade-arch/require-zod-route-params`）。
   - 外部抓取统一走 `apps/server/src/lib/ssrf-fetch.ts`（DNS Pinning + 云元数据 IP 拦截），`@inkade/db` 内严禁硬编码 `/api/v1/` 路由字面量（`inkade-arch/no-http-path-in-db`）。
4. **文件与函数规模阈值（Structural Zeroing）**：
   - 源码文件建议控制在 `<= 400` 行，函数/组件 `<= 120` 行，单文件 `useState + useEffect` 总数 `<= 8`（由 `bun run check:health` 通过 TypeScript AST 度量）。
   - 仅纯声明式映射表或聚合总装文件允许列入 `scripts/check-code-health.ts` 的 `SIZE_EXEMPT_FILES`（目前仅 `sqlite.ts`、`dispatcher.ts`、`services/index.ts`），且脚本会校验豁免清单不存在过期条目。
5. **配置驱动 UI（Two-Layer Config UI）**：
   - 同质化表单行、设置项（如 `apps/web/src/pages/settings/descriptors.ts` 的 `PreferenceSettingDescriptor`）与命令菜单条目（`workspace-commands.ts`、`VIEW_DISPLAY_WIDTH_CONTROL`）通过声明式配置描述驱动渲染与搜索。
   - 禁止在 JSX 中使用内联 IIFE `{(() => ...)()}`（`inkade-arch/no-jsx-iife`），禁止在业务界面手写原生 `<input>` / `<select>` / 原生 date-color-time Picker（`inkade-arch/no-native-form-controls`）。
6. **编译期穷尽注册表扩展（开闭原则）**：
   - 扩展文档引擎能力、收件箱分类、离线队列动作或 ADE 插件格式时，统一添加到类型收窄的策略字典（`DOCUMENT_KIND_CAPABILITIES`、`OFFLINE_ACTION_REGISTRY`、`inbox-kind-registry.ts`、`MCP_FORMAT_BUILDERS` / `HOOK_FORMAT_BUILDERS`），避免跨文件散布重复的 `kind === ...` `if/else` 链。
7. **严格单向依赖 DAG 与 Repository Ports**：
   - `@inkade/core` / `@inkade/i18n`（零内依）→ `@inkade/db` / `@inkade/sdk` / `@inkade/sync-engine` / `@inkade/ui` → `@inkade/editor` 内部 5 层严格单向 DAG（`markdown -> core -> render -> composer -> article`）→ `apps/*`。
   - `apps/server` 保持 Transport → Auth/Scope → Service → `@inkade/db` 窄接口 Ports（含 `SyncRepo` 同事务写入 `sync_changelog` / `sync_entity_checksums`；Route 与 Service 禁止直导 `drizzle-orm`）；纯编解码库归属 `apps/server/src/lib/`，Service 层不得直接依赖重型解析包（`.dependency-cruiser.cjs`）。
   - `@inkade/sdk/offline*` 与 `@inkade/sync-engine` 保持严格分层：`@inkade/sdk/offline*` 零 `yjs`/`idb`/`lib0` 依赖（`sdk-offline-zero-heavy-deps`）；`@inkade/sync-engine` 根入口 `./` 与 `./sqlite-adapter` 严禁依赖浏览器 `dexie` 或 `minisearch`（`sync-engine-layer-purity`、`sync-engine-root-and-sqlite-no-dexie-or-minisearch`），且遵循 ADR-SYNC-002 零 Shim 彻底退役 Yjs，严禁残留 `inkade-yjs:` 等旧键。
   - **离线引擎与 PWA 双防线不变量**：客户端必须物理隔离 `inkade_replica_<namespaceHash>`（可重建缓存）与 `inkade_outbox_<namespaceHash>`（受保护待推送账本，自愈重置只可删 `inkade_replica_*`），写入副本强制执行单调版本守护（`incomingVersion >= current.version`）；Web PWA 强制使用 `strategies: "injectManifest"` + `registerType: "prompt"`（禁止 `autoUpdate` 破坏编辑流），由 `scripts/check-web-bundle-budget.ts` 校验。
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

## 2. 机器防回潮门禁总表

| 守护域 | 关键不变量 | 强制门禁（CI Blocking） | 正确替代模式 |
| :--- | :--- | :--- | :--- |
| **边界与 DAG** | 无环依赖、纯 Core/UI、Editor 5 层 DAG、`sync-engine` `./`/`./sqlite-adapter` 与 `sdk/offline` 无重依赖、Web feature 不跨 import `kanban`/`.tsx` helpers | `bun run check:deps`（`.dependency-cruiser.cjs` 含 `sync-engine-*` 规则）+ ESLint `boundaries/*` | 共享模型放 `@inkade/core`，浏览器 IDB 逻辑放 `@inkade/sync-engine/idb` |
| **类型与职责纯洁度** | `types/` 无运行时函数、`db/` 无 `/api/v1/`、REST 参数必经 Zod 校验、无模块环 | `inkade-arch/no-runtime-in-types-file`、`no-http-path-in-db`、`require-zod-route-params`、`no-service-cycle`、`no-feature-cycle`、`no-reexport-shim` | helper 放 `normalizers.ts` / `ids.ts`；路由加 `zValidate("param", ...)` |
| **React 与样式工艺** | Split 视图禁套画布限宽、`SegmentedControlItem` 用 `pressed`、渲染期不写 ref、`useReactTable` 稳态、无 JSX IIFE/原生表单 | `inkade-arch/no-canvas-width-on-split`、`no-segmented-data-checked`、`no-render-ref-write`、`no-unstable-react-table-data`、`no-jsx-iife`、`no-native-form-controls` | `WidthScope` + `resolveWidthContainerClass`；`useLayoutEffect` 同步 ref；抽子组件/render helper |
| **状态、存储与控制流** | 无魔法哨兵、无裸 `localStorage`/`clipper` 键、无 `.slice(0, 10)` 切日期、无未处理异步/静默 `catch`、无深层三元 | `inkade-arch/no-raw-sentinel-literals`、`no-raw-storage-or-undo`、`no-raw-clipper-keys`、`no-inline-iso-slice`、`no-unhandled-mutate-async`、`no-silent-catch`、`no-deep-ternary` + 局部 `no-nested-ternary` | `OptionalSelect`；`lib/storage.ts` & `area.ts`；`formatLocalIsoDate`；显式处理或在 `catch` 内加简明 `/* 原因 */` |
| **MCP 与协议 SSOT** | 36 工具 100% 键对称、全参数 `.describe()`、`ID_PREFIXES` 唯一且 `*Id` 描述无漂移、`manifest`/`SKILL.template` 对齐 | `bun run check:mcp-ssot`（含于 `check:static`）+ `apps/server/src/mcp/drift-guard.test.ts` | 修改工具先改 `packages/core/src/mcp/tools/*` 与 `ID_PREFIXES` 单一真源 |
| **i18n / Token / 动效 / 依赖** | 双语 key/插值 100% 对称 + `JSXText`/RN 无障碍/Toast 无裸文案；Skin 不覆盖 L1 `--inkade-*`；动效令牌化；100% 宽松协议；无未解析/失联依赖 | `check:i18n` + `inkade-i18n/no-hardcoded-ui-string`、`check:css-tokens`、`check:motion`、`check:licenses`、`check:knip`、`check:test-hygiene` | `t("...")`；`packages/ui/src/theme/tokens.css` 语义令牌；`OptionalSelect` |
| **构建产物与同步真相门禁** | PWA 强制 `injectManifest` + `registerType: "prompt"`；重引擎按需懒加载防泄漏；设置页零 `inkade-yjs:` 残留 | `scripts/check-web-bundle-budget.ts` + `OfflineSyncSettings` 静态/DOM 回归 | 更新 SW 用 `INKADE_SKIP_WAITING` 提示横幅；重建副本只清 `inkade_replica_*` |
| **核心与 UI 回归防线** | 核心目录 LCOV 覆盖率达标；安全/核心引擎 AST 变异击杀率 `>= 85%`；WCAG 2.1 AA 与离线混沌门禁全绿 | `bun run check:coverage`、`bun run test:mutation`、`bun run test:e2e:a11y`、`e2e/offline-sync-chaos.spec.ts` | 在对应领域 `*.test.ts` 与 `*.property.test.ts` 补充边界与反向契约测试 |

---

## 3. 反过度抽象准则（Explicitly Rejected）

以下场景禁止为了“视觉对齐”或“减少模板代码”强行引入重型抽象层：

1. **数据库 Schema 保持单文件集中**：`packages/db/src/schema/sqlite.ts` 以 Drizzle 声明式表+`text({ enum })` 集中维护全部 42 张表，不要拆成几十个零碎文件。
2. **保留领域语义色联合边界**：`HIGHLIGHT_COLORS`、`HOST_BADGE_TONES`、`PROPERTY_OPTION_COLORS` 在 `@inkade/core` 各司其职，只共享 UI 视觉映射表，不合并成失真的超级枚举。
3. **MCP 顶层保持扁平 JSON Schema**：对外部 LLM 宿主暴露的 `tools.ts` 顶层结构坚持扁平 `object` Schema（避免复杂 `oneOf`/`anyOf` 被客户端拒绝），严格的 `discriminatedUnion` 分支约束在 Server Handler 边界执行。
4. **异构业务 CRUD 表单保持显式 React 组件**：`ScopeRules`、`Tokens`、`Templates`、`AuthGate` 具有独特交互约束与状态校验，禁止发明通用的 Schema-to-Form 自动生成引擎。
5. **克制抽象的复用门槛**：仅在明确存在 `>= 2-3` 真实独立调用方、且能消解真实语义分叉时才抽取共享原语；最多保留 1 层薄适配层，严禁单用途 `*Factory` / `*Manager` 或透传包装。

---

## 4. 标准化测试架构规范

- **测试命名与反考古纪律**：测试文件一律以领域能力命名（`*.test.ts` / `*.property.test.ts` / `e2e/*.spec.ts`），严禁 `pr99-*`、`phase12-*`、`w4-*`、`hygiene-*`、`*-v2` 等战役/临时命名（由 `check:test-hygiene` 阻断）。
- **六套共享测试夹具（直接复用，严禁手写重复 Mock / 环境变量污染）**：
  1. **DB SQLite 夹具**：[`packages/db/src/test-helpers/sqlite-harness.ts`](file:///Users/euanguo/Documents/projects/personal/inkade-worktrees/hyg-w4-gates-docs/packages/db/src/test-helpers/sqlite-harness.ts)（`createTestSqliteContext`、`withTestDb`）。
  2. **SDK 构造夹具**：[`packages/sdk/src/test-helpers.ts`](file:///Users/euanguo/Documents/projects/personal/inkade-worktrees/hyg-w4-gates-docs/packages/sdk/src/test-helpers.ts)（`makeTestDocument`、`makeTestEventBase`、`FIXED_TEST_ISO`）。
  3. **Editor JSDOM + Base UI 兼容夹具**：[`packages/editor/src/test-utils/dom-env.ts`](file:///Users/euanguo/Documents/projects/personal/inkade-worktrees/hyg-w4-gates-docs/packages/editor/src/test-utils/dom-env.ts) 与全局 [`scripts/test-preload.ts`](file:///Users/euanguo/Documents/projects/personal/inkade-worktrees/hyg-w4-gates-docs/scripts/test-preload.ts)。
  4. **Server 集成与错误断言夹具**：[`apps/server/src/test/harness.ts`](file:///Users/euanguo/Documents/projects/personal/inkade-worktrees/hyg-w4-gates-docs/apps/server/src/test/harness.ts)（`startTestServer`、`createCookieFetch`、`makeOwnerPrincipal`、`registerAutoCleanup`、`expectInkadeError`）。
  5. **Web DOM 与异步条件夹具**：[`apps/web/src/test-utils/dom-harness.ts`](file:///Users/euanguo/Documents/projects/personal/inkade-worktrees/hyg-w4-gates-docs/apps/web/src/test-utils/dom-harness.ts)（`dom-harness`、`waitForCondition`）。
  6. **Clipper WebExtension 内存夹具**：[`apps/clipper/src/test-helpers/mock-webext.ts`](file:///Users/euanguo/Documents/projects/personal/inkade-worktrees/hyg-w4-gates-docs/apps/clipper/src/test-helpers/mock-webext.ts)（`installWebExtMock`、`createMemoryStorageArea`）。
- **测试防腐红线**（由 `eslint.config.mjs` 与 `check:test-hygiene` 双重拦截）：
  - 严禁 `.only()` 提交；
  - 严禁单元测试使用 `Bun.spawnSync(["bun", "-e", ...])` 拉起子进程（改用进程内夹具与 `test-preload.ts`）；
  - 严禁 `e2e/` 使用 `page.waitForTimeout(...)` 或吞错式 `.isVisible().catch(...)`；
  - 严禁单测用 `readFileSync` 正则扫描生产源码（6 个既有结构/合约白名单测试除外，新增结构规约一律编写 ESLint 规则或 `check:*` 脚本）；
  - CPU 敏感性能测试统一在 `bun run test` Phase B 串行执行，避免并行抖动。
- **质量递增四层防线**：
  - **属性基测试（`fast-check` `*.property.test.ts`）**：覆盖 Scope 交集与安全边界、Markdown GFM 任务双向编辑、离线队列状态机、排序分片与 Deep Link 解析；
  - **覆盖率棘轮（`bun run check:coverage`）**：Core / DB Repositories / Server Auth / Server Realtime `>= 85%`，MCP / Clipper Core / Mobile `>= 80%`；
  - **AST 变异测试（`bun run test:mutation`）**：针对 11 个安全与核心算法模块（`scope.ts`、`scope-rules.ts`、`markdown-tasks.ts`、`ssrf-fetch.ts`、`safe-unzip.ts`、`principal.ts`、`embed-ticket.ts`、`sdk/offline-queue.ts`、`clipper/offline-queue.ts`、`offline-queue-policy.ts`、`ade-kit/steering.ts`）强制 `>= 85%` 变异击杀率；
  - **端到端工艺与无障碍门禁**：`bun run test:e2e` 与 `bun run test:e2e:a11y` 验证布局不变式及 WCAG 2.1 AA 合规。
