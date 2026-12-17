# Design

## Context

Inkade 已在 `tsconfig.base.json` 启用 `"strict": true`、`"noUncheckedIndexedAccess": true` 与 `"exactOptionalPropertyTypes": true`，并建有 `coverage.ts` 与 `drift-guard.test.ts`。但在源码级审查（基于独立只读架构与 Phase 1 评审）中，仍暴露出以下真实隐患与工程约束：

1. **Zod v4 `z.infer` vs `z.input` 与 `z.coerce`/`exactOptionalPropertyTypes` 陷阱**：
   - 在 Zod v4（`zod@4.6.7`）中，`z.infer<T>` 是 `z.output<T>` 别名，会将 `.default(...)`（如 `tasks.ts:46-49` `completed: z.boolean().default(true)`）从“可省输入”变成“必填输出”；`query-keys.ts:72-86` 对 `z.infer` 产物套 `Partial<Parsed*>` 会在 `exactOptionalPropertyTypes: true` 下与 `.default()` 触发 `TS2375`。
   - 路由大量使用的 `z.coerce.number()` 与 `z.preprocess()`（如 `objects.ts:20-39`、`route-queries.ts:51-120`）在 `z.input` 下全部退化为 `unknown`；而 `calendar.ts:197-200` 的 `z.enum(["true", "false"])` 与 SDK 布尔参数类型也不一致。
2. **Clipper `background.js` 包体红线与 SDK 零 Zod 运行时保护**：
   - 现役 `packages/sdk/src/resources/*.ts`（31 个文件，仅 `admin-export.ts` 有 1 个常量导入）几乎 100% 仅用 `import type`，使 `client.ts` 仅 `56.8 KB`、`http-transport.ts` 仅 `3.5 KB`（零 `_zod`）。而最新构建产物 `apps/clipper/dist/chrome/background.js` 已达 `1,171,724 B`（`1,144.3 KB`，距离 `verify-bundles.ts:34` `1250 KB` 上限仅剩 **`105.7 KB`**），单独压缩后的 `zod@4.6.7` 即达 `462.3 KB`。若让 SDK `requestContract` 传入携带 `z.object(...)` 实例的运行时契约对象，Rollup/Bun 将无法 tree-shake 并直接击穿 Clipper 体积红线。
3. **39 个路由非测试文件（37 个路由模块）与多样化 HTTP 协议形态**：
   - `apps/server/src/routes/v1/` 共有 39 个非测试 `.ts` 文件（37 个路由注册文件 + `write-command.ts` / `audit-middleware.ts`，260+ 端点），除 13 个文件内含 **29 处**局部 `z.object` 外，还存在链式 `.extend`/`.partial`/`.omit`（`attachments.ts`、`admin.ts`、`entity-links.ts`、`task-tracking.ts`）、`parseOptionalJsonBody + .safeParse`（`admin.ts`、`briefings.ts`、`documents.ts`、`ingest-feeds-webhooks.ts`）、`W2 2.5` 新增的 `GET /api/v1/session/boot`（`bootstrap.ts:231`）、带 JSON 输入的 SSE/ICS/文件流、双模上传、`sync/blobs/:sha256/chunks/:index` 裸字节流、条件 `200`/`201`、`Set-Cookie`/自定义响应头，以及 Better Auth `/api/auth/*`（非 `routes/v1/`）。
   - SDK 侧除 `*Input` 接口外，还存在已真实漂移的行内对象类型（`packages/sdk/src/resources/threads.ts:44-47` `cancel` 漏 `reason`/`force`，`tasks.ts`、`documents.ts`）及 8 个 `*Filter`/`*Query`/`*Params` 类型。
4. **DB Mapper 实锤漏传、双份分叉与 Service 多旁路漏口**：
   - `packages/db/src/repositories/sqlite/mappers/` 共有 5 个函数带 `?` 上下文参数：`mapThreadBindingRow`（`tokenScopeSummaries?`）、`mapAttachmentRow`（`derivative?` —— 已在 `attachment-ops.ts:268,279,303,392` 4 处、`entity-attachment-ops.ts:343` 1 处与 `sync-hydrate-documents.ts:284,296` 2 处共 **7 处漏传导致 `extractionStatus`/`extractedText` 静默丢失**）、`mapDocumentAssetRow`（`att?`）、`mapDocumentSummaryRow` 与 `mapDocumentRow`（`triage?`）。
   - `mapOutlineNodeRow` 在 `mappers/documents.ts:73-102` 与 `mappers/entities.ts:316-341` 存在两份不兼容实现，`sync-hydrate-{documents,work,metadata}.ts` 另造了多份重复映射；Service 层 `approveBindingOp` 审批切回 `running` 未包裹事务且漏调 `promoteDelegatedTaskToStartedInTx`，`dispatchCommentToAgent` 漏掉内联 blob 对账，且 `sdk/src/react/mutations/{entities,documents}.ts` 存在影响精准失效缓存的 `?` 上下文参数。

### Existing Sibling Exemplars (Implementation MUST Reuse Verified Patterns)

- **`Input = z.input<...>` vs `Parsed* = z.infer<...>` 双类型导出范式**：`packages/core/src/types/entity-comment.ts:140-141`
- **模块化 REST 写漏斗与 Zod 校验**：`apps/server/src/routes/v1/write-command.ts:57-72`、`apps/server/src/routes/validation.ts:12-50`
- **动态扫描 `app.routes` 的覆盖守卫**：`apps/server/src/mcp/coverage.ts:137-415`、`apps/server/src/mcp/drift-guard.test.ts`
- **零 Zod 轻子入口预算守卫**：`packages/core/src/clipper-lite.ts`、`packages/core/src/protocol-lite.ts`、`apps/clipper/scripts/verify-bundles.ts:34-56`

## Goals / Non-Goals

**Goals:**
- 以 **“零 Zod 运行时描述符 `@inkade/core/contracts` + 服务端专用 `@inkade/core/validators`”** 解耦跨端静态类型约束与服务端校验，彻底消除双份手写请求/响应类型与漏字段漂移，同时保持 `client.ts` 与 Clipper `background.js` 体积安全。
- 严格区分 `ClientInput`（基于无 `coerce` / `z.input`）与 `HttpQueryCoercionSchema`，修复 `query-keys.ts` `Partial<Parsed*>` 兼容问题。
- 为 37 个 `routes/v1/` 文件建立四类分级契约覆盖与三端（Server ↔ SDK ↔ MCP）参数键集对称测试，并以 `inkade-arch/*` ESLint 规则锁死新增代码。
- 消除 5 处 DB Mapper `?` 隐式漏传（首修 `mapAttachmentRow` 7 处现网退化）、合并双份 `mapOutlineNodeRow` 与 `sync-hydrate-*` 重复映射、补全 `approveBindingOp` / `dispatchCommentToAgent` 单入口并审计 `sdk/src/react` 关键失效上下文参数。

**Non-Goals:**
- 不引入 Hono `hc<AppType>`、`ts-rest` 或 beta 期第三方重契约框架。
- 不改变外部 REST URL、状态码、JSON Wire 结构、Better Auth `/api/auth/*` 或 MCP 40 工具语义。
- 不在 `perf/isomorphic-w1-w4` 合入 `main` 且清理 `main` 既有 `openspec/` 杂项前开工。

## Decisions

### Decision 1: `@inkade/core/contracts`（零 Zod 描述符）与 `@inkade/core/validators`（仅服务端/测试用）物理分离
- **契约描述符层（`packages/core/src/contracts/`，导出子入口 `@inkade/core/contracts`）**：
  - 定义零 Zod 运行时引用的纯常量 + Phantom 泛型结构 `EndpointDescriptor<Method, Path, ReqParams, ReqQuery, ReqBody, ResWire, Statuses>`，运行时仅包含 `{ method, path, statuses }`；
  - 全部 `ReqParams`/`ReqQuery`/`ReqBody` 纯类型使用 **`import type` + `z.input<typeof schema>` 或无 `coerce` 显式类型**（`boolean` / `number` / `readonly string[]`），彻底禁止对输入契约使用 `z.infer`（`z.output`）；
  - 将 `object-replica.ts:2` 依赖的 `isCustomEntityType` 从含 `z.union` 的 `open-objects/types.ts` 下沉至纯无 Zod 模块，进一步净化 `sdk` 运行时依赖树；
  - 将既有 `packages/core/src/contracts.ts`（含 `W2 2.5` 新增的 `SessionBootAuthStatus` / `SessionBootResponse` 等零 Zod 共享类型）平滑迁移演进为 `packages/core/src/contracts/` 并保持 `packages/sdk/src/client.ts` 与主入口重导出无损、维持 `check:knip` `deadExports: 0`。
- **服务端校验层（`packages/core/src/validators/`，导出子入口 `@inkade/core/validators`）**：
  - 集中管理跨端请求/查询/参数 Zod Schema（含 `HttpQueryCoercionSchema`，兼容 `"true"/"false"`、CSV `tags` 与字符串数字），并通过 `satisfies` / 类型断言保证每个校验器解析后的输入兼容对应 `EndpointDescriptor` 的 `ReqParams`/`ReqQuery`/`ReqBody`；
  - **仅允许 `apps/server` 与单测 import `@inkade/core/validators`**（由 `.dependency-cruiser.cjs` 强制禁止 `packages/sdk`、`apps/clipper`、`apps/web`、`apps/mobile` 引用 `@inkade/core/validators`）；
  - 对所有新增 `contracts/**` 与 `validators/**` 模块按领域合并拆分并配备单测导入执行，确保满足 `scripts/check-coverage-ratchet.ts:53` 对 `packages/core/src/` **100% 文件插桩** 红线。

### Decision 2: SDK `requestContract`、数组 `buildQuery` 与 Wire Envelope 解包边界
- **`packages/sdk/src/http-transport.ts`**：
  - 升级 `buildQuery`（`L167-178`）支持 `readonly string[]`（统一替代 `objects.ts:40-49` 自定义 `queryString()`）；
  - 新增 `requestContract(descriptor, input)`：按 `descriptor.path` `:param` 占位符进行编译期键校验与 `encodeURIComponent` 替换，序列化 `query` 与 JSON `body`，返回 `Promise<DescriptorWireResponse<D>>`（HTTP Wire Envelope，如 `{ readonly task: TaskRecord }`）；
  - SDK Resource 方法（如 `unwrapTask`、`entity-comments.ts` 解包 `{ comment }`、`calendar.ts` 派生 `feedUrl`）继续承担语义解包与客户端衍生计算，但直接透传调用从 `@inkade/core/contracts` 导入的纯类型，彻底删除手写 `*Input`、行内对象请求参数（修复 `threads.ts` `cancel` 漏 `reason`/`force`）与 `query-keys.ts` 中冲突的 `Partial<Parsed*>`；
  - 在 `packages/sdk/src/errors.test.ts` 新增**不设 `@inkade/core` external 的 `Bun.build` 测试**，断言 `client.ts` 与 `http-transport.ts` 零 `_zod` / `ZodError` 运行时代码，并复验 `apps/clipper` `verify-bundles.ts` 严守 `background.js <= 1250 KB`。

### Decision 3: Server 四类路由分级绑定与三端契约对称守卫
- **四类路由显式分级（覆盖全部 37 个 `routes/v1/` 文件）**：
  1. `json_contract`：JSON 入参 + JSON 出参，绑定 `@inkade/core/contracts` 描述符 + `@inkade/core/validators` `zValidate`（保留 `restWriteCommand`、`CommandPipeline`、条件 `200`/`201` 与 `Set-Cookie`/自定义响应头）；
  2. `stream_with_json_input`（如 `/ask`、`/ai/rewrite/stream`、`/calendar/feed.ics`、`/documents/:id/export`、`/public/*`、`/pdf-assets/:assetId/file`）：绑定输入契约与 `zValidate` 校验，响应明确标记为流式/非 JSON；
  3. `multipart_or_binary`（`attachments`、`audio-ingest`、`document-transfer`、`import-hub`、`pdf`、`sync/blobs/:sha256/chunks/:index`、`/connect/plugins/archive`）：仅共享 metadata Zod schema，上传/流桥接显式登记；
  4. `internal_or_auth_or_probe`：`/api/auth/*`（Better Auth）、`/mcp`、`/events`、`/internal/shutdown`、`/api/v1/health` 与静态 SPA，在 `contract-parity.test.ts` 中显式过滤隔离。
- **三端对称守卫 + `inkade-arch/*` ESLint 规则**：
  - `apps/server/src/routes/v1/contract-parity.test.ts` 动态扫描 `createInkadeApp().routes` 与 `REST_ROUTE_MCP_COVERAGE`，核验所有 `/api/v1/*` 均属上述四类且共享核心参数（`mentionBindingId`、`bridgeSessionId`、控制/作用域字段等）在 REST / Sync / MCP 三端键集对称；
  - `scripts/eslint-plugins/architecture/` 新增静态规则：禁止 `apps/server/src/routes/v1/**`（纯局部流控白名单外）内联定义 `z.object` 请求体/查询，并禁止 `packages/sdk/src/{resources,query-keys}.ts*` 声明或导出绕开 `@inkade/core/contracts` 的请求 DTO / `*Filter` / 行内参数对象字面量（保留纯 Multipart/Blob 上传包装白名单）。

### Decision 4: DB Mapper 显式参数 + 去重合并 + Service 单入口补漏
- **DB Mapper 收口**：
  - 将 `packages/db/src/repositories/sqlite/mappers/` 已盘点的 5 个函数（`mapThreadBindingRow`、`mapAttachmentRow`、`mapDocumentAssetRow`、`mapDocumentSummaryRow`、`mapDocumentRow`）改为必填上下文参数（`| null`），立刻补齐 `attachment-ops.ts`（4 处）、`entity-attachment-ops.ts`（1 处）、`sync-hydrate-documents.ts`（2 处）共 7 处 `mapAttachmentRow` 漏传 `derivative`；
  - 合并 `mappers/documents.ts:73-102` 与 `mappers/entities.ts:316-341` 分叉的 `mapOutlineNodeRow`，并让 `sync-hydrate-{documents,work,metadata}.ts` 统一复用规范映射构建函数。
- **Service 单入口与 `sdk/src/react` 上下文审计**：
  - 在 `apps/server/src/services/wake/binding-ops.ts:271-282` 的 `approveBindingOp` 补齐 `runInTx` 与 `promoteDelegatedTaskToStartedInTx`，统一 `thread-binding-service.ts`（`upsertBinding` / `updateBinding` / `renewLease` / `claimBinding` / Sync V3）迁入 `running` 的任务促进判定条件；
  - 修复 `entity-comment-service.ts:699-705` `dispatchCommentToAgent` 修改正文时漏调 `prepareInlineBlobRefs` / `reconcileInlineBlobRefsInTx` 的旁路；
  - 审计并收紧 `packages/sdk/src/react/mutations/{entities,documents}.ts` 中用于 TanStack Query 精准失效缓存的关键 `?` 参数（如 `targetType`/`targetId`）及内部调用点（同步确保满足最新 `scripts/run-mutation-tests.ts` 新增保护靶标要求）。

## Parallel & Timing Plan

- **执行前置门控**：主线 `phase0–4`（`e634c76d`）与性能线 `isomorphic-web-mobile-perf-w1-w4`（`2d349411`）均已完成合并与验证，仅等待 `perf/isomorphic-w1-w4` 最终合回 `main` 并清理 `main` 既有 `openspec/` 杂项即可随时启动。
- **按领域拆波推进（严格互不重叠，可单线接续或按独立波次派发）**：
  - **Wave 1**：契约基础设施（`EndpointDescriptor`、`.dependency-cruiser.cjs` 规则、`isCustomEntityType` 下沉、`buildQuery` 数组支持、`requestContract` + `errors.test.ts` 无 `external` 零 `_zod` 测试）+ **立即优先修补 DB/Service 实锤漏洞**（5 个 Mapper 去 `?` + `mapAttachmentRow` 6 处修复 + `mapOutlineNodeRow` 合并 + `approveBindingOp`/`dispatchCommentToAgent`）；
  - **Wave 2**：分 2–3 个互不重叠的领域切片（A: 核心知识实体 `documents/outline/objects/entities/tags/entity-links`；B: 协同任务与评论 `tasks/task-tracking/calendar/workflows/entity-comments/threads`；C: 系统管理与流/上传边界 `workspaces/account/bootstrap/admin/preferences/briefings/clips/projects/search/spaces/sync/audio/attachments/import-hub/pdf`），同步迁出路由校验至 `@inkade/core/validators` 并迁移对应 SDK resources；
  - **Wave 3**：`contract-parity.test.ts` + `drift-guard.test.ts` 升级 + `inkade-arch/*` ESLint 规则 + `packages/sdk/src/react/mutations/**` 审计 + 全套负向边界测试与终验门禁。

## Risks / Trade-offs

- **[Risk] `@inkade/core/contracts` 与 `@inkade/core/validators` 新增文件导致 `packages/core/src/` 跌破 `100%` 文件插桩棘轮**
  → **Mitigation**：按领域组织适量契约文件（避免碎片化），每个新文件都有对应的契约校验或单测直接导入执行；收尾前必跑 `bun run test:coverage` 验证 `minInstrumentedFilePct: 100`。
- **[Risk] 将 `z.object` 移出路由文件触发 `check:knip` 或 `.dependency-cruiser.cjs` 环依赖**
  → **Mitigation**：契约与校验器仅依赖基础类型/ID/常量（`types/*`、`ids.ts`），绝不反向引用 `index.ts`；清理旧 `packages/core/src/contracts.ts` 与退役导出，每次波次跑 `check:knip` 与 `check:deps`。
- **[Risk] `Partial<ClientInput>` 与 `exactOptionalPropertyTypes: true` 在既有 Web/Mobile 调用方暴露隐式传 `undefined` 报错**
  → **Mitigation**：在 `@inkade/core/contracts` 对所有可选字段统一显式附带 `| undefined`（与 Zod `.optional()` 行为一致），并在 Wave 1 率先验证 `bun run typecheck`。
