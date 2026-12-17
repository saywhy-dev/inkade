# Design

## Context

详见 `proposal.md`（Why 与边界约束）。当前 Inkade 服务端 SQLite/Bun 热查询性能已达一线水准（`apps/server/src/perf-1000-docs.test.ts` 实测 1,000 文档下 `getRelatedDocuments` warm p95 `8.42ms`、`getWorkspaceGraph` warm p50 `0.01ms`、`renderPackBySlug` p95 `22.73ms`、`Public Garden 304` p50 `0.83ms`，本地首页 TTFB `1.5ms`），且 Web 与 Mobile 在 `@inkade/core`、`@inkade/sync-engine`、`@inkade/sdk` 与 `@inkade/sdk/react` 层面已共享 ~80% 核心逻辑。隔壁 UI/UX 路线图已将 Phase 0（`375aeea1`）与 Phase 1–4 OpenSpec（`cc520cb0`）提交至 `main`，作为所有并行 worktree 的干净基线 `M0`。

源码核查定位出造成真实点击、出现与请求延迟的 **7 个结构性根因**：

1. **Context 合并引发全树重渲染**：`packages/sdk/src/react/sync-provider.tsx:204,232-261` 将高频变化的 `syncState` 与稳定引用 `engine` / `replicaStore` / `outboxStore` / `rebaseRegistry` 放入同一个 `SyncEngineContext`，且 `SyncReplicaQueryContext`（`replica-fallback.ts:17`）、`unified-search.ts:217`、`preferences-sync.ts:162`、`PreferencesServerSyncWorker.tsx:55`、`useTasksListModel.ts:176-178` 均消费该 Context；`apps/web/src/features/sync/WebSyncProvider.tsx:411-512` 同样在根节点订阅易变 `snapshot` 与 `replicaSnapshot` 并向 16+ 消费方广播。
2. **Web/Mobile 同步协调器分裂导致 Mobile 漏补丁与双重水合**：`apps/web/src/lib/sync-runtime.ts:89-124` 已加入 `isBootstrapping()` 守卫与 `suppressSyncEngineStateInvalidation: true`，但 `apps/mobile/src/api/offline-sync-controller.ts:429-443` 漏掉了这两项防护，且 `apps/mobile/src/providers/MobileSdkSyncProvider.tsx:167-183` 在挂载期额外手动调用一次全库 `hydrateMobileQueryClientFromSession`，与内层 `<SyncEngineProvider>` 叠加触发双重风暴。
3. **O(全库 × 4) 串行 SQLite RPC 水合 + 15 类全表签名扫描**：`packages/sdk/src/react/sync-provider.tsx:122-125` 调用 `hydrateQueryClientFromReplica` 未传 `changedDocumentIds` → `packages/sdk/src/react/replica/replica-hydrate.ts:61-77,153-238` 把全库所有文档纳入 `targetDocIds` 并顺序 `for...of` 对每篇文档发 2–4 次 `await` Worker/Bridge RPC → `packages/sdk/src/react/replica/replica-hydrate-invalidations.ts:132-183` 每轮再全量扫描 15 类非文档表拼装排序签名；叠加 `packages/sync-engine/src/browser/browser-sqlite-executor.ts:108-115` 全局串行单条 `postMessage`（无 `batch` / `tx.batch`）与 `apps/mobile/src/storage/sync-sqlite-store.ts:126-136` 单条桥接调用，直接堵死本地 SQLite 队列。
4. **在线读架构倒挂 + 次级查询过度并发 + Mobile 缺前台实时通道**：`packages/sdk/src/react/replica/replica-fallback.ts:49-73` 在线时永远先打 `fetchRemote()`，`apps/web/src/App.tsx:24` 与 `apps/mobile/src/api/mobile-client-factory.ts:23` 均设为 `staleTime: 15_000`；打开单篇文档时 Web `apps/web/src/features/docs/useDocumentSecondaryQueries.ts:157-209` 并发发出 10–11 个查询、Mobile `apps/mobile/src/editor/useDocumentQueriesAndSync.ts:140-160` 无条件在线直打 `backlinks`、`relatedDocs` **以及拉取全量工作区文档池的 `useInfiniteInkadeDocuments`（`:159`）**；同时 Mobile 尚未接入 `packages/sdk/src/react/realtime.ts` SSE 唤醒，仅依赖 60s `DEFAULT_FALLBACK_PULL_INTERVAL_MS`。
5. **搜索双端割裂与本地 N+1**：Web `apps/web/src/components/command-palette/useCommandPaletteState.ts:45-46` + `command-filters.ts:179-184` 默认 `hybrid` 模式强等 180ms + 远端语义 RTT，本地路径 `useCommandPaletteSearch.ts:67-70` 逐条串行 `await replicaStore.getEntity()`；Mobile `apps/mobile/src/storage/sync-sqlite-helpers.ts:44-72` 同样 N+1 `getEntity`，且 `apps/mobile/src/features/search/useMobileUnifiedSearch.ts:153-167` 无结果时全扫 `document/task/project` 判空。
6. **冷启动串行瀑布、预热规则错配与路由预载空转**：Web `apps/web/src/components/AuthGate.tsx:111-129` 与 `apps/web/src/components/auth/useAuthOfflineFallback.ts:60-86` 严格串行 `/bootstrap` → `/whoami` → 懒载 `AuthenticatedWorkspaceRoot`（还抢跑 `SettingsPage`）→ 懒载路由；`apps/web/vite.config.ts:24-27` 的 `CORE_PREWARM_CHUNK_RE` 显式包含了 `vendor-temporal-` 与 `Settings*`，而 `HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE` 漏排 `vendor-mermaid`（3.13 MB）/ `katex` / `calendar` / `temporal`（注意 `apps/web/index.html` 与 Workbox `globPatterns` **并未**预载 `vendor-markdown`/`vendor-structured`，故不可误排这两者）；`apps/web/src/router.tsx:351-353` 在模块顶层静态创建无 Context 的 router 且 `route-views.tsx:28-89` 用 `React.lazy` 无 `loader` 致 `defaultPreload: "intent"` 空转；`apps/server/src/routes/static-spa.ts:160-204` 每次磁盘 `readFile` + 运行时 `hono/compress()` 且无 `ETag`（且 `isMutableShellFile` 漏了 `prewarm-manifest.json`）。
7. **Mobile 专属点击与认证税**：`apps/mobile/src/editor/EditorCanvasWebView.tsx:273-394` 每次进阅读模式冷启 WebView 并用居中 `ActivityIndicator` 白屏覆盖 500–1500ms（尽管 `apps/mobile/src/components/native/NativeRichTextFallbackBlock.tsx` 已有成熟原生 Markdown 渲染、且 `outline` 已有 `ctrl.outlineNodes`）；`packages/editor-host/src/mobile-editor-host-dispatch.ts:161-218` 在跨文档 `document_update` 时未清空 TipTap 撤销栈、未归零滚动条也未对齐 `mode`，且 `bridge-contract.ts:221-233` 挂载期固定了 `sessionToken`；`apps/mobile/src/api/mobile-client-factory.ts:155-177` 每次 HTTP 请求都 `await getSecureToken()` 穿透 Keychain；`MobileRow.tsx:34-58` 及 3 个列表 Row 尚未透传 `onPressIn`。（注：`apps/mobile/modules/inkade-offline-shell` 的原生 HTTP `bodyBase64` 协议已显式移入 Non-Goals，本轮不动原生模块。）

### Existing Sibling Exemplars (Implementation Waves MUST Copy Verbatim Patterns)

- **认证、Scope 与公共/私有缓存范例**：
  - 服务端 6 口 Scope 与鉴权组合：`apps/server/src/routes/v1/bootstrap.ts:134-137,248-283`（`/bootstrap`、`/whoami`、`/workspace/summary`、含 `serverInstanceId` 与 `Set-Cookie: inkade_session_hint`）、`apps/server/src/auth/principal.ts:183-250`、`apps/server/src/app.ts:560-614`（Sidecar 中间件）及 `apps/server/src/mcp/coverage.ts:141-142`。
  - `If-None-Match` / `ETag` / `304` 规范实现：`apps/server/src/routes/v1/bootstrap.ts:37-70`（`matchesIfNoneMatch` + `buildPublicCachedResponse`）及 `apps/server/src/routes/public-seo-meta.ts:44-167`。
- **无 DOM 跨端 Headless Controller 与世代围栏范例**：
  - `packages/sdk/src/controllers/session-lifecycle.ts` 与 `packages/sdk/src/controllers/object-replica.ts`（受 `tsconfig.react-headless.json` 与 `.dependency-cruiser.cjs` 约束，零 DOM 依赖）。
- **SQLite 事务与单调副本一致性范例**：
  - `packages/sync-engine/src/sqlite/tx.ts`（`runInSqliteTransaction`）、`packages/sync-engine/src/browser/browser-sqlite-executor.ts:238-287`（`txId` 绑定执行器）、`apps/mobile/src/storage/sync-sqlite-store.ts:126-211`（`createExpoStatementExecutor` & `wrapManagedSqliteExecutor`）及 `packages/sync-engine/src/sqlite/replica-store.ts:299-328`（`getEntitiesByKeys` 400 条分片参数化查询）。
- **Mobile Bridge v2 鉴权与原生 Markdown 首帧范例**：
  - `packages/editor-host/src/{bridge-contract,mobile-editor-host-dispatch}.ts` 与 `apps/mobile/src/editor/{EditorCanvasWebView,editor-canvas-handshake}.ts*`。
  - `apps/mobile/src/components/native/{NativeRichTextFallbackBlock,markdown-blocks,MobileRow}.tsx*`。
- **任务乐观更新回滚范例（Phase 3 边界对齐）**：
  - 遵循 `openspec/changes/phase3-tasks-agenda-direct-manipulation-and-sdk-optimism/specs/headless-sdk-lifecycle/spec.md` 的 `onMutate` 乐观快照 + `onError` 回滚范式，仅施用于非任务域，零重复实现。

## Goals / Non-Goals

**Goals:**
- 以 **“每一个点击、每一个出现、每一个请求最精准最快”** 为北极星，把 80%+ 核心提速沉淀到 Web 与 Mobile 共享的纯逻辑层（`@inkade/sync-engine` + `@inkade/sdk` + `@inkade/sdk/react`）。
- 将同步水合复杂度从 `O(全库实体)` 降至 `O(|delta| × activeObservers)`，同时对匹配脏集的非活跃缓存零成本标脏（`refetchType: "none"`），彻底杜绝未挂载路由陈旧读。
- 在线稳态下对 Sync V3 核心同步实体白名单启用 **Replica-First（1–3ms 本地直出）**，配齐 Mobile 前台 SSE + 重连/回前台补拉栅栏，并将 Web/Mobile 文档次级查询（含 Mobile `workspaceDocsQuery`）收口为面板展开懒查。
- 彻底消除 Mobile 进阅读页白屏转圈（兼容 `article` 与 `outlineNodes` 的 0ms 原生首帧 + 同详情栈 WebView 安全复用 + `packages/editor-host` 重置/令牌轮换协议）与每次 HTTP 请求读 Keychain 的固定税。
- 让 Web 的冷启动（单 RTT `/api/v1/session/boot`）、后台预热（保留离线关键 chunk、踢出重型按需包）、路由 `intent` 预载与服务端后验/编码区分静态 304 全部真实生效，并建立可复现的前后量化性能基线门禁（Task 5.3）。

**Non-Goals:**
- 不为刷体积指标而拆碎默认图标包、默认语言包、`vendor-markdown`/`vendor-structured` 或常用弹窗，避免点击出现新的 chunk 加载闪烁或离线白屏。
- **本轮不动 Mobile 原生 HTTP 桥与 JS Base64 传输编码**：`apps/mobile/modules/inkade-offline-shell` 的 `bodyBase64` 契约保留现状，留待后续原生模块专项。
- 不修改 Sync V3 `protocolVersion=3` 线协议、服务端 21 个受保护字段或 D5 协议失配护栏语义。
- 不触碰隔壁 UI/UX Phase 0–4 负责的 `packages/ui` 视觉底盘、FullCalendar 样式、`/threads` & `/connect` 拆除、任务域 `onMutate`（Phase 3）或设置页重组（Phase 4）。

## Decisions

### Decision 1: 拆分 `SyncEngineContext` 与 `WebSyncProvider` 为稳定句柄与易变状态双层 Context（W1）
- **方案**：
  1. 在 `packages/sdk/src/react/sync-provider.tsx` 中将 `SyncEngineContext` 拆为两个独立 Context：
     - `SyncRuntimeHandleContext`：仅承载引用稳定的 `{ engine, replicaStore, outboxStore, rebaseRegistry }`（以及稳定协议恢复回调与 `isRealtimeReplicaFresh` 订阅句柄）；
     - `SyncEngineStateContext`：仅承载 `syncState` 与派生协议失配状态，供 `useSyncEngineState()` / `useSyncProtocolMismatch()` 消费；
     - 一次性迁移 `SyncReplicaQueryContext`（`replica-fallback.ts:17`）及全部 4 处直读 `.syncState` 调用方（`unified-search.ts:217`、`preferences-sync.ts:162`、`PreferencesServerSyncWorker.tsx:55`、`useTasksListModel.ts:176-178`），确保 Clipper/Desktop 等无 Provider 宿主继续零异常回落在线模式。
  2. 将 `apps/web/src/features/sync/WebSyncProvider.tsx` 拆为稳定 `useWebSyncActions()`（动作句柄）与易变 `useWebSyncSnapshot()`（状态快照），让仅调用动作或读取运行时的 16+ Web 组件（`AppShell`、`RightRailManager`、`DocumentDetailView` 等）免于随同步心跳重绘且与 Phase 0/3 合并冲突极小。

### Decision 2: W1 最小止血 → W2 抽取跨端唯一 `SyncRuntimeCoordinator`（W1→W2）
- **方案**：
  - **W1 `1.2`** 仅对 `apps/mobile/src/api/offline-sync-controller.ts` 补齐最小守卫（传入 `suppressSyncEngineStateInvalidation: true` 与 `bootstrapping` 非 `reset` 拦截）并删除 `MobileSdkSyncProvider.tsx:167-183` 重复手动水合，避免在 `2.3` 删除旧胶水前过度写一次性测试返工；
  - **W2 `2.3`** 在 `packages/sdk/src/controllers/sync-runtime-coordinator.ts` 新增零 DOM `SyncRuntimeCoordinator`（符合 `tsconfig.react-headless.json`），收口 `ObjectReplicaController` 实例化、`createObservedReplicaStore` 守卫、`engine.subscribe` 单一监听合并与 `isWriteAllowed` 世代围栏，将 Web `apps/web/src/lib/sync-runtime.ts` 与 Mobile `apps/mobile/src/api/offline-sync-controller.ts` 全部迁入并删除重复胶水与测试，完整契约单测集中在 `SyncRuntimeCoordinator`。

### Decision 3: `createEngineContext` 统一只读代理发射 Delta + Active 更新 + Inactive `refetchType: "none"` 标脏（W2）
- **方案**：
  1. 扩展 `LocalReplicaStore.applyEntriesMonotonic`（`packages/sync-engine/src/types/storage.ts`、`packages/sync-engine/src/sqlite/replica-store.ts` 与 `packages/sync-engine/src/core/memory-replica-store.ts`）返回精确 `{ appliedEntities, deletedEntities }`（包含 `deleteEntityInTx` 已算出的级联子键）。
  2. **单点无漏观测（修复 P0-5）**：不在各 sync phase 散点手动发射，而是在 `packages/sync-engine/src/core/engine-lifecycle.ts:110-182` 的 `createEngineContext` 中对 `ctx.replicaStore` 包一层轻量内部只读观测代理，统一拦截 `applyEntriesMonotonic`、`deleteEntity`、`deleteByRoot`、`clearAll` 及 `selfHealReset` 的实际变更，通过 `engine.subscribeReplicaDelta` 发射 `SyncReplicaDeltaEvent`。单点 100% 覆盖 `pull-apply`、`push-phase`、`bootstrap`、`rebase-replica`、`engine-conflict-resolver`、`engine-dead-letters`、`engine-checksum-phase` 与 `quota-eviction`，且**零改动协议状态机转换（100% TLC 安全）**。
  3. **Active 增量水合 + Inactive 零成本标脏（修复 P0-1）**：改造 `packages/sdk/src/react/sync-provider.tsx` 与 `packages/sdk/src/react/replica/replica-hydrate*.ts`：
     - 50ms 合并窗口内将所有 `SyncReplicaDeltaEvent` 合并成去重 `dirtySet`（按 `entityType` 分桶 + `entityIds` + `reset` 标志）；
     - 对 `queryClient.getQueryCache().findAll({ type: "active" })` 中匹配脏实体类型或精确 ID 的**活跃查询**执行增量本地读回填；
     - 对 `queryClient.getQueryCache().findAll({ type: "inactive" })` 中匹配脏实体类型或精确 ID（或 `reset === true` 全部同步缓存）的**非活跃缓存查询**，同步调用 `queryClient.invalidateQueries({ queryKey: q.queryKey, refetchType: "none" })`（仅置脏位，零 SQLite RPC、零 HTTP；用户稍后切回该路由时立即在 `1–3ms` 内重读最新本地 SQLite 副本）；
     - 彻底删除全库文档循环（`collectTargetDocumentIds` / `hydrateDocumentDetailsFromReplica` 串行循环）与 `collectChangedNonDocEntityTypes` 15 类全表签名扫描。

### Decision 4: 顶层 `executor.batch` vs 事务内不嵌套 `tx.batch` + 单 SQL FTS5 规范投影（W2）
- **方案**：
  1. **防嵌套事务死锁的双层 `batch` 语义（修复 P0-2）**：在 `packages/sync-engine/src/types/runtime.ts` 的 `SqliteExecutor`（含事务句柄 `SqliteTransactionExecutor`）新增可选 `batch(statements)`：
     - **顶层 `executor.batch`**：用于无外层事务的独立批处理，自行开启单事务执行整批，遇错回滚；
     - **事务内 `tx.batch`**（Web `createTxBoundExecutor(txId)` 与 Mobile `createExpoStatementExecutor(txn)`）：**严禁**再开事务或重入 `enqueueExclusive` / `withExclusiveTransactionAsync`，仅在调用方既有的活跃 `txId` / `txn` 内顺序执行整批；Web Worker 侧识别 `msg.txId` 后直接路由进 `state.activeTx.enqueueStmt`；
     - Mobile `apps/mobile/src/storage/sync-sqlite-store.ts` 的 `wrapManagedSqliteExecutor` 同步代理 `batch` 并纳入 `trackDbOperation`，防止登出/关库竞态；
     - `SqliteReplicaStore.applyEntriesMonotonic`（运行在 `runInSqliteTransaction` 内）与 `SqliteFtsSearchIndex` 使用 `tx.batch` 将 100 篇文档的 ~500 次单条 RPC 压缩为 2 次往返。
  2. **单 SQL `searchEnriched` 严格投影实体列（修复 P2-1）**：
     - `packages/sync-engine/src/sqlite/fts-search.ts` 新增 `searchEnriched(query, options)`：`FROM local_replica_fts f JOIN local_replica_entities e ON e.entity_key = ('document:' || f.doc_id)`，**所有展示列（`title` / `slug` / `kind` / `excerpt` / `tags` / `spaceId` / `updatedAt`）严格取自 `local_replica_entities` 热列与 `data_json`**（绝不读取 `local_replica_fts` 内的 `augmentTextForSqliteFts` 分词增强文本），`local_replica_fts` 仅用于 `MATCH` 过滤与 `bm25(...)` 排序；SQL 层直接过滤 `e.trashed_at IS NULL AND COALESCE(e.visibility, 'user') != 'system_hidden'` 与可选 `spaceIds`/`kind`/`tag`；
     - 在 `SqliteReplicaStore` 提供 O(1) `hasAnyEntities(entityTypes)`（`SELECT 1 FROM local_replica_entities WHERE entity_type IN (...) LIMIT 1`）彻底替换 `useMobileUnifiedSearch.ts` 全表判空扫描。

### Decision 5: 单 RTT `GET /api/v1/session/boot`（安全/缓存完整对齐）+ 后置静态预压缩与后验 ETag（W2 & W4）
- **方案**：
  1. **`GET /api/v1/session/boot` 安全与全字段对齐（修复 P0-3）**：
     - 在 `apps/server/src/routes/v1/bootstrap.ts` 抽取共享 bootstrap payload helper，确保 `/session/boot` 完整包含 `serverInstanceId`（保障 `computeSyncNamespace` 零偏移）与 `Set-Cookie: inkade_session_hint` 语义，并强制响应头 `Cache-Control: no-store, private` 与 `Vary: Authorization, Cookie, X-Inkade-Workspace`；
     - 注册至 `apps/server/src/mcp/coverage.ts` 并核验 `apps/server/src/app.ts:587` Sidecar 中间件对 `/api/v1/session/boot` 的鉴权放行与 `x-inkade-sidecar-secret` 边界；
     - 完整判别 6 态 `authStatus`：`"authenticated"` | `"unauthenticated"` | `"session_expired"` | `"invalid_token"` | `"token_revoked"` | `"forbidden"`，非 `"authenticated"` 绝不填充私有 `spaces`/`workspaceSummary`；
     - `client.bootstrap.sessionBoot()` 与 Web `AuthGate.tsx`、`useAuthOfflineFallback.ts`、Mobile `apps/mobile/app/_layout.tsx` 统一消费该接口，且当收到 `authStatus === "token_revoked"` 时与 HTTP `401 TOKEN_REVOKED` 等价强制触发 5 步本地物理擦除围栏，绝不降级成离线回退。
  2. **静态预压缩、后验 ETag 与构建顺序（修复 P1-5）**：
     - `.br` / `.gz` 构建期预压缩脚本严格在 `VitePWA` (`injectManifest`) 完成后运行，仅压缩 `apps/web/dist/assets/*.{js,css,wasm,svg}` 并验证 `check:artifacts` 与 `check:web-bundle-budget` 绿灯；
     - `apps/server/src/routes/static-spa.ts` 引入按 `mtimeMs` 校验的有界内存 LRU（上限 64 条 / `<= 16 MiB`），预压缩响应使用编码区分 ETag（如 `"-br"` / `"-gz"`）+ `Content-Encoding` + `Vary: Accept-Encoding`；
     - HTML 响应（含 `/share/:token`、`/site/:slug` 与 `X-Forwarded-Prefix` 动态改写）在**拼装完成最终 HTML 之后**计算后验 ETag 再匹配 `If-None-Match`；`isMutableShellFile` 补齐 `prewarm-manifest.json` 纳入 `Cache-Control: no-cache` + `304`。

### Decision 6: `isRealtimeReplicaFresh` 白名单在线 Replica-First + Mobile 前台 SSE + 文档懒查 + 同构搜索（W2→W3）
- **方案**：
  1. **Mobile 前台 SSE 与补拉完成栅栏（修复 P1-3）**：在 `MobileSdkSyncProvider.tsx` 新增 `MobileForegroundRealtimeBridge`（仅 `AppState === "active"` 且在线时启用 `useInkadeRealtimeSync`，切后台立刻断开；回前台时置 `pendingCatchupPull = true`、携带 `Last-Event-ID` 重连并 `triggerPoke()`，待首轮增量 pull 结算后才清零）；Web `useAppShellLifecycle` SSE 闪断重连同样维护 `pendingCatchupPull` 栅栏；当本地启用 `SyncEngine` 时，`packages/sdk/src/react/realtime.ts` 将 Sync V3 覆盖的实体事件收敛为 `sync.poke` 走 Delta 水合（避免 24-key 粗粒度重复风暴）。
  2. **白名单在线 Replica-First（修复 P0-1 & P1-3）**：
     - 在 `packages/sdk/src/react/replica/replica-fallback.ts` 将 `executeQueryWithReplicaFallback` 一次性迁移为 `executeReplicaFirstQuery`，仅当 `isRealtimeReplicaFresh`（`replicaStore !== null && bootstrapComplete && realtimeConnected && !pendingCatchupPull && !protocolMismatchBlocked`）为真且属于 **Sync V3 核心同步实体白名单**（document / outline / task / project / space / tag / comment）时直出本地 SQLite 并启用动态 `staleTime: Infinity`；
     - 严禁在 `QueryClient.defaultOptions` 静态写死 `staleTime: Infinity`，也严禁 `usePrimeQueryFromReplica` 在 `!bootstrapComplete` 时以 `{ updatedAt: 0 }` 配合 `Infinity` 锁死首次完整拉取；`workspaceSummary`、`calendarEvents`、`backlinks`、`relatedDocuments`、`revisions`、`audit` 保持有限 `staleTime`（`30_000–60_000`）远端读取；权威 `401`/`403`/`404` 绝不回落掩盖。
  3. **文档次级查询双端懒查（修复遗漏 & 对齐 Phase 2）**：
     - **Mobile（W3 先行）**：`useDocumentQueriesAndSync.ts` 将 `backlinksQuery`、`relatedQuery` 与无条件拉取全量工作区文档池的 `workspaceDocsQuery`（`useInfiniteInkadeDocuments`, `:159`）全部按对应 Sheet / 文档选择器展开状态门控；
     - **Web（Phase 2 合入后启动）**：`useDocumentSecondaryQueries.ts` 将 `revisionsQuery`、`allTemplatesQuery`、`shareLinks` 按面板展开门控；`bridgeSessionsQuery` 对齐 Phase 1/2 `InspectorAnnotationsTab` `@agent` 在线状态检测需求（保持 Inspector 展开或全局轻量订阅可用，不破坏无弹窗前置判断）。
  4. **双端统一两阶段搜索 `useInstantHybridSearch`（修复 P2-3）**：在 `packages/sdk/src/react/queries/unified-search.ts` 统一支持 `keyword`、`hybrid`、`semantic` 远端模式，本地首帧走单 SQL `searchEnriched` + 本地 task/project，远端走 `150ms` debounce + `AbortSignal` + `mergeUnifiedSearchHits`，保留 `activeSearchIdentity` 隔离与单次降级 Toast 去重，并删除 Web `command-filters.ts` 与 Mobile `sync-sqlite-helpers.ts` N+1 循环及全表判空。

### Decision 7: 非任务域同步 `onMutate` + `WeakMap` 共享 ID 乐观闭环（W3）
- **方案（修复 P1-4）**：
  - 将 `packages/sdk/src/react/sync/{local-first-document-meta,local-first-documents,local-first-daily,local-first-entity-comments}.ts` 的乐观更新前移至同步 `onMutate` + `onError` 回滚；
  - 使用 `WeakMap<VariablesObj, { id, nowIso }>` 在 `onMutate` 与 `mutationFn` 之间共享确定性客户端 ID 与时间戳，彻底消除 TanStack Query v5 不向 `mutationFn` 传 `onMutate` 返回值引发的 ID 裂脑；
  - 列表页元数据操作仅在 `documents` / `infinite-documents` 缓存中原地修补 `DocumentSummary`，绝不拿残缺摘要写入未缓存的 `inkadeQueryKeys.document(id)`；
  - `dailyAppend` 若未命中 `dailyOutline(date)` 缓存则优雅降级由 `mutationFn` 读库计算 `orderKey`；`local-first-entity-comments.ts` 严格对齐 Phase 1 `createComment` 失效 `mentionBindingId` 降级保留文案契约。

### Decision 8: Web 预热勘误 + Router Context 注入 & Mobile 0ms 原生首帧 + 同栈安全复用（W1 & W4）
- **方案**：
  1. **Web 预热规则勘误（修复 P1-2）与真 `intent` 预载（修复 P2-2）**：
     - `apps/web/vite.config.ts:24-27`：从 `CORE_PREWARM_CHUNK_RE` 删除 `vendor-temporal-` 与 `Settings*`，在 `HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE` 排除 `vendor-(?:mermaid|katex|calendar|temporal)`，**保留** `vendor-markdown` / `vendor-structured`（保障离线阅读/编辑不白屏）；移除 `AuthenticatedWorkspaceRoot.tsx:12-22` 抢跑 `SettingsPage`。
     - **待 Phase 2 物理删除 `/threads` 与 `/connect` 后启动 `4.2`**：在 `apps/web/src/App.tsx` 通过 `<RouterProvider context={{ queryClient, getReplicaStore }} />` 注入 Router Context，将最新主路由（`/daily`、`/tasks`、`/library`、`/inbox`、`/projects`、`/spaces/$spaceId`、`/docs/$docId`）迁移至 TanStack Router 原生 `.lazy()` + 本地副本预热 `loader`（同步运行时未就绪或参数无效时静默 noop）。
  2. **Mobile 0ms 原生首帧（兼容大纲与深链）+ 同栈复用 + `editor-host` 重置协议（修复 P0-4 & P1-6）**：
     - **0ms 原生阅读首帧**：`DocumentCanvasSurface.tsx` + `EditorCanvasWebView.tsx` 在 `mode === "read"` 且 `!canvasReady` 时，`article`/`clip` 渲染 `NativeRichTextFallbackBlock`，`outline` 渲染基于 `ctrl.outlineNodes` 的原生缩进预览行；遇到 `?nodeId=` / `?commentId=` 深链锚点或直达 `"edit"` 模式时改用轻量锚点/编辑过渡卡，避免就绪后剧烈跳滚；
     - **同详情栈受控 WebView 复用（放弃跨 `router.back()` 栈悬浮覆盖）**：`EditorCanvasPool.tsx` 仅复用同详情栈内跳转（如双链 `docA -> docB`），不跨栈悬浮遮挡原生手势与顶栏；
     - **`packages/editor-host` 补齐切换与令牌协议**：在 `packages/editor-host/src/{bridge-contract,mobile-editor-host-dispatch}.ts` 补齐跨文档 `document_update` 时清空 TipTap Undo 历史、`scrollTo(0, 0)`、同步 `mode`，并新增经旧令牌鉴权后才能执行的 `rotate_session_token` 指令（绝不静默替换挂载期固定的 `sessionToken`）；同步执行 `prepare:mobile-editor && verify:mobile-editor` 更新 `apps/mobile/assets/web-dist`；切后台/切工作区/登出/`401 TOKEN_REVOKED` 立即强制销毁；
     - **列表按压预热 + 凭证内存缓存 + 转场让帧**：在 `MobileRow.tsx` 及 `LibraryDocumentRow` / `SearchResultRow`（`InboxTriageRow` 待 Phase 2 收口）透传 `onPressIn` 触发本地副本预热；在 `mobile-client-factory.ts` 增加按 `lifecycleGeneration + connectionKey` 索引的内存 Token 缓存；在 `MobileSdkSyncProvider` 注入 `InteractionManager.runAfterInteractions` 让帧。

### Decision 9: 四道机械防腐蚀门禁（防止未来写歪退化成两套）（W2–W4 & `AGENTS.md`）
- **方案**：在零兼容物理删除旧分支的基础上，补齐 4 道本地与 CI 强制执行的机械护栏，让后续新功能天然沿唯一同构架构演进：
  1. **`.dependency-cruiser.cjs` 协调器单入口铁律（W2 `2.3`）**：新增 `apps-sync-via-runtime-coordinator` 规则，禁止 `apps/web` 与 `apps/mobile` 直接 import `packages/sdk/src/controllers/object-replica.ts`（`ObjectReplicaController`）绕开 `SyncRuntimeCoordinator` 手写双端同步胶水。
  2. **TS 穷举注册表单一事实源（W2 `2.3` → W3 `3.1`）**：在 `packages/sdk/src/react/replica/` 新增统一实体配置表（`SYNCED_ENTITY_CACHE_REGISTRY satisfies Record<ReplicaFirstSyncedEntityType, ...>`），同时驱动在线 Replica-First 白名单、Delta 脏集路由与 `queryKey` 映射；未来新增同步实体时漏配即触发 TypeScript 编译报错。
  3. **ESLint `inkade-arch/*` 性能防回退规则（W3 `3.3` & W4 `4.2`）**：在既有 `inkade-arch` 插件与 `eslint.config.mjs` 中新增静态规则，禁止：(a) `apps/{web,mobile}` 手写 `searchIndex.search` + `getEntity` N+1 搜索循环；(b) `apps/mobile` 除 `mobile-client-factory.ts` 与凭证模块外在请求热路径直接调用 `getSecureToken()`；(c) `apps/web/src/router/**` 引入 `React.lazy` / `lazyNamed` 包装破坏 `intent` 预载。
  4. **常驻性能预算回归测试 + `AGENTS.md` 施工规范固化（Task `5.3`）**：将 1,000 文档增量水合 RPC 上限、100 篇批写 `<= 4` RPC、`searchEnriched` 零 N+1 与 p95、冷启动 `<= 1` 请求、进文档 `0` 非展开次级请求与 `prewarm-manifest.json` 禁用 chunk 清单全部固化为常驻测试文件纳入 `bun run test`，并将这 4 条同构架构约束写入 `AGENTS.md`。

## Parallel Worktree Scheduling & Phase 0–4 Alignment

基于已提交的 `main` 基线 `M0`（`375aeea1` Phase 0 + `cc520cb0` Phase 1–4 OpenSpec），按与 Phase 1–4 的文件与语义冲突矩阵分 3 批推进：

1. **第一批立即双 worktree 并行（与 Phase 1–4 零冲突或仅极小局部合并）**：
   - `wt-perf-w1-static`（from `M0`）：**W1 `1.1–1.4` + W4 `4.1`**（服务端静态预压缩/LRU/后验 ETag 完全解耦，提前至第一批并行），完成后率先合回 `main`（`M_W1`）。注：`1.1` 与 Phase 3 仅交叠 `useTasksListModel.ts` 一处 hook。
   - `wt-perf-w2-sqlite`（from `M0`）：**W2 `2.1` + `2.2`（含 TLC）** 与 Phase 1/2 彻底零重叠，可与 `wt-perf-w1-static` 同日双开；待 `M_W1` 合回后 rebase `main` 接续完成 **`2.3` + `2.4` + `2.5`** 并合回 `main`（`M_W2`；与 Phase 2 仅 `apps/mobile/app/_layout.tsx` 错行、与 Phase 3 仅 `replica-cache-sync.ts` 相邻函数）。
2. **第二批汇合（`M_W2` + Phase 1 就绪后）**：
   - `wt-perf-w3`：**W3 `3.1` + `3.2`（仅 Mobile 侧）+ `3.3` + `3.4` + W4 `4.3`（原生阅读首帧 + `editor-host` 重置/轮换 + `Library`/`Search` `onPressIn` + `InteractionManager`）**，完成后合回 `main`。
3. **第三批解锁（隔壁 Phase 2 合回 `main` 解除 `/threads`、Inspector 与 Inbox 阻塞后）**：
   - `wt-perf-w4-web`：**W4 `4.2`（Web 最新路由树 `.lazy()` + `loader` + `App.tsx` Context）+ W3 `3.2`（Web 侧对齐新 Inspector / `@agent`）+ W4 `4.3`（`InboxTriageList`/`InboxTriageRow` `onPressIn`）**。
4. **终验汇合**：Task `5.1` 独立强模型 Diff Review + `5.2` 全量门禁（含补全后的全部高阈值变异测试靶标与 TLC）+ `5.3` 客户端前后量化性能基线对照。

## Risks / Trade-offs

- **[Risk] 在线 Replica-First `staleTime: Infinity` 与 Active-Only 水合导致未挂载路由永久陈旧或重连间隙读脏**
  → **Mitigation**：Delta 水合对匹配脏集的 **inactive cached queries** 一律执行 `invalidateQueries({ refetchType: "none" })`（零 RPC/HTTP 标脏）；`staleTime: Infinity` 仅在 `isRealtimeReplicaFresh`（包含重连/回前台首轮补拉完成栅栏）且命中 Sync V3 核心实体白名单时动态生效，禁止在 `!bootstrapComplete` 时用 `{ updatedAt: 0 }` 锁死缓存。
- **[Risk] `SqliteExecutor.batch` 在 `runInSqliteTransaction` 内嵌套调用导致 Web `enqueueExclusive` 或 Mobile `withExclusiveTransactionAsync` 死锁**
  → **Mitigation**：明确区分顶层 `executor.batch`（自开单事务）与活跃事务句柄 `tx.batch`（复用 `txId` / `txn`、严禁二次开事务或重入独占锁）；`wrapManagedSqliteExecutor` 同步代理 `batch` 纳入关库追踪。
- **[Risk] `SyncEngine` Delta 漏监听非 Pull 副本写通道（rebase / conflict / dead-letter / checksum / quota）**
  → **Mitigation**：在 `engine-lifecycle.ts` `createEngineContext` 单点包装 `ctx.replicaStore` 只读观测代理，100% 覆盖所有写删路径且零改动 Sync V3 状态机转换，验收必过 `verify-sync-protocol`（TLC）。
- **[Risk] `GET /api/v1/session/boot` 破坏同步命名空间、`TOKEN_REVOKED` 硬擦除或公网反代缓存隔离**
  → **Mitigation**：复用 `bootstrap.ts` 共享 helper 完整保留 `serverInstanceId` 与 `inkade_session_hint`，强制 `Cache-Control: no-store, private` + `Vary`，判别 6 态 `authStatus`，对齐 `app.ts:587` Sidecar 与 `mcp/coverage.ts`，并在 Web/Mobile 客户端将 `"token_revoked"` 与 `401 TOKEN_REVOKED` 等价触发 5 步物理擦除。
- **[Risk] Mobile WebView 热复用跨栈不可行或切换时 `sessionToken`/历史/滚动污染**
  → **Mitigation**：主路径依赖 0ms 原生首帧（兼容 `article` + `outlineNodes`、避让深链锚点），热复用收敛为同详情栈内切换；在 `packages/editor-host` 补齐清空 Undo 历史、滚动归零、`mode` 同步与旧令牌鉴权 `rotate_session_token`，切后台/切工作区/登出/`401` 立刻销毁。
- **[Risk] `static-spa.ts` 预压缩与动态改写 HTML 导致旧 SEO/错 `<base href>` 304 或破坏 `VitePWA`/`check:artifacts`**
  → **Mitigation**：HTML 先做 `reqPrefix + seoMeta` 拼装再算后验 ETag；预压缩资产使用编码区分 ETag（`-br`/`-gz`）与 `mtimeMs` 校验，且预压缩脚本严格在 `VitePWA` 之后运行并通过 `check:artifacts` / `check:web-bundle-budget`。

## Migration Plan

1. **零兼容一次性收口**：
   - W1 直接拆分 `SyncEngineContext` / `WebSyncProvider` 并迁移全部 `.syncState` 消费方（`1.2` 对 `offline-sync-controller.ts` 仅最小化守卫免返工）；同步完成 `4.1` 静态预压缩与后验 ETag。
   - W2 在 `2.1` 落地 `executor.batch`/`tx.batch` + `searchEnriched` + `hasAnyEntities`，`2.2` 在 `createEngineContext` 落地单点 Delta 代理并过 TLC，`2.3` 抽出 `SyncRuntimeCoordinator` 后删除 Web/Mobile 重复胶水与 15 表全量签名扫描。
   - W3 将 Web/Mobile 搜索收口至 `useInstantHybridSearch` 并删除双端 N+1 `getEntity` 与全表判空；将 `executeQueryWithReplicaFallback` 一次性迁移为 `executeReplicaFirstQuery`。
   - W4 在 Phase 2 收口后迁移 `apps/web/src/router.tsx` / `route-views.tsx` 至原生 `.lazy()` + `loader` + `App.tsx` Router Context，并同步更新 `packages/editor-host/dist` → `apps/mobile/assets/web-dist`。
2. **回滚策略**：各波次与 worktree 独立可测可提交（局部 git commit）；在线 Replica-First 可通过单一 `isRealtimeReplicaFresh` 门控回退至远端校验而不影响 W1/W2 的双 Context、Batch SQLite 与 Delta 水合收益。
