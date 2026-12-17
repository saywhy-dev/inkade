# Proposal

## Why

在 Inkade 的多层协作（Server REST 路由、`@inkade/sdk` 客户端资源、`@inkade/core/mcp` 工具与 DB/Sync 映射层）中，尽管全局开启了 `strict: true` 与 `exactOptionalPropertyTypes: true`，仍反复出现“接口/字段在某端已修或已加，另一端静默漏传或各自实现分叉”的漂移问题：
- **REST ↔ SDK ↔ MCP 契约断链**：`apps/server/src/routes/v1/entity-comments.ts:26-33` 与 `packages/sdk/src/resources/entity-comments.ts:21-27` 与 MCP `manage_comment` 各自维护一套请求结构；`packages/sdk/src/resources/threads.ts:43-45` 的 `cancel` 行内参数已实际漏掉服务端支持的 `reason` 与 `force`；
- **隐藏 `?` 上下文参数与重复 Mapper 静默丢数据**：`packages/db/src/repositories/sqlite/mappers/assets.ts:43-46` 的 `mapAttachmentRow(row, derivative?)` 在 `attachment-ops.ts`（4 处）、`entity-attachment-ops.ts`（1 处）与 `sync-hydrate-documents.ts`（2 处）共 **7 处调用** 被漏传导致 `extractionStatus`/`extractedText` 静默丢失；`packages/db/src/repositories/sqlite/mappers/automation.ts:62-65` 的 `mapThreadBindingRow` 曾因 `tokenScopeSummaries?` 漏传导致 Sync Pull 缺失作用域摘要；`mapOutlineNodeRow` 在 `mappers/documents.ts` 与 `mappers/entities.ts` 存在两份不兼容实现且 `sync-hydrate-*.ts` 私造了多份重复映射；
- **Service 多旁路漏调**：`apps/server/src/services/wake/binding-ops.ts:271-282` 的 `approveBindingOp` 切回 `running` 未包裹事务并漏调 `promoteDelegatedTaskToStartedInTx`，`apps/server/src/services/entity-comment-service.ts:699-705` 的 `dispatchCommentToAgent` 绕过内联 blob 对账。

结合行业调研与本仓体积/架构约束（Hono `hc<AppType>` 在 `4.13.x` 深层嵌套类型实例化 18× 膨胀且违背 `packages/*` 禁引用 `apps/*`；`ts-rest` 已停更；最新构建的 `apps/clipper/dist/chrome/background.js` 已达 `1,144.3 KB`，距 `1250 KB` 上限仅剩 `105.7 KB` 裕量，绝不能将 `462.3 KB` 的 Zod 运行时注入 SDK），本变更**在 `perf/isomorphic-w1-w4`（已合并 `main` Phase 0–4）合回 `main` 并清理既有工作树杂项后**，采用 **“零 Zod 纯描述符 `@inkade/core/contracts` + 服务端专用 `@inkade/core/validators` 分层 + 四类路由分级契约守卫 + DB/Service 单入口与去 `?` 收口”**，把跨端参数与映射漂移前移到 `typecheck`、ESLint 与自动化契约测试拦截。

## What Changes

- **零 Zod 运行时的纯契约描述符（`@inkade/core/contracts`）与服务端校验器（`@inkade/core/validators`）分层**：
  - 在 `@inkade/core` 中拆出两个职责正交的子入口：
    1. `@inkade/core/contracts`：导出 **零 Zod 运行时构造函数** 的 `EndpointDescriptor<Method, Path, ReqParams, ReqQuery, ReqBody, ResWire, Statuses>`、纯类型 `ClientInput`（基于无 `coerce`/`preprocess` 定义或 `z.input` 纯类型推导，禁止用 `z.infer` 把 `.default()` 变成客户端必填，并修复 `packages/sdk/src/query-keys.ts` 中 `Partial<Parsed*>` 与 `exactOptionalPropertyTypes: true` 的冲突）；
    2. `@inkade/core/validators`：集中存放全仓跨域 REST 路由的 Zod 请求校验器（拆分 `ClientQueryInput` 与服务端 `HttpQueryCoercionSchema`），仅由 `apps/server` 与契约对称测试引用，彻底避免把 Zod 运行时打包进 `packages/sdk/src/client.ts`、`apps/clipper/dist/chrome/background.js` 或 `@inkade/core/{clipper-lite,protocol-lite}`。
- **全仓 39 个 `routes/v1/` 非测试文件（37 个路由模块，13 文件内含 29 处局部 `z.object`）分级收口 + `packages/sdk/src/resources/*.ts` 无重复类型迁移**：
  - 盘点并分级收口全部 37 个 `apps/server/src/routes/v1/*.ts` 路由模块（含 29 处局部 `z.object`、`.extend`/`.partial`/`.omit` 衍生体及 `parseOptionalJsonBody + .safeParse` 分支，以及 `W2 2.5` 新增的 `GET /api/v1/session/boot`）为四类：`json_contract`、`stream_with_json_input`（如 `/ask`、`/ai/rewrite/stream`、`/calendar/feed.ics`、`/documents/:id/export`、`/public/*`、`/pdf-assets/:assetId/file`）、`multipart_or_binary`（含双模上传、裸字节块流）与 `internal_or_auth_or_probe`（跳过 `/api/auth/*` Better Auth、`/mcp`、`/events`、SPA 与 `/internal/shutdown`）。
  - 在 `packages/sdk/src/http-transport.ts` 新增零 Zod 的 `requestContract(descriptor, input)`，升级 `buildQuery` 支持 `readonly string[]`（统一收口 `objects.ts` 自定义 `queryString`），保留 SDK 业务解包/派生封装（如 `unwrapTask`、`feedUrl`）；将既有 `packages/core/src/contracts.ts`（含 `SessionBootResponse` 等共享纯类型）平滑演进为 `packages/core/src/contracts/` 并删除 SDK 资源层所有与共享契约重叠的手写 `*Input`、`*Query`/`*Filter`（`query-keys.ts`）与行内请求对象类型（同步补全 `threads.ts` `cancel` 缺失的 `reason`/`force` 等）。
- **三端契约对称守卫 + `inkade-arch/*` ESLint 硬门禁 + 包体/插桩/变异门禁**：
  - 升级 `apps/server/src/mcp/drift-guard.test.ts` 并新增 `apps/server/src/routes/v1/contract-parity.test.ts`：动态扫描 `createInkadeApp().routes`，断言每个 `/api/v1/*` 端点均登记在上述四类契约清单之一（`stream_with_json_input` 仍校验输入契约），并验证 `REST_ROUTE_MCP_COVERAGE` 映射中共享字段（`mentionBindingId`、`bridgeSessionId`、控制参数等）键集对称；
  - 新增 `inkade-arch/*` 规则禁止 `routes/v1/**`（白名单外）私造跨域 Zod Schema、禁止 `sdk/src/resources/**` 手写重复请求接口/行内请求对象/重复 `*Filter`；
  - 补全 `packages/core/src/contracts/**` 与 `validators/**` 100% 单测插桩（守护 `check:coverage` `minInstrumentedFilePct: 100`）、清理迁移后多余导出（守护 `check:knip` `deadExports: 0`）、验证 `scripts/run-mutation-tests.ts`（含最新合并新增的 21 个同构性能变异靶标），并用无 `external` 的 `Bun.build` 测试锁定 `client.ts` 零 `_zod` 与 Clipper `background.js <= 1250 KB`。
- **DB Mapper 去 `?` 化 / 合并重复映射 + Service 旁路收敛 + `sdk/src/react` 可选上下文审计**：
  - 将 `packages/db/src/repositories/sqlite/mappers/*.ts` 已核实的 5 个核心函数（`mapThreadBindingRow`、`mapAttachmentRow`、`mapDocumentAssetRow`、`mapDocumentSummaryRow`、`mapDocumentRow`）改为显式必填上下文参数（允许 `| null`），一次性修复 `mapAttachmentRow` 7 处漏传 `derivative` 导致的现网静默退化；合并 `mappers/documents.ts` 与 `mappers/entities.ts` 分叉的双份 `mapOutlineNodeRow` 并收口 `sync-hydrate-{documents,work,metadata}.ts` 重复映射；
  - 收口 `approveBindingOp`（补 `runInTx` + `promoteDelegatedTaskToStartedInTx`）、统一 `thread-binding-service.ts` 各入口促进规则、补齐 `dispatchCommentToAgent` 内联 blob 对账，并审计 `packages/sdk/src/react/mutations/*.ts`（如 `targetType?`/`targetId?`）使缓存失效上下文显式化。

### Wave Dependencies & Boundaries

- **前置阻塞（Hard Prerequisite — 暂不启动执行）**：主线 `phase0–4` 已落地 `main`（`e634c76d`），`isomorphic-web-mobile-perf-w1-w4` 已在 `perf/isomorphic-w1-w4`（`2d349411`）合并 `e634c76d` 并归档；**仅需等待 `perf/isomorphic-w1-w4` 最终合回 `main` 且清理 `main` 工作树既有 `openspec/` 杂项后即可随时启动**（未启动的 `wave4-*` OpenSpec 不作为阻塞门槛，若后续并行仅需与 `wave4-open-object-knowledge-workflows` 在 `objects.ts` 上错开合并顺序）。（注：`AuthEmailSignInInput` 属 Better Auth `/api/auth/*` 透传，不纳入 `routes/v1/` 收口范围。）
- **Explicit Non-Goals & Forbidden Touch Zones**：
  - **坚决不引入 Hono `hc<AppType>`、`ts-rest` 或 beta 期第三方 RPC 框架**。
  - **不改变既有 REST 外部 URL、HTTP 状态码、Wire JSON 格式、MCP 40 工具契约或 Sync V3 线协议**。
  - **绝不向 `@inkade/core/clipper-lite`、`@inkade/core/protocol-lite`、`packages/sdk/src/client.ts` 或 `http-transport.ts` 注入 Zod 运行时构造函数**。

## Capabilities

### New Capabilities

- `contract-ssot-and-parity-guards`: 定义零 Zod 运行时的 `@inkade/core/contracts` 描述符与 `@inkade/core/validators` 分层体系、Typed Client Input 与 Server Wire Query Parser 分离、分级四类路由契约绑定与三端对称守卫测试、静态防重复门禁，以及 DB Mapper 显式必传上下文与 Service 单入口约束。

### Modified Capabilities

- （无 — 本变更不改变既有的对外产品功能行为，仅通过契约收口、缺陷修补与静态/契约守卫保障既有能力零漂移。）

## Impact

- **契约与校验层（`packages/core`）**：`packages/core/package.json`（新增 `./contracts`、`./validators` 导出）、将现有 `packages/core/src/contracts.ts`（含 `SessionBoot*`）演进为 `packages/core/src/contracts/**`、新增 `packages/core/src/validators/**`、下沉 `isCustomEntityType` 脱离 Zod 文件以净空 `object-replica.ts` → `controllers/` 链路。
- **服务端路由与守卫（`apps/server`）**：`apps/server/src/routes/contract-route.ts`、`apps/server/src/routes/v1/*.ts`（37 文件按四类分级收敛）、`apps/server/src/routes/v1/contract-parity.test.ts`、`apps/server/src/mcp/drift-guard.test.ts`、`apps/server/src/services/wake/binding-ops.ts`、`apps/server/src/services/thread-binding-service.ts`、`apps/server/src/services/entity-comment-service.ts`。
- **客户端 SDK（`packages/sdk`）**：`packages/sdk/src/http-transport.ts`、`packages/sdk/src/query-keys.ts`、`packages/sdk/src/resources/*.ts`、`packages/sdk/src/react/mutations/{entities,documents}.ts`、`packages/sdk/src/errors.test.ts`（增加无 `external` 的 `_zod` 零注入验证）。
- **数据库映射与同步水合（`packages/db`）**：`packages/db/src/repositories/sqlite/mappers/{automation,assets,documents,entities}.ts`、`packages/db/src/repositories/sqlite/stores/blob/{attachment-ops,entity-attachment-ops}.ts`、`packages/db/src/repositories/sqlite/sync-hydrate-{documents,work,metadata}.ts`。
- **静态门禁与构建脚本（`scripts/`）**：`scripts/eslint-plugins/architecture/**`、`scripts/eslint-plugin-inkade-architecture.test.ts`、`scripts/check-coverage-ratchet.ts` / `scripts/run-mutation-tests.ts`、`bun run check:static`（含 `check:knip`、`check:deps`、`check:artifacts` Clipper 预算）、uncached `bun run lint`、`bun run typecheck`、`bun run test`、`bun run test:coverage` 与 `verify-inkade`。
