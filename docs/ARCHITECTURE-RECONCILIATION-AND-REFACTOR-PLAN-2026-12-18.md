# Inkade 近期改造复盘、反向证伪与长远架构收敛方案（v4 · 彻底统一收口版）

> **编制日期**：2026-12-18  
> **最新基线**：`main @ 7d7feb28`（`post-v3-high-value-backlog` 已完整交付归档，`git status` 干净，0 脚本/棘轮改动）  
> **状态**：**v4.1 就绪版（已基于 `7d7feb28` 实测刷新 4 项基线微调，随时可按 `WIP=1` 独立 worktree 逐单落地）**  
> **隐私合规**：本文档零个人路径与内部线程 ID，待 B1 落地时直接迁入仓库 `docs/`。

---

## 一、现状量化快照与近 6 轮改造评级

在“未发布、零外部用户”阶段，仓库当前体量与近 33 小时变动实测如下：

- **全仓规模（tracked 文本文件）**：总计 **1,091,509 行**
  - 生产代码：2,866 文件 / 622,425 行（57.0%）
  - 测试代码：1,031 文件 / 406,840 行（37.3%）
  - 门禁与脚本：65 文件 / 23,677 行（2.2%，含 21 个 `scripts/check-*.ts` 与 4,924 行 `scripts/eslint-plugins/`）
  - 文档与 OpenSpec：353 文件 / 23,278 行（2.1%）
- **近 33 小时变动（`ce939fda..6dfac0eb`）**：新增 **139,213 行**、删除 **33,163 行**；190 个文件改动 `>= 3` 次，16 个文件改动 `>= 5` 次。
- **核心子系统规模**：
  - 客户端同步与缓存：`packages/sdk/src/react/replica/` 生产 22 文件 6,892 行（含测试 14,737 行）；`sync/` 生产 20 文件 6,749 行（含测试 12,247 行）。
  - 契约与路由层：`packages/core/src/contracts/`（2,844 行）+ `validators/`（569 行）+ `types/`（6,426 行）+ `sdk/resources/`（4,394 行）+ `apps/server/src/routes/v1/`（9,856 行）。

### 近 6 轮改造核心判断

| 轮次 | 代表提交 | 规模 | 代码质量 | 产品必要性 | 核心判断 |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **1. Web & Mobile V2.3 + 当天返工** | `587d5f6a` / `428ea1f3` → `6d393ebb` / `6600fee5` | 1,128 文件触达 (+75.9k/-16.6k) | 中下 | 中（换 Expo 栈极必要） | 早上合入 25.6k 行大包，5 小时后审计返工 20.4k 行并砍掉 1,150 行存在 Base64 OOM P0 的自定义 `inkade-media` |
| **2. 网络与 SW 止血** | `53d1222c` / `4bae3a03` | 23 文件 (+656/-59) | 高 | 极高 | HTTP 压缩、停 bootstrap refetch 风暴、修剪 SW prewarm、静默 token 403 轮询，性价比全场最高 |
| **3. UX & Agent IA (Phase 0–4)** | `375aeea1`..`e634c76d` | 808 文件触达 (+30.1k/-13.2k) | 中高 | 高（Phase 2 减法最值钱） | 双端物理拆除 `/threads`（28 文件 6,733 行）、收口 `/inbox` 与委派状态机、报错人话化与 IME 安全；但单提交过大且部分单测锁死 Tailwind 类名 |
| **4. 同构性能架构 (W1–W4)** | `6c5ff0fb`..`553b6727` | 313 文件触达 (+27.5k/-3.6k) | 中 | 中高（底座扎实，维护税高） | `/session/boot`、SQLite `batch`、`searchEnriched`、`DocumentFirstFrameVeil` 扎实且有真实 SQLite 预算测试；但同步水合层复杂度高，落地后引发连环补丁 |
| **5. 卫生与节奏门禁** | `068ce375` / `6dfac0eb` | 33 文件 (+1,968/-783) | 中 | 中 | 修 `useHistoryReviewState` 错态卡死、加 LCOV 新鲜度、拆圈复杂度扎实；但 Clipper 降级路径加了 5 处 `console.warn`（本可用既有 `// intentional-fallback:`），且 1 小时后即破 `<=60` 文件纪律 |
| **6. Zero-Zod Contract SSOT** | `b58ee334` | 168 文件 (+13,799/-4,539) | 低 | 分化（20% DB/Service 修复极高；契约绑定未闭环） | DB Mapper 去 `?` 修 7 处附件丢数据 bug 及 Service 事务补漏价值极高；但 `validateContract*` 没绑定 descriptor，已实锤漏掉 4 处真实契约漂移（含 `/search` 静默丢 `allowedTrustTiers`） |

---

## 二、两轮深度反思：前几轮原委考证 × 独立对抗评审纠偏

本方案经历了**两轮反向证伪**：第一轮回查前几轮 OpenSpec 与门禁源码，第二轮由独立异构只读评审（5 Blocker / 9 Major / 6 Minor）逐行核验我们的修订方案。以下记录全部已证实的真实约束与纠偏结论。

### 2.1 契约层（`b58ee334`）的真相与实锤漂移 Bug

**为何前人这么设计（合理部分）**：
- Zod v4 的 `z.preprocess` / `z.coerce`（`packages/core/src/validators/query-coercion.ts:20-61`）会让 `z.input<typeof schema>` 退化为 `unknown`；`z.infer` + `.default()` 与 `exactOptionalPropertyTypes: true` 触发 `TS2375`；Clipper `background.js` 仅余 ~108 KB 预算（`1142/1250 KB`），绝不能引入 462 KB Zod；Hono `hc<AppType>` 违背 `packages/*` 禁引 `apps/*` DAG。
- `scripts/eslint-plugins/architecture/rules-contracts.ts`（586 行）并非在做“键/类型校验”，而是承担 `no-inline-route-zod-schema` 与 `no-sdk-handwritten-request-dto` 两条静态边界防线，**不能被编译器绑定替代，也不应强压 `<150` 行**。
- `apps/server/src/mcp/drift-guard.test.ts:750` 仅 `task.complete` 一对为空交集，其余 20 对均有非空共享键，且原 pair 同时守卫 REST 与 MCP 双向新增字段，**不应替换为单向 `assertRestSchemaKeysFrozen`**。

**实锤暴露的 4 处现网契约漂移 Bug（证明缺编译绑定确实漏网！）**：
1. **`GET /api/v1/search` 静默丢弃 `allowedTrustTiers`**：`packages/core/src/types/search.ts:40-51` 与 `workspace-system-ops.ts:524` 声明了 `allowedTrustTiers`，但 `packages/core/src/types/route-queries.ts:111-121` 的 `searchRouteQuerySchema` 没有该字段，`apps/server/src/routes/v1/search.ts:53-68` 也从未传给 `services.search.search`（被 Zod strip 静默吃掉）。
2. **`POST /api/v1/sync/*` 契约与校验器分叉**：`sync/schemas.ts:287` 的 `syncChecksumsRequestSchema` 多出 `manual` 字段（`sync-checksums-service.ts:71` 在用）但 `types/sync.ts:271-276` 未声明；`/sync/pull` 契约字段必填而校验器 `.default()`；`/sync/push` 契约 `readonly` 数组对校验器可变数组。
3. **`POST /api/v1/thread-bindings/request-decision` 误复用闭合 MCP Schema**：`apps/server/src/routes/v1/threads.ts:422` 直接用了 `packages/core/src/mcp/tools/ade.ts:183-220`（闭合 `entityTypeSchema`），而契约 `work-collab.ts:382-391` 声明为 `OpenEntityType`。
4. **`POST /api/v1/attachments` JSON 上传契约多出 2 键**：`workspace-system-ops.ts:246-258` 声明 10 键（含 `id`/`sha256`），但 `validators/workspace-system.ts:67-69` + `route-queries.ts:137-147` 只有 8 键。

**独立评审拦下的 3 个自杀式改造（已彻底取消）**：
- ❌ **取消 217 个 `_ENDPOINT` 统一改名**：涉及 51 个非 contracts 生产文件（30 SDK resources + 21 路由/服务）且破坏 `workspace-system.test.ts:59-67`，纯噪声、超文件预算。
- ❌ **取消给 `defineEndpointDescriptor` 增加运行期 `category`/`reason` 字段**：破坏 6 处“仅 `{method,path,statuses}`”断言与 `contract-parity.test.ts:298-307`，且会漏掉无 descriptor 的 `GET /api/v1/events` 与跨文件 `capture-source.ts` 的 `handoffDocumentEndpoint`，还增大 Clipper 体积。
- ❌ **取消一次全量改 418 个 `validateContract*` 调用点**：multipart/manual-parse 路由（`attachments`/`audio-ingest`/`import-hub`/`pdf`/`admin`/`briefings`/`documents:634`）与 `P<>` 数值/transform param（`:version`/`:index`/`:tag`）不能套单一泛型；改为**先修 4 处真漂移 Bug，再按单 slice（`knowledge` 先行，<=20 生产文件）试行精确泛型绑定**（Query 对 `z.output<S>` 规范化 `ReadonlyArray` 后查键集与赋值；Body 显式处理 `NonNullable` 与可选 body；Param 单独设计；multipart/manual 显式声明不纳入）。

---

### 2.2 客户端缓存层（W1–W4）：为何不能激进重构 `replica-hydrate.ts`

**第一轮纠偏（保留 TanStack Query 壳）**：
- Clipper/Embed/冷启/SSE 补拉存在合法无 SQLite 态；TanStack Router `loader` 强绑 `queryClient`；`wa-sqlite`/`expo-sqlite` 是异步 I/O，必须靠 `QueryCache` 作为同步内存快照支撑 0ms 乐观点击。

**第二轮独立评审纠偏（进一步叫停 Stage 3 全面 `invalidateQueries` 替换）**：
经逐一核对真实 Query Hook 与测试护栏，盲目用 `invalidateQueries(active)` 替换 `replica-hydrate.ts` 对 15+ 集合的手工水合会触发 **6 个 Blocker 级故障**：
1. **HTTP 风暴**：`useInkadeAttachments`（`attachment_meta` `replicaFirstPrimaryRead: false`）、`useInkadeEntityAttachments`、`useInkadeEntityTags`、`useInkadeCalendarEvents`、`useInkadeWorkspaceSummary` 根本不走本地 SQLite 直读，触发 `invalidateQueries(active)` 会直接打 HTTP！
2. **掩盖权威错误**：会绕过 `replica-cache-sync.ts:60-65` 的 `skipUnsettled` 守卫，把 HTTP 401/403/404/500 错误态洗成 success（直接打爆 `replica-hydrate.test.ts:400-445`）。
3. **破坏乐观数据与异步结算时序**：会绕过 `hasPendingOutbox` 延迟、`mergePendingOutboxAttachments` 合并，且把同步水合变成异步 refetch，破坏 `onHydrationSettled` 与 51 处 `getQueryData` 断言。
4. **删除实体残留与多页放大**：不会执行 `removeQueries` 删除清理，且漏豁免 `useInfiniteInkadeTasks`（`infinite-tasks.ts:58-138`）；同时把 `readReplicaProjectsWithTaskStats` 从每轮 1 次读放大为 N 次读，威胁 `perf-budget-regressions.test.tsx:451-670` Budget 1（`<= 15` RPC）。
5. **跨宿主 `networkMode` 陷阱**：Web 设了 `always`、Mobile 设了 `offlineFirst`，但测试 harness 与外部宿主默认 `online`（离线时 `invalidateQueries` 被 paused 不执行）。
6. **数学与棘轮现实**：`replica/` 生产代码共 22 文件 6,892 行，目标 4 文件合计仅 2,587 行且大部分不可删，“净削减 50%”在算术上不可能；且 4 文件全在 `run-mutation-tests.ts` 保护靶标内，变动须遵守 `check-ratchet-lock.ts` `retired + replacedBy` 规则。

**定稿结论**：**放弃 Stage 3 大规模替换 `replica-hydrate.ts`！** 如未来确有维护痛点，仅做极低风险的 `synced-entity-registry.ts` 局部整理（合并 `collectionTokens` 与 `invalidateOnlineDerived` 实体列 + 增加一条 token 与 `DIRTY_TOKEN_MATCHERS` 的静态 parity 测试），绝不拿稳定且已有量化预算保护的水合引擎冒险。

---

### 2.3 门禁与测试体系（修正对 `isSilentCatch`、`check:ratchet-lock` 与 100% 插桩的误判）

**独立评审指正的 3 个事实**：
1. **`scripts/check-code-health.ts:183` 早已内置 `// intentional-fallback:` 白名单**（全仓已有 310 处）：因此完全不需要新建 `@inkade/core` `ignoreExpectedError`（新建函数反而会变成不受控的新逃生门）。要消掉 `apps/clipper/src/shared/storage/area.ts:94-169` 的 5 处 `console.warn` 噪声，只需直接改回现有 `// intentional-fallback: <reason>` 注释即可，零新 API、零门禁改动！
2. **`scripts/check-ratchet-lock.ts:9-14,559-567` 只锁 4 处数字/阈值数组，不锁检测函数语义**：因此任何“修改 `check-coverage-ratchet.ts` 按路径豁免 `contracts/`”的做法不仅会绕开锁，还会连带放过真实逻辑文件（`contracts/capture-source-pure.ts` 396 行校验逻辑、`contracts/endpoint.ts` 运行时路径插值）。
3. **现有 contracts 单测并非纯凑数**：它们同时守护 manifest 穷举、descriptor 3 键形状与零 Zod 泄漏。

**定稿结论**：
- ❌ 彻底取消 `ignoreExpectedError`、取消 `contracts/` 覆盖率目录豁免、取消修改 `check-code-health.ts` / `check-coverage-ratchet.ts` / `check-ratchet-lock.ts` 口径。
- ✅ 保留既有门禁，仅在**行为与规范层去内卷**：(a) Clipper 降级 `catch` 改回 `// intentional-fallback: <reason>`；(b) 规范禁止组件单测断言 Tailwind 间距/尺寸 utility class；(c) 未来新增变异靶标坚持高风险准入（仅 Auth / Scope / Sync 状态机 / DB 事务 / 乐观锁）。

---

### 2.4 平台边界、Mobile 同步与研发流纪律

- **官方 MIT 生态优先**：通用底层能力（音视频/媒体/加密/压缩/手势/文件）禁止自写原生模块，须先证伪官方 Expo/Tauri MIT 生态并立 1 页 ADR；新对象类型优先走 `Open Objects`，冻结 260+ 专有 REST 端点无序扩张。
- **分层同步**：Core 契约、Sync V3、Bridge v2、深链、i18n 继续强同步；仅实验性新 UI 面允许 Tier 1（Web/Server/MCP）狗粮 2 周后再同步 Tier 2（Mobile/Clipper/Desktop）。
- **修 Bug 与架构实验物理分包**：绝不再把现网 Bug 修复（<=20 文件）和大规模重构混在一个提交里；Spec 开工前强制“三问否决门”（*不做未来 2 周会坏吗 / 有无现成库或原生类型 / 能否净减代码*）；合入后顺手清理已确认合并的 worktree。

---

## 三、隔壁在途任务（`post-v3-high-value-backlog`）精确冲突矩阵

隔壁 Spec Harness 正在同一个 `main` 目录执行 6-Wave 流水线（`w1` 已落盘未提交、`w2` 活跃运行、`w3a`/`w3b`/`w4`/`w5` 排队）。结合实测 `git status` / `git diff` / `git merge-base`，精确冲突与协同边界如下：

| 隔壁 Wave | 实测已改或计划改动范围 | 与我方后续动作的冲突点 | 协同策略 |
| :--- | :--- | :--- | :--- |
| **`w1`（已落盘未提交）** | `packages/core/src/{contracts/{index,knowledge,capture-source,capture-source-pure,capture-source.test}.ts,validators/{index,knowledge,workspace-system,capture-source*}.ts,types/{document,ingest}.ts,mcp/domain-drift.test.ts}`、`packages/sdk/src/resources/{documents,ingest-pdf,contract-migrations.test}.ts`、`apps/server/src/{routes/v1/{documents,audio-ingest,capture-source-handoff.test}.ts,mcp/coverage.ts,services/{document/*,clipper-service.ts,ingest/*}}`、`packages/db/src/repositories/sqlite/stores/prose-tree/{document-helpers,types}.ts`；已归档 `wave4-mobile-editor-reading-ergonomics` | 与任何 contracts / validators / routes / SDK / openspec 改动 **100% 硬冲突** | **绝对禁止在 `w5` 提交前动仓库**；等 `w5` 落盘后再基于新基线操作 |
| **`w2`（活跃执行中）** | `packages/sync-engine/src/core/{compactor,compactor-merge,conflict-resolution-helpers,engine-conflict-resolver,rebase-merge,rebase-outbox,index}.ts`、`types/storage.ts`、`apps/server/src/services/sync/sync-push-document.ts`、`apps/web/src/features/{sync/*,inbox/*}`、`apps/mobile/src/features/{settings/*,inbox/*}`、`packages/i18n/src/locales/*/sync.ts`、`e2e/{offline-sqlite-chaos,conflict-overlay-ux}.spec.ts` | 新增的 conflict/outbox 状态会影响 `hasPendingOutbox` 语义；修改了同步与冲突核心路径 | 等 `w5` 合入后冻结同步层大改，直接享用其乐观锁与断点续推能力 |
| **`w3a` / `w3b` / `w4`** | Mobile 语音骨架融合 + Web Daily 录音（`audio.ts`/`ingest.ts`/`ingest-pdf.ts`）、图片 OCR（`services/blob/processor-*`）、桌面收件箱移动采集筛选（`features/inbox/*`，可能扩 `knowledge.ts`/`documents.ts`） | 与契约绑定（`audio-ingest`/`documents`）存在潜在重叠；但**产品层面均为高价值正向能力** | 让隔壁完整交付，直接带着全部新能力进入 2 周真狗粮验证 |
| **`w5`（终验门禁）** | 16 项 `check:static`、uncached `lint`、`typecheck`、23 桶 LCOV、变异测试、`verify:mobile-editor`、E2E、`verify-inkade` | 任何工作区脏文件或门禁脚本改动都会污染 `check:ratchet-lock --base-ref` 与 `allowedScope` | 本方案暂存仓库外，待 `w5` 正式提交 `main` 后再执行收尾与小修 |

**额外核实的仓库清理安全边界（避坑！）**：
- 本地 5 个非主 worktree 中，仅 **3 个已确认合入 `main`**（`dev`、`chore/hygiene-and-rhythm-guards`、`perf/isomorphic-w1-w4`），可安全移除；
- **`feat/frontend-ux-and-history-chains` 与 `feat/real-world-ux-redesign` 均非 `main` 祖先（各自领先 600+ 历史提交）**，绝不可盲目删除，须人工核对确认后再处理；
- `openspec/changes/mobile-v2-3-full-redesign/` 归档状态须待 `w5` 提交后复查 `git status`，不提前干预。

---

## 四、定稿执行路线（v4 · 拒绝半吊子，分小单彻底收口，杜绝新对话重复踩雷）

> **划分铁律**：只砍掉“经实证有害或重复造轮子的 5 项错设计”（弃用 TanStack Query / `invalidateQueries` 替换 `replica-hydrate`、`ignoreExpectedError`、按目录豁免覆盖率、硬压 `rules-contracts.ts <150L`、污染运行期 3 键 descriptor）；**凡是“长期有益、不统一就会在下一次新对话 review 中 100% 再被抓出来的 7 项结构怪问题”，全部拉回并用 `<=20` 生产文件的小单彻底收口归零！**

### Phase A · 前置等待已完成（`main @ 7d7feb28` 干净就绪）
- `post-v3-high-value-backlog` 已收口为干净提交 `7d7feb28`（150 文件，+13,606/-708），`mobile-v2-3-full-redesign` 与 `wave4-mobile-editor-reading-ergonomics` 已自动归档，`scripts/` 零变动，`git status` 干净，全部 5 个本地历史 worktree 实测 `dirty=0`。

### Phase B · 小单清场 + 4 处真 Bug + 命名与 Manifest 彻底收口（3 个独立小单，每单 `<=20` 生产文件）

1. **小单 B1 · 工作现场、命名正名、零噪声降级与脆测清扫（`<=15` 文件）**
   - 将本定稿文档迁入 `docs/`；按需归档已由 `7d7feb28` 100% 吸收交付的 `openspec/changes/wave4-offline-batch-optimistic-locking/`（保留另两份确有延后项的 `wave4-*`）；
   - 彻底清零 5 个 `dirty=0` 历史 worktree（3 个已合入祖先 + 2 个早于 `v0.1.0` 基线 `ce939fda` 的老目录），使本地只剩干净的 `main`；
   - `apps/clipper/src/shared/storage/area.ts:94-169` 的 5 处降级 `console.warn` 改回仓库既有 `// intentional-fallback: <reason>`；
   - `apps/mobile/src/editor/EditorCanvasPool.tsx` **一步到位正名**为 `EditorCanvasSessionFence.tsx`（同步更新 5 处引用并删除死 prop `enabled`）；
   - `packages/sdk/src/react/replica/synced-entity-registry.ts` 干掉 3 处 `as never`（改用 `asSpaceId`/`asProjectId`/`asTaskId`），合并 `collectionTokens` 与 `invalidateOnlineDerived` 实体列，补 1 条静态 parity 单测锁死与 `DIRTY_TOKEN_MATCHERS` 对齐；
   - 清理 `MarginaliaHighlightCard` / `MarginaliaOverlay` 等锁死具体 Tailwind 间距/尺寸类名的脆单测（改测语义 `data-slot`/`aria-label`），给 `drift-guard.test.ts` 的 `task.complete` 补清“空交集双向新增字段哨兵”注释。

2. **小单 B2 · 修复 4 处实锤契约漂移 Bug（`<=12` 生产文件）**
   - `GET /api/v1/search`：`searchRouteQuerySchema` 与 `routes/v1/search.ts:53-68` 补齐 `allowedTrustTiers` 透传（或从 `SearchQueryInput` 移除并同步 SDK）；
   - `POST /api/v1/sync/{checksums,pull,push}`：对齐 `manual`、`SyncPullRequest` 必填 vs `.default()` 与数组可变性；
   - `POST /api/v1/thread-bindings/request-decision`：`routes/v1/threads.ts:422` 改用匹配 `OpenEntityType` 的专用 REST validator（不再误复用闭合 MCP schema）；
   - `POST /api/v1/attachments`：对齐 `AttachmentUploadJsonBody` 与 `attachmentUploadJsonBodySchema`（`validators/workspace-system.ts:66-68`）的 `id`/`sha256` 字段。

3. **小单 B3 · 298 条 Descriptor 命名反向统一 + 引用派生 Manifest（精确 `20` 生产文件 + 2 测试文件）**
   - **反向统一**：把仅有的 81 个 `camelCase`（`knowledge.ts` 80 个 + `capture-source.ts` 1 个 `handoffDocumentEndpoint`）统一改向仓库 217 个主流 `SCREAMING_SNAKE_CASE`（`*_ENDPOINT`），实测精确涉及 **20 个生产文件 + 2 测试文件**，同时删除 `contract-parity.test.ts:90` 的双后缀拼接兼容；
   - **零副作用消除手抄两遍 Manifest**：保持运行期 `defineEndpointDescriptor` 严格只有 3 键 `{ method, path, statuses }`，通过 5 行 helper `manifestEntry(ENDPOINT, category, reason?)` 引用 descriptor 自动生成 3 份 `*_ROUTE_CONTRACT_MANIFEST`（显式保留 `GET /api/v1/events` 与跨文件 `HANDOFF_DOCUMENT_ENDPOINT`）。

### Phase C · 全仓 3-Slice 契约编译期真绑定（分 3 个独立小单，每单 `12–15` 生产文件，绝不跳过）
- 在 `apps/server/src/routes/contract-route.ts` 落地精准编译期绑定（Query 查 `z.output<S>` 键集相等 + `ReadonlyArray` 规范化兼容；Body 查 `NonNullable<z.input<S>>` 双向兼容并支持 `ReadonlyArray` 与可选 body；新增 `parseContractOptionalJson` 覆盖手动解析路由；新增 `validateContractParam` 同时兼容 `P<>` 纯 `string` 与 `HANDOFF_DOCUMENT_ENDPOINT` 这类品牌 `DocumentId` 参数；显式标注 `audio-ingest` 等 multipart 二进制流分支边界）：
  - **小单 C1**：Slice A (`knowledge` + `capture-source`)
  - **小单 C2**：Slice B (`work-collab`)
  - **小单 C3**：Slice C (`workspace-system`)
- 完成后，全仓 3 个 Slice 实现真正的编译期契约咬死，未来新增端点不再可能出现类似 `/search` `allowedTrustTiers` 的静默漂移。

### Phase D · 2 周高强度真实狗粮窗口（完成彻底统一后立即冻结底层重构）
- 带着 Phase 0–4 + 同构性能 W1–W4 + `post-v3-high-value-backlog` + 彻底收口后的干净底座，连续高强度真自用 2 周，只修真实体验卡点，不再新增第 22 个静态门禁或大规模底层重造。
