# Proposal

## Why

Inkade 的服务端 SQLite/Bun 内核在 1,000 篇文档压测下热查询仅 `0.01–22.7 ms`，但 Web 与 Mobile 两端在真实交互（特别是远程高 RTT 与移动端 WebView 打开场景）中仍存在显著体感延迟：同步引擎每轮触发全库文档 `O(N × 4)` 串行 SQLite RPC 与 15 类全表签名扫描、在线读仍然走 HTTP-First（`staleTime: 15_000`）而未将已就绪的本地 SQLite 副本作为 0 RTT 主读、Web 与 Mobile 各自维护同步胶水导致 Mobile 漏打 `suppressSyncEngineStateInvalidation` 补丁且缺少前台实时 SSE 唤醒、`SyncEngineContext` 混入高频 `syncState` 导致全树重渲染、双端搜索与文档次级查询存在过度并发（含 Mobile 进阅读页无条件拉取全量工作区文档分页）与 N+1 读取、Web 后台预热漏排 Mermaid（3.13 MB）等重型按需包抢占连接池且路由 `intent` 预载空转、Mobile 每次点进文档都要冷启全新 WebView 转圈。

本变更面向 **“每一个点击 0ms 响应、每一个出现零闪烁/零转圈、每一个请求最精准最少往返”** 的目标，以 **Web × Mobile 同构纯逻辑（`@inkade/core` + `@inkade/sync-engine` + `@inkade/sdk` + `@inkade/sdk/react`）为核心**、双端薄壳按各自平台特性精准收口，在 **不以牺牲交互体验为代价强压/过度拆碎核心包体积** 的前提下，基于已提交的 Phase 0 基线通过 W1–W4 四个单写者波次实现双端 10x 级体感跃迁，并按精确冲突矩阵支持独立 worktree 并行推进。

## What Changes

按风险边界、并行 worktree 友好度与收益顺序清晰划分为四个独立波次（Bug 修复 / 同构重构 / 新协议能力分波隔离）：

- **W1 — 双端运行时止血（Bug Fix + 零破坏重构，提交 Phase 0 基线后可与 W4 `4.1` 合并率先开独立 worktree 并行启动）**：
  - 拆分 `SyncEngineProvider` 为稳定句柄 Context（`engine` / `replicaStore` / `outboxStore` / `rebaseRegistry`）与高频易变 `SyncStateContext`，并一次性迁移 `SyncReplicaQueryContext` 及全部直读 `.syncState` 调用方；同步将 Web `WebSyncProvider` 拆为稳定 `useWebSyncActions()` 与易变 `useWebSyncSnapshot()`，终止每次同步进位引发的全 App React 重渲染风暴。
  - 修复 Mobile 端在 `offline-sync-controller.ts` 中漏传 `suppressSyncEngineStateInvalidation: true` 与漏挡 `bootstrapping` 非 `reset` 变更的最小守卫（避免与 W2 `2.3` 返工），并移除 `MobileSdkSyncProvider.tsx` 挂载期重复触发的全库水合副作用。
  - 修正 Web `vite.config.ts` 预热清单规则：从 `CORE_PREWARM_CHUNK_RE` 剔除 `vendor-temporal-` 与 `Settings*`，在 `HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE` 排除 `vendor-mermaid` / `vendor-katex` / `vendor-calendar` / `vendor-temporal` 等重型按需包，同时**保留** `vendor-markdown` / `vendor-structured`（`index.html` 与 Workbox `globPatterns` 并未预载它们，严禁误排导致离线白屏），并移除 `AuthenticatedWorkspaceRoot` 挂载即抢跑 `SettingsPage` 的 `useEffect`（**不强拆核心图标与当前语言包**）。
  - 为 Mobile `mobile-client-factory.ts` / `mobile-http-transport.ts` 增加会话代际隔离的内存 Bearer Token 缓存（登出/切会话/401 立刻失效），停止每次 HTTP 请求穿透原生 Keychain/SecureStore 异步 I/O。
- **W2 — Web × Mobile 同构数据引擎与冷启动收敛（`2.1` / `2.2` 零冲突可与 W1 同时开独立 worktree 并行启动；`2.3`–`2.5` 在 W1 合入后接续）**：
  - **统一 SQLite 原子批处理与单 SQL FTS 联查（`2.1`）**：在 `SqliteExecutor` 接口扩展可选 `batch`，严格区分顶层 `executor.batch`（自开单事务）与事务内 `tx.batch`（复用活跃 `txId`/`txn`、严禁嵌套事务自锁），并纳入 Mobile `wrapManagedSqliteExecutor` 的 `trackDbOperation` 生命周期追踪；为 `SqliteFtsSearchIndex` 新增单 SQL `JOIN local_replica_entities` 的 `searchEnriched`（展示字段严格取自 `local_replica_entities`，仅从 `local_replica_fts` 取 `MATCH` 与 `bm25` 排序分）及 O(1) `SqliteReplicaStore.hasAnyEntities`，彻底消灭双端本地搜索 N+1 `getEntity` 与空结果全库扫描。
  - **单点无漏 Delta 发射与精准水合（`2.2` / `2.3`）**：扩展 `SqliteReplicaStore.applyEntriesMonotonic` 与 `memory-replica-store.ts` 返回精确 `{ appliedEntities, deletedEntities }`，在 `engine-lifecycle.ts` `createEngineContext` 中用统一只读观测代理包装 `ctx.replicaStore`（100% 覆盖 pull、push、bootstrap、rebase-replica、conflict-resolver、dead-letters、checksum-phase、quota-eviction 全部写删入口且零改动协议状态机，100% TLC 安全）；抽出双端唯一零 DOM 协调器 `SyncRuntimeCoordinator` 至 `@inkade/sdk` 并删除 Web/Mobile 重复胶水；彻底改造 `hydrateQueryClientFromReplica` 仅读取并刷新匹配脏集的 **active observers**，同时对匹配的 **inactive cached queries** 执行 `invalidateQueries({ refetchType: "none" })`（零 SQLite RPC、零 HTTP，根治切回未挂载路由陈旧缓存），删除全库文档串行 RPC 循环与 15 类全表签名扫描。
  - **Mobile 前台轻量 SSE 唤醒（`2.4`）**：在 Mobile 根容器接入同构 `@inkade/sdk/react` `useInkadeRealtimeSync`（仅前台 `AppState === "active"` 且在线时保活，退后台立即断开省电，回前台自动续传并补拉），并建立重连/回前台首轮补拉完成栅栏（`isRealtimeReplicaFresh`）。
  - **单 RTT 冷启动接口（`2.5`）**：后端新增 `GET /api/v1/session/boot`（复用 `bootstrap.ts` 共享 helper 与 `resolvePrincipalContextFromRequest`，完整保留 `serverInstanceId`、`Set-Cookie: inkade_session_hint`、`Cache-Control: no-store, private` + `Vary`，判别 6 态 `authStatus`：`authenticated` / `unauthenticated` / `session_expired` / `invalid_token` / `token_revoked` / `forbidden`，对齐 Sidecar 中间件与 `mcp/coverage.ts`），Web `AuthGate` / `useAuthOfflineFallback` 与 Mobile `_layout.tsx` 启动链一次性收口，且对 `token_revoked` 严格保持 5 步物理擦除围栏。
- **W3 — 全链路 0ms 读 / 搜 / 写（同构查询与乐观写层升级；`3.2` Web 部分等 Phase 2 结束后启动）**：
  - **在线 Replica-First 主读策略（`3.1`）**：在 `packages/sdk/src/react/replica/replica-fallback.ts` 中升级 `executeReplicaFirstQuery`，仅当 `isRealtimeReplicaFresh` 成立（`bootstrapComplete === true`、实时通道健康、无重连/回前台首轮补拉挂起、无协议失配阻塞）且命中 Sync V3 核心同步实体白名单时直出本地 SQLite 副本并动态生效 `staleTime: Infinity`（严禁在 `QueryClient.defaultOptions` 静态写死 `Infinity` 或在 `!bootstrapComplete` 时用 `{ updatedAt: 0 }` 锁死缓存）；非同步派生查询、本地未命中、实时断连或显式强刷走远端，权威 `401`/`403`/`404` 绝不掩盖。
  - **文档次级查询双端统一按需懒查（`3.2`）**：Mobile 侧（W3 即可先行）在 `useDocumentQueriesAndSync.ts` 将 `backlinksQuery`、`relatedQuery` 以及无条件拉取全量工作区文档池的 `workspaceDocsQuery`（`useInfiniteInkadeDocuments`）按对应抽屉/选择器展开门控；Web 侧（待 Phase 2 收口后启动）在 `useDocumentSecondaryQueries.ts` / `DocumentDetailView.tsx` 按面板展开门控 `revisions`、`templates`、`shareLinks`，并与 Phase 1/2 `@agent` 在线检测契约对齐 `bridgeSessionsQuery`。
  - **双端统一两阶段 `useInstantHybridSearch`（`3.3`）**：收口 Web `useCommandPaletteSearch.ts` 与 Mobile `useMobileUnifiedSearch.ts` 到 `@inkade/sdk/react` 同一纯逻辑 Hook——首帧直接吐出单 SQL `searchEnriched` 结果，远端 `keyword`/`hybrid`/`semantic` 异步静默合并，保留 `activeSearchIdentity` 取消隔离与单次降级 Toast 去重。
  - **非任务域同步 `onMutate` 0ms 乐观闭环（`3.4`）**：在 Phase 3 任务乐观边界之外，将文档元数据、回收站移入恢复、每日大纲追加与实体评论创建前移至同步 `onMutate` + 确定性 `onError` 回滚，使用 `WeakMap` 共享 `onMutate`/`mutationFn` 确定性 ID（兼容 TanStack Query v5），列表页仅局部修补 `DocumentSummary` 不污染完整详情缓存，`dailyOutline` 未命中缓存时安全回落 `mutationFn`，并对齐 Phase 1 `createComment` 失效 `mentionBindingId` 降级契约。
- **W4 — Web 与 Mobile 各自薄壳极限体感打磨（`4.1` 随 W1 立即并行；`4.2` 与 `4.3` Inbox 部分等 Phase 2 结束后收口）**：
  - **服务端静态预压缩与 ETag 304（`4.1`）**：在 `VitePWA` (`injectManifest`) 之后执行 `.br`/`.gz` 构建期预压缩，升级 `apps/server/src/routes/static-spa.ts` 增加有界内存热缓存（校验 `mtimeMs`）、编码区分 ETag（`-br`/`-gz`）与 `Vary: Accept-Encoding`，对动态改写 SEO/`X-Forwarded-Prefix` 的 HTML 采用后验 ETag 计算，并将 `prewarm-manifest.json` 纳入 `no-cache` + `304` 重验证。
  - **Web 真 `intent` 路由预载（`4.2`，阻塞在 Phase 2 物理删除 `/threads` 与 `/connect` 之后）**：在 `apps/web/src/App.tsx` 注入 Router Context（`queryClient` + 运行时 `replicaStore` 访问器），将最新路由树迁移至 TanStack Router 原生 `.lazy()` + 本地副本预热 `loader`，真正激活 `defaultPreload: "intent"`。
  - **Mobile 0ms 原生首帧 + 同栈 WebView 复用 + 按压预热（`4.3`）**：在 `DocumentCanvasSurface.tsx` + `EditorCanvasWebView.tsx` 为阅读模式提供 **0ms 原生首帧正文**（`article`/`clip` 复用 `NativeRichTextFallbackBlock`，`outline` 使用 `ctrl.outlineNodes` 原生缩进预览，遇 `?nodeId=`/`?commentId=` 深链锚点或 `"edit"` 直达自动切轻量过渡卡避跳动）；将 `EditorCanvasPool` 收敛为**同详情栈内跳转（如双链 `docA -> docB`）受控复用**，并在 `packages/editor-host/src/{bridge-contract,mobile-editor-host-dispatch}.ts` 补齐跨文档清空 Undo 历史、`scrollTo(0, 0)`、同步 `mode` 与旧令牌鉴权的 `rotate_session_token`（切后台/切工作区/登出/401 立刻销毁）；为 `MobileRow` 及 `LibraryDocumentRow` / `SearchResultRow`（`InboxTriageRow` 待 Phase 2 收口）透传 `onPressIn` 预热，并接入 `InteractionManager.runAfterInteractions` 水合让帧。

- **机械防腐蚀与同构守门（融入 W2–W4 与 `AGENTS.md`）**：
  - `.dependency-cruiser.cjs` 禁止 `apps/{web,mobile}` 直接 import `ObjectReplicaController` 绕开 `SyncRuntimeCoordinator`；
  - `packages/sdk` 建立 TypeScript 穷举注册表（`satisfies Record<SyncedEntityType, ...>`），将 Sync V3 核心实体白名单、Replica-First 策略与 Delta 脏集映射统一到单一事实源，漏配直接编译报错；
  - `eslint.config.mjs`（`inkade-arch/*`）禁止 `apps/{web,mobile}` 手写 `search + getEntity` N+1 循环、禁止 `apps/mobile` 请求热路径绕开 `mobile-client-factory.ts` 裸调 `getSecureToken()`、禁止 `apps/web/src/router/**` 新增 `React.lazy`/`lazyNamed` 路由包装；
  - 将 Task `5.3` 量化性能预算固化为常驻单测（纳入 `bun run test`）并将上述同构守门规则沉淀进 `AGENTS.md`。

### Explicit Non-Goals & Forbidden Touch Zones (Cut List)

- **明确不做（Non-Goals）**：
  - **不做伤害点击体验的强压拆包**：禁止为了追求首包 KB 指标而将默认图标包、当前主语言包、`vendor-markdown`/`vendor-structured` 或常用弹窗拆成细碎异步 chunk（防止点击弹窗/切 Tab/离线编辑出现新转圈或白屏）。
  - **本轮不动 Mobile 原生 HTTP 桥与 JS Base64 传输编码**：`apps/mobile/modules/inkade-offline-shell` 的 `bodyBase64` 契约显式移入 Non-Goals，留待后续原生传输专项处理，本轮不修改 Swift/Kotlin 原生模块，聚焦零原生风险的纯逻辑、内存 Token 缓存与 0ms 首帧收益。
  - **不重写同步协议状态机语义**：不改变 Sync V3 `protocolVersion=3` 线协议、21 个受保护字段、D5 协议失配护栏或单调版本冲突解决规则；W2 通过 `createEngineContext` 只读代理观测 Delta，且必须同步通过 `verify-sync-protocol`（TLA+/TLC 12 不变量证明）。
  - **不引入 AGPL/GPL/BSL 依赖或新第三方状态库**：复用既有 TanStack Query / Router、`wa-sqlite`、`expo-sqlite`、`LegendList` 与原生 RN Markdown 渲染组件。
- **禁止越界（与隔壁 UI/UX Phase 0–4 隔离边界）**：
  - **严禁触碰** `packages/ui/src/**` 样式/控件契约、FullCalendar 样式与交互（Phase 0/3 所有权）、`/threads` 与 `/connect` 物理拆除与 `/inbox` IA 重构（Phase 2 所有权）、设置页 IA 重组与报错文案人话化（Phase 4 所有权）。
  - **不重复实现任务乐观更新**：`packages/sdk/src/react/mutations/tasks.ts`、`local-first-tasks.ts` 与 `syncTaskCachesFromReplica` 内部 `calendarEvents` 联动归属 `phase3-tasks-agenda-direct-manipulation-and-sdk-optimism`；本变更仅在 W3 补齐其之外的文档元数据/大纲/评论/回收站乐观闭环。

## Capabilities

### New Capabilities

- `session-boot-and-static-delivery`: 定义单 RTT 会话启动接口 `GET /api/v1/session/boot` 的安全/Scope/缓存头与 6 态 `authStatus` 契约、服务端静态资源后置预压缩/内存缓存/后验及编码区分 `ETag` 304 行为、非抢道且不伤离线的 SW 预热边界，以及 Web TanStack Router Context 注入与 `intent` 预载闭环。

### Modified Capabilities

- `headless-sdk-lifecycle`: 新增跨端共享 `SyncRuntimeCoordinator`、稳定句柄与易变状态分离的双 Context 契约、单点代理 Delta 发射 + Active 更新 + Inactive `refetchType: "none"` 标脏水合、基于 `isRealtimeReplicaFresh` 的白名单在线 Replica-First 读策略、Mobile 前台自适应 SSE 唤醒，以及非任务域（文档元数据/大纲/评论/回收站）`WeakMap`-ID 同步 `onMutate` 乐观写闭环。
- `unified-client-sqlite`: 新增跨 Web Worker 与 Mobile `expo-sqlite` 共享的 `SqliteExecutor.batch`（区分顶层原子 `executor.batch` 与活跃事务内不嵌套 `tx.batch` 及 `wrapManagedSqliteExecutor` 追踪），以及单 SQL `local_replica_fts JOIN local_replica_entities`（展示列严格取自 `local_replica_entities`）富检索与 O(1) `hasAnyEntities` 契约。
- `command-palette-search-stability`: 扩展为 Web 与 Mobile 共用的两阶段 `useInstantHybridSearch` 契约——本地单 SQL FTS5 首帧直出、远端 `keyword`/`hybrid`/`semantic` 异步无闪烁合并，并保留 `activeSearchIdentity` 取消隔离与单次降级 Toast 去重。
- `mobile-editor-and-reading-overhaul`: 新增阅读模式 0ms 原生首帧正文渲染（兼容 `article` 与 `outlineNodes`、避让深链锚点）、同详情栈内受控 WebView 复用与 `packages/editor-host` 重置/令牌轮换协议、`MobileRow` 透传 `onPressIn` 预热、包含 `workspaceDocsQuery` 的次级抽屉按需查询与会话代际隔离的内存 Token 缓存契约。

## Impact

- **同构纯逻辑层（核心收益区）**：
  - `packages/sync-engine/src/types/{storage,runtime}.ts`
  - `packages/sync-engine/src/sqlite/{replica-store,fts-search,tx}.ts`
  - `packages/sync-engine/src/browser/{worker-protocol,browser-sqlite-executor,wa-sqlite-worker}.ts`
  - `packages/sync-engine/src/core/{engine-types,engine-lifecycle,memory-replica-store}.ts`
  - `packages/sdk/src/controllers/sync-runtime-coordinator.ts`（新增）、`packages/sdk/src/resources/bootstrap.ts`、`packages/sdk/src/react/{index,sync-provider,realtime,preferences-sync}.ts*`、`packages/sdk/src/react/replica/{replica-fallback,replica-hydrate,replica-hydrate-invalidations,replica-hydrate-lists,replica-cache-sync}.ts`、`packages/sdk/src/react/queries/{documents,outline-tasks,tasks,projects,entities,unified-search}.ts`、`packages/sdk/src/react/sync/{local-first-documents,local-first-document-meta,local-first-daily,local-first-entity-comments}.ts`
- **嵌入式编辑器宿主**：`packages/editor-host/src/{bridge-contract,mobile-editor-host-dispatch}.ts`（同步产出 `apps/mobile/assets/web-dist`）
- **服务端**：`apps/server/src/routes/v1/bootstrap.ts`、`apps/server/src/mcp/coverage.ts`、`apps/server/src/routes/static-spa.ts`、`apps/server/src/app.ts`
- **Web 薄壳**：`apps/web/vite.config.ts`、`apps/web/src/App.tsx`、`apps/web/src/components/{AuthGate.tsx,auth/useAuthOfflineFallback.ts}`、`apps/web/src/router.tsx`、`apps/web/src/router/{AuthenticatedWorkspaceRoot,route-views}.tsx`、`apps/web/src/lib/sync-runtime.ts`、`apps/web/src/features/sync/WebSyncProvider.tsx`、`apps/web/src/features/shell/preferences/PreferencesServerSyncWorker.tsx`、`apps/web/src/features/tasks/hooks/useTasksListModel.ts`、`apps/web/src/pages/TrashPage.tsx`、`apps/web/src/features/docs/{DocumentDetailView,useDocumentSecondaryQueries}.ts*`、`apps/web/src/components/command-palette/{useCommandPaletteState,useCommandPaletteSearch,command-filters}.ts`
- **Mobile 薄壳**：`apps/mobile/app/{_layout,doc/[docId]}.tsx`、`apps/mobile/src/api/{mobile-client-factory,mobile-http-transport,offline-sync-controller}.ts`、`apps/mobile/src/storage/{sync-sqlite-store,sync-sqlite-helpers}.ts`、`apps/mobile/src/providers/MobileSdkSyncProvider.tsx`、`apps/mobile/src/components/native/MobileRow.tsx`、`apps/mobile/src/features/{library/{LibraryDocumentsList,LibraryDocumentRow},inbox/{InboxTriageList,InboxTriageRow},search/{SearchResultsBody,SearchResultRow,useMobileUnifiedSearch}}.ts*`、`apps/mobile/src/editor/{useDocumentDetailController,useDocumentQueriesAndSync,EditorCanvasPool,EditorCanvasWebView,DocumentCanvasSurface}.tsx*`
- **测试与门禁**：`packages/sync-engine` 单测与 Worker/SQLite 集成测试、`verify-sync-protocol`（TLC）、`packages/sdk` React/Sync/Replica 回归与完整高阈值变异测试靶标、服务端 `/api/v1/session/boot`（含 `coverage.ts` 与 Sidecar）与静态预压缩/后验 ETag 测试、客户端前后量化性能基准门禁（Task 5.3）、全量 `check:static`、`lint`、`typecheck`、`test:coverage`、`test:mutation`、独占 `perf-1000-docs.test.ts`、`prepare:mobile-editor && verify:mobile-editor`、Playwright E2E 与 `verify-inkade`。
