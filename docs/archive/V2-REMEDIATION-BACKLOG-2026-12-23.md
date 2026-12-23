# Inkade V2（Stage 1–6A）代码坏味道与缺陷全量整改清单

- **生成日期**：2026-12-23
- **审计基线**：`origin/dev` (`c5efaf37`) → `87706654`（审计期间主分支推进至 `d3696569` / `5891bfc5`，其中 **H3 双重挂载**已在 `5891bfc5` 修复，已单独标注）
- **覆盖范围**：623 个变更生产文件（`apps/{server,web,clipper,mobile}`、`packages/{core,db,sync-engine,sdk,editor,editor-host,ui,ade-kit}`、`apps/mobile/{app,plugins,modules,scripts}`）
- **目标**：**全部清零**（含基线台账全部条目 + 6 路补漏全部 **165** 项新发现 + 5 组重复逻辑 + 23 个贴墙/巨型函数/高 CC 项 + 门禁盲区封堵）
- **施工纪律**：按仓库 `AGENTS.md` 执行——单次切片 `<= 40–60` 生产文件、跨 `>= 3` 包先做只读对抗 Spec Review、每波合流跑 `check:static` / `lint` / `typecheck` / 目标单测（涉及同步/迁移/移动编辑器时补跑 TLC / `verify:mobile-editor`）。

---

## 0. 总量统计与执行波次总览

| 分组 | P0 / Critical | P1 / High | P2 / Medium | P3 / Low | 合计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 初版台账（Stage 6A + 4A/4B 既有条目） | 3 (`C1–C3`) | 7 (`H1–H7`，`H3` 部分已修) | 7 (`M1–M7`) | 1 (`L1`) | **18** |
| Lane 1 · Server / DB / Sync-Engine / Core | 0 | 4 | 8 | 7 | **19** |
| Lane 2 · SDK / Editor / Editor-Host / UI / ADE-Kit | 0 | 4 | 8 | 7 | **19** |
| Lane 3 · Web（220 files） | 0 | 1 | 14 | 15 | **30** |
| Lane 4 · Clipper（87 files） | 0 | 4 | 14 | 13 | **31** |
| Lane 5 · Mobile 非 Vault / App / Plugins / Native | 1 | 7 | 12 | 8 | **28** |
| Lane 6 · Vault / First-Bind 补漏 | 0 | 5 | 20 | 13 | **38** |
| **总计（不含结构重复/贴墙清单与门禁项）** | **4** | **32** | **83** | **64** | **183** |

### 建议执行波次

| 波次 | 内容 | 验收门槛 |
| --- | --- | --- |
| **Wave 0** | 全部 P0（`C1–C3` + `L5-P0-1`）+ 安全/崩溃/泄漏止血 P1 | 零数据丢失路径、零 UAF、零未捕获外部崩溃、零公开 wikilink 泄漏 |
| **Wave 1** | 其余 **Server / Sync / SDK / Editor P1**（`L1-P1-*`、`L2-P1-*`）+ 基线 `M1` | 回归单测覆盖去重/备份/历史分组/流稳定性/promote 幂等/inbox counts |
| **Wave 2** | 其余 **Web / Clipper P1**（`L3-P1-*`、`L4-P1-*`）+ 基线 `H4` | 预检竞态测试、`personalNote` 四路径、single-writer 队列、MV3 保活 |
| **Wave 3** | 其余 **Mobile / Vault / First-Bind / Native P1**（`L5-P1-*`、`L6-P1-*`、基线 `H1/H2/H3残余/H5/H6/H7`） | `local_only` 读写/Space Hub/任务字段/ZIP complete 语义/迁移双源状态机全绿 |
| **Wave 4** | 全量 **P2**（分 4 个子批次：Server+SDK+Editor / Web / Clipper / Mobile+Vault） | 对应包单测 + `lint` + `typecheck` 全绿 |
| **Wave 5** | 全量 **P3**（`L1` + 63 项）+ **5 组重复实现收敛** + **23 个贴墙大文件/巨型函数/高 CC 拆解** | 目标逻辑文件降到 `<= 850L` 留余量、高 CC 函数降到 `<= 25–30` |
| **Wave 6** | **健康门禁与 `check-ratchet-lock` 盲区全量封堵** + 基线棘轮收紧 | `check:static` / `check:ratchet-lock --require-distinct-base` / `lint` / `typecheck` / `test` 终验 |

---

## 1. 基线定量快照（`origin/dev..HEAD` 623 个变更生产文件）

| 指标 | Stage 6A (`77d71669..87706654`) | 全 V2 (`origin/dev..87706654`) | 当前 `check:health` 拦截情况 |
| --- | ---: | ---: | --- |
| `ignoreExpectedError()` 调用 | +27 (`0 -> 27`) | +60 (`10 -> 70`；全仓 prod `212 -> 272`) | **无棘轮** |
| `typeof` 表达式 | +58 (`45 -> 103`) | +252 (`411 -> 663`) | **未拦截** |
| `instanceof` / `typePredicates` | +4 / +2 | +37 / +17 | **未拦截** |
| `Record<string, unknown>` | +3 (`13 -> 16`) | +55 (`89 -> 144`) | 仅 `reportOnly` |
| `as NonConst` 类型断言 | +7 (`25 -> 32`) | +71 (`210 -> 281`) | **未拦截** |
| `JSON.parse()` 调用 | +4 (`0 -> 4`) | +13 (`14 -> 27`) | 仅拦 `as T` |
| `?: T \| null \| undefined` | +18 (`28 -> 46`) | +90 (`301 -> 391`) | **未拦截** |
| `useEffect` / `useState<boolean>` | +9 / +6 | +36 / +51 | **未拦截** |
| 非空 `.catch(() => { ... })` | +7 (`8 -> 15`) | +20 (`116 -> 136`) | **未拦截** |
| `void` 表达式 / `void async IIFE` | +26 / +3 | +112 / +4 | 仅 `reportOnly` |
| `switch` 无 `default` | +1 (`2 -> 3`) | +5 (`16 -> 21`) | 仅 `reportOnly` |
| 绕棘轮三元（`x ? x : "" / [] / {} / null` / `typeof`） | 多处 | 新增行 194 处（精确 `x ? x : literal` 28 处） | **未拦截** |
| `Math.random()` 造 ID/后缀 | 1 | 4 | **未拦截** |

---

## 2. Wave 0 — 全部 P0 / Critical（含已升级基线项）

- [x] **`C1` [P0] `useLocalVaultReplicaValue` 内联 reader 触发无限重读死循环** _(已复核 CONFIRMED · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/src/shell/local-vault-queries.ts:821-834, 935-957`；调用点：`apps/mobile/app/search.tsx:81`、`apps/mobile/app/trash.tsx:27-30`、`apps/mobile/src/features/tasks/TaskDetailMetaSection.tsx:492-502`
  - **问题**：`reader` 在 `useEffect` 依赖数组中；上述 3 文件 5 处传内联箭头函数，每次查询返回新数组触发重渲染 → 新 closure → 再读 SQLite。
  - **修复**：调用点全部用 `useCallback` 稳定，或让 Hook 用 `useRef` 持有最新 `reader` 仅依赖 `refreshKey/revision/session`；并补静态/单测防回归。

- [x] **`C2` [P0] 本地→远端迁移静默大面积丢字段 + blob 全文字符串替换误伤** _(已复核 UPGRADED · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/src/api/first-bind-migration-adapter.ts:159-169, 210-235, 248-266, 303-336, 338-389, 395-420`
  - **丢失字段**：
    - Space：`archivedAt`、`guidanceDocId`
    - Document：`docStatus`、`icon`、`slug`、`properties`、`aliases`、`visibility`、`trashedAt`、`sourceMeta`
    - Project：`properties`、`leadId`、`descriptionDocId`、`guidanceDocId`、`tags`、`trashedAt`、`archivedAt`
    - Task：`dueTimeMin`、`scheduledSlot`、`scheduledStartMin`、`durationMin`、`timezone`、`properties`、`recurrenceRule`、`recurrenceMode`、`estimate`、`assigneeId`、`milestoneId`、`scheduledEndDate`、`sourceKind`、`canceledAt`、`trashedAt`（且 `completedAt` 经 `/complete` 被改写成服务端当前时间）
    - EntityLink：`anchor`、`reanchorStatus`
  - **附加问题**：`rewriteBlobReferences`（`159-169`）用全局 `split(localBlobId).join(remoteBlobId)`，会误伤正文/代码块或存在前缀包含关系的 ID。
  - **修复**：按 `packages/core` 远端 create schema 补齐完整字段映射（不可无损迁移字段在 preflight 显式阻断提示）；blob 引用替换限定在 Markdown 链接/附件语法内，且按 ID 长度降序单遍替换。注意同步修复 `GET /api/v1/spaces` readback 对 archived 的计数口径。

- [x] **`C3` [P0] `readExistingVersionInTx` 吞掉损坏 JSON（及合法非对象 JSON）返回空对象，下次写入永久抹掉用户数据** _(已复核 UPGRADED · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/src/storage/local-vault-sqlite-ops.ts:339-359`
  - **问题**：`catch` 调 `ignoreExpectedError(err, "parse_invalid")` 返回 `{ version, data: {} }`；同时 `isPlainRecord(parsed) ? parsed : {}` 对合法但非对象的 JSON（数组/字符串/数字）也静默返回 `{}`。后续 `upsert*` 在 `...prev` 上写回覆盖整行。
  - **修复**：遇 JSON 解析失败或非 plain object 一律 fail-closed 抛错（或隔离至 quarantine 表），禁止向写路径返回空对象。

- [x] **`L5-P0-1` [P0] `local_only` 模式文档编辑无法保存，且崩溃草稿被禁用，退出/崩溃将丢失编辑** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：
  - `apps/mobile/src/providers/MobileSdkSyncProvider.tsx:426-439`（`isLocalOnly` 时无 baseUrl/authMode，`client = fallbackClient` 即 disconnected client）
  - `apps/mobile/src/providers/MobileSdkSyncProvider.tsx:569-577`（`engine={isLocalOnly ? null : ...}`）
  - `apps/mobile/src/editor/useDocumentSaveLifecycle.ts:251-281`（保存直接走 `useLocalFirstSaveDocumentContent` / `useLocalFirstOutlineBatch`）
  - `packages/sdk/src/react/sync/local-first-documents.ts:481-490`（`!syncCtx?.engine` 时 `requireInkadeClient(...).documents.update(...)`）
  - `apps/mobile/src/api/mobile-client-factory.ts:67-80`（`disconnectedFetch` 直接 `Promise.reject(new TypeError("Inkade server is not configured"))`）
  - `apps/mobile/src/editor/crash-drafts.ts:145-154`（`resolveMobileCrashDraftOwnerKey` 在 `connection.status !== "connected"` 时返回 `undefined`，而 `local_only` 在 `app-store.ts` 的 `setLocalVaultSession` 中把 `connection` 置为 `{ status: "unconfigured" }`）
  - `apps/mobile/src/editor/useDocumentSaveLifecycle.ts:443-455`（无 ownerKey 时直接跳过 crash-draft 恢复）
  - `apps/mobile/src/editor/useCrashDraftPersistence.ts:70-75`（无 ownerKey 时 `markControllerDirtySafe` 直接 return，不写草稿）
  - **证据**：`local_only` 文档读取有专门 `useLocalVaultDocumentDetail` 分支，但保存/outline 批次没有 local-vault 分支；`useLocalFirstSaveDocumentContent` 在 `engine === null` 时唯一路径是调用 disconnected client，必然 reject；同时 `ownerKey` 依赖 connected whoami，而 `local_only` 永远是 `unconfigured`，导致 `findRecoverableCrashDraft` 不执行、`markControllerDirtySafe` 不落盘。
  - **影响**：在本地模式打开任意文档编辑，自动保存失败；退出/崩溃时 `persistCrashDraftNow` 也无法持久化，用户编辑内容没有任何恢复副本，造成确定性数据丢失。这是 Stage 4 本地模式的核心能力，非边缘路径。
  - **建议修复**：
  1. 在 `useDocumentSaveLifecycle` / `useDocumentActions` / `DailyOutlineStream` 等处补齐 local-vault writer 分支（文档内容 + outline batch 属于 `LocalVaultSession.writer`/store 能力），或让 SDK local-first hooks 能感知 `LocalVaultSession` 并写本地 vault。
  2. 定义本地 owner key（例如 `local::<vaultId>`），让 `resolveMobileCrashDraftOwnerKey` / `resolveCurrentOwnerKey` 在 `local_only` 返回本地 vault owner，恢复 crash-draft 保存与恢复。
  3. 增加 local_only 编辑器“编辑→自动保存→杀进程→重开”的集成测试与崩溃草稿恢复测试。

  ---


---

## 3. 初版台账其余条目（H1–H7、M1–M7、L1）

### 3.1 High（H1–H7）

- [x] **`H1` [P1] `export-markdown-file.ts` 9 处 `ignoreExpectedError` 错标 I/O 错误为 `unsupported_platform`** _(CONFIRMED · 已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/editor/export-markdown-file.ts:123,147,161,186,210,231,245,265,283`（`:161` 为 `cleanup_best_effort`，其余 8 处为 `unsupported_platform`）
  - **修复**：仅对真正平台不支持/取消分支归类 expected，磁盘/写入/分享 I/O 错误保留真实错误状态并提示用户。

- [x] **`H2` [P1] `staged-share-attachment.ts` 纯时间戳拼 `attachmentId` 同毫秒必撞** _(CONFIRMED · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/src/capture/staged-share-attachment.ts:192`
  - **修复**：将 `att_share_${Date.now().toString(36)}` 改为共享 CSPRNG/ULID ID 生成器。

- [x] **`H3` [P1] `useTasksWidgetIntegration.ts`：双重挂载（`5891bfc5`）与 `tasks.get` 吞错均已全清（`82acf25f`）**
  - **已完成**：`useMobileWidgetSnapshotSync()` 双重挂载在 `d3696569`/`5891bfc5` 已移除，当前仅 `apps/mobile/app/(tabs)/_layout.tsx:60` 单点调用。
  - **待修**：`apps/mobile/src/features/tasks/useTasksWidgetIntegration.ts:280-283` 将 `sdkCtx.client.tasks.get` 的所有异常（网络/401/500）吞为 `ignoreExpectedError(err, "not_found")`；改为仅 404 视作 `not_found`，其余向上抛出提示错误。

- [x] **`H4` [P1] Web 拆卡弹窗静默吞错、40 并发风暴、搜索异常误吞与重复 `.find()`** _(CONFIRMED · 已修 `1e5c73d3`)_
  - **位置**：`apps/web/src/features/docs/DocumentCardSplitDialog.tsx:176-205, 408-409, 440-443`；`apps/web/src/features/docs/document-card-split.ts:218-248, 260, 289-294`
  - **修复**：补齐 execute 失败 Toast/错误展示（去掉静默 `.catch(() => { setExecuting(false); })`）；对最多 20 张候选的查重加并发上限；区分 401/403/500 与离线/无结果；`isVersionConflictError` 改为仅信结构化 HTTP/错误码；消除重复 `hints.find(...)`；并结合 `L3-P2` 修复代码块标题误拆与权限 fail-open。

- [x] **`H5` [P1] First-bind 取消/冻结/注册表损坏时序脑裂 + `runStageBindBlobs` 无断点** _(UPGRADED · 已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/api/first-bind-migration-runner.ts:159-177, 328-350, 795-804`；`apps/mobile/src/storage/local-vault-store.ts:166-172`；`apps/mobile/src/features/connect/useConnectFirstBindController.ts:118-127, 134`
  - **修复**：`cancelFirstBindMigration` 改为先提交 dual-source abort 再 `setFrozen(false)`；注册表 `corrupt` 时 `openLocalVaultStore` fail-closed 冻结写入且 `executeAtomicSwitchForward` 阻止写 `completed`；`runStageBindBlobs` 持久化 per-blob bind 进度；同步协同 `L6-P1-4`（controller 传 `sourceHandle` 与 `handleKeepLocalOnly`）。

- [x] **`H6` [P1] `parseJsonOrThrow` 吞 200 非法 JSON、`countRemoteEntityLinks` 500 截断与 `countVerifiedRemoteBlobs` N+1** _(UPGRADED · 已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/api/first-bind-migration-adapter.ts:539-570, 687-759`
  - **修复**：仅非 2xx 允许容错解析错误体，2xx 非法 JSON 直接抛错（同步修 `ensureWorkflowStates`）；`countRemoteEntityLinks` 加游标分页循环（且覆盖远端多出链接）；`countVerifiedRemoteBlobs` 批量化/并发受控查询；`GET /api/v1/attachments` 如无 `total` 须显式核实分页契约。

- [x] **`H7` [P1] Local-vault 读写 schema 漂移、更新丢字段、删文档留孤儿、SavedView 过滤全丢、MD 误入纯文本列** _(CONFIRMED · 已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/storage/local-vault-store.ts:404-415, 445, 458, 574-586, 626-645, 709-711, 782-783, 828-830`；`apps/mobile/src/shell/local-vault-queries.ts:259, 273-286, 297-308, 317, 330, 537-542`
  - **修复**：统一 `upsertProject` 写入 `name/status` 并对齐 `ProjectStatus`（消除 `"active" -> "in_progress"` 漂移）；`upsertSpace` 展开 `...prev`；`upsertCustomObject` 支持显式 `coverBlobId: null` 清空；`deleteDocument` 级联清理 `entity_link`/blobs 并补 `scope_root_type`；`readLocalVaultSavedViews` 保留 `filter/visibleColumns/columnWidths/sortRules`；纯文本列改为 `stripMarkdownToPlainText`；`normalizeLocalVaultTask` 不伪造 `completedAt` 且读取 `parentTaskId`（协同 `L6-P2-15/17`）。

### 3.2 Medium / Low（M1–M7、L1）

- [x] **`M1` [P2] 魔术前缀 `[INKADE_LOOKUP_READ_ONLY]` 跨包重复与协议走私** _(已修 `59c296d2`)_
  - **位置**：`apps/server/src/services/ai-rewrite-service.ts:45`；`packages/editor/src/article/menus/inline-rewrite-transaction.ts:10`
  - **修复**：提升为请求契约显式字段 `mode: "rewrite" | "lookup"`，由 `@inkade/core` 单一导出。

- [x] **`M2` [P2] 绕 `??` 棘轮的冗余三元（新增行 194 处，精确 `x ? x : literal` 28 处）** _(已全仓清理 `6ff4004e` / `01e71048` / `afde8316` / `82acf25f`，Wave 6 `GATE-4` 纳入 AST 守护)_
  - **示例**：`useTasksWidgetIntegration.ts:59,66,69,72,270,323`、`DocumentCardSplitDialog.tsx:330,335,403,412`、`local-vault-blobs.ts:199`
  - **修复**：清理所有为躲 `??` 而改写的冗余三元，并在 Wave 6 将其纳入 AST 检测。

- [x] **`M3` [P2] 边界手写 `JSON.parse` + 手动 `typeof`/`isPlainRecord` 与未使用参数字段** _(已修 `2f05f4fc` + `82acf25f`)_
  - **位置**：`apps/mobile/src/lib/staged-share-intent.ts:74-87, 214-243`；`apps/mobile/src/capture/staged-share-attachment.ts:83-91, 141-150, 264`
  - **修复**：边界统一用 schema 解析一次；收窄 `applyStagedShareAttachmentToForm` 的 `form` 入参（删除 5 个未使用字段）。

- [x] **`M4` [P2] Native 插件/桥接盲区：大段字符串 Swift + 多处 `try?` + 7 处 `ignoreExpectedError`** _(已修 `82acf25f`，原生工程编译待 Xcode/Gradle 真机复验)_
  - **位置**：`apps/mobile/plugins/with-ios-share-and-widgets.js` (798L)、`InkadeOfflineShellModule.swift`、`apps/mobile/modules/inkade-offline-shell/index.ts:359-479`
  - **修复**：桥接层区分“无能力/不存在”与“权限/写盘失败”，停止全部降级为 `null/false/0`；拆出原生模板或补生成物静态检查。

- [x] **`M5` [P2] `local-vault-queries.ts` Silent `.catch()`、全表扫描、FTS 吞错与 7+ 未校验 `as` 断言** _(已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/shell/local-vault-queries.ts:134, 155, 172, 185, 217-219, 368, 412, 617, 710, 950`
  - **修复**：暴露读错误状态；列表/日报走热列查询；`searchLocalVault` 按 `kindFilter` 按需加载；FTS 异常仅预期语法错才回退且正文匹配覆盖 `contentText`；替换 unvalidated `as` 断言。

- [x] **`M6` [P2] 存储层枚举缺校验、companion DB 缺 pragma 与 blob 写入竞态** _(已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/storage/local-vault-registry.ts:328-338, 353`；`apps/mobile/src/storage/first-bind-migration-store.ts:148-190`；`apps/mobile/src/storage/local-vault-blobs.ts:146, 240, 470+`
  - **修复**：补 `nonEmptyDecision` 枚举校验与损坏 `resumeFromPhase` 返回 `corrupt`；`first-bind-migration-store` 补运行期行校验与 `applyMobileSqlitePragmas`；`local-vault-blobs` 临时名改 CSPRNG、`assertWritable` 补查 `closed`/`isWriteAllowed`、`cleanupOrphanTempParts` 加 in-flight 保护。

- [x] **`M7` [P2] `first-bind` 重复编解码/幂等键/计数口径混乱** _(已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/api/first-bind-migration-adapter.ts:62`；`apps/mobile/src/api/first-bind-migration-runner.ts:255, 299, 530`
  - **修复**：删除手写 `encodeBytesToBase64` 改用 `base64-js`；复用导出的 `formatMigration*IdempotencyKey`；统一 `migratedBlobs/Entities` 为成功计数。

- [x] **`L1` [P3] 4 处 `Math.random()` 造 ID/后缀 + 个人 Prompt 模板 Badge 裸露英文内部 key** _(已全清 `82acf25f` / `6ff4004e` / `afde8316`)_
  - **位置**：`apps/web/src/pages/settings/PersonalPromptTemplatesSection.tsx:30-32, 157`；`apps/mobile/src/features/connect/useConnectFirstBindController.ts:32`；`apps/mobile/src/features/tasks/useMobileTaskActions.ts:389`；`apps/mobile/src/storage/local-vault-blobs.ts:146`
  - **修复**：统一改用安全随机/ULID ID 工具；`builtInKey` 映射至 `@inkade/i18n` 文案。

---

## 4. Wave 1 — Server / DB / Sync / SDK / Editor P1

覆盖 Lane 1 与 Lane 2 的全部新增 P1（共 8 项）。

- [x] **`L1-P1-1` [P1] 公共站点/分享的 wikilink 清洗只匹配精确 title/slug/id，路径形式或带 `.md` 的私有文档链接会把私有目标原样输出到公开页面** _(Lane 1 (Server/DB/Sync/Core) · 已修 `2f05f4fc`)_
  - **位置**：
  - `apps/server/src/services/public-view-renderer.ts:86-94`（`addDocLookupKeys` 只加入 `id`、`slug`、`title`、display title）
  - `apps/server/src/services/public-view-renderer.ts:117-138`（`resolvePublicWikilinkReplacement`）
  - `apps/server/src/services/public-view-renderer.ts:146-156`（`sanitizePublicWikilinksInText`）
  - 调用方：`apps/server/src/services/public-site/selection.ts:404-452, 487-560`、`apps/server/src/services/public-site/feeds.ts:180-205`、`apps/server/src/services/share-service.ts:275-305`
  - **证据**：
  - `buildPublicWikilinkKeySet` 只收集 document 的 `id`/`slug`/`title`/display title。
  - `resolvePublicWikilinkReplacement` 对既不在 `publicDocKeys` 也不在 `privateDocKeys` 的非 embed 链接，结尾直接返回原始 `link.target` / `${link.target}#${link.anchor}`（第 137-138 行）。
  - Obsidian/Inkade 合法链接常见形式包括 `[[Folder/Private Title]]`、`[[Private Title.md]]`、`[[some/path/private-note]]`。这些目标字符串不等于 `privateDocKeys` 中的 title/slug/id，因此会落入“未解析链接”分支并作为普通文本原样出现在公开 Garden JSON/HTML、RSS/Atom、公开 Share 的正文与 outline 节点中。
  - 同时 `excerptMayLeakPrivateKey` 只有在命中 `[[` 或私有 key 时才重算 excerpt；即便命中并重算，`sanitizePublicWikilinksInText` 也会因为同一精确匹配问题保留 `Folder/Private Title`，随后 `extractExcerpt` 仍将私有路径/标题输出。
  - **影响**：公开 Digital Garden、公开 Share、RSS/Atom 可泄漏未发布/回收站/系统隐藏文档的标题或路径；Stage 5B 新增的零泄漏边界仅覆盖了测试中的精确标题/ slug/id 形式，未覆盖路径限定与 `.md` 形式。
  - **修复建议**：
  1. 将 wikilink target 规范化为候选 basename：去掉可选 `.md`、按 `/` 取最后一段，再对 title/slug/id 匹配；或对工作区所有文档额外建立路径/文件名索引。
  2. 对**所有未解析/未授权**的非公共 target 默认 fail-closed（保留 alias，否则 `""`），不要回退输出原始 target；只有明确属于 `publicDocKeys` 的 target 才保留 wikilink 或 `target#anchor`。
  3. 在 `public-boundary.test.ts` 增加 `[[Folder/Private Title]]`、`[[Private Title.md]]`、`[[Private Title#heading|alias]]` 回归用例。

- [x] **`L1-P1-2` [P1] Sync-Engine 直接请求去重（engine-drafts）对过期、已裁剪、损坏缓存一律回落重新执行写操作，且固定 `sessionGeneration: 0` 绕过 RPC 代际校验** _(Lane 1 (Server/DB/Sync/Core) · 已修 `59c296d2`)_
  - **位置**：
  - `packages/sync-engine/src/core/engine-drafts.ts:108-175`（固定 5 分钟窗口、`tryDecode*` 吞掉 `JSON.parse` 错误返回 `null`）
  - `packages/sync-engine/src/core/engine-drafts.ts:198-204, 237-243, 351-357`（过期/无记录/解码失败后直接继续执行写）
  - `packages/sync-engine/src/core/engine-drafts.ts:226-231, 265-271, 339-345, 387-393`（固定 `sessionGeneration: 0`）
  - 对照治理实现：`packages/sync-engine/src/sqlite/outbox-dedup.ts:147-209`（`executeWithRpcDedupInTx` 对过期/已裁剪/代际不匹配显式抛错，绝不重新执行）
  - **证据**：
  - `executeWithRpcDedupInTx` 的契约明确：过期记录抛 `RPC_REQUEST_EXPIRED`；命中 `rpc_dedup_pruned_before_ms` 的迟到请求抛 `RPC_REQUEST_EXPIRED`；generation 不匹配抛 `RPC_STALE_GENERATION`；缓存结果损坏不会重新执行。
  - 但 `enqueueSingleMutationWithProjectionForContext` / `enqueueMutationGroupWithProjectionForContext` 自己实现了一套直接请求去重：
    - `if (existing && nowMs - existing.createdAt <= RETENTION) { decoded = ...; if (decoded) return decoded; }`，条件不满足就继续 `enqueueWithCompaction`，即**过期或已裁剪请求会被当作新写执行**，造成重复 mutation；
    - `tryDecodeCachedSingleResult` / `tryDecodeCachedGroupResult` 捕获 `JSON.parse` 异常后 `ignoreExpectedError(error, "parse_invalid")` 返回 `null`，同样导致重新执行写，而不是 fail-closed；
    - 写入的 `sessionGeneration` 永远是 `0`，且读取 `getRpcDedup(requestId)` 不校验 `existing.sessionGeneration`，与 `outbox-dedup.ts` 的代际隔离契约不一致；
    - 未检查 `local_outbox_meta.rpc_dedup_pruned_before_ms` 裁剪水位，已经被 `pruneRpcDedupSql` 删除的迟到重试会被当成全新写。
  - `isValidOutboxRecord` (`:122-131`) 对 `status` 只检查 `typeof === "string"`、对 `op` 只检查 `isPlainRecord`，以类型谓词掩盖了未校验的 `OutboxMutationRecord` 强转；损坏/篡改的 JSON 可能把非法 `status`/`op` 送入后续代码。
  - 非原子分支（`ctx.runAtomicWriteTx` 为空时，`:244-272, 358-395`）去重读取、outbox 写入、replica 应用、`putRpcDedup` 分属多次独立 async 调用，无事务保护；中途崩溃/抛错会导致重复写或 dedup 记录与 outbox/replica 不一致。
  - **影响**：离线队列 / 浏览器标签 RPC 的同一 `requestId` 重试在 5 分钟后、裁剪后或缓存损坏时会重复写入；跨 session 代际可能重放过期结果；这是离线同步幂等性护栏上的真实数据重复风险，且与 `outbox-dedup.ts` 已有严格实现形成双 SSOT 漂移。
  - **修复建议**：
  1. 直接请求路径统一复用 `executeWithRpcDedupInTx` / `runWithRpcDedup`（或抽出单一纯决策函数），不要复制另一套去重逻辑。
  2. 对已有记录但过期、无法解码或命中裁剪水位时显式失败（`RPC_REQUEST_EXPIRED` / 冲突），严禁回落为新的 `enqueueWithCompaction`。
  3. 透传真实 `sessionGeneration` 并在 replay 时校验；移除固定 `0`。
  4. `isValidOutboxRecord` 使用 `SYNC_OP_NAMES` / outbox status 字面量集合进行完整校验，或改用 schema 解析。
  5. 非原子分支至少在可用时包裹 `runAtomicWriteTx`；不支持事务的后端需明确标注 durability 边界并避免写后崩溃重复。

- [x] **`L1-P1-3` [P1] 备份导出/恢复的 Tasks & Relations 存在静默数据丢失：回收站任务不导出、完成/取消/回收时间被改写、links 超过 1000 条截断** _(Lane 1 (Server/DB/Sync/Core) · 已修 `59c296d2`)_
  - **位置**：
  - `apps/server/src/services/export/tasks-and-relations.ts:19, 123-162, 195-203`（`LINK_EXPORT_LIMIT = 1000`；`includeTrashed: false`；500 页循环无截断标记）
  - `apps/server/src/services/export/tasks-and-relations.ts:56-84`（`serializeTaskForExport` 导出 `completedAt`/`canceledAt`/`trashedAt`）
  - `apps/server/src/services/import/parsers/tasks-relations.ts:241-259`（解析 `completedAt`/`canceledAt`/`trashedAt`）
  - `apps/server/src/services/import/commit/tasks-and-relations.ts:234-272`（创建任务只传 `statusId`；未传 `completedAt`/`canceledAt`；`trashedAt` 只调用 `updateTask({ trashed: true })`）
  - `packages/db/src/repositories/sqlite/stores/work/task-ops.ts:215-270`（`createTask` 用 `ts = nowIso()` 作为 `completedAt`/`canceledAt`；`updateTask` 支持 repo options `completedAt/canceledAt` 但导入未使用）
  - **证据**：
  - 导出侧明确 `includeTrashed: false`，因此回收站中的任务永远不会进入 `_inkade/tasks.json`；但序列化器仍导出 `trashedAt`，解析器也实现了 `trashedAt` 字段，说明这是漏接而非有意放弃。
  - 导入侧 `createTaskCommand` 将 `candidate.statusId` 转成 `statusId` 后调用 `createTask`，但未传递原始的 `completedAt`/`canceledAt`。`createTask` 内部将完成/取消时间设为 `nowIso()`；`updateTask` 的 `UpdateTaskRepoOptions` 明明支持 `completedAt`/`canceledAt`（`work.store.ts:157-160`），却没有被用于恢复原始时间。
  - `candidate.trashedAt` 分支仅调用 `updateTask({ trashed: true })`，丢弃原始回收时间（虽然目前导出侧不产生回收任务）。
  - 任务 `serializeTaskForExport` 未导出 `trustTier`、`sourceKind`、`assigneeId`、`milestoneId`、`reporterId`；导入时 `createTaskCommand` 根据当前导入者重新推导 `trustTier`（`:224-227, 268`）。若备份来自 agent 生成任务（`agent_authored`），由 owner 导入后会变成 owner 推导的 trust tier，构成元数据丢失与 trust tier 升级。
  - `buildWorkspaceTasksAndRelationsExport` 对 links 只调用一次 `listLinks(... limit: 1000)`；底层 `queryLinksWithScope` 最大强制 1000（`packages/db/src/repositories/sqlite/stores/object/entity-link.ts:319`），超过 1000 条关系链接被静默丢弃且没有 `partial` 标记或 warning。任务分页最多 500 页（100k 条），达到上限同样静默返回。
  - **影响**：全工作区 ZIP 备份恢复不可逆丢失回收站任务、原始完成/取消时间和 agent 任务 trust tier；大工作区关系链接静默截断，而备份 manifest 仍可能声明 `complete`。
  - **修复建议**：
  1. 导出任务改为 `includeTrashed: true`（若产品策略确实排除回收站，则移除 `trashedAt` 字段并在 manifest 标记 partial/warning，不能静默）。
  2. 导入创建任务后使用 `updateTask(..., { completedAt: candidate.completedAt, canceledAt: candidate.canceledAt })`（或扩展 `createTask` repo options）恢复原时间；对 `trashedAt` 使用 repo 层显式时间恢复。
  3. 导出 `trustTier`/`sourceKind` 等关键元数据，并在导入时限制/校验 trust tier 不得因恢复而升级。
  4. 对 `listLinks` 实现 `before` 游标分页拉全量（或超过上限时明确报错/标记 partial），任务分页 likewise 返回截断状态。

- [x] **`L1-P1-4` [P1] 备份任务/关系解析与恢复的诊断被降级为 `warning`，丢失任务或关系后整体仍报告 `completeness: "complete"`** _(Lane 1 (Server/DB/Sync/Core) · 已修 `59c296d2`)_
  - **位置**：
  - `apps/server/src/services/import/parsers/tasks-relations.ts:118-126, 130-138, 209-216, 220-229, 307-315, 323-331`（无效条目使用 `severity: "warning"`, `code: "export_warning"`）
  - `apps/server/src/services/import/parsers/tasks-relations.ts:289-297, 401-409`（整个 malformed `_inkade/tasks.json` / `_inkade/relations.json` 被捕获后仍用 `warning` + 返回 `null`）
  - `apps/server/src/services/import/diagnostics.ts:45-52`（`resolveImportCompleteness` 只把 `severity === "error"` 或 attachment partial 计为 partial）
  - `apps/server/src/services/import/commit/tasks-and-relations.ts:422-438, 496-540`（关系源/目标缺失、越权时只记 `warning`，导入继续）
  - **证据**：
  - `readInkadeTasksManifest` 捕获 JSON 解析/版本错误后记录 `manifestPath: "_inkade/warnings.json"`、`severity: "warning"`、`code: "export_warning"`，返回 `null`；`readInkadeRelationsManifest` 同样处理。
  - 每个无效 project/task/relation 条目也只写 warning，不写 error；`resolveImportCompleteness` 因此返回 `"complete"`。
  - 导入阶段关系端点解析失败 (`resolveRelationEndpoint` 返回 `null`) 或 scope 拒绝时调用 `recordSkippedWarning`，仍然只有 warning；`ImportCommitResult` 不返回 `restoredProjects/Tasks/Links` 计数（`import-service.ts:336-339` 的返回值被丢弃），调用方也无从得知实际恢复数量。
  - 此外这些诊断的 `manifestPath` 被写成 `_inkade/warnings.json`，而不是真正的 `_inkade/tasks.json` / `_inkade/relations.json`，会误导诊断展示与按 manifest 聚合逻辑。
  - **影响**：含损坏/不支持版本 `_inkade/tasks.json` 的恢复结果被宣称为完整备份；任务/关系被静默跳过而 UI/API 显示 `complete`，用户在灾难恢复后才发现数据缺失。
  - **修复建议**：
  1. 将 malformed/unsupported tasks/relations manifest 以及 invalid entry 记为 `severity: "error"`（并指向正确 manifestPath），或作为 `fatal` 诊断在 `assertImportCommitScope` 前拒绝。
  2. 关系跳过（缺失/越权）应区分：源数据缺失记为 error/partial；权限裁剪可记 warning 但若存在 scope 裁剪导致 skipped，应把导入结果标记 partial 并返回 `restoredLinks/restoredTasks` 实际计数。
  3. 将 `commitImportedTasksAndRelations` 的返回计数并入 `ImportCommitResult`，并在 manifest/completeness 中反映跳过数。

  ---

- [x] **`L2-P1-1` [P1] `inline-rewrite-transaction` 未隔离 ProseMirror 历史分组，且“撤销改写”会无条件 `undo()` 最近编辑** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor/src/article/menus/inline-rewrite-transaction.ts:274-280`（`.setMeta("inkadeInlineRewrite", true)` 后直接 `view.dispatch(tr)`）
  - `packages/editor/src/article/menus/AdeInlineActionMenu.tsx:124-128`（`handleUndoApplied` 无条件 `editor.commands.undo()`）
  - `packages/editor-host/src/mobile-editor-host-dispatch.ts:396-403`（`DELIVERY_FAILED` 时 `executeCommand("undo")` 作为回滚手段）
  - **证据**
  - `prosemirror-history@1.5.2` 的 `applyTransaction` 只在 `closeHistory` meta 或超过 `newGroupDelay`（默认 500ms）才开启新 undo group；自定义 meta `"inkadeInlineRewrite"` 不被 history 插件识别。`inline-rewrite-transaction.ts:274-276` 未调用 `closeHistory(tr)`，若用户在 500ms 内刚完成输入/上一事务，改写事务会并入同一个 undo group，一次 Cmd/Ctrl+Z 或 host 回滚会连同改写前的输入一起撤销。
  - `AdeInlineActionMenu.tsx:124-128` 在“已应用改写”状态条点击 Undo 时，只要用户在改写后继续输入/插入了别的内容，`editor.commands.undo()` 撤销的是**最近一次**历史事件（用户后续编辑），而不是这次改写，导致静默撤错内容。
  - `mobile-editor-host-dispatch.ts:399-401` 把 `executeCommand("undo")` 当作交付失败时的原子回滚；同样受历史分组影响，可能回滚掉改写前的内容。
  - **影响**
  - 违反本功能核心承诺（“single-step undo atomically reverts the entire rewrite”）；出现“撤销改写却把用户刚打的字删掉”/“host 保存失败回退多步内容”的真实数据损坏路径。
  - **具体修复**
  - 在 `applyInlineRewriteSingleTransaction` 构造事务时使用 `closeHistory(tr)`（`@tiptap/pm/history`）或在 dispatch 前/后强制关闭历史分组，并保留自定义 meta 仅作业务标记。
  - “已应用改写”的 Undo 不应依赖当前历史栈顶端：应记录改写后文档快照/事务范围或在编辑器 `update` 后把 applied bar 标记为“需重新确认”，至少在撤销前校验该事务仍是最近一个非 selection 编辑；否则改为基于保存的 `{from,to,originalText,replacementText}` 做一次逆替换事务（同样 `closeHistory`）。
  - host 交付失败回滚使用同一个已关闭历史分组的逆替换事务，而非裸 `undo`。

- [x] **`L2-P1-2` [P1] `InlineLookupPopover` 把易变的 `onLookupStream` 放入 effect 依赖，父组件任何重渲染都会中止并重发 AI 请求** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor/src/article/menus/InlineLookupPopover.tsx:154-192`（`useEffect(..., [editor, onLookupStream, selectionRange.text, t])`，清理函数 `controller.abort()`，开头 `setState({ phase: "loading", text: "" })` 清空已累计文本）
  - `packages/editor/src/article/ArticleEditor.tsx:150` 直接透传 `onAiLookupStream`
  - 实际调用方证据（跨 lane，仅作证明）：`apps/web/src/features/docs/DocumentDetailStage.tsx:103-152,285` 每次渲染重新 `buildArticleEditBridgeActions(...)`，每次生成新的 `onAiLookupStream: async (...) => ...` 函数身份
  - **证据**
  - `InlineLookupPopover` 的 effect 依赖包含 `onLookupStream`；而父级 `DocumentDetailStage` 每次渲染都重新构造 `actions` 与箭头函数，身份必定变化。`ArticleEditor` → `ArticleEditorOverlays` 原样透传，没有 `useRef`/`useCallback` 稳定化。
  - 任何父级重渲染（文档保存状态/同步状态/气泡其他状态更新）都会触发该 effect：先 cleanup abort 正在流式返回的请求，然后 `setState({phase:"loading", text:""})` 清空已有结果，再发起一次新 AI 请求。
  - **影响**
  - 流式释义内容闪烁/丢失；重复计费与后端 AI 配额浪费；若父级在请求期间因同步/保存频繁重渲染，表现为反复重启的“卡在加载中”或重复网络请求。
  - **具体修复**
  - 把 `onLookupStream` 存入 `latestCallbackRef`（每次 render 同步更新），effect 只依赖稳定键 `editor`、`selectionRange.text`（必要时加稳定 `requestKey`）；`t` 同理用 ref/仅在错误处理时读取最新 translator。
  - 或在 `AdeInlineActionMenu`/`InlineLookupPopover` 调用方强制 `onLookupStream` 以稳定 `useCallback` 提供，并在文档中要求。

- [x] **`L2-P1-3` [P1] `pendingPromoteIntentsByKey` 仅按“文档+关系+锚点+space+标题”去重：同标题的并发/失败重试 checklist/quick-add 任务会合并成同一个 task/link** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/sdk/src/react/sync/local-first-task-helpers.ts:275-303`（`derivePromoteIntentKey` 只拼 `sourceDocumentId::relation::anchorKey::spaceId::title`）
  - `packages/sdk/src/react/sync/local-first-tasks.ts:481-502,903-911`（`readPendingPromoteIntent` 命中后复用 `stableIntent.taskId/linkId/requestId`，`applyOptimistic` 也直接使用 `stableIntent.taskId`）
  - 现有调用方确实不传 `outlineNodeId`/`anchor`：`apps/web/src/features/docs/useDocumentTaskEmbedHandlers.ts:151-170`（checklist 提升）、`:174-198`（quick create）、`DocumentTasksPopover.tsx:225-260`（快速添加）；`derivePromoteIntentKey` 的 `anchorKey` 为空字符串
  - **证据**
  - 对同一文档中两个标题相同的 checklist 项（如两个 “Review”）或 quick-add 两次相同标题任务：
    1. 第一个 promote 失败后（如 online link 失败抛 `PartialTaskLinkError`，`clearPendingPromoteIntent` 只在 success 调用：`local-first-tasks.ts:929-931`），pending intent 在 TTL 5 分钟内保留；
    2. 第二次 promote 携带相同 `sourceDocumentId + relationKind + 空 anchor + spaceId + title`，`readPendingPromoteIntent` 命中，`applyOptimistic`/`runPromoteChecklistWithLink` 复用第一个的 `taskId/linkId/requestId`（local 分支还会直接复用 `existingRepairTask` 路径或覆盖同一 task/link 实体），而不是创建第二个独立任务。
  - 即使第一个成功，在第一个 `onSuccess` 清理之前并发提交两个同标题 promote（用户快速连续点选/离线队列并发）同样会命中同一 key，第二个会覆盖/复用第一个的实体 ID。
  - `pendingPromoteIntentsByKey` 还是模块级 Map（不按 QueryClient / 用户 / workspace 隔离），仅靠 64 条上限和惰性 TTL 清理。
  - **影响**
  - 合法创建的两个独立任务/链接被静默合并，或第二个 checklist 项被当作“修复第一个链接”，导致任务丢失/错链；属于低概率但真实的数据完整性缺陷。
  - **具体修复**
  - 为每次 promote 调用引入真正的 intent 标识：调用方生成 `intentId`/`requestId`（或在 vars 对象上缓存本次生成的随机/ULID token，类似 `pendingClientTaskIds` 的 WeakMap），key 必须包含该唯一 token；`derivePromoteIntentKey` 仅用于同一次重试的同一 vars 对象。
  - 若必须支持跨刷新重试，使用调用方传入的 `requestId`（现有 `LocalFirstPromoteChecklistInput.requestId`）或 `anchor.blockKey/outlineNodeId` 作为显式幂等键，并要求同标题任务调用方必传锚点；不要把“标题”作为幂等身份。`pendingPromoteIntentsByKey` 应至少按 QueryClient/workspace 隔离并仅保留待重试失败项。

- [x] **`L2-P1-4` [P1] Inbox 自评评论过滤只删除 `items`、不更新 `page.counts`（且 whoami 缓存缺失时过滤完全不生效）** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/sdk/src/react/replica/replica-inbox-feed-sync.ts:148-156`（命中自评 `CommentReply` 时 `changed = true; continue`，未进入 `nextItems`）
  - `packages/sdk/src/react/replica/replica-inbox-feed-sync.ts:225`（返回 `{ ...page, items: nextItems }`，`page.counts` 原样保留）
  - `packages/sdk/src/react/replica/replica-inbox-feed-sync.ts:41-51,307`（`readCachedViewerUserId` 只读 `whoami`/`sessionBoot` 缓存；都未命中时返回 null，过滤条件 `viewerUserId &&` 为假）
  - **证据**
  - `patchFeedPageFromReplica` 的循环在 `148-156` 对被判定为当前用户自评的 `comment_reply` 项直接 `continue`，但返回处 `{ ...page, items: nextItems }` 没有任何 `counts` 重算/递减。`page.counts` 中 `total` / `unread` / `comment_reply` / `actionableCount` 仍包含被移除的自评评论。
  - 功能注释（`inbox-rules.ts:270-276`）明确目标是“stay on the source document without polluting the viewer's Inbox queue or unread counts”，但当前只清队列 item，不清 unread/count 徽标；在冷启动 `whoami`/`sessionBoot` 尚未缓存时，`viewerUserId` 为 null，自评评论仍会留在缓存 feed 直到下一次缓存刷新（且 whoami 到达后不会触发补刷）。
  - **影响**
  - Inbox 侧边栏/标签未读数长期大于实际可见条目；点开 Inbox 出现“空列表但 unread > 0”或计数跳变；冷启动场景下功能确定性失效，自评评论仍污染队列。
  - **具体修复**
  - 在 `patchFeedPageFromReplica` 维护被移除的自评项集合，按 `page.counts` 字段语义扣减（或统一从 `nextItems` 重算 `total/unread/comment_reply` 等；若服务端 counts 与当前页 items 语义不同，应至少只扣减可确定属于被移除项且 `isRead === false` 的计数，并在 `kind` 过滤/无限页时给出明确口径）。
  - `viewerUserId` 未知时不要把结果当成已过滤；待 whoami/sessionBoot 到达后触发一次 `syncInboxFeedCachesFromReplica`，或由顶层传入当前会话的用户 ID；对显式 `viewerUserId: null` 不要用 `??` 回退到缓存（`307` 行应使用 `options?.viewerUserId !== undefined ? ... : readCached...`）。

  ---


## 5. Wave 2 — Web / Clipper P1

覆盖 Lane 3 与 Lane 4 的全部新增 P1（共 5 项）。

- [x] **`L3-P1-1` [P1] `features/desktop/LocalToRemoteMigrationWizard.tsx:112-155,180,354-358` — 预检请求无取消/请求代次校验，旧服务器预检结果可覆盖新输入并误触发 `clear_pristine_seeds`** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `createPreflightRunner` (`:112-155`) 只在开始时 `setState(preflight:null ...)`，完成后 (`:149`) 无条件 `setState((prev) => ({ ...prev, preflight: result, localSourceCounts, preflightLoading:false }))`，没有 `AbortController`、递增 request id 或 URL/token 快照比对。
  - 输入变化路径 `invalidatePreflight` (`:354-356`) 只清空当前 state，不会取消在途预检；随后旧响应回来会重新写入 `preflight`。
  - 执行迁移时 (`:180`) 仅检查 `state.strategy === "blank_remote" && state.preflight?.state === ...PristineSeededOnly && state.allowClearPristineSeeds`，就向当前 `trimmedUrl/trimmedToken`（可能是用户刚刚改成的 Server B）发送 `blankRemoteSeedPolicy: "clear_pristine_seeds"`。
  - **影响**：用户先在 Server A 点击预检，预检在途时把 URL/token 改为 Server B；A 的旧响应回来后界面显示 A 的 `PristineSeededOnly` 预检卡片，用户基于错误预检勾选清种子并开始迁移，可能对 B 发送破坏性的清种子策略。至少也会让预检提示与当前目标服务器不一致。
  - **具体修复**：
  1. 用 `useRef` 保存当前预检请求序号 + `AbortController`，输入变化/关闭时 abort，并仅接受 `requestId === latest` 的响应；
  2. 响应回填前比较 `serverUrl/token/strategy` 快照与当前值，不一致直接丢弃；
  3. `canSubmit` 额外要求当前输入对应的预检已完成（`preflightFor === {url, token, strategy}`）；
  4. 启动迁移前重新校验 `allowClearPristineSeeds` 与当前预检匹配，不匹配则清空。

- [x] **`L4-P1-1` [P1] `personalNote` 在默认 `client-dom` 模式被静默丢弃（且 `update-meta` 每次都会重复追加评论）** _(Lane 4 (Clipper) · 已修 `1e5c73d3`，Wave 4C 再叠加 `EXT-4` 服务端幂等键双保险)_
  - **文件/行**：
  - 新增输入：`apps/clipper/src/ui/popup/PopupClipCoreFields.tsx:46-60`（personal note textarea）
  - 进入 payload：`apps/clipper/src/shared/clip-submission.ts:93`（`personalNote`）
  - 实际落库分支：`apps/clipper/src/core/clip-sync.ts:273-286`（`persistPersonalNoteComment`）
  - **仅** 3 处调用：`clip-sync.ts:296-338`（`server-ingest` 重试/首次）、`clip-sync.ts:385-393`（`updateMetadataOnly`）
  - 默认 `client-dom` 创建/更新路径 `clip-sync.ts:418-530` 与 `upsertClipDocument` (`:120-271`) **完全没有**调用 `persistPersonalNoteComment`。
  - **证据**：`syncClipPage` 在 `mode = input.mode ?? "client-dom"`（第 378 行，默认值来自 `DEFAULT_CLIPPER_SETTINGS.clipMode = "client-dom"`，`shared/storage/settings.ts:59`）走第 418 行之后的路径，最终 `return` 于 521-529 行，未出现 `personalNote`。Popup 的默认主按钮 `create-new` / `update-body` 都传 `personalNote: notePrefix || undefined`（`usePopupClipActions.ts:101-120`），因此用户在 Popup 新加的「Personal note」输入在默认设置下**100% 丢失**。此外 `update-meta` 分支（`clip-sync.ts:393`）在每次保存元数据时再次调用非幂等的 `comments.create`，会把同一条 personal note 重复追加成多条评论。
  - **影响**：用户输入丢失（功能承诺未兑现）；重复保存元数据制造重复评论。离线队列重放同样走 `syncClipPage`，问题一并存在。
  - **修复建议**：在 `client-dom` 的 `upsertClipDocument` 后（异步镜像前）统一调用 `persistPersonalNoteComment(client, doc.id, input.personalNote)`；为评论提供确定性 `commentId` / 幂等 mutation，并在 `updateMetadataOnly` 路径做去重或仅在首次创建时持久化；补 e2e 覆盖 client-dom create/update/meta/offline 四条路径。

- [x] **`L4-P1-2` [P1] Options 页直接写离线队列 + 失败回退在 UI realm 重放整队（破坏 single-writer，存在丢队列/重复副作用）** _(Lane 4 (Clipper) · 已修 `1e5c73d3`)_
  - **文件/行**：
  - `apps/clipper/src/ui/options/useOptionsQueueAndAi.ts:227-249`：`handleClearQueue` 调 `clearOfflineQueue()`，`handleRemoveQueueItem` 调 `removeOfflineQueueItem(id)`，二者来自 `core/offline-queue/storage.ts`，直接 `persistQueueAndBadge()` 写 `chrome.storage.local` 队列与 revision；**没有**经 background 单写者消息（`background/router.ts` 也没有 clear/remove 路由）。
  - `apps/clipper/src/core/offline-queue.ts:144-163`：`flushOfflineQueueViaBackground` 在 `sendBackgroundMessage` 返回 `ack?.ok` 为 falsy 时（包括 background 明确返回 `{ok:false,error}`，例如未配置/抛错/部分执行失败，见 `background/handlers/ade-and-offline.ts:112-129`）直接落到 `await flushOfflineQueue(client)` 在 UI realm 再跑一遍。
  - `apps/clipper/src/ui/options/useOptionsController.ts:557-561`：`hasValidCredentials` 基于**表单草稿**（`watchedServerUrl/watchedToken`）而非已保存 settings；OptionsSystemSection 的刷新按钮只按该值启用（`useOptionsQueueAndAi` 按钮 disabled 条件引用 `hasValidCredentials`）。
  - **证据/触发链**：Options 页填入 URL/token 但尚未保存 → 点击刷新 → background 读已保存 settings 判定未配置，返回 `{ok:false, error: setupPromptTitle}` → `flushOfflineQueueViaBackground` 不区分「无 worker（null）」与「worker 明确失败（ok:false）」，用表单里未保存的凭据在 Options 页面直接执行 `flushOfflineQueue(client)`（绕过 background 锁与校验）。同时 `clearOfflineQueue`/`removeOfflineQueueItem` 的本地写与 background 的 enqueue/flush 共享同一 storage key，realm-local `withOfflineQueueLock` 不能互斥 → 并发 read-modify-write 会互相覆盖，刚入队 clip 可能被删除/清空操作覆盖，或已删条目被 background flush 快照复活。若 background flush 已执行部分网络副作用后抛错返回 `ok:false`，UI 回退会整队重放。
  - **影响**：用户离线队列数据丢失/重复执行；对 outbound 条目可能绕过 confirmation 或重复外发；直接违反本仓库注释声明的「background 是唯一队列写者」（`offline-queue.ts:140-142`）。
  - **修复建议**：新增 background `clearOfflineQueue`/`removeOfflineQueueItem` 消息路由，由 worker 内的 `withOfflineQueueLock` 执行；`flushOfflineQueueViaBackground` 仅当 `ack === null`（确实不可达）才回退，且明确 `ok:false` 应抛错/返回错误；Options 刷新按钮改用已保存 settings 的连通性（注入 `isConfigured` 或 `connInfo`），禁止使用未保存表单凭据直接 flush。

- [x] **`L4-P1-3` [P1] `useSidePanelContextSync` 在 `await loadAdeDraft` 前提前改写 context refs，产生跨上下文草稿污染与 pending 笔记丢失** _(Lane 4 (Clipper) · 已修 `1e5c73d3`)_
  - **文件/行**：`apps/clipper/src/ui/sidepanel/useSidePanelContextSync.ts:289-325`（尤其 `:290-300`、`:322`）；配合 `useSidePanelHighlights.ts:326-367` 的 `flushAllPendingNotes`。
  - **证据**：`contextChanged` 分支先执行：
  - `persistCurrentDraft(prevKey)`（`:291`）
  - `flushPendingNotesRef.current?.()`（`:293`）
  - `commitBeforeSwitchRef.current?.()`（`:295`）
  - `activeScopeKeyRef.current = scopeKey; contextKeyRef.current = nextIdentity.key;`（`:299-300`，controller 传入的 `activeContextKeyRef` 与 `contextKeyRef` 为同一 ref）
  - 然后才 `await loadAdeDraft(tab.url)`（`:322`），并在之后才 `if (seq !== contextSeqRef.current) return` 与 `patch` 新上下文状态（`:323-355`）。
  在 `loadAdeDraft` 的异步窗口内，ref 已指向 B 上下文，但 store 仍是 A 的状态。若此时另一个 `refreshContext`（tab 激活/`onUpdated`/`clipperStateChanged` 消息）以 seq2 进入并切到 C：seq2 的 `persistCurrentDraft(prevKey=B)`（`:291`）读取的仍是 A 的 store 状态并写到 B 的 key 下；同时 seq1 早已把 `activeContextKeyRef` 改成 B，任何 pending 笔记 flush 会把属于 A 的 `pendingNotesRef` 条目判定为 `entry.contextKey !== currentContextKey` 并**直接删除**（`useSidePanelHighlights.ts:338-343`），seq1 随后因 seq 失效直接 return 不恢复状态；700ms 的 note 定时器也会因 `activeContextKeyRef.current !== startedContextKey` 提前 return（`useSidePanelHighlights.ts:442-446`）而不再保存。
  - **影响**：笔记草稿丢失、A 页面草稿被写到 B 页面 key、`switching` 状态错乱；属于真实竞态而非理论问题（`onUpdated`/runtime message 可达毫秒级交错）。
  - **修复建议**：不要在 `await` 之前修改 `contextKeyRef/activeContextKeyRef/editedFlagsRef/dirtyNoteIdsRef`；先用局部变量计算并 `await loadAdeDraft`，通过 `if (seq !== contextSeqRef.current) return` 后再一次性提交 refs 与 store；或在 `refreshContext` 入口串行化（保留队列/取消前一个），并把 pending note flush 绑定到明确的旧上下文 key 参数，而不是依赖全局 ref。

- [x] **`L4-P1-4` [P1] MV3 后台异步任务无保活：`trackBackgroundTask` 只落 Set，事件处理返回后 worker 可能被回收，异步镜像/附件/队列任务丢失** _(Lane 4 (Clipper) · 已修 `1e5c73d3`，manifest `"alarms"` 权限补齐见 `EXT-26`，待真机 MV3 回收实测)_
  - **文件/行**：
  - `apps/clipper/src/background/utils.ts:104-109`（`trackBackgroundTask`: 只 `pendingBackgroundTasks.add(promise)`，`finally` delete，没有任何 `waitUntil`/keepalive/await 汇合）
  - `apps/clipper/src/background/handlers/clip-actions.ts:60-98`（`runBackgroundSyncAction` 对 toast 投递的 `void (async)` 无返回值保活）
  - `apps/clipper/src/background/handlers/clip-messages.ts:79-80`（`asyncMirror: settings.autoMirrorImagesAsync`, `onBackgroundTasks: trackBackgroundTask`）
  - `apps/clipper/src/background/utils.ts:86-102`（`tryFlushOfflineQueue` 同样由 `background/index.ts:20-30, 78-83` 的 `void` 调用）
  - `apps/clipper/src/background/index.ts:62-70`（SPA 路由 `setTimeout` 350ms 后 `void handlePageReady`）
  - **证据**：Chrome MV3 监听器（`contextMenus.onClicked`、`commands.onCommand`）没有返回 Promise / `event.waitUntil`，`dispatchBackgroundMessage` 的 reply 模式虽 `return true` 保持消息端口，但 `delivery.mode === "toast"` 的 `output` 路径靠 fire-and-forget 的 `void (async () => …)()`；`pendingBackgroundTasks` 仅用于持有引用，不与任何事件生命周期绑定。图片镜像/HTML snapshot 上传/离线 flush 是 15–45 秒级网络任务（`image-mirror.ts` 超时 15s、批量 45s），MV3 service worker 在事件回调结束后随时可被终止，任务被中断且无重试标记（文档已保存但图片/snapshot 永久缺失；`offline-queue` 重试可能停在半途）。`setTimeout` 3000ms 恢复 badge（`background/utils.ts:125-131`）也属于同一 MV3 生命周期盲区。
  - **影响**：真实 MV3 生产环境出现「clip 成功但图片/snapshot 丢失」、离线队列 flush 中断、badge 卡在 `✓`/`!`；且这些失败不会触发重试。
  - **修复建议**：对事件源使用 `event.waitUntil(...)`（contextMenus/commands/alarms）或在 message handler 里 `return true` 直到所有后台子任务完成再 `sendResponse`；把 `trackBackgroundTask` 改为可等待的 `Promise.allSettled` 并接入事件等待；badge 恢复改用 `chrome.alarms` 或消息驱动的状态而非裸 `setTimeout`；对异步资产挂接可重试的持久任务记录（而不是只靠内存 Set）。

  ---


## 6. Wave 3 — Mobile / Native / Vault / First-Bind P1

覆盖 Lane 5 与 Lane 6 的全部新增 P1（共 12 项）。

- [x] **`L5-P1-1` [P1] `local_only` 下 `useMobileWriteAccess` 恒为只读，导致任务列表/详情、项目编辑/创建大范围不可用** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：
  - `apps/mobile/src/lib/useMobileWriteAccess.ts:48-75`（完全按 remote `connection`/whoami 计算）
  - `packages/core/src/write-access.ts:76-87`（`baseEligible` 要求 `isConnected && effectiveSummary !== null`）
  - `apps/mobile/src/features/tasks/MobileTaskDetailScreen.tsx:210-215`（`canWrite` 恒 false）
  - `apps/mobile/src/features/tasks/NativeTasksListParts.tsx:309-323`（`NativeTasksListOverlays` 用 remote `writeAccess` 再算 `canCreate`，导致 `TaskCreateSheet visible` 永远为 false）
  - `apps/mobile/src/features/tasks/NativeTasksListParts.tsx:369-380,405`（quick sheet 打不开、行内 checkbox/swipe 全部禁用）
  - `apps/mobile/src/features/projects/MobileProjectDetailScreen.tsx:293-296`（项目内任务 checkbox/create 受 remote writeAccess 限制）
  - `apps/mobile/src/features/projects/NativeProjectsList.tsx:222-227`（`canCreateProject` 在 local_only 强制 false，创建按钮与空态 CTA 消失）
  - `apps/mobile/src/features/projects/ProjectFormSheet.tsx:77-87,193-198,228-235`（submit/archive 全被 `writeAccess.canWrite` 拦截）
  - **证据**：`local_only` 会话下 `connection.status === "unconfigured"`，`useMobileWriteAccess` 永远返回 `canWrite=false`。虽然 `NativeTasksList.tsx:129-133` 为 `canCreate` 做了 local principal 特判，但实际弹窗由 `NativeTasksListOverlays` 的独立 `canCreate` 控制；`MobileTaskDetailScreen` 与所有项目操作也未做 local 分支。
  - **影响**：本地模式 Tasks 页无法勾选完成、无法打开快速操作、无法打开创建任务弹窗；任务详情完全只读（标题/备注不可编辑、删除按钮消失、checkbox 禁用）；项目无法创建/编辑/归档。本地 vault writer 明明支持 `upsertTask`/`toggleTaskCompleted`/`upsertProject`，UI 却全部假只读，且无只读原因提示。
  - **建议修复**：让 `useMobileWriteAccess` 接受 local session principal（或提供 `useMobileEffectiveWriteAccess` 包装：`local_only` 时用 `localVaultSession.principal.canWrite/canWriteInSpace` 构造 `MobileWriteAccess`），并让 `NativeTasksListOverlays` / `MobileTaskDetailScreen` / `MobileProjectDetailScreen` / `ProjectFormSheet` / `NativeProjectsList` 全部走同一 effective 结果；补 local_only 写入回归测试。

- [x] **`L5-P1-2` [P1] `local_only` 下 Space Hub 完全远程化，进入后永久 loading / 空内容** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：
  - `apps/mobile/src/features/spaces/MobileSpaceHubScreen.tsx:67-79`（所有查询 `enabled` 仅依赖 `isConnected`；`taskWriteAccess` 也是 remote）
  - `apps/mobile/src/shell/mobile-session-mode.ts:77-84`、`apps/mobile/src/shell/useRequireMobileConnection.tsx:20-34`（`local_only` 通过路由闸门）
  - `apps/mobile/src/features/library/LibraryViewSheet.tsx:300-320`（本地模式也会列出 spaces 入口并 `router.push(buildMobileSpaceRoutePath(...))`）
  - **证据**：`local_only` 下 `connection.status === "unconfigured"` → `isConnected=false` → `enabled=false`。TanStack Query disabled 状态 `isPending=true`，`SpaceHubDocsTab` 进入 `if (isPending && ...) return <MobileEmptyState variant="loading" />`；所有 tab 数据为空，`spacesQuery` 永不完成，`currentSpace` 为 null；`handleToggleTask` 仍调用 remote `useLocalFirstTaskMutations`。
  - **影响**：本地模式用户从 Library → Spaces 进入 Space Hub 后看到永久加载/空壳，无法浏览该空间文档/任务/项目；页面没有 local vault 数据源。
  - **建议修复**：仿照 `NativeTasksList`/`LibraryTrashList` 为 Space Hub 建立 `localVaultSession` 读取分支（spaces/docs/tasks/projects/comments 对应 local-vault 查询或 filter `spaceId`），或本地模式隐藏/重定向 Space Hub 入口并给出明确提示；同时把 `taskWriteAccess` 换成 local-aware write access。

- [x] **`L5-P1-3` [P1] `local_only` 任务更新/创建静默丢弃字段，milestone 更新假成功** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：
  - `apps/mobile/src/features/tasks/useMobileTaskActions.ts:117-131`（local 分支只把 9 个字段写回 `upsertTask`，忽略 `spec.patch` 中其余字段）
  - `apps/mobile/src/features/tasks/useMobileTaskActions.ts:382-399`（local 创建硬编码字段，丢弃 `scheduledSlot` / `scheduledStartMin` / `durationMin` / `dueTimeMin` / `timezone` / `recurrenceRule` / `milestoneId`）
  - `apps/mobile/src/features/tasks/TaskCreateSheet.tsx:316-334`（实际已把这些字段传给 `onCreate`）
  - `apps/mobile/src/features/daily/useDailyTabState.ts:118-136`（local rollover 只取 `patch.scheduledDate`，丢弃 `normalizeTaskScheduleUpdate` 产生的其他 schedule 字段）
  - `apps/mobile/src/features/tasks/useMobileTaskActions.ts:427-451`（`updateTaskProject` 的 `milestoneId:null` 被 local 分支丢弃；`updateTaskMilestone` 传 `{milestoneId}` 但 local 分支完全不写 `milestoneId`）
  - **证据**：`runTaskUpdateWithUndo` 的 local 分支从未读取 `spec.patch.milestoneId`、`scheduledSlot`、`scheduledStartMin`、`durationMin`、`scheduledEndDate`；`LocalVaultStore.upsertTask` 用 `...prev` 合并，所以这些字段保持旧值，但代码仍弹出 `detailsSavedToast` 成功提示。`createFirstClassTask` local 路径也未写 `milestoneId`/时间字段，且 ID 用 `Math.random()`（`:389`）。
  - **影响**：
  - 本地模式把任务改到另一个 project 后，旧 `milestoneId` 残留指向旧项目；
  - 修改 milestone 显示成功但实际不变；
  - 清除 schedule 或重排日期后 `scheduledSlot/scheduledStartMin/durationMin/scheduledEndDate` 残留，导致 Agenda/时间块数据与用户操作不一致；
  - 本地快速创建任务丢失时间块、提醒时间、重复规则和 milestone。
  - **建议修复**：为 local vault writer 增加“按 patch 更新字段”的方法，或在 `runTaskUpdateWithUndo` local 分支中把 `spec.patch` 完整映射到 `upsertTask` 输入（包含 `milestoneId`、所有 schedule 字段的 `null` 显式写入）；`createFirstClassTask` 透传全部 `MobileTaskCreateInput` 字段并改用确定性/加密随机 ID；补 local_only 字段保持测试。

- [x] **`L5-P1-4` [P1] iOS Native 模块 SQLite 绑定使用临时 NSString 指针 + `SQLITE_STATIC`（use-after-free）** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`，待 Xcode 真机编译复验)_
  - **位置**：`apps/mobile/modules/inkade-offline-shell/ios/InkadeOfflineShellModule.swift:357`
  ```swift
  sqlite3_bind_text(query, 1, (attachmentId as NSString).utf8String, -1, nil)
  guard sqlite3_step(query) == SQLITE_ROW else { return nil }
  ```
  - **证据**：`(attachmentId as NSString)` 是临时桥接对象，`utf8String` 指针生命周期只到该表达式结束；`sqlite3_bind_text` 第 5 参数传 `nil`（即 `SQLITE_STATIC`）表示 SQLite 不会拷贝字符串，而下一行 `sqlite3_step` 才使用该指针。ARC 可在 `bind_text` 返回后释放临时 NSString，造成悬空指针读取/UAF。
  - **影响**：离线壳附件从 SQLite 读取本地 pending blob 时可能崩溃或 SQL 匹配错误（读取任意附件失败），属于 native 内存安全缺陷。
  - **建议修复**：使用 `attachmentId.withCString { sqlite3_bind_text(query, 1, $0, -1, SQLITE_TRANSIENT) }`，或绑定 `NSString` 并传 `SQLITE_TRANSIENT`（`unsafeBitCast(-1, to: sqlite3_destructor_type.self)`）；同时设置 `sqlite3_busy_timeout` 避免写入事务期间直接 404。

- [x] **`L5-P1-5` [P1] `inkade://widget-action` 深链无用户确认即可切换任务完成状态（外部应用可伪造）** _(Lane 5 (Mobile/Native/Plugins) · 已修 `82acf25f`)_
  - **位置**：
  - `apps/mobile/app/+native-intent.tsx:128-147`（只校验 `workspaceId === connectedWsId`，然后直接返回 `/(tabs)/tasks?...widgetAction=toggle-task...`）
  - `apps/mobile/src/shell/web-shell-bridge.ts:47-52,196-202`（`parseWidgetActionDeepLink` 只要求 action/taskId/workspaceId/expectedCompleted 合法标识）
  - `apps/mobile/src/shell/widget-snapshot.ts:195-230`（无签名/nonce，仅字符串校验）
  - `apps/mobile/src/features/tasks/useTasksWidgetIntegration.ts:408-444`（路由挂载后直接 `applyWidgetTaskToggleAction` -> `localVaultSession.writer.toggleTaskCompleted` / `taskMutations.complete.mutateAsync`）
  - `apps/mobile/app.config.ts:41-52`（Android `VERB` scheme `inkade` 对所有外部 Intent 开放）
  - `apps/mobile/plugins/with-ios-share-and-widgets.js:418-431`（iOS widget `Link` 生成的 URL 就包含明文 workspaceId/taskId）
  - **证据**：任意安装的 Android 应用可 `startActivity(Intent(ACTION_VIEW, Uri.parse("inkade://widget-action?action=toggle-task&taskId=...&expectedCompleted=true&workspaceId=...")))`，iOS 任意 app 可 `openURL`；未认证时还会通过 `capturePendingDeepLink` 排队，登录后自动重放（`+native-intent.tsx:129-132`）。`workspaceId` 不是秘密（深链本身携带，用户可分享；任务/项目深链也暴露 workspace 上下文）。触发后无确认弹窗，直接写入完成状态。
  - **影响**：外部应用可在用户仅打开应用/登录后静默篡改当前 workspace 任务状态；属于 deep-link intent spoofing / 未授权状态变更。
  - **建议修复**：
  1. widget action 链接增加每次安装随机 secret / HMAC（由 app 生成，widget 快照同步写入），`parseWidgetActionDeepLink` 校验；或使用 Android PendingIntent 的不可伪造 extras 结合 keyguard/auth 检查。
  2. 即使校验通过，首次/冷启动执行 widget action 时要求用户确认（或仅 app 由合法 Launcher PendingIntent 启动时执行，检测 `referrer`/`callingPackage`/`source`），并限制 pending deep link 重放仅在一次前台会话内有效。
  3. 同时对 `expectedCompleted` 语义更名（实际是 target state，不是 expected state），避免后续维护误用。

- [x] **`L5-P1-6` [P1] Android Share Intent 接收 `content://` URI 时 `contentResolver.getType` 未包 `runCatching`，恶意 Share 可崩溃 App** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/plugins/with-android-share-intent.js:99`
  ```kotlin
  val resolvedType = contentResolver.getType(streamUri) ?: mimeType
  ```
  - **证据**：`normalizeShareIntent` 在 `MainActivity.onCreate`/`onNewIntent` 中同步执行；`EXTRA_STREAM` 完全来自外部 Intent。若第三方应用未授予读取权限、provider 已卸载/无权限抛出 `SecurityException`，或 URI 非法抛出 `IllegalArgumentException`，该调用没有被 `runCatching` 包裹（同函数内只有 `contentResolver.query` 被包住），异常会穿透 `onCreate`/`onNewIntent` 导致主进程启动崩溃。
  - **影响**：任意应用发送一个构造的 `ACTION_SEND`/`EXTRA_STREAM content://` 即使无权限也可触发 Inkade 冷启动/热启动崩溃（拒绝服务/恶意 share）。
  - **建议修复**：`val resolvedType = runCatching { contentResolver.getType(streamUri) }.getOrNull() ?: mimeType`，并对 `streamUri`、`getParcelableExtra`、`displayName` 全部 fail-closed；必要时 `takePersistableUriPermission` 或立即把字节复制到私有 cacheDir 并限制最大字节数。

- [x] **`L5-P1-7` [P1] iOS 生成的 Share/Widget 扩展 Info.plist 缺少必需 Bundle 键（高风险构建/上架失败，需 Xcode 实测确认）** _(Lane 5 (Mobile/Native/Plugins) · 代码与模板单测已修 `2f05f4fc`，待 Xcode 真机归档验证)_
  - **位置**：
  - `apps/mobile/plugins/with-ios-share-and-widgets.js:60-78`（Share Extension plist 只有 `CFBundleDisplayName` + `NSExtension`）
  - `apps/mobile/plugins/with-ios-share-and-widgets.js:300-312`（Widget plist 同样只有 `CFBundleDisplayName` + `NSExtension`）
  - `apps/mobile/plugins/with-ios-share-and-widgets.js:483-500` 附近 `configureExtensionBuildSettings` 未设置 `GENERATE_INFOPLIST_FILE=YES` / `INFOPLIST_KEY_*`
  - **证据**：标准 app extension 的 Info.plist 至少应包含 `CFBundleIdentifier`（`$(PRODUCT_BUNDLE_IDENTIFIER)`）、`CFBundleShortVersionString`（`$(MARKETING_VERSION)`）、`CFBundleVersion`（`$(CURRENT_PROJECT_VERSION)`）、`CFBundlePackageType`（`XPC!`）；当前生成内容完全没有这些键，且 `GENERATE_INFOPLIST_FILE` 未开启。`builtin-infoPlistUtility` 对缺失键的处理依赖 Xcode 版本与 `-expandbuildsettings` 选项，常见表现为扩展安装失败/App Store 校验报 Info.plist 缺字段（本环境无法运行 Xcode 实际验证，故标 P1 待实测）。
  - **影响**：所有 iOS 构建的 Share Extension 与 WidgetKit Extension 可能无法嵌入/通过 App Store Connect 校验；即使 Debug 可运行，Release 归档可能失败。
  - **建议修复**：在两个扩展 plist 模板中补齐 `CFBundleIdentifier=$(PRODUCT_BUNDLE_IDENTIFIER)`、`CFBundleShortVersionString=$(MARKETING_VERSION)`、`CFBundleVersion=$(CURRENT_PROJECT_VERSION)`、`CFBundlePackageType=XPC!`、`CFBundleExecutable=$(EXECUTABLE_NAME)`；并增加 Xcode `xcodebuild -showBuildSettings`/实际归档 smoketest。

  ---

- [x] **`L6-P1-1` [P1] ZIP 备份在声明 `completeness: "complete"` 时静默丢失非根/环状 outline 节点** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `orderOutlineNodesDfs` 只从 `walk(null)` 出发（`apps/mobile/src/storage/local-vault-zip-export.ts:203-216`）；`renderOutlineMarkdown` 同样（`:230-250`）。
   - 因此 `parentNodeId` 指向已删除/缺失节点、或存在环的 outline 节点永远不会进入 `ordered` / `outlineNodesManifest` / Markdown，且没有任何 warning，`completeness` 仍为 `complete`（`:354-362`, `:440`, `:505`）。
   - 这是可复现的用户内容丢失（不是格式不合法，而是静默截断）。

- [x] **`L6-P1-2` [P1] ZIP 备份跳过 `trashedAt` 文档且不标记 `partial`，同时静默丢失其附件绑定** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `packageDocuments` `if (readStr(data, "trashedAt") !== null) continue;`（`local-vault-zip-export.ts:346`）：被回收站文档整篇不导出，且无 warning/completeness 变化。
   - 其 blob 仍会被 `packageBlobs` 放入归档，但 `docPathById` 查不到 → `bindings: []`（`local-vault-zip-export.ts:405-423`），manifest 仍 `complete`（`:440`）。备份/恢复后附件成为无绑定孤儿，回收站内容消失。

- [x] **`L6-P1-3` [P1] 本地 capture 的 task 分支完全忽略 `pendingAttachments`，附件永久孤儿化** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `runLocalVaultCaptureSubmit` task 分支在 `apps/mobile/src/capture/local-vault-capture.ts:236-255` 直接 `upsertTask` 并 return，未调用 `bindLocalVaultPendingAttachments`；相比之下 article/outline/daily/inbox 分支都调用了（`:297`, `:318`, `:339`）。
   - 附件已在 `pickLocalVaultMediaAttachment` 里以 `documentId: null` 写入（`:157-164`, `:193-194`），task 提交后仍无绑定；后续 `runStageBindBlobs` 只绑定 `record.documentId` 的 blob（`first-bind-migration-runner.ts:328-350`），迁移后该附件在远端也无主。
   - 同时 task 分支的 `orderKey: a${Date.now().toString(36)}`（`local-vault-capture.ts:248`）同毫秒碰撞，顺序不稳定。

- [x] **`L6-P1-4` [P1] 放弃/仅本地操作会留下已冻结的内存 vault 或未处理的 Promise rejection** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `runStageBackup` 在任何失败前已 `sourceHandle.setFrozen(true)`（`first-bind-migration-runner.ts:195`）；失败进入 `paused_retryable` 后没有在 catch 中解冻，唯一解冻点是 `keepLocalOnly`（`:739`）和显式传 `sourceHandle` 的 `cancelFirstBindMigration`（`:795`）。
   - 控制器 `handleAbandonMigration` 调用 `cancelFirstBindMigration(vaultId)` **没有传 `sourceHandle`**（`useConnectFirstBindController.ts:134`），并只有 `try/finally` 没有 `catch`（`:132-145`）：取消抛错时 `migrationBusy` 归位但 rejection 未被处理，用户无错误提示；即便成功也只在 SQLite/KV 层 abort，当前内存 handle 仍 frozen，本地写入全部失败直到重启。
   - `handleKeepLocalOnly`（`useConnectFirstBindController.ts:118-127`）只清 UI/跳转，不调用 `keepLocalOnly` 流程、不 abort migration、不解冻 handle；若已有 `pendingCheckpoint`/frozen source，切回本地后仍可能无法写入。

- [x] **`L6-P1-5` [P1] ZIP 备份“完整备份”语义字段丢失（frontmatter / spaces / objects / tasks / relations）** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - 文档 frontmatter 只写 `title/kind/tags/aliases/docStatus/dailyDate/sourceUrl/createdAt/updatedAt`（`local-vault-zip-export.ts:364-374`），丢失 `icon`、`slug`、`pinned`、`visibility`、`properties`、`sourceMeta`、`trashedAt` 等；`completeness` 不受影响。
   - Space manifest 只保留 `id/slugPath/name/slug/icon/color/defaultKind`（`:278-286`），丢失 `guidanceDocId`、`archivedAt`、`sortOrder`、`workspaceId`、`createdAt/updatedAt`。
   - Objects manifest 硬编码 `objectTypes: []`、`objectLinks: []`、`missingFiles: []`（`:506-533`），即使存在 custom object types / links/schema 也不会进入 `objectTypes`；`document-assets.json` 固定 `assets: []`（`:499`），若本地有 DocumentAsset 实体则丢失。
   - 这批丢失与 `workspaceBackupManifestSchema` 的 `completeness: "complete"` 语义矛盾（`:550-557`）。


## 7. Wave 4A — Server / DB / Sync / SDK / Editor P2

共 16 项。

- [x] **`L1-P2-1` [P2] 导出警告仍把已纳入 ZIP 的 tasks/projects 报成“未包含”，且 `overallCompleteness` 忽略这些警告** _(Lane 1 (Server/DB/Sync/Core) · 已修 `59c296d2`)_
  - **位置**：
  - `apps/server/src/services/export-service.ts:356-449`（`countExportWarningEntities` 仍统计 task/project/comment/saved view，`collectWorkspaceExportWarnings` 统一输出 “does not include N built-in task(s)/project(s)”）
  - `apps/server/src/services/export-service.ts:819-835`（Stage 6 新增写入 `_inkade/tasks.json` / `_inkade/relations.json`，已经包含 projects/tasks）
  - `apps/server/src/services/export-service.ts:875-895`（`overallCompleteness` 只看 `isRestrictedScope`/attachment partial/standalone partial，不看 `exportWarnings`）
  - **证据**：
  - 导出已通过 `buildWorkspaceTasksAndRelationsExport` 导出 tasks/projects 及 relations，但 `collectWorkspaceExportWarnings` 仍对任意 task/project 计数并写入 “Workspace ZIP export does not include … task(s)/project(s)”。
  - comments/saved views 仍不在 ZIP 中，却只写 warning；`overallCompleteness` 仍可返回 `"complete"`，manifest 也不标记 `partial`。
  - 对受限 scope 的导出新增 warning 并置 partial，但对内置实体缺失（comment/saved view）却未置 partial，语义不一致。
  - **影响**：导出响应与 `_inkade/warnings.json` 给出与实际 ZIP 内容相反的错误信息；消费方依据 `completeness: "complete"` 会误以为备份包含 comments/saved views。
  - **修复建议**：从 warning 列表移除已导出的 task/project 统计，保留 comments/saved views 等确实未导出的实体；把“存在未导出内置实体”纳入 `overallCompleteness` 的 partial 判定（或明确文档定义并在 manifest 增加 warnings 标记）；增加 export/import 回归断言。

- [x] **`L1-P2-2` [P2] Inbox Feed 的 `thread_waiting` 作用域校验遗漏 `trustTier`，导致带 `allowedTrustTiers` 的 token 所有文档/大纲/任务 waiting 项被 fail-closed 隐藏** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：
  - `apps/server/src/services/inbox-feed-service.ts:188-224`（`resolveWaitingTargetDetails` 返回的详情只含 `spaceId`/`tags`/`targetTitle`，不返回 `trustTier`）
  - `apps/server/src/services/inbox-feed-service.ts:226-243`（`resolveWaitingBindingMeta` 用不含 `trustTier` 的对象调用 `evaluateScopeAccess`）
  - `packages/core/src/scope.ts:381-397`（`checkScopeAllowedTrustTiers`：trust-scoped entity 的 `target.trustTier` 为 undefined 时 fail-closed 拒绝）
  - **证据**：
  - `DocumentSummary`/`TaskRecord` 均带 `trustTier`，但 `resolveWaitingTargetDetails` 的 Document / OutlineNode / Task 分支都没有转发它；Project 分支不涉及 trust-tier entity 除外。
  - `resolveWaitingBindingMeta` 用 `entityType: resolveWaitingTargetScopeEntityType(...)`（OutlineNode → document）调用 `evaluateScopeAccess`，当 `principal.scope.allowedTrustTiers` 已定义时，`checkScopeAllowedTrustTiers` 判定 `target.trustTier === undefined` 不通过，于是所有 doc/outline/task waiting 项被静默丢弃。
  - 对比同一服务中 `filterAccessibleDocsMap` (`:163-166`) 明确传入 `trustTier: doc.trustTier`，可见遗漏而非设计。
  - **影响**：带 trust-tier 限制的 agent token 的 inbox counts `thread_waiting`/`actionableCount`/`total` 与 items 出现系统性漏报，用户/客户端误以为没有待处理线程。
  - **修复建议**：`resolveWaitingTargetDetails` 返回值增加 `trustTier`，分别从 `doc.trustTier` / `task.trustTier` 取；`resolveWaitingBindingMeta` 传入同一字段；增加 allowedTrustTiers token 的 waiting items 回归测试。

- [x] **`L1-P2-3` [P2] 批量/单条审计回滚的通用实体路径缺少“历史 space”授权校验（仅文档路径已修）** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：
  - `apps/server/src/services/audit-rollback/entity-inspect.ts:60-84`（`inspectTaskUndo` 只按当前 task 的 `spaceId/tags/trustTier` 授权）
  - `apps/server/src/services/audit-rollback/entity-inspect.ts:86-110`（`inspectProjectUndo` 只按当前 project 的 space/tags 授权）
  - `apps/server/src/services/audit-rollback/batch-plan.ts:205-229`（`resolveEntityRollbackContext` 对每个 entry 只调用 `inspectAndAuthorizeEntityUndo`，未检查 `entry.spaceId`）
  - `apps/server/src/services/audit-rollback/preview.ts:352-384`（`previewEntityEntry` 同样未检查 `entry.spaceId`/组内历史 space）
  - 对照已修复文档路径：`apps/server/src/services/audit-rollback/preview.ts:203-214` 与 `batch-plan.ts:80-90` 明确检查历史 space 的 read+write
  - **证据**：
  - 文档回滚在本次变更中新增了 `histEntry.spaceId` 的 `hasScopeAccess(read)` + `assertScope(write)` 校验，并新增了 Seat2 P1-2 回归测试。
  - 但通用实体（task/project/comment/link/workflow_state/schema）在 `inspectAndAuthorizeEntityUndo` 中只使用实体当前所在 space 或 payload 中 space，完全忽略 audit entry 的 `record.spaceId`；`computeTargetEntityCascade` 也没有按历史 space 做 scope 过滤。
  - 因此一个 task/project 从 Space B 移到 Space A 后，仅有 Space A write 权限的 token 可以回滚原本发生在 Space B（不可见）的审计批次/单条记录，违反“历史 space 必须同时授权”的文档路径不变量。
  - **影响**：跨空间移动后，受限 token 可撤销自己从未有权限的 Space B 内的实体变更；preview 与 batch-plan 对文档与实体给出不一致的授权语义。
  - **修复建议**：在 `inspectAndAuthorizeEntityUndo`（或统一在 `previewEntityEntry`/`resolveEntityRollbackContext`/`resolveSingleRollbackTarget`）对每条 group entry 检查 `entry.spaceId`（若有）的 read + write scope；把已有文档历史 space 逻辑抽成共享 helper，避免四条路径继续分叉。

- [x] **`L1-P2-4` [P2] 导入 tasks/projects 预检与提交阶段对 manifest space 的 ID 投影不一致，可能预检通过后在已创建文档/空间之后才失败，留下部分导入** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：
  - `apps/server/src/services/import/commit/scope-preflight.ts:249-252`（最后调用 `assertImportTasksPreflightScope`）
  - `apps/server/src/services/import/commit/tasks-and-relations.ts:55-83`（预检用 `projectManifestSpacesForPreflight` + `resolveTargetSpaceId`）
  - `apps/server/src/services/import/commit/space-tree.ts:92-116`（实际创建时 `spaceIdExists` 会丢弃 `requestedId` 改生成新 ID，并写入 `importedSpaceIdBySourceId`）
  - `apps/server/src/services/import/commit/tasks-and-relations.ts:181-233, 455-475`（提交时用 `ctx.allSpaces` 及 `importedSpaceIdBySourceId` 解析并再次 `assertScope`）
  - `apps/server/src/services/import-service.ts:211, 317-339`（`assertImportCommitScope` 在所有阶段前，但后续 createSpaceTree/writeImportedDocuments 各自独立提交）
  - **证据**：
  - `projectManifestSpacesForPreflight` 仅使用 manifest 的 `entry.id`（或合成的 `spc_preflight_N`）构造投影空间；当任务/项目的 `sourceSpaceId` 是 manifest 中无有效 id 或跨工作区已存在 id 时，预检 `resolveTargetSpaceWithFallback` 找不到匹配，回退到 `rootSpace` 并只校验 root 的 write scope。
  - 实际 `materializeManifestSpaces` 在 `spaceIdExists(requestedId)` 时会生成新 ID 或依据路径匹配创建子空间，并把 `entry.id -> created.id` 写入 `importedSpaceIdBySourceId`；提交阶段 `createTaskCommand`/`createProjectCommand` 使用 `ctx.allSpaces` 的新子空间再次 `assertScope`，若受限 token 只有 root 写权限（`includeDescendants: false` 或空间白名单只含 root），会在文档、空间和附件已提交后才抛 Forbidden，导致部分导入状态。
  - `assertImportTasksPreflightScope` 也完全没有覆盖 relations（`resolveRelationEndpoint` 只在提交阶段逐个解析，权限不足时 skip warning），与“写入前 fail-closed 预检”的注释不一致。
  - **影响**：受限 scope 导入可能出现半成品（空间/文档/附件已落库，任务阶段失败）；无法在写入前统一拒绝。也可能与文档/空间预检的严格程度不一致。
  - **修复建议**：预检与 `materializeManifestSpaces` 共用同一空间 ID/路径投影算法（把“是否 remap/目标 ID”抽成纯函数）；`assertImportTasksPreflightScope` 对每个 task/project 使用与提交一致的最终空间 ID 并校验；relations 也做一次端点 scope 预检或将越权/缺失提升为可回滚错误；把导入各阶段纳入可回滚的批次/补偿事务，或至少在任何空间/文档写入前完成全部 scope 预检。

- [x] **`L1-P2-5` [P2] 公开 Digital Garden 的 Saved View 过滤规则对空/畸形 `values` 返回 `true`（fail-open），与注释“malformed rules fail closed”相反** _(Lane 1 (Server/DB/Sync/Core) · 已修 `2f05f4fc`，DB 层畸形 JSON 姐妹项见 `EXT-24`)_
  - **位置**：
  - `apps/server/src/services/public-site/selection.ts:99-108`（`matchesSavedViewRule`）
  - 调用链：`apps/server/src/services/public-site/selection.ts:152-186, 220-240`
  - **证据**：
  - `matchesSavedViewRule` 注释明确 “unknown or malformed rules fail closed”，但第 104-105 行：
    ```ts
    const values = rule.values;
    if (!Array.isArray(values) || values.length === 0) return true;
    ```
    对 `values` 缺失/空数组直接返回 true（匹配任意文档）。
  - 结果：一个持久化损坏的 saved view（例如 `rules: [{ dimId: "tag", operator: "is", values: [] }]`）在公开 Garden 选择时会匹配该空间内**全部**文档并发布，而不是隐藏/排除。
  - **影响**：公共内容发布面扩大，可能泄露本应被过滤条件排除的文档；与同文件 `line 107` 对未知 operator 返回 false 的严格策略自相矛盾。
  - **修复建议**：对缺失/非数组/空 `values` 返回 `false`（或跳过整条 rule 前先让 schema 校验失败）；为公开选择增加 malformed saved view 回归测试。

- [x] **`L1-P2-6` [P2] `tag-impact` 对带 `tagAllowlist` 的调用方统计 `savedViews` 恒为 0，且只做精确 tag 匹配，会低估层级 tag 影响范围** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：
  - `apps/server/src/services/tag-impact.ts:59-84`（`isSavedViewVisibleToPrincipal` 调用 `evaluateScopeAccess` 时未提供 `tags`）
  - `packages/core/src/scope.ts:337-355`（`checkScopeTagAllowlist` 对非 space 实体要求 target.tags 命中 allowlist，缺失即拒绝）
  - `apps/server/src/services/tag-impact.ts:32-47, 147-152`（`filterNodeMatchesTag` 只做 exact normalize 比较，不支持层级 `parent/child`）
  - **证据**：
  - 当调用方带 `tagAllowlist` 时，`isSavedViewVisibleToPrincipal` 构造的 target 为 `{ entityType: view.targetEntityType, spaceId }`，无 `tags`。若 `view.targetEntityType` 是 `document`/`task`/多数非 space 实体，`checkScopeTagAllowlist` 因 `targetTags` 为空返回拒绝，导致 `visibleSavedViews` 为空、`savedViews` 统计为 0，即使该 saved view 的 filter 确实引用了被重命名的 tag。
  - 此外 `arrayContainsTag`/`filterNodeMatchesTag` 只比较 `normalizeTagKey(item) === normalizedTag`；而有效 tag filter 语义（如 public 选择器 `selection.ts:119-128`）支持 `tag` 与 `tag/...` 层级前缀。重命名/删除父 tag 或子 tag 时，saved view 影响数量会被漏算。
  - `tag-impact` 与 `public-site/selection.ts` 各自维护一套 saved-view tag filter 匹配逻辑（重复逻辑、SSOT 违背）。
  - **影响**：tag 治理影响预览（尤其重命名/删除前确认）对受限 token 少报/漏报受影响的 saved view，用户可能误删/重命名仍在使用的过滤条件；影响范围不完整。
  - **修复建议**：复用 core 中统一的 saved-view filter tag 匹配函数（支持层级/operator）；对 saved view 可见性基于其 `targetEntityType` 与 tag 相关性独立判定（不要用缺少 tags 的 `evaluateScopeAccess` 直接拒绝），并补充 tagAllowlist + 层级 tag 用例。

- [x] **`L1-P2-7` [P2] 公共 Share / Digital Garden 请求每次全量加载工作区所有文档摘要（含 trashed/system），公开端点存在明显内存/CPU 放大** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：
  - `apps/server/src/services/public-site/selection.ts:393-401`（`resolveGardenContextOp` 每次调用 `listDocumentSummaries(... includeTrashed:true, includeSystem:true, limit:null)`）
  - `apps/server/src/services/share-service.ts:238-251, 257-263`（`loadWorkspaceDocumentSummariesBounded` 遍历所有批量摘要并累积数组）
  - 调用链：公开路由 `GET /api/v1/public/sites/:slug`、`GET /api/v1/public/sites/:slug/docs/:docSlug`、`GET /api/v1/public/shares/:token`（`routes/v1/bootstrap.ts:330-390`）
  - **证据**：
  - Stage 5B 为构建 wikilink key set 引入了全工作区摘要加载；`resolveGardenContextOp` 没有缓存/复用 `allWorkspaceDocs`，即使在 `selectionCache` 命中的情况下也会在每次公开请求重新扫描全部工作区文档摘要；`share-service` 同理每次公开 share 请求全量遍历。
  - 摘要包含 `excerpt`/`properties` 等字段；在公开无认证路由上，大工作区可被未认证请求反复触发全表扫描和大量内存分配，形成资源放大 / DoS 面。
  - **影响**：公开站点的攻击面/内存和时间复杂度随工作区文档数线性增长，与项目既有“公开缓存/选择器热路径不物化全量摘要”的性能目标相悖。
  - **修复建议**：将 wikilink key set 的计算下沉到 selection 缓存（随 selection cache 一起缓存，失效由 `docsWatermark` 驱动），或仅加载轻量 `id/title/slug` 列并分页流式构建集合；share-service 可使用带缓存的公开 key 索引并按需增量失效。

- [x] **`L1-P2-8` [P2] 公开 Attachment 幂等回放响应丢弃 `binding` 字段，与首次上传响应契约不一致** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：
  - `apps/server/src/routes/v1/attachments.ts:363-418`（首次 201 响应在 `:428-436` 包含 `...(created.binding ? { binding: created.binding } : {})`；回放 200 响应在 `:413-418` 只返回 `{ attachment, downloadUrl }`）
  - `packages/core/src/contracts/workspace-system.ts:221-225`（`UploadAttachmentResponse.binding?`）
  - **证据**：
  - 带 `bindTarget` 的首次上传响应会返回新建的 `binding`；同一请求携带 `Idempotency-Key` 重放时 `serializeResponse` 只持久化 `resourceId`/`downloadUrl`，回放分支不重新查询绑定，也不返回 `binding` 字段。
  - 客户端做上传+绑定重试时，若依据 201 响应更新本地绑定状态，回放会丢失该信息（或误认为未绑定）。
  - **影响**：幂等重放响应不是首次响应的等价语义，绑定 UI/离线队列可能出现状态漂移；接口契约含可选 `binding` 却仅首次返回。
  - **修复建议**：在 `serializeResponse` 中包含 `bindingId`/`binding` 摘要，或在回放时按 `attachmentId` 查询关键绑定并补回 `binding`；对带 `bindTarget` 的请求增加 201→200 回放契约测试。

  ---

- [x] **`L2-P2-1` [P2] `normalizeUpdateTaskPatch` 在本地无任务缓存时把“仅更新 scheduledEndDate”的局部 patch 强制改成 `null`（清空服务端结束日期）** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/sdk/src/react/sync/local-first-task-helpers.ts:241-258`
  - 调用点：`packages/sdk/src/react/sync/local-first-tasks.ts:315-318`（online 路径）、`:331-347`（local-first outbox 路径）
  - 核心语义：`packages/core/src/task-schedule-span.ts:125-160`（`patch.scheduledDate` 未提供而 `existing.scheduledDate` 为 `null` 时，`resolveTaskScheduleSpan` 把 end 归一为 `null`，随后 `normalized.scheduledEndDate = null`）
  - **证据**
  - `normalizeUpdateTaskPatch` 在 `existing` 为 `null/undefined` 时把 `existing?.scheduledDate ?? null` 传入 `normalizeTaskScheduleUpdate`。当调用方只传 `{ scheduledEndDate: "2026-01-05" }`（未传 `scheduledDate`）且任务不在本地缓存/replica 中：`hasSpanUpdate` 为真（scheduledEndDate defined），`resolveTaskScheduleSpan({scheduledDate: null, scheduledEndDate: "2026-01-05"})` 返回 `scheduledEndDate: null`，且 `patch.scheduledEndDate !== undefined` 使 `normalized.scheduledEndDate = null`；返回 `{ ...patch, ...normalizedSchedule }` 覆盖成 `{ scheduledEndDate: null }`。
  - Online 路径 `tasks.update` 与 local-first `object.patch` 都会把这个被篡改的 patch 发给服务端/outbox；服务端看不到客户端本地缺失的 task 原始 `scheduledDate`，会直接清掉结束日期。
  - **影响**
  - 局部更新结束日期变成静默清空；多设备/未预热查询缓存时易触发；属于新引入的 K05 normalization 边界缺陷。
  - **具体修复**
  - `existing` 缺失时不要做“依赖 existing 的归一化”：直接返回 `patch`（或仅当 `patch.scheduledDate === null` 做全量 clear；`scheduledEndDate` 等字段透传由服务端基于真实 task 归一化）。`normalizeTaskScheduleUpdate` 的 `existing` 参数应接受 `null` 并区分“unknown”与“known scheduledDate=null”，或把 `normalizeUpdateTaskPatch` 改为仅在 `existing != null` 时套用归一化。

- [x] **`L2-P2-2` [P2] Online `promoteChecklistWithLink` 创建 entity link 未传 `idempotencyKey`，重试/超时可产生重复 task-document 链接** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/sdk/src/react/sync/local-first-tasks.ts:235-244`（`client.links.create({...})` 未传第二参 `{ idempotencyKey }`）
  - 同文件 `:174-181,227-231`（已生成并保存稳定 `linkId`，却未在 online 请求中使用）
  - SDK 新能力：`packages/sdk/src/resources/entity-links.ts:77-90` 已支持 `options.idempotencyKey`
  - 局部失败恢复契约：`local-first-task-helpers.ts:339-357` `PartialTaskLinkError` + `local-first-tasks.ts:919-932` repair 路径
  - **证据**
  - Online promote 先 `tasks.create(..., { idempotencyKey: requestId })`（有幂等保护），随后 `client.links.create` 没有带 `getOrCreatePendingLinkId(vars, vars.linkId)` 或 requestId 派生 key。若服务端已建链但响应超时/网络断开，`PartialTaskLinkError` 触发 rollback 后用户/调用方重试 repair（`vars.existingTask`/`existingTaskId`）或原 vars 重试：task 因幂等 key 不会重复，但 link 无幂等 key，会新建第二条指向同一 task/document 的 link。
  - 新加的 `linkId` 仅用于 local branch 的 `relation.mutate` entityId 与 pending 记录，online branch 完全丢弃。
  - **影响**
  - 任务-文档链接重复（Inbox/图谱/链接计数重复），并且 `PartialTaskLinkError` 的“修复失败链接”流程与幂等重试语义不一致。
  - **具体修复**
  - 调用 `client.links.create(..., { idempotencyKey: linkId })`（或 `req_link_${requestId}`）；服务端按 Idempotency-Key 去重返回既有 link。若服务端 `entity-links` 的 idempotency 语义尚不支持/忽略该 header，则需要在服务端一并确认（跨 Lane 1），但 SDK 调用侧不应丢弃已生成的稳定 `linkId`。

- [x] **`L2-P2-3` [P2] `apply_rewrite` 的显式 `expectedVersion` 校验是死代码：core wire parser/schema 根本不保留该字段** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor-host/src/mobile-editor-host-dispatch.ts:349-357`（`"expectedVersion" in msg && typeof msg.expectedVersion === "number"`）
  - `packages/core/src/mobile-bridge-pure.ts:727-749`（`parseApplyRewriteMessage` 只输出 kind/documentId/originalText/rewrittenText/prefix/suffix/requestId，丢弃任何 `expectedVersion`）
  - `packages/core/src/mobile-bridge.ts:271-279`（Zod schema 的 `apply_rewrite` 没有 `expectedVersion` 字段）
  - 当前移动端只走 requestId 编码：`apps/mobile/src/editor/useDocumentAiRewriteCoordinator.ts:81`（`rw_v${targetVersion}_...`）
  - **证据**
  - `dispatchMobileHostMessage` 收到的是 `parseMobileHostMessage` 产出的对象；即使 host 在 wire message 中附带 `expectedVersion`，pure parser 也不会把它放进输出对象（Zod schema 亦不允许/不保留），因此 `rawExpectedVersion` 在生产路径永远为 `undefined`。
  - 新测试 `mobile-editor-rewrite.test.ts` 只直接测 `validateRewriteExpectedVersions` 纯函数，未验证 `parseMobileHostMessage` → dispatch 的端到端路径，掩盖了死分支。
  - **影响**
  - 显式 `expectedVersion` 防护无效，未来 host/其他 canvas 宿主要是按契约发送该字段，会被静默忽略；同时产生“已有版本校验”的错误安全感。仅 `rw_v<N>_` requestId 前缀实际生效。
  - **具体修复**
  - 二选一：在 `mobile-bridge.ts` schema + `mobile-bridge-pure.ts` parser 中正式加入可选 `expectedVersion`（并更新 core 测试覆盖端到端 dispatch）；或删除 dispatch 中死分支并在注释/类型中明确仅支持 `rw_v<N>_` requestId 编码。推荐前者，同时保留 requestId 兼容。

- [x] **`L2-P2-4` [P2] 新 `lookupSelectionRange` 状态未接入文档切换重置 / AI 菜单互斥：可同时打开两个浮层或在新文档显示旧文档释义** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor/src/article/article-editor/useArticleEditorController.ts:71-73,226-234`（新增 `lookupSelectionRange`；`openLookupAtSelection` 清 `aiSelectionRange`）
  - `packages/editor/src/article/article-editor/useArticleEditorInstance.ts:160-166`（`openAiMenuAtSelection` 只设置 `aiSelectionRange`，未清 `lookupSelectionRange`；Cmd+J 在 `:222` 直接调用）
  - `packages/editor/src/article/article-editor/use-article-editor-sync.ts:272-288`（文档切换 reset 仅调用 `setAiSelectionRange(null)`，没有 lookup 的 setter，因为 sync hook 的 options 里根本没暴露 `setLookupSelectionRange`）
  - `packages/editor/src/article/ArticleEditor.tsx:139-170`（两个浮层可同时渲染）
  - **证据**
  - 打开 lookup 后按 Cmd/Ctrl+J 或点击工具栏 AI 按钮：`openAiMenuAtSelection` 不会清 `lookupSelectionRange`，`ArticleEditorOverlays` 同时渲染 `AdeInlineActionMenu` 和 `InlineLookupPopover`（同一锚点、两个 fixed 浮层重叠、两套 window Escape/pointerdown 关闭监听）。
  - 切换文档时 `use-article-editor-sync.ts` 只 `setAiSelectionRange(null)`，`lookupSelectionRange` 仍保留旧文档的 `{from,to,text}`；由于 `editor` 实例同一、`selectionRange.text` 可能不变，`InlineLookupPopover` 的 effect 不重跑，旧浮层继续显示/流式返回，关闭时 `restoreEditorSelectionAndScroll` 把旧文档的 from/to/scroll 恢复进新文档。
  - **影响**
  - UI 双浮层重叠、键盘/点击关闭互相干扰；切换文档后陈旧释义悬浮，以及关闭时错误恢复旧选择与滚动位置。
  - **具体修复**
  - 把 `setLookupSelectionRange` 传入 `useArticleEditorSync`（或提升一个统一 selection-overlay reset）并在 `switchedDoc` 分支清空；`openAiMenuAtSelection` 同步清 lookup（将 lookup clear 回调传入 instance 或由 controller 包装）；`openLookupAtSelection` 已清 ai，保持对称。
  - 在 `InlineLookupPopover` 对 `editorSessionKey/docId`（或 selectionRange.from/to）变化做重新捕获/关闭，而不是仅在 mount 时捕获一次。

- [x] **`L2-P2-5` [P2] `AdeInlineActionMenu` 的 `initialContextRef` 只捕获首帧版本：自身改写保存导致版本递增后，“重新生成→接受”必然误报 VERSION_MISMATCH** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor/src/article/menus/AdeInlineActionMenu.tsx:74-83`（`initialContextRef` 仅 `useRef` 初始值捕获一次；`currentContext` 每渲染取最新 props）
  - `packages/editor/src/article/menus/AdeInlinePreviewPanel.tsx:576-598`（`acceptReplacePreview` 用 `initialContext` vs `currentContext` 校验）
  - `packages/editor/src/article/menus/AdeInlinePreviewPanel.tsx:509-528,539-543`（applied/conflict 状态下的 Retry 调用 `onRegenerate`）
  - **证据**
  - 用户接受改写后进入 `phase:"applied"` 状态条；此时文档自动保存/父级刷新会推进 `doc.version` prop，`currentContext.expectedVersion` 更新为新版本，但 `initialContextRef.current.expectedVersion` 留在菜单首次打开时的旧版本。
  - 用户点“重新生成”得到新候选再点“接受并替换”时，`validateInlineRewriteTarget` 比较 `initialContext.expectedVersion !== currentContext.expectedVersion` 返回 `VERSION_MISMATCH`；真实文档此时并没有外部并发编辑，产生误冲突。
  - 另外若菜单首次渲染时 `expectedVersion` 尚未传入（undefined），`initialContextRef` 永远缺该键，后续版本比较恒被跳过（`initialContext.expectedVersion !== undefined` 才检查）。
  - **影响**
  - 合法重试被永久判定冲突，用户必须关闭重开菜单；同时存在版本防护被静默降级的反向边界。
  - **具体修复**
  - 在每次 `runner.runAction` 开始时重置上下文基线（`initialContextRef.current = currentContext`），或在 `markApplied` / 菜单收到新 `expectedVersion` 且无编辑冲突时更新基线；不要把“自身保存导致的版本推进”当外部并发冲突，可改用 `expectedContentHash`/文档内容变更检测或每次生成本地记录最新 `currentContext`。

- [x] **`L2-P2-6` [P2] 单事务改写用 `textBetween(from,to,"\n")` 校验但替换整个 `[from,to]`：选区含 inline atom（wikilink/mention/task embed 等）会被静默删除且校验无法发现** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor/src/article/menus/inline-rewrite-transaction.ts:101-106`（校验 `doc.textBetween(anchor.from, anchor.to, "\n")` 与 `anchor.originalText` 比较，未传 `leafText`/原子占位符）
  - `:255-256`（`originalText` 同样 `textBetween` 默认丢弃非文本节点）
  - `:271-275`（`replaceWith(replaceFrom, replaceTo, replaceFragment)` 覆盖整个范围）
  - `:298-335`（移动端线性化 `collectLinearizedDocumentText` 只收集 `isText` / `hardBreak`，跳过所有 inline atom；跨 atom 的匹配会失败退回 markdown 路径）
  - **证据**
  - ProseMirror `doc.textBetween(from,to)` 对没有 `leafText` 的 atom/inline non-text node 不产生文本。若选区 `[from,to]` 内包含一个 wikilink/mention 等 inline atom：`selectionRange.text`/`anchor.originalText` 与 `currentText` 都不包含该 atom 文本，因此五点校验通过；`replaceWith(from,to,replacementFragment)` 把这个 atom 节点一并替换掉，改写结果不带回链接/提及。
  - 若改写候选 markdown 恰好生成纯文本，用户选中的 Wikilink 会被永久移除（本地撤销尚可恢复，但移动端 host 保存后/失焦后风险高）。
  - **影响**
  - 选区包含内联节点时发生静默内容丢失（链接/提及实体消失），且 `TEXT_CHANGED` 校验无法检测该变化。
  - **具体修复**
  - 文本提取与校验统一使用带占位符的 `textBetween(from,to,"\n","\ufffc")`（或遍历 `doc.nodesBetween` 收集叶子文本 + atom 标记），若选区含 atom 则要么在发送给 AI 前将其渲染成 Markdown 并在替换后校验 atom 数量不变（fail-closed 返回 `TEXT_CHANGED`/新错误 `ATOM_IN_RANGE`），要么拒绝在包含不可替换节点的范围内做整段替换。`collectLinearizedDocumentText` 也应显式记录/跳过 atom 并让映射函数对跨 atom 范围返回 `MATCH_NOT_FOUND`，而不是产生偏移不一致。

- [x] **`L2-P2-7` [P2] 移动端 `applyRewriteToOutlineNodes` 失败分支把 outline 版本冲突回传为 `DELIVERY_FAILED`，且 `mutateOutlineBatchLocally` 版本跳过返回 `undefined`** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor-host/src/mobile-editor-host-dispatch.ts:376-382`（`!batchResult` → `DELIVERY_FAILED`）
  - `packages/editor-host/src/useMobileEditorSaveActions.ts:98-99`（版本不匹配时 `return Promise.resolve()`，解析为 `undefined`）
  - **证据**
  - `validateRewriteExpectedVersions` 已在上游比较 `ctx.state.version`；随后调用 `handleOutlineBatchMutate(..., { expectedVersion })`。如果两份状态（`ctx.state.version` 与 `latestRef.current.state.version`，或消息交错期间）不一致，`mutateOutlineBatchLocally` 返回 `Promise<void>`（`undefined`），dispatch 把它误判为交付失败，给 host 返回 `DELIVERY_FAILED` 而不是 `VERSION_MISMATCH`（且 outline 节点没有本地/远端改动，信息误导）。
  - 这是新的 `expectedVersion` options 与旧的 `Promise<BatchOutlineNodesResult | void>` 返回类型混用的结果：`void` 同时表示“无操作跳过”和“交付失败”。
  - **影响**
  - 冲突场景错误提示/重试策略错误；测试难以区分真正网络/投递失败与版本不匹配。
  - **具体修复**
  - 为 `handleOutlineBatchMutate` 返回显式可判别结果（`{ status: "applied", result } | { status: "version_mismatch" } | { status: "delivery_failed" }`），或让 `mutateOutlineBatchLocally` 在版本不匹配时抛出/返回带 `error: "VERSION_MISMATCH"` 的对象，dispatch 按结果映射到 `VERSION_MISMATCH`。

- [x] **`L2-P2-8` [P2] 新 `executeDocumentWriteWithAttachments.retryFailedAttachments` 闭包保留旧 `failedAttachments`/`receipt`，部分重试后从旧回执再次重试会重复上传已成功附件** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/sdk/src/react/sync/local-first-documents.ts:116-138`
  - **证据**
  - `receipt.retryFailedAttachments` 闭包捕获初始 `failedAttachments`（`:122`）和 `nextResults`；`:128` 用 `failedAttachments` 作为 targets 调用 `runUploads`。若第一次重试部分成功（新 receipt 的 `failedAttachments` 缩小，但旧 receipt 的 `failedAttachments` 仍是原始完整数组），调用方若仍持有旧回执再调用 `retryFailedAttachments()`，会再次上传已经成功的附件（且不会复用新回执中的成功结果）。
  - 同时 `onDraftClearAllowed` 只在新 `runUploads` 内 `canClearDraft` 时触发，旧回执的 `canClearDraft` 永远为初始值（通常为 false），调用方需注意使用新回执，但类型/注释未说明。
  - **影响**
  - 重复附件上传/重复 blob、额外网络/存储消耗；接口契约易误用。
  - **具体修复**
  - 让 `retryFailedAttachments` 每次读取当前 receipt 状态（或让 receipt 可变/返回 `current` getter），或在旧 receipt 上把 `retryFailedAttachments` 重定向到最新 receipt；只重试当前仍未成功的附件并保留 part 级幂等 key。

  ---


## 8. Wave 4B — Web P2

共 14 项。

- [x] **`L3-P2-1` [P2] `components/DigitalGardenDialog.tsx:207-213` — 初始化表单的 `useEffect` 依赖查询数组/对象，后台刷新或首次加载会重置用户输入** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `useEffect(() => { if (!open) return; setBoundaryConfirmed(false); setFormState(createInitialGardenFormState(...)); }, [activeSpaces, matchedExistingSite, open, presetSource, savedViews]);`
  - `activeSpaces` / `savedViews` 来自 `spacesQuery.data` / `savedViewsQuery.data` 的 `useMemo`；`matchedExistingSite` 依赖 `sitesQuery.data`。任一查询首次返回或窗口 focus/后台 refetch 生成新引用时，effect 会重新执行。
  - **影响**：用户打开弹窗后在前一次空数组阶段或后台刷新期间填写的标题/副标题/slug/暴露字段会被重置，边界确认勾选也会被清空；首开快速输入可能直接丢稿。
  - **具体修复**：只在 `open` 从 false→true 或 `initialSite?.id` / `presetSource` 身份变化时初始化；把查询数据通过 `useRef` 读取最新值，或在 `activeSpaces/savedViews` 首次加载完成且 `formState` 仍为空初始态时才回填。不要用每次查询返回的新数组引用作为表单重置触发器。

- [x] **`L3-P2-2` [P2] `pages/TrashPage.tsx:530-543` — 批量恢复使用无上限 `Promise.all(documentIds.map(mutateAsync))`，部分失败时成功项不回写缓存/选择集** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `:533-539` 对全部选中文档并发调用 `bulkRestoreLocalFirst.mutateAsync`，未像硬删 (`:567-580`) 按批限流；
  - `Promise.all` 只要一个 reject 就进入 `onError`，`:541-546` 的 `onSuccess` 全部跳过：已成功恢复的文档不会 `removeFromCache` / `removeFromSelectionByIds`，界面仍显示在回收站且保持勾选。
  - **影响**：大选择集产生 N 个并发请求（N+1/限流风险）；失败时即使后端/本地已恢复部分条目，前端列表、总数、选择计数仍错误，用户重复点击会再发请求。
  - **具体修复**：复用 `executeTargetDeletes` 的批次 + `Promise.allSettled` 模式，逐批收集成功/失败；对每个成功项立即 `removeFromCache`、更新选择集合，失败汇总成结构化 toast/partial banner；必要时限制并发（如 8/10）。

- [x] **`L3-P2-3` [P2] `pages/connect-ai/TokenPresetSection.tsx:347-360,373-386,484-493` — 切换 Preset 后旧 `issuedSecret`/`manualToken`/`configCopied` 未清理，旧 token 继续显示且旧配置进度被复用** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `handleSelectPreset` (`:347-360`) 只重置 `customSpaceSelection/fullWorkspaceOptIn/fullWorkspaceConfirmed`，不调用 `onIssuedSecretChange("")`、`onManualTokenChange("")` 或重置 `configCopied`；
  - `TokenPresetActionControl` (`:287`) 以 `issuedSecret` 是否非空决定显示“重新生成”；`TokenPresetSnippetOutput` (`:491`) 继续展示旧 `issuedSecret`；`ConnectionProgressStrip` (`:484-485`) 继续把 `configGenerated/configCopied` 标绿。
  - `hasCustomOverrides` (`:382-386`) 仍把旧 `manualToken` 与旧 `issuedSecret` 比较。
  - **影响**：用户切到新 preset 后看到旧 token 仍被当作“新 preset 已生成”，可能复制旧 token 去配置新宿主；旧 token 也未被吊销，存在凭据残留/误用风险。
  - **具体修复**：把 `issuedSecret`/`manualToken` 与 `presetId`（以及 host）绑定，切换 preset/host 时调用 `onIssuedSecretChange("")`、`onManualTokenChange("")`、`onConfigCopied` 复位；如旧 token 仍保留，明确显示其所属 preset 并在切换时提示吊销。为切换 preset 不残留 secret 添加回归测试。

- [x] **`L3-P2-4` [P2] `features/inbox/BriefingJobDialog.tsx:192-204`（+ `briefing-schedule.ts:25-39,55-63`）— 自定义 Cron 上改 TimePicker 会把整个自定义表达式静默改写为 daily，且自定义时显示伪造的 07:30** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `parseCronToSimpleSchedule` (`briefing-schedule.ts:25-39`) 对非简单表达式返回 `frequency:"custom"`；非法/非 5 段时回退 `{hour:7, minute:30}`；对 `0 9 1 * *` 这类合法但自定义表达式会返回 `frequency:"custom", hour:9, minute:0`。
  - `BriefingJobDialog.tsx:195` 在 TimePicker onChange 中：`const nextFreq = parsed.frequency === "custom" ? "daily" : parsed.frequency;`，随后 `buildCronFromSimpleSchedule` 生成 `m h * * *`，直接丢掉自定义的日/月/星期字段。
  - `buildCronFromSimpleSchedule` (`briefing-schedule.ts:55-63`) 对 `frequency:"custom"` 也会落入 weekly 分支返回 cron，而不是拒绝/返回 null。
  - **影响**：编辑已有复杂定时简报时，只要调整时间，原有 `dom/month/dow` 条件被静默销毁；自定义 cron 初次打开显示 07:30 的假时间，用户误以为当前时间是 07:30。
  - **具体修复**：`parsed.frequency === "custom"` 时禁用 TimePicker（或显示只读原表达式并显式提供“转换为简单周期”确认）；`buildCronFromSimpleSchedule` 对 `custom` 返回 `null`/抛出类型错误；自定义解析不要用 7:30 伪造 hour/minute，预览仅展示原始 cron 或明确“无法解析”。

- [x] **`L3-P2-5` [P2] `features/docs/DocumentDetailStage.tsx:48-60,282,427-428` — AI 改写“发送上下文”开关跨文档持久，且选区在正文中找不到时发送文档头部** _(Lane 3 (Web) · 已修 `59c296d2`)_
  - **证据**：
  - `DocumentArticleEditBridge` 内 `useState(false)` (`:282`) 没有按 `doc.id` key 或 effect 重置；`:427-428` 只按 `stage.editing` 渲染同一个组件实例，切换文档而不离开 edit 模式时 `includeAiContext` 保持 `true`。
  - `buildOutboundRewriteContext` (`:56-57`)：`const idx = fullMarkdown.indexOf(trimmedSelected); if (idx < 0) return fullMarkdown.slice(0, 800);`。选区经过 Markdown 归一化/富文本序列化后经常与 `fullMarkdown` 字符串不完全一致，此时会发送文首 800 字符而不是选区周边上下文。
  - **影响**：隐私边界上，用户只对文档 A 勾选“包含上下文”，切到文档 B 仍默认携带上下文；且选区不匹配时发送无关的文档开头内容，属于错误上下文与意外内容外发。
  - **具体修复**：`<DocumentArticleEditBridge key={doc.id} ... />` 或在 `doc.id` 变化时重置 `includeAiContext=false`；`idx < 0` 时返回 `undefined`（或基于选区首尾行的模糊定位 + 明确降级提示），不要把文首当上下文；UI 文案与实际截取字符数保持一致。

- [x] **`L3-P2-6` [P2] `features/daily/useDailyRolloverAndDefer.ts:75-83,128-133,205-227` — rollover 回链批次失败被 `ignoreExpectedError` 静默；rollover/defer 两阶段写入无补偿，重试会复制卡片** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `rolloverAllMutation` 在服务器 rollover 成功后，对回链 `outlineNodes.batch` 的失败只执行 `ignoreExpectedError(err, "optimistic_secondary")` (`:81-83`)，随后仍返回 `rolled` 并触发成功 toast (`:88`)。
  - `rolloverSelectedMutation` (`:128-133`) 先 `execBatch(targetDocId, operations)` 再 `execBatch(sourceDocId, markOps)`；第二步失败不会回滚第一步，也没有 idempotency key。
  - `useDailyDeferNodeHandler` (`:205-227`) 同样先克隆到目标日期再标记源节点；`:239-248` 第二步失败后目标副本保留，用户重试会再次克隆，产生重复卡片。
  - **影响**：用户看到“已顺延 N 项”但回链丢失且无任何提示；网络/权限失败时目标文档出现重复卡片，需手工清理。
  - **具体修复**：回链失败至少 `inkadeNotifier.warning` 并标记回链未完成/可重试，或把回链并入同一本地批命令；两阶段操作改为单一 `CommandPipeline` 操作族/幂等键，或在 source 标记失败时删除已创建的 target 临时节点（按 temp→real 映射补偿）。

- [x] **`L3-P2-7` [P2] `features/docs/DocumentCardSplitDialog.tsx:62-69,123-131,204-205,242-244` — 追加遗漏（台账 H4 未覆盖）：权限未知时 writableSpaces fail-open、候选变化重置用户决策、结果标签直出原始状态** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `filterWritableSpaces` (`:123-131`)：`if (!scope) return spaces;`。`whoamiQuery` pending/失败时 `scope` 为 `undefined`，把所有空间当作可写；同时 `:242-244` `spaces.length === 0 || ...` 会把空空间列表当作可创建。
  - `useEffect` 依赖 `[candidates, open, ...]` (`:204-205`)；`candidates` 依赖 `sourceDoc.contentMarkdown` 等重算；父文档在弹窗期间更新/自动保存会重新触发 effect，`:175` 重设 `decisions` 与 `hintsById`，用户已选的 merge/skip 目标被清空，同时重新发起最多 20 路重复检查。
  - `resolveOutcomeLabel` (`:66-69`) 对 `skipped` / `failed` 直接 `return status`，结果 banner 显示内部英文枚举。
  - **影响**：受限 token 在 whoami 返回前能看到并选择不可写空间，执行后才在服务端失败；用户决策被后台文档更新静默重置；非英文界面出现 `skipped`/`failed` 原始 key。
  - **具体修复**：`scope === undefined` 时返回 `[]`（未知即不可写），`whoamiQuery.isPending/isError` 时禁用执行；候选 effect 只在 `open` 或 `sourceDoc.id` 变化时重置，内容变化通过 dirty 提示而非丢弃决策；为 `skipped/failed` 增加 i18n key 并加 exhaustive map。

- [x] **`L3-P2-8` [P2] `features/docs/document-card-split.ts:50,92-108` — 标题分段不识别围栏代码块，代码块里的 `#` 注释/标题被拆成独立卡片** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：`splitByHeadings` 按行直接执行 `HEADING_LINE_RE.exec(line)` (`:101-105`)，没有维护 ``` / ~~~ 代码围栏状态；`extractCardCandidatesFromMarkdown` 在 heading 候选 >=2 时直接采用 (`:177-180`)。
  - **影响**：含代码示例的文档（如 `# 在我的代码里`、Shell 注释）被误切成卡，代码围栏被截断，用户可能把代码片段当独立笔记创建/合并。
  - **具体修复**：按行扫描时维护 fence 状态（识别 ```/~~~ 及关闭围栏前的缩进/长度），围栏内不把 `#` 行识别为标题；同时支持跳过 YAML frontmatter 与引用块内的 `#`；补充含代码块的单测。

- [x] **`L3-P2-9` [P2] `features/agents/ScopeTreePicker.tsx:49-70` —（文件在本次范围被改动，但该逻辑为既有）取消最后一个 trust tier 会把允许列表移除，语义从“拒绝全部”变成“全部允许”** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：`toggleScopeTrustTier` (`:49-63`) 中 `if (next.length === 0 || next.length === CONTENT_TRUST_TIERS.values.length) { const { allowedTrustTiers: _omitted, ...rest } = value; return rest; }`。`allowedTrustTiers === undefined` 在服务端/query compiler 语义是“不限制”，而 UI 按钮在 `undefined` 时显示为全部 tier 默认激活。
  - **影响**：权限选择器出现 UI-vs-服务端语义反转：用户从 4 个 tier 中取消最后一个（意图拒绝所有）后，界面突然重新显示全部 tier 被选中，实际 scope 变成允许全部 trust tier，属于权限放宽。
  - **具体修复**：`next.length === 0` 时保留 `{ ...value, allowedTrustTiers: [] }`（fail-closed 空允许集），只有取消全部限制的“全部 trust tiers”按钮才删除该字段；或禁止取消最后一个并给出明确文案。补充 `toggleScopeTrustTier` 行为单测。

- [x] **`L3-P2-10` [P2] `features/context-pack/ContextPackExportDialog.tsx:42-50,192-208,234-239` — 所有 4xx 被当作权限/未找到；preset 进入服务端 query key 导致无意义重渲染且未传 AbortSignal；离线 fallback 计数固定为 1** _(Lane 3 (Web) · 已修 `1e5c73d3`，SDK 层 `AbortSignal` 端到端透传见 `EXT-27`)_
  - **证据**：
  - `isPermissionOrNotFoundError` (`:44`) 直接 `if (error.status >= 400 && error.status < 500) return true;`，包括 400/409/422/429；
  - `request = useMemo(() => ({ ...draft.input, maxTokens, promptPreset: preset }), [draft, maxTokens, preset])` (`:192-195`)；`renderQuery` queryKey 包含 `request` (`:198-199`)，`queryFn` (`:201-203`) 直接调用 `client.contextPacks.renderAdhoc(request)` 未接收/传递 `signal`。切换 preset 时即使服务端渲染的 scope/markdown 不变也会发起新请求；
  - `includedCount` 在 `offlineFallbackMarkdown` 分支固定为 `1` (`:238`)。
  - **影响**：429 限流或 400 校验错误会显示“权限被拒绝”，且不提供离线降级；用户每切换一次 prompt preset 就重新请求服务端渲染（无取消，快速切换可并发多请求）；离线 fallback 的“已包含数量”不真实。
  - **具体修复**：仅对 401/403/404 或明确错误码判权限拒绝；把 `promptPreset`/`customInstruction` 从服务端 render 请求剥离（纯客户端 compose，`request` 只保留 scope/space/documentIds/maxTokens）；`queryFn: ({ signal }) => client.contextPacks.renderAdhoc(request, { signal })`；离线 fallback 用实际解析出的 sections 数计算 `includedCount`。

- [x] **`L3-P2-11` [P2] `pages/connect-ai/useConnectAiWorkspaceState.ts:60-75` + `pages/connect-ai/ConnectedAgentsAndGuardrailsSection.tsx:189-190` — 用“曾经用过 token”冒充“握手在线”；verified write 只看最近 20 个 batch** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `hasHandshakeOnline = onlineBridgeCount > 0 || activeTokens.some((tok) => tok.lastUsedAt !== null)` (`useConnectAiWorkspaceState.ts:60-62`)；`ConnectedAgentsAndGuardrailsSection` 也把 `tok.lastUsedAt !== null` 传给 `getConnectionStateMeta`，在线状态 Badge 因此对“几周前使用过、现已离线”的 token 显示 Online。
  - `verifiedWriteTokenIds` (`:64-75`) 只遍历 `useInkadeAuditBatches(20)` 的最近 20 个 batch；写操作发生在更早 batch 的 token 会被判定为未验证写入。
  - **影响**：连接进度条/代理列表给出错误的“在线”与“已验证写入”状态，用户可能误以为扩展/代理仍在线；超过 20 batch 后正常 token 被降级为未验证。
  - **具体修复**：用真实 bridge session 在线状态（或带时间窗口的 `lastUsedAt` 且文案改为“最近使用”）判断在线；`verifiedWriteTokenIds` 改为服务端聚合字段/按 token 查询或分页扫描足够历史（并注入可测的上限说明）；不要用“未验证”伪装历史缺失。

- [x] **`L3-P2-12` [P2] `features/tasks/TaskDetailDrawer.tsx:413-437,528-534` — `TaskDelegateDialog` 的 prompt/adeKind 跨任务残留；`returnChain` 仅按 `open` 重置** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `TaskDelegateDialog` 在 `TaskDetailDrawer` 渲染树中常驻 (`:700+` 区域)，`prompt`/`adeKind` 只有 `onSuccess` 时 `setPrompt("")` (`:434-438`)；取消/关闭 (`onOpenChange(false)`) 不重置，切换 `task` prop 也不重置。
  - `useEffect(() => { if (!open) setReturnChain([]); }, [open])` (`:532-534`)；若抽屉保持打开但 `task` 被外部切换（列表选择/同步刷新），`returnChain` 仍保留上一个任务的链路，返回按钮会跳到旧任务。
  - **影响**：为任务 A 输入的 delegate prompt 会预填到任务 B（可能把 A 的私密提示词发给 B 的代理）；返回链跳转到过期任务。
  - **具体修复**：`TaskDelegateDialog` 在 `open` 变 false 或 `task.id` 变化时重置 `prompt/adeKind`（或 `<TaskDelegateDialog key={task.id} ...>`）；`returnChain` 在 `task?.id` 变化时清空，必要时 push 前校验任务 id 仍属于当前链路。

- [x] **`L3-P2-13` [P2] `pages/settings/AppearanceSettings.tsx:324-337` — “恢复外观默认”未重置 `preferredDarkSurface`，系统暗色下恢复后仍回到 `dark-dimmed`** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：`handleResetDefaults` 调用 `setSurfaceTheme("light")` 后 `setPreference("system")`。`preferences-store.ts:130-139` 的 `setSurfaceTheme` 在 `next` 为 light 时只把 `preferredLightSurface` 设为 `light`，保留 `preferredDarkSurface` 原值；随后 `setThemePreference("system")` (`:111-116`) 用 `preferredLight/preferredDark` + 系统暗色解析 `surfaceTheme`。若用户此前把暗色偏好设为 `dark-dimmed`，重置后系统为暗色时会解析回 `dark-dimmed`，与默认 `dark` 不一致。
  - **影响**：恢复默认外观后，暗色系统用户仍得到自定义的暗淡主题，重置行为不完整/不可预测。
  - **具体修复**：为 appearance store 增加原子 `resetAppearancePreferences()`（一次写入 `DEFAULT_APPEARANCE_PREFERENCES`，含 `preferredLightSurface/preferredDarkSurface/motionProfile/hoverPeek` 等），`handleResetDefaults` 调用它；或显式写入两个 preferred surface 默认值后再设置 themePreference。

- [x] **`L3-P2-14` [P2] `pages/settings/audit-logs/AuditBatchRollbackPreviewDialog.tsx:149,234,292,327,369` — 原始内部枚举 key 直显为 Badge/权限摘要** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  - **证据**：
  - `:149` Badge `{item.objectType ?? item.operationType}`；
  - `:234` actor 摘要 `permission: preview.callerPermission`（内部权限枚举）；
  - `:292` / `:327` `getCompensationLabel(item.compensation, t) ?? item.operationType`（无映射时回退原始 operationType）；
  - `:369` irreversible Badge `{item.reasonCode ?? t("settings.auditPreviewReasonUnsupported")}`（原始 reason code 字符串，而 detail 已走 `getIrreversibleReasonLabel`）。
  - **影响**：非英文界面/普通用户看到 `object.lifecycle`、`workspace_member`、`permission_narrowed` 等内部机器码；不同页面对同一枚举的本地化不一致，且未知 code 直接暴露协议细节。
  - **具体修复**：为 objectType/operationType/permissionCode/reasonCode/compensation 建立 `Record<...>` + `satisfies` 的 i18n 映射（带统一 `unknown` fallback），Badge 与 detail 共用同一映射函数；未知码显示本地化“未知类型/不支持的原因”。


## 9. Wave 4C — Clipper P2

共 14 项。

- [x] **`L4-P2-1` [P2] `server-ingest` 重试会重复创建 personal note 评论** _(Lane 4 (Clipper) · 已修 `1e5c73d3`)_
  - **文件/行**：`apps/clipper/src/core/clip-sync.ts:296-338`（重试分支 `:298` 与首次分支 `:338` 都调用 `persistPersonalNoteComment`），`persistPersonalNoteComment` `:273-286` 使用无确定性 ID 的 `client.comments.create`。
  - **证据**：首次 `ingestUrl` 成功并写完 personal note 后若 `appendClipToDaily`/`documents.get` 失败，`catch` 在 `:352-356` 记录 `ingestedDocumentId` 并抛出；重试带 `ingestedDocumentId` 进入 `:296`，再次无条件 `persistPersonalNoteComment(client, input.ingestedDocumentId, input.personalNote)`，再追加一条相同评论。注释声称重试「不重复创建 clip」，但 note 步骤本身非幂等。
  - **影响**：离线/服务端重试后同一 personal note 出现 N 份；与 L4-P1-1 的 `update-meta` 重复评论叠加。
  - **修复建议**：评论创建也改为确定性 `mutationId`/`commentId`（或把 note 写入 document content/properties，一次性提交）；在 sync meta 中记录 `notePersisted` 步骤，重试只补未完成步骤。

- [x] **`L4-P2-2` [P2] 离线重放丢失模板渲染计划（`templateIdOverride`/`templateBehavior`/`preferTemplateDefaults`）** _(Lane 4 (Clipper) · 已修 `1e5c73d3`)_
  - **文件/行**：
  - `apps/clipper/src/background/handlers/clip-messages.ts:38-55`（`offlinePayload` 只保存 `extracted/title/...`，未保存 `templateIdOverride`、`templateBehavior`、`preferTemplateDefaults`、`templates`、`aiProvider`），但在线分支 `:66-80` 使用这些参数。
  - `apps/clipper/src/background/handlers/clip-actions.ts:49-58` vs `:69-80`（右键/快捷键整页 clip 的 offline payload 完全没有模板字段）。
  - `apps/clipper/src/core/offline-action-registry.ts:272-301`：`clip-page.execute` 直接调用 `syncClipPage`，不经过 `executeUnifiedClip`，因此重放时不会重新解析模板/AI 计划。
  - **证据**：在线时 `executeUnifiedClip` 会按模板生成标题/标签/正文/daily line；离线入队后重放只拿原始 `extracted.markdown` + 默认 tags（popup 尚可被 `markdownOverride` 弥补，但背景命令/快捷键 clip 没有 `markdownOverride`），模板结果永久丢失；`templateBehavior: append-existing` 等更新语义也丢失。
  - **影响**：离线恢复的 clip 与在线 clip 内容/标题/标签不一致，且可能误走创建而非追加模板行为。
  - **修复建议**：在 enqueue 前先解析并持久化 `RenderedClipPlan`（title/tags/markdownOverride/properties/dailyLine/templateBehavior）到 offline payload；或让 offline `clip-page` 重放也走 `executeUnifiedClip` 并持久化所需模板快照与 `templateIdOverride`。补离线→重放等价性测试。

- [x] **`L4-P2-3` [P2] Popup AI enrichment 在等待期间覆盖用户手动修改的 tags，且模板切换的 `applyTemplatePreview` 未 await/catch** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/popup/usePopupActions.ts:196-232`（AI）、`:122-137`（applyTemplateNow）。
  - **证据**：
  - `useRunAiEnrichAction` 在 `:197` 取 `state = usePopupStore.getState()`，`await generateAiSummaryAndTags(...)` 后于 `:218-222` 直接 `patch({ tagsList: [...state.tagsList, ...additions] })`。若请求期间用户通过 `TagChipsInput` 改了 tags（或期间另一次 AI 请求完成），会以旧快照 + additions 覆盖当前 `tagsList`，新增/删除的 tag 丢失。
  - `applyTemplateNow` `:128-133` 用 `void deps.applyTemplatePreview(...)` 未等待也未捕获；`applyTemplatePreview` 内部动态 `import("@inkade/clipper-core/templates")` + `renderClipTemplate` 可抛错（LiquidJS/损坏模板），产生未处理 rejection，且 `handleConfirmReplace`（`:168-179`）已先清除 `pendingReplaceKind` 并设 `userEditedFormRef = false`，用户看到的是「已切换模板」但表单仍是旧内容或部分被改。
  - **影响**：用户输入丢失、模板应用失败静默。
  - **修复建议**：AI 完成后用 `usePopupStore.getState()` 重读当前 tags 再合并（或在 store 内用函数式 updater），并禁止并发 enrichment；`applyTemplateNow` 捕获错误并给出 toast，`handleConfirmReplace` 在 await 成功后再清 pending 状态；`getAiValues` 同理避免旧设置。

- [x] **`L4-P2-4` [P2] `site:` 过滤逻辑实际失效且会关闭语义搜索** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/sidepanel/useSidePanelRelatedSearch.ts:55-57`（`site:` 同时设置 `site` 并把域名 push 进 `remaining`，导致 `q` 非空），`:106-146`（仅 `!q && hasStructuredFilter` 才走服务端结构化过滤并在客户端按 `sourceUrl` 筛 `parsed.site`），`:147-184`（`hasStructuredFilter` 为 true 时跳过 semantic，FTS 查询只用 `q` 且不传 site/source 过滤）。
  - **证据**：用户输入 `site:example.com` 时 `site="example.com"` 且 `q="example.com"`；`!q && hasStructuredFilter` 为 false，进入 `:147` 因 `!hasStructuredFilter` 为 false 跳过 semantic，再在 `:175` 用 `q="example.com"` 做普通 FTS；`parsed.site` 仅在不可达的 `:132-134` 分支被使用。`tag:x site:y` 同样 `q="y"`，站点过滤不生效，语义搜索被关闭。
  - **影响**：Side Panel Related 的 `site:` 过滤器表现为普通关键词且结果可能无关；带 `site:` 的所有查询质量下降。
  - **修复建议**：`site:` 分支只设置 `site` 不 push 进 `text`；在 FTS/列表路径统一传 `sourceUrl`/site 过滤（或服务端结构化查询），让 `!q && hasStructuredFilter` 在仅有 site 时可达；为 `site:`、`tag:`、`space:` 组合查询加单测。

- [x] **`L4-P2-5` [P2] `unified-clip` 的 `ignoreExpectedError` 把去重 lookup 失败与保留旧 tags 失败静默降级，产生重复 clip / 丢旧 tags** _(Lane 4 (Clipper) · 已修 `1e5c73d3`)_
  - **文件/行**：`apps/clipper/src/core/unified-clip.ts:160-172`（dedupe lookup），`:173-182`（`preserveExistingTags` 读取），相关错误被 `ignoreExpectedError` 吞掉。
  - **证据**：`:170` 注释写 "deterministic id collapses duplicates on replay"，但 `syncClipPage` 在没有 `existingDocumentId` 时用 `createClipperDocumentId()` 生成**新的**随机 ULID（`clip-sync.ts:424`），并非确定性；dedupe `lookupClipState` 一次网络抖动即走新建文档，重复 clip 永久留存。`:179-181` 读旧文档失败时只把 `existingTags` 置空，随后若走 online metadata 更新路径（`updateMetadataOnly` 或文档更新）`finalTags`（`unified-clip.ts:243-249`）只剩 `input.tags`/plan tags，可能覆盖掉原有标签（取决于下游 update payload）。同时 401/403/5xx 也被归为 `network_offline`/`not_found` 静默吞掉。
  - **影响**：重复 clip；旧 tags 静默丢失；真实服务端错误被隐藏。
  - **修复建议**：dedupe 查询失败应向上抛出或仅在明确可重试网络错误时重试，不要用随机新 ID 继续；`preserveExistingTags` 读取失败应 fail 或显式提示降级，不能吞掉 auth/forbidden/5xx；为 lookup 失败与 tags 保留写回归测试。

- [x] **`L4-P2-6` [P2] `printSanitizedReaderArticle` 将未转义的 author/site/URL 拼进 `doc.write` 的同一页面 iframe，可注入 HTML/脚本** _(Lane 4 (Clipper) · 已修 `1e5c73d3`)_
  - **文件/行**：`apps/clipper/src/content/ReaderOverlayUtils.ts:105-119`（`safeTitle` 有转义，但 `metaLine` 直接 `join(" · ")` 后插入 `doc.write` 的 `<div class="meta">${metaLine}</div>`）。
  - **证据**：`metaLine` 来源为 `article.meta.author`、`article.meta.site || article.meta.domain`、`article.url`，均由当前页面 DOM/meta 控制；`article.url`/author 含 `<img src=x onerror=...>` 或 `</div><script>...` 时会在 `iframe` 的 `doc.write` 中解析执行。该 iframe 插入在宿主页面 DOM 内、无 sandbox，脚本在页面源上下文执行；虽非 extension 特权源，但属于扩展主动向页面注入未净化标记（且 `print` 是用户触发的明确动作）。
  - **影响**：DOM/HTML 注入与页面上下文脚本执行；安全测试未覆盖 metadata 边界。
  - **修复建议**：对 `metaLine` 的各字段（至少 author/site/domain/url）使用与 `safeTitle` 相同的 HTML 转义或 `textContent` 构造 DOM 后再 `doc.body.append`；对 iframe 加 `sandbox`（若打印兼容）或先创建 DOM 节点而非模板字符串拼接；补恶意 author/url 的单元测试。

- [x] **`L4-P2-7` [P2] `originPatternForUrl` 使用 `parsed.host`（含端口）构造 match pattern；Chrome/Firefox 扩展 match pattern 不接受端口，权限探测/申请在本地端口场景可能恒失败** _(Lane 4 (Clipper) · 代码与单测已修 `1e5c73d3`，待 Chrome/Firefox 真机复验)_
  - **文件/行**：`apps/clipper/src/shared/webext.ts:216-223`（`return `${parsed.protocol}//${parsed.host}/*``），被 `hasHostOriginPermission` (`:403-413`) 与 `requestHostOriginPermission` (`:419-429`) 使用。
  - **证据**：`new URL("http://localhost:3456").host === "localhost:3456"`，生成 `http://localhost:3456/*`；MV3 `permissions.contains/request({origins})` 的 match pattern host 不允许端口（manifest 中 `http://localhost/*` 也不含端口，`extension-manifest-meta.ts:52-53`）。`contains` 抛错被 `:410` 的 `ignoreExpectedError(..., "unsupported_platform")` 转成 `false` → Popup 永远显示 missingHostPermission；用户点授权时 `permissions.request` 抛错转 `false` → 永远提示拒绝，导致本地自托管（默认常用 `:3456`/`:4100` 见 `local-probe.ts`）页面无法通过授权流程。
  - **影响**：自托管/本地服务端口场景 host permission 探测与申请错误；静默吞错掩盖真实 API 异常。**注**：具体浏览器对带端口 origin 的校验行为建议在 Chrome/Firefox 真机 harness 实测确认；代码层构造包含端口这一点已确定。
  - **修复建议**：使用 `parsed.hostname`（IPv6 用 `[hostname]`）构造 `scheme://hostname/*`；不要在权限 API 失败时用 `ignoreExpectedError` 直接返回 false（记录错误原因/区分 unsupported 与 invalid pattern）；补端口 URL 单测。

- [x] **`L4-P2-8` [P2] `isRetryableNetworkError` 把所有 `TypeError` 判为可重试网络错误，真实代码 bug 会被塞进离线队列** _(Lane 4 (Clipper) · 已修 `1e5c73d3`)_
  - **文件/行**：`apps/clipper/src/core/offline-queue-policy.ts:193-200`（`:198` `if (error instanceof TypeError) return true;`）。
  - **证据**：`TypeError` 不只来自 fetch；例如 `extractRegionFromElement` 返回结构错误、`undefined` 属性访问、模板/JSON 处理 bug 等都会抛 `TypeError`。`withOfflineFallback`（`core/offline-fallback.ts:56-65`）据此把本应立即报错的失败入队为 `clip-page`，用户只看到「已排队」而实际永远不会成功；后台 flush 反复重试/进入 dead letter。
  - **影响**：真实 bug 被伪装成离线队列保留，错误现场丢失；队列噪声/无意义重试。
  - **修复建议**：仅当 `TypeError` 消息匹配网络栈特征（如 `Failed to fetch`、`NetworkError`、`fetch failed`、`Load failed`）或 `navigator.onLine === false` 且请求确实发出时判可重试；或改为基于 fetch/sdk 层错误分类（`isInkadeApiError`/`isRetryableOfflineStatus`），不要把编程错误入队；为 `Cannot read properties of undefined` 类型 TypeError 加单测确保抛出。

- [x] **`L4-P2-9` [P2] `ignoreExpectedError` / 静默 catch 审计：多处把真实网络/权限/存储错误标为 expected，且 `SelectionToolbar` 把调用方已提示的错误再吞一次（棘轮灌水）** _(Lane 4 (Clipper) · 已修 `1e5c73d3`)_
  - **文件/行（重点核对清单）**：
  - **PageUiRoot**：`apps/clipper/src/content/PageUiRoot.tsx:59`（`parseDocumentIdFromOpenUrl` 的 `parse_invalid`，仅 URL 解析兜底，合理）；`PageUiRoot.tsx:346` `void saveClipperSettings(prefs)` 无 catch（见 P3）。
  - **ReaderOverlayHotkeys**：`:82`（scrollTo 兜底）、`:92`（focus 恢复兜底），均限于 DOM API 异常，基本合理。
  - **RegionPicker**：`:101`、`:111` 同上 scroll/focus 兜底，合理；`RegionPicker.tsx:169` 的 `.catch(() => { setSaveError(...) })` 会捕获保存错误但错误文本被替换为本地化 hint，原始错误丢失（至少用户看到失败）。
  - **SelectionToolbar**：
    - `:175` 把 `onClipSelection` 的**所有**异常用 `ignoreExpectedError(err, "optimistic_secondary")` 吞掉；注释说“Caller surfaces error feedback”，但 `runPageAction` 已通过 `onError` toast 提示，调用方又会把失败返回 false；此处吞掉真实服务端/网络错误并无额外反馈（`handleClipSelectionClick` 也看不出失败），属于把错误分类为 `optimistic_secondary` 的棘轮规避。
    - `:120-121`、`:136-137` 的 `catch {}` 同样静默依赖外层 toast；对 `onAskAde`/`onCreateHighlight` 若 `runPageAction` 内部出现非预期异常（而非 toast 分支）也会被吞，建议至少 `console.warn` 或统一返回 error。
  - **use-selection-toolbar**：`:91` focus 恢复兜底，合理。
  - **OptionsQuarantineSection**：`:22` URL 解析兜底，合理；但 `formatQuarantineDisplayName` 空 serverUrl 的两个分支都返回 `unconfiguredLabel`（`:28-31`），第二个 `scopeKey === CLIPPER_UNCONFIGURED_SCOPE_KEY` 分支是死代码/疑似漏了不同文案。
  - **PopupNoticeCards**：`:103-112` `navigator.clipboard?.writeText(text)` 可选链失败时直接 resolve（无反馈），异常又被 `:110` `ignoreExpectedError(..., "unsupported_platform")` 吞掉；用户点击「Copy」失败无任何 toast。应把 clipboard 不可用/拒绝映射到 `status` 或至少 toast。
  - **跨模块隐藏真实错误**：
    - `apps/clipper/src/core/clip-sync.ts:118`（HTML snapshot 上传）、`:492-500`（异步镜像 `.catch(() => {})` 全吞）：认证/配额/服务端 5xx 被标 `optimistic_secondary`，用户只看到 clip 成功，资产永久缺失且无重试记录。
    - `apps/clipper/src/core/offline-queue/flush.ts:65`（重放时 snapshot 上传）同上。
    - `apps/clipper/src/core/connection.ts:153` `appendClipToDailySafely` 捕获**所有**错误（含 401/403/500）标 `optimistic_secondary` 返回 `undefined`，daily 追加失败无任何日志/提示。
    - `apps/clipper/src/shared/webext.ts:410,426,503,539`（permissions.contains/request、resolveTargetTab、sendMessageEnsuringScript 注入失败）全部标 `unsupported_platform`/`not_found` 返回 false/null，把权限拒绝、tab 不存在、扩展上下文失效混为一谈；尤其 `:539` 让 `executeScript` 失败变成通用“extract failed”。
    - `apps/clipper/src/core/unified-clip.ts:171,181`（见 L4-P2-5）。
  - **影响**：错误被错误降级为“可忽略”，用户看不到失败、无重试、诊断信息丢失；`ignoreExpectedError` 调用量继续膨胀但无棘轮（台账已提示该门禁无上限，本 Lane 确认 Clipper 也存在同类灌水）。
  - **修复建议**：对 `optimistic_secondary` 只允许真正不影响主结果的资产类失败，并且应记录结构化诊断（例如 `console.warn`/队列重试任务）；对 `onClipSelection` 的 catch 应保留真实错误并返回失败（让调用处决定 toast，而不是吞掉）；对 clipboard/permission/storage 失败走用户可见状态；`appendClipToDailySafely` 至少 warn 或返回失败状态；清除 `ignoreExpectedError` 滥用时同步考虑门禁白名单原因码。

- [x] **`L4-P2-10` [P2] `use-selection-toolbar` 在滚动时同步全量重算选区/锚点（每次 scroll 调用 `inspectSelection`），且滚动触发 `onSelectionChange(null,"")` 广播节流抖动** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/content/use-selection-toolbar.ts:231-235`（`onScroll` 直接 `inspectSelection()`），`:242` 以 capture 监听 `window.scroll`；`inspectSelection` 内部（`:120-182`）每次做 `getSelection`、`range.getClientRects`、`extractSelectionHighlightAnchor`、`extractSelectionMarkdown`、`setState`、`onSelectionChange`。
  - **证据**：滚动事件高频（每帧可多次）；当前无 rAF/节流，`inspectSelection` 会同步触发布局读取和锚点提取；无选区时还会每次调用 `onSelectionChange(null,"")`，`PageUiRoot.handleSelectionChange`（`PageUiRoot.tsx:300-316`）每次 clear/set 160ms timer，持续滚动时虽未发消息但持续创建/销毁 timer 与跨组件回调；有选区时更重。`window.addEventListener("scroll", ..., { capture: true })` 在页面滚动容器内同样触发。
  - **影响**：长页面/阅读页滚动卡顿，特别是选区工具条启用时；增加 CPU 与 layout thrash。
  - **修复建议**：用 `requestAnimationFrame` 合并 `onScroll` 调用并节流（如 ≥80ms）；无选区时跳过 `extractSelection*` 与 `setState`/回调（比较 `lastQuoteRef`/前值），只在选区变化时调用 `onSelectionChange`；对 `selectionchange` 已有延迟但仍可继续合并。

- [x] **`L4-P2-11` [P2] `useHighlightGeometries` 对整个 `document.body` 挂 `MutationObserver`（`subtree+characterData`），动态文本页面会持续触发全页文本索引与高亮扫描** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/content/useHighlightGeometries.ts:142-158`（observer 配置 `childList/subtree/characterData`），`:103-115`（120ms debounce → `scheduleMeasure`），`:62-79`（`computeHighlightOverlayState` 每次重建 `buildDocumentTextIndex` 并扫描所有 highlights）。
  - **证据**：宿主页面常见实时文本（时间、聊天、轮播、编辑器等）每 120ms 触发一次全页文本索引；页面越大越昂贵，且 `scheduleMeasure` 里 `measure()` 会同步读取所有 `getClientRects`，与渲染/滚动竞争。`onlyOwnShadow` 检查依赖 `(m.target as Element).closest`，对 `characterData` 的 Text node `closest` 不存在（`:146-147`），会走 false 分支；当 `rootNode` 是 shadow 内 article 时，自己的文本变更也会触发 measure。
  - **影响**：长页面/阅读器性能与 CPU 占用；与 L4-P2-10 叠加。
  - **修复建议**：限制观察范围（仅 `rootNode` 或高亮区域，避免整页 `document.body`）；`characterData` 仅在必要节点（如 article）观察；对 `Text` mutation target 先 `parentElement` 再判断 `CHROME_ATTR_SELECTOR`；合并测量、避免每次重建全量文本索引（缓存 index，DOM 变更后增量失效）。

- [x] **`L4-P2-12` [P2] 巨型单函数/组件（结构坏味道，已实际阻塞审计与后续维护）** _(Lane 4 (Clipper) · 5 处均拆至每函数 ≤250L，`01e71048`)_
  - **文件/行**：
  - `apps/clipper/src/ui/options/OptionsSitesSection.tsx:137-842`：单个 `OptionsSitesSection` 函数约 **706 行**（占文件 842L 的 84%），混合 live URL 检查器、34 站点画廊、DNR 卡片、blocklist 编辑器 4 大块。
  - `apps/clipper/src/ui/sidepanel/useSidePanelAdeActions.ts:107-757`：单个 hook 约 **651 行**，混合 draft 持久化、4s 轮询、QuickClip/Highlight/保存元数据/Handoff 确认/取消 binding 全部流程。
  - `apps/clipper/src/ui/sidepanel/useSidePanelContextSync.ts:45-599`：单 hook 约 **555 行**（含 267 行 `refreshContext`）。
  - `apps/clipper/src/ui/sidepanel/useSidePanelHighlights.ts:24-531`：单 hook 约 **508 行**。
  - `apps/clipper/src/ui/options/OptionsCaptureSection.tsx:41-454`：单组件约 **414 行**（多为声明式 JSX，但无子拆分）。
  - **影响**：L4-P1-3 的 ref 时序竞态、L4-P1-1 的 personalNote 漏路径等缺陷均出现在 500L+ 单函数内；状态机与异步取消难以验证，任何变更回归风险高。当前 `check:code-health` 只卡文件 1000L 与 CC，不限制函数行宽，故未拦住。
  - **修复建议**：按职责拆分子组件/子 hook（如 `useAdeDispatchConfirm`、`useSidePanelDraftPersistence`、`useSidePanelNoteSave`、Sites 的 `SiteRuleInspector/SiteCatalogGallery/BlocklistEditor`），把异步 seq/cancel 设计收敛为小型可测试状态机；同步收紧函数行数/布尔参数棘轮（至少新增文件不得再出现 >300L 单函数）。

- [x] **`L4-P2-13` [P2] `useTemplateManagerState.persistList` 先乐观更新 state 再写 storage，写失败后 UI 与持久化状态分叉且不回滚** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/templates/useTemplateManagerState.ts:125-128`（`setTemplates(next); await saveStoredClipperTemplates(next)`）；调用处 `handleSaveSelected:130-145`、`createTemplateNow:147-169`、`handleDeleteSelected`、`handleResetBuiltins`。
  - **证据**：`setTemplates(next)` 在 `await` 之前；若 `writeStored` 配额/权限失败抛错，catch 只 `setNotice(statusError(...))`，不会恢复旧 `templates`。随后下一次基于 `templates` 的编辑/保存会用已分叉列表覆盖 storage，用户在 UI 看到的新模板实际未落盘（刷新即丢失），或旧模板被后续操作永久删除。
  - **影响**：模板元数据丢失/回滚不一致；`handleResetBuiltins` 失败时 UI 显示默认模板但 storage 仍是旧列表。
  - **修复建议**：先 `await saveStoredClipperTemplates(next)` 成功后再 `setTemplates(next)`；或在 catch 中恢复 `previousTemplates`（保存前快照），并避免失败后 `resetForm`/`setSelectedId` 已部分执行。

- [x] **`L4-P2-14` [P2] `useOptionsQueueAndAi.handleFlushQueue` 无 catch，flush 失败产生未处理 Promise rejection 且无状态提示；Options 页其它 async 操作同样缺 catch** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/options/useOptionsQueueAndAi.ts:156-174`（`try/finally` 无 `catch`）；调用入口 `apps/clipper/src/ui/options.tsx:402` `onFlushQueue={() => void controller.handleFlushQueue()}`；同类 `useOptionsController.ts:382-401`（`saveAiSettings`）、`:408-417`（`updateCapturePatch`）、`:419-428`（clear cache/drafts）均无 catch。
  - **证据**：`flushOfflineQueueViaBackground` 在无 ack 时调用 `flushOfflineQueue`（抛 `ClipperStorageMigrationError`/revision 冲突/存储错误），或 `refreshQueueItems` 读 storage 失败时，异常直接跳出，`finally` 复位 `flushingQueue` 但没有 `onStatus(statusError(...))`，用户看到按钮闪一下无任何提示；`void` 消费导致 unhandledrejection。`updateCapturePatch` 在 `setCapture` 乐观改 UI 后 `saveClipperSettings` 若失败同样无回滚/提示。
  - **影响**：操作失败静默；离线队列/设置状态与 UI 不一致；污染控制台未处理拒绝。
  - **修复建议**：补 `catch` 映射 `formatLocalizedClipperError` 到 `onStatus(statusError(...))`；`updateCapturePatch` 失败时回滚 capture 快照并提示；统一 async 控件错误处理 helper。

  ---


## 10. Wave 4D — Mobile / Native / Vault / First-Bind P2

共 32 项。

- [x] **`L5-P2-1` [P2] Android Share 附件只保存 `content://` URI、不复制字节，进程重建/重放后授权失效** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：
  - `apps/mobile/plugins/with-android-share-intent.js:88-121`（只把 `streamUri.toString()` 写入 staging JSON，没有 `contentResolver.openInputStream` 复制字节，也没有 `takePersistableUriPermission`）
  - `apps/mobile/src/capture/staged-share-attachment.ts:70-78,221-228`（稍后在 JS 里 `new fs.File(contentUri).bytes()` 或 `UploadTask` 读取）
  - `apps/mobile/src/capture/useCaptureFormState.ts:86-119`（handle/JSON TTL 24h，可跨进程/跨认证重放）
  - `apps/mobile/app/+native-intent.tsx:149-165`（未认证时把 capture 深链放入 pending deep link，登录后重放）
  - **证据**：Android `ACTION_SEND` 的 `FLAG_GRANT_READ_URI_PERMISSION` 是临时授权，通常与接收 Activity/task 生命周期相关，进程被杀/从 recents 重建或登录后重放时授权可能已被回收；而 staging JSON 仍留在 cacheDir 24h。读取 `content://` 时会出现 `SecurityException`/`FileNotFoundException`，分享附件失败。代码注释声称“staging to private cacheDir”，实际附件正文从未进入私有目录（只有 iOS 扩展写了本地副本）。
  - **影响**：用户分享图片/PDF 到 Inkade 后，若中间切后台、进程被回收或先登录后完成，附件无法上传/持久化；恶意 provider 还可稍后返回不同内容（TOCTOU）。
  - **建议修复**：在 `extractSafeStreamAttachment` 中打开输入流复制到 `cacheDir/inkade-share-staging/<handle>_att.<ext>`，限制最大字节（如 32MiB）并记录 sha256/mime；JSON 只存私有 basename。JS 统一走 `readStagedShareAttachmentBase64Native`，不再直接读外部 `content://`。

- [x] **`L5-P2-2` [P2] Android Share 文本使用 `getStringExtra(EXTRA_TEXT)`，`Spanned/CharSequence` 分享会丢正文** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/plugins/with-android-share-intent.js:140-142`
  - **证据**：Android 很多应用（浏览器划词、邮件、笔记）通过 `Intent.EXTRA_TEXT` 传 `SpannedString`/`CharSequence`；`Intent.getStringExtra` 在类型不是 String 时返回 null（或依赖实现）而不会 `toString()`，导致 `sharedText` 为空，仅剩 title/url，正文被静默丢弃。
  - **影响**：从浏览器/邮件分享带样式文本时，Inkade 只收到标题或 URL，用户以为已保存正文。
  - **建议修复**：用 `incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()`（`EXTRA_SUBJECT` 同理）并 trim/截断。

- [x] **`L5-P2-3` [P2] 离线/local_only 下 Markdown 分享与导出必然走 remote client 而失败，未回退本地正文** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：
  - `apps/mobile/src/editor/useDocumentActions.ts:576-581`（`const markdown = sdkCtx?.client ? await sdkCtx.client.documents.exportMarkdown(...) : document.contentMarkdown`）
  - `apps/mobile/src/editor/useDocumentActions.ts:602-607`（同上）
  - `apps/mobile/src/providers/MobileSdkSyncProvider.tsx:426-439`（local_only/未连接时 `sdkCtx.client` 始终是 truthy 的 disconnected fallback client）
  - `apps/mobile/src/editor/export-markdown-file.ts:123,147,186,210,231,245,265,283`（台账 H1 已记录其内部把错误归为 `unsupported_platform`）
  - **证据**：`sdkCtx?.client` 永不为 null（`InkadeSdkProvider client={client}`），因此即使 `bound_offline`（网络不可用）也会调用 remote `documents.exportMarkdown`，fetch 失败进入 catch 后显示 export failed；永远到不了本地 `document.contentMarkdown` 回退。`local_only` 下更是直接调用 disconnectedFetch reject。
  - **影响**：离线/本地模式下“分享 Markdown 文本”“导出 Markdown 文件”全部失败，尽管当前 `document.contentMarkdown` 就在内存中。
  - **建议修复**：按 `isLocalOnly` / `isOnline` / `connected` 判断是否调用服务端导出；离线时直接使用 `document.contentMarkdown`（或明确调用本地导出路径），并将 remote 失败 toast 与本地回退分开处理。

- [x] **`L5-P2-4` [P2] 创建分享链接时剪贴板写入失败被错误归类为 `unsupported_platform`，且仍弹成功 Toast；无 baseUrl 时生成相对路径** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/editor/useDocumentActions.ts:562-569`
  ```ts
  const shareUrl = base ? `${base}/share/${encodedToken}` : `/share/${encodedToken}`;
  await Clipboard.setStringAsync(shareUrl).catch((err) => {
    ignoreExpectedError(err, "unsupported_platform");
  });
  ...
  showToast({ message: t("mobile.doc.shareLinkCreated"), tone: "success" });
  ```
  - **证据**：剪贴板失败（权限/平台异常）被归类为 `unsupported_platform` 并吞掉，继续弹成功提示；`connectionBaseUrl` 为空（local_only/未连接）时生成相对路径 `/share/<token>`，复制到剪贴板不是可用链接却仍提示成功。
  - **影响**：用户拿到不可用的“分享链接”或以为自己已复制但实际没有；分享链接功能静默失效。
  - **建议修复**：失败时 toast 错误并 return；`base` 为空时禁止生成链接或提示需连接服务器；同时修正 `ignoreExpectedError` reason 为真实 `clipboard_unavailable` 类语义。

- [x] **`L5-P2-5` [P2] 回收站“恢复撤销”制造 `trashGeneration: null` 的脏缓存记录，导致该文档无法 hard delete** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：
  - `apps/mobile/src/features/library/LibraryTrashList.tsx:321-326`（`const trashedDoc = { ...doc, trashGeneration: null, trashedAt: ... }` 并 `updateInfiniteTrashedDocumentsCache(queryClient, trashedDoc, "prepend")`）
  - `apps/mobile/src/features/library/LibraryTrashList.tsx:58-68`（`toMobileTrashDeleteTarget` 要求 `trashGenerationSchema.safeParse(doc.trashGeneration)` 成功）
  - **证据**：`trashGenerationSchema` 不允许 null；undo 把该对象同时放入乐观 state map 和 TanStack 缓存，若随后 refetch 未成功/离线，行渲染 `deleteTarget` 为 null，hard delete 按钮消失且 `onRequestHardDelete` 无法打开确认。
  - **影响**：恢复后立即撤销的文档短时间内（或缓存/离线场景一直）无法永久删除，服务端生成的真正 `trashGeneration` 被 null 覆盖。
  - **建议修复**：undo 应保留 `doc.trashGeneration`（或使用服务端 `trash` 响应返回的 generation 再更新缓存），不要往缓存写 schema 非法对象；若 generation 未知应等 refetch 或将该行标记为待刷新。

- [x] **`L5-P2-6` [P2] `useCrashDraftPersistence` 的 AppState effect 依赖整个 `document` 对象，每次文档对象变更都拆装 listener 并强制手动 flush** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：
  - `apps/mobile/src/editor/useCrashDraftPersistence.ts:70-75`（`markControllerDirtySafe` 依赖 `document` 对象）
  - `apps/mobile/src/editor/useCrashDraftPersistence.ts:95-106`（`stageLatestSnapshotToController` 依赖 `document`）
  - `apps/mobile/src/editor/useCrashDraftPersistence.ts:134-158`（effect 依赖 `flushOnSuspend` + `stageLatestSnapshotToController`；cleanup 里 `stageLatestSnapshotToController()` + `controller.flushNow("manual")` + 可能 `pendingRef.current = null`）
  - **证据**：`document` 是每次 `useInkadeDocument` 查询数据变化（自动保存回执版本更新、refetch）都会更换引用的对象；effect 每次 cleanup 都先保存 snapshot 并调用 `flushNow("manual")`、移除 AppState listener，然后重新订阅，若 flush 成功还会清空 `pendingRef.current`（可能在新的 `scheduleCrashDraftSave` 之后清掉最新 pending snapshot）。
  - **影响**：每次 autosave/refetch 都产生一次额外 draft flush（I/O 与 `DraftSafetyController` 状态抖动），且 `pendingRef.current = null` 与后续调度存在竞态，可能丢失刚排队的 crash draft；还会反复 add/remove RN AppState 监听。
  - **建议修复**：把 `document`/`document.contentMarkdown` 放入 ref 供 `markControllerDirtySafe`/`stageLatestSnapshotToController` 读取，callback 依赖改为 `document?.id`；将 AppState 订阅 effect 与 unmount flush effect 分离（订阅仅 `[controller, ...]` 稳定依赖，unmount flush 只在真实卸载时执行）；清空 pending 前比较 snapshot 版本/docId。

- [x] **`L5-P2-7` [P2] `local_only` 下编辑器选区动作与 Daily Outline todo 仍走 remote local-first hooks，必然失败** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc` + `6ff4004e`)_
  - **位置**：
  - `apps/mobile/src/editor/useDocumentActions.ts:343`（`commentMutations.create.mutateAsync` 创建选区笔记）
  - `apps/mobile/src/editor/useDocumentActions.ts:419`（`taskMutations.create.mutateAsync` 从选区建任务）
  - `apps/mobile/src/editor/useDocumentActions.ts:513-555`（`dailyAppend.mutateAsync` 摘录到 Daily）
  - `apps/mobile/src/features/daily/DailyOutlineStream.tsx:268-277`（`outlineBatch.mutateAsync` 切换 outline todo）
  - `apps/mobile/src/providers/MobileSdkSyncProvider.tsx:572`（local_only engine=null）
  - **证据**：这些 hook 没有 local vault writer 分支；`useLocalFirst*` 在 `engine=null` 时走 `requireInkadeClient(sdkCtx.client)` -> disconnectedFetch reject。`useDocumentActions` 的“摘录到 Daily”/“建任务”/“高亮笔记”在 local_only 都会弹失败 toast；Daily Outline 的 checkbox 在 `canWriteOutline` 为 true（local principal）时仍写 remote hook，导致勾选失败/无变化。
  - **影响**：本地模式下编辑器选区操作与 Daily outline 勾选不可用，且部分按钮未因 local_only 隐藏，用户反复遇到失败。
  - **建议修复**：为 `useDocumentActions` 的 comment/task/daily 操作与 `DailyOutlineStream` 的 outline batch 增加 `localVaultSession.writer` 分支（`upsertDocument`/comment/task writer/本地 outline patch），或统一由 local-aware hook 封装；不支持的 remote-only 能力在 local_only 禁用并给出解释。

- [x] **`L5-P2-8` [P2] Task Detail 在 `local_only` 下永远拿不到 milestones，已关联 milestone 的任务显示“无里程碑”** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/features/tasks/TaskDetailMetaSection.tsx:489-509`
  ```ts
  const milestonesQuery = useInkadeProjectMilestones(task.projectId ? task.projectId : undefined, {
    enabled: remoteEnabled && Boolean(task.projectId),
  });
  ...
  const milestones = useMemo(() => {
    if (!task.projectId || isLocalOnly || !milestonesQuery.data) return [];
    return milestonesQuery.data;
  }, ...);
  ```
  - **证据**：`isLocalOnly` 直接返回 `[]`；`TaskDetailMilestoneRow` 在 `task.milestoneId` 非 null 但 `milestones` 为空时显示 `tasks.noMilestoneOption` 且不可编辑。叠加 L5-P1-3 的 local milestone 更新 no-op。
  - **影响**：本地模式任务详情展示错误的里程碑状态；有 milestone 的任务显示“无里程碑”，用户无法修正。
  - **建议修复**：从 local vault 读取 project milestones（`localProjectDetail` 或新增 local-vault query），并与 local writer milestone 更新一起实现；若本地暂不支持 milestone，应明确隐藏而非展示误导状态。

- [x] **`L5-P2-9` [P2] `DocumentRevisionsSheet` 把所有 precheck 异常伪装为 `network_offline` 并静默继续，非网络错误也绕过冲突提示** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：
  - `apps/mobile/src/editor/DocumentRevisionsSheet.tsx:386-388`（`documents.get` 任意异常 → `ignoreExpectedError(err, "network_offline")` 后继续 `return "proceed"`）
  - `apps/mobile/src/editor/DocumentRevisionsSheet.tsx:435-437`、`616-618`（`.catch(err => ignoreExpectedError(err, "network_offline"))` 静默吞掉）
  - `apps/mobile/src/editor/DocumentRevisionsSheet.tsx:351-...`（并发 precheck 返回 `"stale"` 时无任何用户提示）
  - **证据**：401/403/500/协议错误/JSON 解析失败全被标为离线并继续提交流程；虽然服务端有 `expectedVersion` 最终守卫，但用户的“远端有更新”提示不会出现，且真实权限/认证错误被静默吞掉；第二次快速点击因 `precheckInFlightRef` 返回 `stale`，调用方无 toast。
  - **影响**：错误信息失真，用户重试/冲突体验异常；静默吞掉 Promise rejection 掩盖故障。
  - **建议修复**：只对明确离线/网络错误归类 `network_offline`；权限/认证/服务器错误应 toast 并 abort；`stale` 返回时给用户“操作进行中/已过期，请重试”提示；新增错误分类 helper 复用。

- [x] **`L5-P2-10` [P2] `verify-android-release-security.ts` 在缺少 `android/` 目录时直接 exit 0（CI 门禁可能空跑通过）；Manifest 校验过窄** _(Lane 5 (Mobile/Native/Plugins) · 已修 `82acf25f`)_
  - **位置**：
  - `apps/mobile/scripts/verify-android-release-security.ts:238-246`（`if (audit.skipped) process.exit(0)`）
  - `apps/mobile/scripts/verify-android-release-security.ts:128-140` 附近（`exported === "true"` 仅字面匹配，`@bool/...`、大小写、XML 实体/注释、单引号属性等未覆盖）
  - **证据**：当 CI 未执行 `expo prebuild` 或生成目录被清理时，该“安全门禁”打印 SKIP 并以 0 退出，等同于通过；Manifest 用正则解析且只识别精确 `android:exported="true"`，若 manifest 通过 `@bool` 资源或属性单引号/其他写法导出组件，检查会漏报。`extractBlock` 用字符级 `{}` 计数也不处理字符串/注释中的花括号（虽然 build.gradle 通常无）。
  - **影响**：发布安全门禁可能出现假阴性；建议在发布流水线中强制要求 prebuild 后运行并拒绝 skipped（或显式 `--allow-skip` 仅用于本地），同时改用 Android manifest XML 解析/合并后 manifest 验证。
  - **建议修复**：增加 `--require-generated` 参数默认在 CI fail；用 XML parser（已有依赖或轻量库）解析合并后 `AndroidManifest.xml` 并对 `exported` 解析资源引用；对 release signing block 做真正 got/ast/括号字符串感知解析。

- [x] **`L5-P2-11` [P2] Android Widget 任务点击经 `BroadcastReceiver.startActivity` 从后台启动 Activity，Android 10+ 大概率被拦截** _(Lane 5 (Mobile/Native/Plugins) · 已修 `82acf25f`，待 Android 真机实测)_
  - **位置**：`apps/mobile/plugins/with-android-app-widget.js:247-251`
  ```kotlin
  val launchIntent = Intent(Intent.ACTION_VIEW, uri).apply {
    setClass(context, MainActivity::class.java)
    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
  }
  context.startActivity(launchIntent)
  ```
  - **证据**：widget 点击触发 `PendingIntent.getBroadcast`（`InkadeWidgetActionReceiver`，`with-android-app-widget.js:212-245`），此时应用通常处于后台；Android 10+ 对后台启动 Activity 有严格限制，`BroadcastReceiver` 中 `startActivity` 可能被系统丢弃并记录 “Background activity launch blocked”，导致任务点击无反应（capture 按钮则直接使用 `PendingIntent.getActivity`，没有此问题）。
  - **影响**：Android 10+ 上点击 widget 任务行无法跳回 App 执行切换，widget 核心交互失效（且无法弹错误提示）。
  - **建议修复**：像快速记录按钮一样在 `updateWidget` 直接构建 `PendingIntent.getActivity` 指向 `inkade://widget-action?...`（或带 action 的 MainActivity Intent），不再经过 BroadcastReceiver；保留 receiver 仅用于不需启动 UI 的场景或彻底移除。

- [x] **`L5-P2-12` [P2] Android Share Kotlin 代码在模板不匹配时静默不注入（无断言失败）** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/plugins/with-android-share-intent.js:196-205`
  ```js
  contents = contents.replace("    super.onCreate(null)", ...);
  contents = contents.replace("  override fun getMainComponentName()", `${normalizeFn}\n...`);
  return contents;
  ```
  - **证据**：两处 `String.replace` 未校验 `includes`/替换结果；但文件开头已插入 `// @generated inkade-share-intent-v2`（`:39-44` 一旦存在直接 return）。如果 Expo 模板缩进或 `onCreate` 参数签名变化（如 `super.onCreate(savedInstanceState)`），插件会在不报错的情况生成带 marker 但 `normalizeShareIntent` 永远不被调用的 MainActivity，且后续 prebuild 因 marker 存在不再重试修复，Android 分享功能完全静默失效。
  - **影响**：升级 Expo SDK/模板变更后分享入口无报错失效，CI 仅测试字符串包含 marker 不会发现。
  - **建议修复**：在替换前断言目标锚点存在且替换结果发生变化，否则抛错终止 prebuild；将 `normalizeShareIntent` 插入位置改为不依赖局部签名的稳定锚点（例如 `class MainActivity` 首个 `override` 前），并增加针对真实模板变体的测试。

  ---

- [x] **`L6-P2-6` [P2] ZIP 导出无一致性快照且全量驻留内存** _(Lane 6 (Vault/First-Bind) · 快照一致性与并发变更降级 `partial` 已修 `82acf25f`)_
  - `exportLocalVaultBackupZip` 先 `listAllEntities()` 再 `listBlobs()`（`local-vault-zip-export.ts:461`, `:501`），两者不是同一 SQLite 事务/快照；设置页导出路径（`exportAndPersistLocalVaultZip`，`local-vault-export-helper.ts:24-28`）未冻结本地 vault，导出期间用户写入会造成实体/附件清单不一致却仍标 `complete`。
   - `ZipFileCollector` 把所有实体 JSON + 全部 blob 字节存为 `files` 对象（`:117-150`），随后 `zipSync(entries, { level: 0 })`（`zip-archive-codec.ts:371`）不做压缩并在内存中再生成完整 ZIP；默认 64MB 上限下峰值内存约为数据量的 2 倍以上，移动端大 vault 易 OOM。没有 streaming 写出。

- [x] **`L6-P2-7` [P2] `ZipFileCollector.add` 对重复路径静默覆盖但仍累加计数/总字节** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `Object.defineProperty(this.files, path, ...)` 直接覆盖同名键（`local-vault-zip-export.ts:142-147`），同时 `entryCount` / `totalBytes` 无条件递增（`:148-149`）。虽然当前文档路径经过 `usedPaths` 去重，但固定 `_inkade/*.json` 与用户可产生路径的碰撞没有被断言拒绝，未来新增条目类型即可覆盖既有 JSON 且预算计数失真。

- [x] **`L6-P2-8` [P2] 本地每日笔记创建/追加非原子，且并发会重复文档/orderKey 碰撞** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `appendLocalVaultDailyNote` 先 `readLocalVaultDailyOutline`，再单独 `upsertDocument`，再单独 `patchOutlineNodes`（`local-vault-capture.ts:56-93`）：中途失败会留下空每日文档；两个并发提交同时读到 `existing=null` 会写同一固定 `doc_daily_${date}` 与相同 `nextIndex` orderKey（`:60`, `:76-77`）。
   - `existing.nodes.length` 只按数量生成 `a%04d`，若节点被删除/稀疏 orderKey 已存在则会生成重复 orderKey（`:76-77`）。

- [x] **`L6-P2-9` [P2] Capture 提交将 `onDone` 放进成功 try，重试会导致重复实体** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `handleLocalVaultCaptureSubmit` 在 `await runLocalVaultCaptureSubmit` 成功后才 `await params.onDone()`，但 `onDone` 抛错会落入同一 `catch` 并只弹出 error toast（`local-vault-capture.ts:394-409`）。本地实体已经落库，用户看到“失败”后重试会生成第二份文档/任务；且 `pickLocalVaultMediaAttachment` 的 `finally { await asset?.cleanup?.(); }`（`:192-194`）若 cleanup reject 会覆盖正常返回值，使已成功写入的附件被调用方视为失败。

- [x] **`L6-P2-10` [P2] Controller 初始 `pendingCheckpoint` 不随异步 active vault 更新；错误结果无提示** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `useState(() => inspectPendingFirstBindMigration(activeLocalVaultId))`（`useConnectFirstBindController.ts:57-60`）只在首次 render 计算；若 `activeLocalVaultId` 在 session hydration 后才可用，registry 里的待恢复 checkpoint 永远不会被加载。
    - `runMigration` 对非 `blocked_non_empty` / 非 `completed` 的结果只 `setPendingCheckpoint(...)`（`:191-207`），没有把 `result.errorCode/errorMessage` 展示给用户；`paused_retryable`、`blocked_auth` 可能表现为“点了没反应”。

- [x] **`L6-P2-11` [P2] `handleNonEmptyLoginWithoutUpload` 在 `migrationBusy` 时清空提示并弹出“登录切换成功”toast，但并未执行切换** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `if (!verifiedTarget || migrationBusy) { setNonEmptyPromptVisible(false); setPendingCheckpoint(null); showToast(loginOnlyToast); return; }`（`useConnectFirstBindController.ts:238-247`）。并发的 migration 仍在运行，提示已被清掉，UI 状态与真实 session 脱节。

- [x] **`L6-P2-12` [P2] `completeAtomicRemoteSwitch` 多步变更无回滚/补偿** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - 顺序为 `saveCredentials → updateLocalVaultStatus(migrated_snapshot) → writeActiveSessionModeIntent → resetSharedMobileHttpTransport → dispose → setConnectionReady`（`useConnectFirstBindController.ts:74-99`）。任一步抛错都会留下凭证已保存但 registry/内存 session 仍指向本地（或已 dispose 但连接未 ready）的不一致；`updateLocalVaultStatus` 抛错时甚至还没写 `remote` intent。该函数既被 `onAtomicSwitch` 调用又被 `handleNonEmptyLoginWithoutUpload` 直接调用（`:250`），后者没有幂等补偿。

- [x] **`L6-P2-13` [P2] `buildSpacePathMap` 对父子环/重复 slug 没有冲突检测** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `resolveSlugPath` 遇到环时直接返回 `sanitizePathSegment(spaceId, "space")` 并绕过缓存（`local-vault-zip-export.ts:263-273`），可能生成 `fallback/slug/slug` 这类路径且不同 space 可映射到同一 `slugPath`；manifest 与文档输出都没有重复路径拒绝，导入端只能按文件名碰撞处理。

- [x] **`L6-P2-14` [P2] `normalizeLocalVaultLink` 丢失链接 anchor/reanchor 并将未校验类型直接 as 断言** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `anchor: null` 固定、`reanchorStatus` 固定 `Anchored`（`local-vault-detail-queries.ts:67-69`）；即使原始 entity 数据带 `anchor`（服务端 `createEntityLinkInputSchema` 支持 `anchor`，`packages/core/src/types/entity-link.ts:51-70`）也永远看不到。
    - `srcType`/`dstType` 仅判断是 string 就 `as OpenEntityType`（`local-vault-detail-queries.ts:43-45`, `:59`, `:62`）；非法 `relationKind` 静默降级为 `RelatesTo`（`:51-53`）；`srcSpaceId` 缺省硬编码 `"spc_local_inbox"`、`workspaceId` 缺省硬编码 `"ws_local_vault"`（`:48`, `:56-58`），与常量源脱节。

- [x] **`L6-P2-15` [P2] Task detail 的 `subtasks` 永远为空（归一化把 `parentTaskId` 固定为 null）** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `readLocalVaultTaskDetail` 用 `allTasks.filter((t) => t.parentTaskId === task.id)` 计算子任务（`local-vault-detail-queries.ts:174`），但 `normalizeLocalVaultTask` 返回对象的 `parentTaskId: null` 是硬编码（`local-vault-queries.ts:259`），从不读取 raw 的 `parentTaskId`。任何真实父子任务在 detail 中都不会显示子任务。

- [x] **`L6-P2-16` [P2] Detail hooks 每次读取整表数据且旧数据在切换 ID 时闪现** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `readLocalVaultDocumentDetail` 每次 `Promise.all` 都加载全量 `readLocalVaultDocuments(replica, { trashedOnly: false })`（`local-vault-detail-queries.ts:95-99`）；`readLocalVaultTaskDetail` 每次加载全部 tasks + 全部 `EntityLink`（`:164-170`）；`readLocalVaultProjectDetail` 再加载全部 tasks（`:230-233`）。大 vault 上每次 detail mutation revision 都全表扫描，且 `useLocalVaultReplicaValue` 在 `documentId/taskId` 变化时保留旧 `data` 直到新 Promise resolve（`local-vault-queries.ts:924, 935-947`），详情页会闪现上一实体内容。

- [x] **`L6-P2-17` [P2] `normalizeLocalVaultTask` / `normalizeLocalVaultProject` 丢失/伪造字段** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `normalizeLocalVaultTask` 固定 `parentTaskId: null`、`milestoneId: null`、`scheduledSlot: null`、`recurrenceRule: null`、`recurrenceMode: "completion"`、`sourceKind: "native"`、`assigneeId: null`、`estimate: null`（`local-vault-queries.ts:258-285`），并在 `statusId === "done"` 且无 `completedAt` 时伪造 `now`（`:286`，Ledger H7 已提，但同函数还吞掉上述业务字段）。
    - `normalizeLocalVaultProject` 固定 `leadId/descriptionDocId/guidanceDocId: null`（`:331-333`），即使 raw 有值也丢弃；`toProjectStatus` 对 `"active"` 返回 `in_progress`（`:297-308`），与 `upsertProject` 写入 `statusId: "active"`（`local-vault-store.ts:783`）形成读写不一致（H7 升级补充）。

- [x] **`L6-P2-18` [P2] `readExistingVersionInTx` 对“合法 JSON 但非对象”同样静默覆盖** _(Lane 6 (Vault/First-Bind) · 已修 `2f05f4fc`)_
  - 除 Ledger C3 的 `catch` 返回 `{}` 外，`isPlainRecord(parsed) ? parsed : {}` 也在无异常情况下把数组/字符串/数字 JSON 变成 `{}`（`local-vault-sqlite-ops.ts:349-354`）。所有 upsert 调用方都以 `...prev` 合并（例如 `local-vault-store.ts:442-472`、`:687-718`），一旦该实体 data_json 被写成合法非对象 JSON，下一次更新也会永久清空该行业务字段，且没有错误日志/告警。

- [x] **`L6-P2-19` [P2] `hasPastPreflightProgress` 对“POST 成功但本地 mapping 尚未落盘”的崩溃窗口误判为未开始** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `hasPastPreflightProgress` 仅在 `blobMapCount > 0 || entityMapCount > 0` 或 `stage === "atomic_switch"` 时返回 true（`first-bind-migration-helpers.ts:271-280`）。
    - 但 runner 是 `commitEntity` POST 成功之后才 `upsertEntityMap`（`first-bind-migration-runner.ts:305-318`），`uploadBlob` 成功后才 `upsertBlobMap`（`:256-276`）。若在这两步之间崩溃，远端已有内容而本地 mapping 为 0；resume 时 `evaluatePreflightDecision` 重新执行 emptiness check，会把远端自有内容判成 `blocked_non_empty` 永久卡住（`first-bind-migration-helpers.ts:455-462`）。

- [x] **`L6-P2-20` [P2] `runPreflightGate` 在 `BINDING_TUPLE_MISMATCH`/`FORBIDDEN` 时把错误目标的 binding 写入双源状态** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `persistPhase(deps, { phase: decision.phase, binding: preflight.binding, ... })`（`first-bind-migration-runner.ts:448-456`）。当 `preflight.binding` 与 `expectedBinding` 不同（账户/工作区/principal 不同），会把不匹配目标的 binding 持久化到迁移行和 KV checkpoint；`persistMigrationPhase` 对 checkpoint 还写入 `binding: input.binding`（`first-bind-migration-helpers.ts:360`），之后其他逻辑可能以此错误 binding 作为可信源。

- [x] **`L6-P2-21` [P2] `readbackCounts` 完全不校验 custom objects，且 malformed 响应静默降级** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `countExpectedEntities` 只统计 Space/Document/OutlineNode/Project/Task/EntityLink + blobs（`first-bind-migration-helpers.ts:212-232`），没有统计 custom objects；`readbackCounts` 也只返回这 7 项（`first-bind-migration-adapter.ts:870-909`）。因此 custom object 提交即使部分/全部缺失（例如 commit 返回但 extractId 异常被吞？）也不会在 readback mismatch 中被发现。
    - `ensureWorkflowStates` 对 `/api/v1/workflow-states` 响应用 `extractArrayItems` 解析（`first-bind-migration-adapter.ts:730-743`），malformed JSON 返回 `[]` 并缓存；之后所有 Task 的 `matchedState` 都是 undefined，`statusId` 被静默丢弃，且 `shouldComplete` 为 false；`probeFirstBindMigrationTarget` 对 `whoami`/`preflight` 直接 `as` 断言（`:655-663`），畸形响应触发 TypeError 而非可分类错误。

- [x] **`L6-P2-22` [P2] LocalVaultId 无 crypto 时使用固定种子 32-bit fallback，跨进程/重启可碰撞且随机性弱** _(Lane 6 (Vault/First-Bind) · 代码与单测已修 `82acf25f`，Hermes 真机 WebCrypto 待核查)_
  - `nextRandomByte` 在 `globalThis.crypto?.getRandomValues` 不可用时使用固定种子 `fallbackSeedState = 0x9e3779b9` 的 xorshift，且每次只取低 5 bit（`local-vault-id.ts:24, 37-45`）；`fillRandomUlidChars` 生成 16 个 5-bit 字符（`:58-62`）。若 Hermes 环境无 WebCrypto，同一毫秒启动的两个进程/冷启动实例会产生相同 vault ID；即使有 crypto，每 ID 调用 16 次 `getRandomValues` 且丢弃 3/8 bit 熵，性能与熵利用都差。
    - `createLocalVaultId` 在系统时钟回拨时会直接把 `lastUlidTimestampMs` 改为更小值（`:80-91`），破坏单调性；`isLocalVaultDbName` 只按 `/` 取 basename，不处理反斜杠（`:109-114`）。路径穿越方面 `LOCAL_VAULT_ID_RE` / `LOCAL_VAULT_BLOB_REF_RE` 严格锚定，未发现 traversal，但 fallback collision 真实存在。

- [x] **`L6-P2-23` [P2] `deriveMobileSessionMode` 冗余分支 + `principal.canWrite` 不反映 frozen 状态** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `if (input.hasOfflineCachedWhoami || !input.isOnline) return "bound_offline"; return "bound_offline";`（`local-vault-session.ts:59-62`）第二分支不可达，`hasOfflineCachedWhoami` 实际无作用；在线但 `remoteBootSucceeded=false` 且无 cached whoami 时也返回 `bound_offline`，灰度/鉴权失败状态可能被误报。
    - `principal.canWrite` 只在创建 session 时取 `!handle.readOnlyDueToSchemaMismatch`（`local-vault-session.ts:158-162`），不包含 `handle.isFrozen()` / disposed；session 被 freeze 后 principal 仍宣称可写，与 `isWriteAllowed`（`:114-118`）不一致。

- [x] **`L6-P2-24` [P2] ZIP 导出 schema journal idx 硬编码 3，与 DB 当前 journal 无单一事实源** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `LOCAL_VAULT_DB_SCHEMA_JOURNAL_IDX = 3 as const`（`local-vault-zip-export.ts:38-39`）并直接写入 manifest（`:550-553`）；服务端导入以 `currentJournalIdx` 为上限（`apps/server/src/services/import/parsers/obsidian.ts:652-657`）。后续新增 migration idx>=4 时若忘记同步此常量，旧/新备份的 manifest 版本语义会漂移（导入端未来拒绝或误判）。

- [x] **`L6-P2-25` [P2] 导出持久化失败原因被统一标成 `storage_unavailable`** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `local-vault-export-helper.ts:43-45` 对 `Directory.create`/`file.write` 的所有异常（磁盘满、权限、路径问题）统一 `ignoreExpectedError(err, "storage_unavailable")`，只把 `persistError` 字符串返回；与 Ledger H1 相同的错误分类失真在本文件再次出现，且调用方 `SettingsHubContent.tsx:403` / `SyncHealthContent.tsx:362` 若只展示固定文案会掩盖真实 I/O 故障。


## 11. Wave 5A — 全端 P3 清理清单

共 63 项（合并所有 6 条 Lane 的 Low 级别坏味道与边缘缺陷）。

- [x] **`L1-P3-1` [P3] Obsidian 清单解析存在未校验 strong cast 与错误 reason 映射** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：
  - `apps/server/src/services/import/parsers/obsidian.ts:113-115`：`defaultKind: item.defaultKind as InkadeWorkspaceSpaceManifestEntry["defaultKind"]`（任意字符串强转）
  - `apps/server/src/services/import/parsers/obsidian.ts:189`：`bindings: Array.isArray(item.bindings) ? item.bindings : []`（`unknown[]` 直接当强类型 binding 列表）
  - `apps/server/src/services/import/parsers/obsidian.ts:193-210`：`missingAttachments.push(raw as WorkspaceMissingAttachment)`（仅校验 attachmentId string）
  - `apps/server/src/services/import/parsers/obsidian.ts:742-747`：字节大小不匹配时 `integrityFailures` 的 `reason` 写成 `"read_error"`，而诊断 code 是 `byte_size_mismatch`
  - **影响**：恶意/损坏清单可把非法 enum/defaultKind 或畸形 binding/missing 条目带入后续提交阶段，导致不可预期错误或错误报告；字节大小不匹配被归因为磁盘读取错误，影响诊断准确性。
  - **修复建议**：用现有 core schema（如 space `defaultKind` 枚举、attachment binding schema、`WorkspaceMissingAttachment` schema）`safeParse`，失败写结构化 error；大小不匹配使用明确的 `byte_size_mismatch`/对应 `WorkspaceMissingAttachmentReason`。

- [x] **`L1-P3-2` [P3] tasks/relations 解析对未知项目状态、recurrence/status 字段静默降级，不产生诊断** _(Lane 1 (Server/DB/Sync/Core) · 已修 `59c296d2`)_
  - **位置**：
  - `apps/server/src/services/import/parsers/tasks-relations.ts:86-110`（`resolveProjectStatus` 未知状态直接回退 `"planned"`）
  - `apps/server/src/services/import/parsers/tasks-relations.ts:152-167, 170-200`（无效 `scheduledSlot`/date/priority/recurrenceRule 静默丢弃）
  - `apps/server/src/services/import/parsers/tasks-relations.ts:118-138, 209-229`（诊断 manifestPath 全部写 `_inkade/warnings.json`）
  - **影响**：外部/旧版本 manifest 的非法状态被静默改为 `planned`，用户看不到降级原因；出现大量决策依据丢失。
  - **修复建议**：对未知/非法字段按条目产出 `invalid_entry` 诊断（保持 `severity: "error"` 以驱动 partial），并使用真实 manifest path。

- [x] **`L1-P3-3` [P3] 导出空间 manifest 的 unrestricted 判定漏掉 `allowedTrustTiers`** _(Lane 1 (Server/DB/Sync/Core) · 已修 `59c296d2`)_
  - **位置**：`apps/server/src/services/export-service.ts:534-540`
  - **证据**：`isUnrestrictedScope` 只检查 `spaceIds === "*" && tagAllowlist === undefined && allowedEntityTypes === undefined`，遗漏 `allowedTrustTiers === undefined`；而 `isUnrestrictedAdmin` / `hasUnrestrictedEntityReadScope`（`scope-guard.ts:132-156`）均包含 trust-tier 检查。带 `allowedTrustTiers` 的 token 会把所有空间都写入 `_inkade/spaces.json`，即使该 token 在各空间只能看到部分 trust tier 的实体。
  - **影响**：导出空间清单与全量/受限判定不一致；空间元数据泄露面扩大（虽空间本身按 spaceIds 可读，但与其余 restricted 导出策略不一致）。
  - **修复建议**：复用 `hasUnrestrictedEntityReadScope` / 统一 helper，避免三处判定漂移。

- [x] **`L1-P3-4` [P3] Outline 批量幂等回放的存储结果校验过浅，纯更新/移动批次可重放过期状态** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：`apps/server/src/routes/v1/outline.ts:63-76, 138-172`
  - **证据**：
  - `isStoredBatchResult` 只校验 `documentId` 是 string、`tempIdMap` 是对象、`created/updated/moved/deletedIds/nodes` 是数组；不校验 `tempIdMap` 的值类型、数组元素形状。
  - 回放只检查 `stored.created`/`tempIdMap` 中创建的节点是否仍存活；对于**没有创建节点**的 batch（仅 update/move/delete）`createdNodeIds` 为空，直接返回存储的旧结果，哪怕这些节点已被删除/变更，只要调用者仍能 `listNodes` 文档即可。
  - `getStoredBatchResult`（`replayOrNull` 包装）会吞掉 `listNodes` 的任何数据库错误并返回 409 conflict，掩盖真实服务错误。
  - **影响**：少数仅更新批次的重试会得到过期成功响应；服务端存储/读取故障被错误映射为业务冲突。
  - **修复建议**：使用 `outlineBatchMutate` 返回的运行时 schema/专门 guard 做完整校验；对每个受影响节点（含 updated/moved/deletedIds）验证仍然存活或状态未变；`replayOrNull` 区分 NotFound/权限错误与基础设施异常。

- [x] **`L1-P3-5` [P3] Preferences personal prompt 清洗在截断 ID 前查重，可能产生重复持久化 ID** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：`packages/core/src/preferences-pure.ts` 的 `normalizePersonalPromptTemplates`（约 `:118-140`）
  - **证据**：`const rawId = typeof record.id === "string" ? record.id.trim() : "";` 后用 `seen.has(rawId)` 查重并 `seen.add(rawId)`，但存储的 `id` 是 `rawId.slice(0, 64)`。两个前 64 字符相同、第 65 字符不同的 ID 会同时通过查重并持久化为相同 `id`，导致 UI key 冲突/后续按 ID 更新歧义。
  - **修复建议**：先 `slice(0,64)` 再查重/写入 `seen`。

- [x] **`L1-P3-6` [P3] 导入关系端点对未映射的源 ID 回退到原始 ID，可能误连到目标工作区已有实体** _(Lane 1 (Server/DB/Sync/Core) · 已修 `59c296d2`)_
  - **位置**：`apps/server/src/services/import/commit/tasks-and-relations.ts:284-315`（`mapSourceEntityId` 全部返回 `mappedId: mapped ?? rawId`）
  - **证据**：`resolveRelationEndpoint` 对未在 `imported*IdBySourceId` / `objectIdMap` 中找到映射的 source/destination id 直接使用 `rawId` 去 `loadEntityTargetRecord` 查询。导入到非空工作区（或 `skip` 冲突策略跳过原文档）时，若 rawId 恰好命中目标工作区已有实体，关系会被连到无关实体，而不是记录 skipped/missing。
  - **影响**：导入关系可能产生错误关联；虽然仍受 scope 检查保护，但数据正确性受损。
  - **修复建议**：关系恢复只接受明确映射的源 ID；`wasMapped === false` 且不是解析为现有目标空间/已有实体（明确允许的合并策略）时跳过并记录 error/partial。

- [x] **`L1-P3-7` [P3] `previewEntityEntry` 对 `Conflict` 异常未执行 `canReadEntrySpace` 二次判权（防御性缺口）** _(Lane 1 (Server/DB/Sync/Core) · 已修 `679fc459`)_
  - **位置**：`apps/server/src/services/audit-rollback/preview.ts:415-443`（仅 `NotFound` 分支做 `canReadEntrySpace`，`Conflict` 分支直接返回 `ENTITY_TRASHED` 非脱敏 item）
  - **证据**：当前 `inspectCommentUndo` 把 visibility-first 授权放在 Conflict 之前（`entity-inspect.ts:150-183`），因此现有路径暂时不会触发；但该 catch 是不依赖具体 inspector 顺序的通用边界，未来/其他 inspector 一旦在授权前抛 Conflict，会返回包含 `target`、`actorName`、`action` 的未脱敏项，泄漏隐藏空间元数据。
  - **修复建议**：在 `Conflict` 分支同样先判断 `canReadEntrySpace(principal, entry, allSpaces)`，否则返回 `buildRedactedPermissionItem(entry)`；并加防御性单测。

  ---

- [x] **`L2-P3-1` [P3] 硬编码英文用户可见/提示文案绕过 i18n** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor/src/article/menus/InlineLookupPopover.tsx:161-164`：`prompt` 硬编码英文 `"Explain the selected word or phrase concisely with meaning, background, and brief examples."`（虽然 `t("editor.inlineLookupLoading")` 等 UI 文案已接 i18n，但发给 AI 的指令不随 locale 变化；中文用户可能得到英文释义/行为不一致）
  - `packages/sdk/src/react/sync/local-first-task-helpers.ts:277`：`CROSS_SPACE_FALLBACK_TASK_TITLE = "Task from linked document"`；`sanitizePromoteTaskInput` 跨空间脱敏时直接替换任务标题；现有调用方如 `apps/web/src/features/docs/useDocumentTaskEmbedHandlers.ts:151-170` 未传 `fallbackTitle`，中文界面会显示英文标题。
  - **影响**：违反 UI i18n 单一源要求（至少新建用户可见标题）；AI 释义语言行为不一致。
  - **修复**：prompt 按当前 locale 生成 i18n key（或从 `@inkade/i18n` 的 prompt 模板读取）；fallback title 必须由调用方传 `t(...)`/或暴露 required 的本地化 fallback（不要用英文常量兜底）。

- [x] **`L2-P3-2` [P3] `replica-readers.buildDocumentSummary` 的 `readingMinutes` 预校验可被 `...rest` 绕过：非法/0 值仍进入 summary** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**：`packages/sdk/src/react/replica/replica-readers.ts:80-108`
  - **证据**：`const { contentMarkdown: _md, contentText: _txt, ...rest } = doc;`，`rest` 保留原始 `readingMinutes`（包括 `0`、负数、浮点等 `extractReplicaReadingMinutes` 判为无效的值）；随后仅当 `readingMinutes !== undefined` 才覆盖，因此无效原始值仍原样输出（与 `extractReplicaReadingMinutes` 的“仅正整数生效”意图矛盾）。
  - **影响**：负数/非法 `readingMinutes` 进入 UI 列表卡片；0 与 fallback 语义不一致。
  - **修复**：解构时显式剔除 `readingMinutes`（`const { contentMarkdown, contentText, readingMinutes: raw, ...rest } = doc`），再按归一化结果条件写回。

- [x] **`L2-P3-3` [P3] `task-cache-optimism.patchCalendarOverviewItem` 清空排期时优先采用显式 `scheduledSlot/StartMin/durationMin` 覆盖，和 task record/服务端级联清空不一致** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**：`packages/sdk/src/react/replica/task-cache-optimism.ts:286-315`
  - **证据**：`clearingSchedule = patch.scheduledDate === null`，但 `nextScheduledSlot` 先判断 `if (patch.scheduledSlot !== undefined)` 再 `else if (clearingSchedule)`；若 patch 同时 `{scheduledDate:null, scheduledSlot:"morning"}`，calendar 缓存保留 `morning`；而 `applyOptimisticTaskPatch` 通过 `normalizeTaskScheduleUpdate` 在 `scheduledDate === null` 时直接返回全 null（`task-schedule-span.ts:125-133`），服务端 kernel `applySingleTaskUpdateSync` 也以 `clearedSchedule` 强制全部置 null。
  - **影响**：日历视图与任务列表/服务端持久状态短暂不一致（刷新后跳变）；API/batch 调用方容易触发。
  - **修复**：`if (clearingSchedule) { nextScheduledSlot = null; nextScheduledStartMin = null; nextDurationMin = null; } else { ...取 patch 或 item }`，与 core 单一归一化保持一致。

- [x] **`L2-P3-4` [P3] `ignoreExpectedError` 被用于误标原因/掩盖真实选择恢复失败** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**
  - `packages/editor/src/article/menus/InlineLookupPopover.tsx:72-85`：`restoreEditorSelectionAndScroll` 中 `TextSelection.create` / dispatch 失败被 `ignoreExpectedError(err, "unsupported_platform")` 静默吞掉；这里是文档编辑/选区恢复逻辑，不是平台不支持。
  - `packages/editor/src/article/menus/InlineLookupPopover.tsx:145-151`、`packages/editor/src/article/menus/AdeInlinePreviewPanel.tsx:330-337`：剪贴板写入失败标 `unsupported_platform` 并吞错（无 UI 提示）。
  - `packages/editor/src/article/menus/inline-rewrite-transaction.ts:162,211,222`：`doc.resolve`/节点解析失败统标 `parse_invalid`（其中 `:216-224` 的 `isRangeInsideSingleTextblock` 捕获可能掩盖位置越界；`applyExactTextRewriteSingleTx` 已校验范围，但文档并发变化下仍可能产生误导性日志）。
  - **影响**：真实回归（例如 selection 位置失效、剪贴板权限/平台错误）在遥测中被归为无关 reason；与台账 H1（把 I/O 标 unsupported_platform）同类但发生在 editor 包。
  - **修复**：为 selection restore 定义明确 expected error（如 `range_invalid`/`selection_restore_failed`）并按需给用户反馈；剪贴板失败返回布尔给 UI 显示失败态，或只在 `NotAllowedError` 时按 `clipboard_denied` 处理。

- [x] **`L2-P3-5` [P3] `checklist-promote` 把“回调返回非法 task id”报成 `callback_cancelled`，语义错误** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `afde8316`)_
  - **位置**：`packages/editor/src/task-embed/checklist-promote.ts:183-189`
  - **证据**：`created` 为 null/空 id 是用户取消；而现在 `created` 存在但 id 不是 `tsk_` 前缀（如测试中的 `shadow_legacy_1`）也返回 `{ promoted: false, reason: "callback_cancelled" }`。调用方/测试会把格式错误误认为取消，且无法诊断/提示非法 ID。
  - **修复**：新增独立失败原因（如 `invalid_task_id`）或在 `PromotedTaskEmbedResult` 的 reason 枚举中区分 `callback_cancelled` / `invalid_task_id`；校验 `created.id` 前先 trim 并返回对应 reason。

- [x] **`L2-P3-6` [P3] `use-outline-triggers` 的文档候选排序重复两遍相同 `map/filter/sort/slice` 逻辑，与 `command-match`/`article-trigger-candidates` 的共享 helper 重复** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `afde8316`)_
  - **位置**：`packages/editor/src/outline/outline-editor/use-outline-triggers.ts:147-172`（at-doc 与 wikilink 两段完全同构，仅 limit 6/8 不同）
  - **证据**：`packages/editor/src/article/article-editor/article-trigger-candidates.ts:16-31` 已有 `rankDocumentCandidates`；`core/triggers/command-match.ts` 提供 `scoreObjectSearchMatch`。本文件又内联重复两遍排序逻辑，若后续调整评分/空查询策略容易漂移；且 `useMemo` 内联数组分配每次 trigger 变化重复计算。
  - **修复**：在 `command-match.ts` 增加共享 `rankObjectCandidates(items, query, { excludeId, limit })`，article/outline 两处共用；`useOutlineTriggers` 只调用一次。

- [x] **`L2-P3-7` [P3] `local-first-documents` 新建 `requestId` 在非 immediate debounce 保存路径未传递/未落地** _(Lane 2 (SDK/Editor/Host/UI) · 已修 `59c296d2`)_
  - **位置**：`packages/sdk/src/react/sync/local-first-documents.ts:549-574`
  - **证据**：`useLocalFirstSaveDocumentContent` 在 `immediate` 分支把 `requestId` 传给 `enqueueMutationWithProjection` (`:556` 附近)，但 `else` 分支只调用 `syncCtx.engine.enqueueDraftContent({ documentId, baseVersion, baseContentSha256, contentMarkdown, referencedAttachmentIds })`，没有 `requestId` 字段（sync-engine `enqueueDraftContent` 当前输入类型也没有该字段）；返回值仍带 `requestId` 让调用方误以为 debounce draft 保存具备同样幂等键追踪。同时 `LocalFirstDocumentWriteReceipt.requestId`/`mutationId` 在 debounce 路径回执中为 null/无。
  - **影响**：常见自动保存（debounce draft）路径没有新的幂等键关联；离线重试/冲突诊断链断裂（需确认 sync-engine 是否应新增 requestId 契约）。
  - **修复**：要么扩展 `EnqueueDraftContentInput` 并在 drain 时传递 requestId（跨包改动需补测试），要么只对 immediate 路径对外承诺 requestId 并把返回类型/字段标注清楚，避免虚假契约。

  ---

- [x] **`L3-P3-1` [P3] `features/inbox/briefing-schedule.ts:55-63`** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  `buildCronFromSimpleSchedule` 接受 `frequency:"custom"` 时仍落入 weekly 分支返回一个伪造的 weekly cron，而不是拒绝；当前 UI 只传非 custom，但导出函数可被误用。建议参数类型收窄为 `Exclude<BriefingScheduleFrequency,"custom">` 或返回 `string|null`。

- [x] **`L3-P3-2` [P3] `features/tasks/TaskDetailDrawer.tsx:423-424`** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  `TaskDelegateDialog` 的 `adeKind` 默认 `DEFAULT_HOST_KIND` 不随任务/在线宿主变化，且 `onlineHostSet` 只用于圆点，未禁止选择离线宿主；建议选择默认在线宿主并提示离线状态（与上条 P2 一并修复）。

- [x] **`L3-P3-3` [P3] `features/docs/DocumentCardSplitDialog.tsx:56-69` + `document-card-split.ts:61-64`** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  生成/合并到文档正文的 `Source: [[...]]` / `Untitled` 为硬编码英文，且结果 Badge 对 `skipped/failed` 走原始 status；非英文环境生成混合语言内容。应通过 i18n 提供模板或至少复用 `common.untitled` 与本地化来源标签。

- [x] **`L3-P3-4` [P3] `pages/settings/ShareLinksSettings.tsx:150-153`** _(Lane 3 (Web) · 已修 `afde8316`)_
  已过期（非 revoked）链接也显示 `document.shareRevokedHint`（“已撤销”提示）；应区分 expired/revoked 两套 hint；同文件 `:123` 文档不在前 300 条时回退显示原始 `documentId`，建议显示“未知文档”或按需拉取标题。

- [x] **`L3-P3-5` [P3] `features/docs/DocumentOutlineStage.tsx:95`** _(Lane 3 (Web) · 已修 `afde8316`)_
  移动端 PDF/大纲切换的 `SegmentedControl` 使用 `t("pdfStudy.uploadPdfBtn")`（上传 PDF）作为 `aria-label`，屏幕阅读器语义错误；应使用“PDF/大纲视图切换”专用 i18n key。

- [x] **`L3-P3-6` [P3] `features/docs/DocumentShareAndTocDrawers.tsx:153-156`** _(Lane 3 (Web) · 已修 `afde8316`)_
  私密链接区同时渲染 `span` 标题与相同文案 `Badge`，视觉上重复同一句话；Badge 应改为“仅成员可见/私有”等短状态标签或移除。

- [x] **`L3-P3-7` [P3] `components/auth/SignInView.tsx:399`** _(Lane 3 (Web) · 已修 `afde8316`)_
  token 面板激活时 `Tabs value={tab === "token" ? "signin" : tab}` 映射为 `signin`；`allowSignup` 开启时点击已显示为 active 的 Sign in tab 不会触发 `onValueChange`，无法直接退出 token 面板（底部“其他登录方式”按钮仍可用）。建议 token 模式不渲染 TabsList，或给 Tabs 一个独立 `token` 值并在 token 面板下保持可切换。

- [x] **`L3-P3-8` [P3] `components/CreateWorkspaceDialog.tsx:37-45`** _(Lane 3 (Web) · 已修 `afde8316`)_
  `suggestWorkspaceSlug` 使用 `[^a-z0-9\s-]` 清除非 ASCII 字符，中文/日文工作区名会得到空 slug（字段可空虽不会阻断，但自动建议失效且用户无感知）；建议保留 Unicode 字母数字或提示需手动填写 slug。

- [x] **`L3-P3-9` [P3] `features/library/components/LibraryGridCard.tsx:172-173`** _(Lane 3 (Web) · 已修 `afde8316`)_
  新增 `resolvePositiveReadingMinutes` 用 `typeof value === "number" && ... ? value : null` 绕类型/fallback 棘轮；`doc.readingMinutes` 已是 `number | undefined`，应直接做有限值/正数判断并返回统一数字格式化，不需要 `typeof` 守卫。同类新代码：`features/daily/DailyFocusRail.tsx:35` 的 `Array.isArray(yesterdayRolloverTasks) ? ... : []`（字段类型已是数组，属无意义防御并绕棘轮）。

- [x] **`L3-P3-10` [P3] `features/daily/useDailyTaskMutations.ts:92-105`** _(Lane 3 (Web) · 已修 `afde8316`)_
  `resolveDailyQuickTaskInput(...)` 与 `resolveDefaultWritableSpaceId(...)` 位于 `try` 外；无可用空间/解析抛错时不会进入 `catch` 的 toast，可能成为未处理 rejection（取决于调用方 compose 是否 catch）。建议把输入解析包进 try，并返回明确的“无可用空间”本地化错误。

- [x] **`L3-P3-11` [P3] `pages/settings/WorkspaceSettings.tsx:289-297,364-374`** _(Lane 3 (Web) · 已修 `afde8316`)_
  `membersQuery` pending/error 时 `memberCount=0`，设置面板会先显示“单人工作区/无成员”solo hint 并默认折叠成员区；成员查询失败时永久显示错误描述。应区分 `isPending`（显示骨架/中性文案）与 `members.length<=1`，错误时不要宣称单人工作区。

- [x] **`L3-P3-12` [P3] `pages/settings/BackupImportTab.tsx:166-170`** _(Lane 3 (Web) · 已修 `afde8316`)_
  导入回滚固定调用 `rollbackBatch(batchId, { force: true })`，会绕过服务端冲突保护；若用户在导入后已编辑导入文档，回滚可能覆盖新编辑。建议先 `force:false`，若返回 conflicts 则展示冲突列表让用户显式确认 force 再重试。

- [x] **`L3-P3-13` [P3] `pages/settings/ShareLinksSettings.tsx:98` / `DocumentShareAndTocDrawers` 等** _(Lane 3 (Web) · 已修 `afde8316`)_
  其余小项：`ShareLinksListGroup` 的 `inactiveCount` 同时含 revoked+expired 却用 `shareExpiredCountBadge` 文案；`pages/GraphPage`/`GraphListView.tsx:119,132` 对缺失 space 名显示原始 `spaceId`，且列表页 Primary 按钮未像上下文菜单一样校验 `resolveGraphPrimaryNodeTarget`。建议分别使用综合 inactive 文案与本地化未知 Space，并对不可解析节点禁用 Primary。

- [x] **`L3-P3-14` [P3] `features/shell/pickers/ScopeTreePicker.tsx` + `pages/settings/tokens/{CreateTokenDialog,EditScopeDialog}.tsx`** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  确认过滤未覆盖 `AutonomyDial` 直通路径：`onChange` 直接 `setTokenScope(prev => ({...prev, ...quietModeToScopePatch(mode)}))` 绕过 `ScopeTreePicker` 内的 `setAllWorkspaceConfirmed(false)` / `setLeftAllWorkspace(true)`；在 all-workspace 模板中先勾选确认、切到 read 再切回 write，确认状态可能残留；`EditScopeDialog` 中 all-workspace token 经 AutonomyDial 从 read 切回 write 不会触发 `leftAllWorkspace` 重新确认。建议把确认/离开状态更新收敛到统一 `applyScopePatch` helper。

- [x] **`L3-P3-15` [P3] `pages/connect-ai/TokenPresetSection.tsx:77,385`** _(Lane 3 (Web) · 已修 `1e5c73d3`)_
  `buildPresetTokenInput` 抛出硬编码英文错误字符串，`hasCustomOverrides` 硬编码默认别名 `"inkade"` 与 `useConnectAiWorkspaceState` 的 `useState("inkade")` 重复魔术值；建议用共享常量 + i18n 错误（或保证此路径不可达的断言）。

- [x] **`L4-P3-1` [P3] `OptionsSitesSection` 两处静默 catch + 名称兜底误导** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/options/OptionsSitesSection.tsx:168-170`（`loadStoredClipperTemplates().catch(() => {})` 空 catch 仅注释），`:264-273`（`handleReadActiveTab` 空 catch），`:193-195`/`:281-285`（未知 site/brand 名称兜底为 `clipper.sitesNameGithub`/`clipper.sitesNameWechat`）。
  - **证据**：当前 `SITE_EXTRACTOR_CATALOG` 34 个 id 与 `SITE_NAME_KEYS` 34 个 key 已核对 1:1（无缺 key），但兜底键仍会在未来新增 catalog 条目时错显示为 GitHub/微信；空 catch 隐藏 storage/permission 失败。
  - **修复建议**：未知名称返回 `entry.id` 或专用 unknown key；catch 记录 `console.warn` 并在 UI 给出降级提示（或改用 `ignoreExpectedError` 带明确原因码）；去掉 `as keyof typeof` 断言，改为 `Record<SiteExtractorId, string>` 的 exhaustiveness 映射。

- [x] **`L4-P3-2` [P3] `useSidePanelAdeActions` 4s 轮询的 AbortController 从未传给 SDK 请求，cancel/卸载不真正中止请求** _(Lane 4 (Clipper) · 已修 `01e71048`，SDK `EXT-27` 已就绪 `afde8316`)_
  - **文件/行**：`apps/clipper/src/ui/sidepanel/useSidePanelAdeActions.ts:220-258`（`new AbortController()` 仅用于 cleanup，`:230-233` `client.threadBindings.list({...})` 未传 `signal`；`:245` 仍用 `ignoreExpectedError` 捕获 abort）。
  - **影响**：context/doc 切换后旧轮询请求仍占用网络，只是丢弃结果；属于轻量资源泄漏/无效取消。**修复**：将 `signal` 传给 SDK（若支持）或改用无 `AbortController` 直接 disposed flag 并删除误导性代码；不要用 `ignoreExpectedError` 掩盖真正终止错误。

- [x] **`L4-P3-3` [P3] `SidePanelAdeTab` 把 related hits 的 `slug` 设为 `documentId`，编辑器 wiki 提及/链接可能指向错误 slug** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/sidepanel/SidePanelAdeTab.tsx:112-122`（`slug: hit.documentId`），而 lookup document 使用真实 `slug`（`:105`）。
  - **影响**：在 ADE prompt 编辑器里选择 related doc 的 mention/链接可能生成以 `doc_...` 为 slug 的无效链接；建议 `RelatedHitItem` 传递真实 slug 或对 related hits 使用 `documentId` 的编辑器约定并注释。

- [x] **`L4-P3-4` [P3] `OptionsQuarantineSection` 的 `formatQuarantineDisplayName` 两个分支返回同一值（死分支/疑似漏文案）** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/options/OptionsQuarantineSection.tsx:17-30`（`:28-31` 的 `if (slot.scopeKey === CLIPPER_UNCONFIGURED_SCOPE_KEY) return unconfiguredLabel; return unconfiguredLabel;`）。
  - **影响**：无法区分 unconfigured scope 与其它无 serverUrl slot；若本意是显示不同标签（如「未配置连接」vs「未知来源」）则丢失信息。**修复**：确认产品语义，删除死分支或补正确 key。

- [x] **`L4-P3-5` [P3] `OptionsSystemSection` 确认 outbound 失败只 `console.error`，无用户提示** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/options/OptionsSystemSection.tsx:111-128`（catch 仅 `console.error`，不调用 status/onStatus）。
  - **影响**：`onRetryItem` 若抛出异常（例如 background 不可达、参数错误），确认弹窗关闭后用户看不到失败原因。**修复**：catch 中通过 `onStatus(statusError(...))` 或上层回调提示。

- [x] **`L4-P3-6` [P3] `PageUiRoot` 保存 Reader prefs 无 catch/回滚；`useOptionsController` 多处 async 无 catch** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/content/PageUiRoot.tsx:340-347`（`void saveClipperSettings(prefs)` 未 catch）；`apps/clipper/src/ui/options/useOptionsController.ts:382-401,408-417`（见 P2-14 同源）。
  - **影响**：存储配额/权限/扩展上下文失效时 unhandled rejection；页面本地已改但持久化未成功。**修复**：catch 并 `pushToast(statusError(...))` / 回滚本地状态。

- [x] **`L4-P3-7` [P3] `PopupNoticeCards` 复制失败静默（`navigator.clipboard?.writeText` + `ignoreExpectedError`）** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/popup/PopupNoticeCards.tsx:103-112`。
  - **影响**：用户点「复制链接/标题」在剪贴板不可用或被拒绝时无任何反馈，甚至 `navigator.clipboard` 为 undefined 时 `await undefined` 直接成功；`ignoreExpectedError` 归类为 `unsupported_platform` 掩盖真实失败。**修复**：显式检查 clipboard 并 toast 成功/失败。

- [x] **`L4-P3-8` [P3] `submitClipViaBackground` 文档承诺与实现不符：无接收端返回 `undefined` 时抛错而非 `null` 让调用方回退** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/shared/submitClipViaBackground.ts:17-27`；唯一调用 `apps/clipper/src/ui/sidepanel/useSidePanelAdeActions.ts:421`。
  - **证据**：注释称 “resolves `null` when no background worker is reachable (caller falls back to direct SDK path)”，实现只有 `!ext?.runtime?.sendMessage` 才返回 null；`sendMessage` resolve `undefined`（无 listener）时 `res?.ok` 为 false → 抛 `Error(res?.error || fallbackError)`，Side Panel 无法回退 direct SDK，只显示错误 toast。**修复**：`if (res == null) return null;` 再交给调用方直接 SDK/离线兜底；加测试。

- [x] **`L4-P3-9` [P3] `useSidePanelHighlights.busyHlId` 并发更新错位（A 完成后清掉 B 的 busy 标记）** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/sidepanel/useSidePanelHighlights.ts:198-204,266-270`（写 `patch({ busyHlId: highlightId })`，`finally` 无条件 `patch({ busyHlId: null })`）。
  - **影响**：同时保存两条高亮时，先完成者把 `busyHlId` 清空，另一条仍在保存但 UI 解除 busy/删除按钮启用；旧请求 finally 也可能清掉新请求的 busy。**修复**：`finally` 用 `set`/检查当前 `busyHlId === highlightId` 再清，或改成 Set/每 id 状态。

- [x] **`L4-P3-10` [P3] `useSidePanelHighlights.flushAllPendingNotes` 在无凭据时已清空所有 debounce timer 后直接返回** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/sidepanel/useSidePanelHighlights.ts:326-334`（`:329-330` 清 timers，`:332-333` 无 URL/token 返回）。
  - **影响**：离线/断开时 `visibilitychange`/unmount 调 flush 会清掉所有自动保存定时器，pending/dirty 仍保留但不会再自动重试，直到用户下一次输入/手动重试；若 panel 随后关闭/draft 未保存，笔记可能停留在未提交状态。**修复**：先判断凭据/是否有 pending，再决定清 timer；或保留 timer 于重连后重排。

- [x] **`L4-P3-11` [P3] `useSidePanelRelatedSearch.handleAppendRelatedToDaily` 未走离线队列/失败不重试，且用内部 web URL 作为 daily 链接** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/sidepanel/useSidePanelRelatedSearch.ts:232-260`（直接 `appendClipToDaily(createClipperSdkClient(settings), { url: resolveWebAppDocUrl(settings, hit.documentId) ...})`）。
  - **影响**：离线时直接失败 toast（其它 clip 流程会入队）；daily 行里写入的是 web app 内部 doc URL 而非相关文档的 sourceUrl（若预期是来源链接会误导）；`appendClipToDaily` 无 `mutationId` 重试时可能重复。**修复**：复用 offline action `append-daily` 与源 URL/标题语义，加幂等 ID。

- [x] **`L4-P3-12` [P3] `useSidePanelRelatedSearch` 无 `relatedQueryEdited` 时每次 `store` 变更都重算/重查；`loadRelatedForQuery` 语义失败 fallback 没有告诉用户降级** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/sidepanel/useSidePanelRelatedSearch.ts:220-231`（effect 依赖 `store`/`settings`/`effectiveRelatedQuery`，其中 `settings` 对象/store 变化会重跑 debounce），`:170-174`（semantic 失败仅 `console.warn` 回退 FTS）；`SidePanelRelatedTab.tsx:174-179` 有 loading 状态。
  - **影响**：非用户触发的 store patch（status、高亮保存等）可能导致刚刚发出的 related 查询被 abort 再重跑；语义搜索 401/网络失败静默降级为关键词。**修复**：effect 依赖收敛为原始字段值（非 store 对象）；对语义降级可展示轻量提示/保留 matchSource 说明。

- [x] **`L4-P3-13` [P3] `usePopupBootAndDraft` 启动引导 Promise.all 无 catch；`applyTemplatePreview` 异步覆盖用户编辑** _(Lane 4 (Clipper) · 已修 `01e71048`)_
  - **文件/行**：`apps/clipper/src/ui/popup/usePopupBootAndDraft.ts:78-140`（`Promise.all([loadClipperSettings(), loadStoredClipperTemplates(), loadCachedWorkspaceTags()])` 无 catch），`:207-?`（effect 中 async IIFE 无 catch）；`:84-111`（`extractFromTab` 先 check `userEditedFormRef` 后 `await applyTemplatePreview`，期间用户编辑会被 `patch({ title/tags/bodyOverride... })` 覆盖）。
  - **影响**：storage 读取异常导致 popup 启动卡在 loading；模板 preview 异步期间用户输入被覆盖（与 P2-3 模板切换同源）。
  - **修复**：boot IIFE 包 try/catch 并回退 DEFAULT 设置 + error 状态；`applyTemplatePreview` 前/后复核 `userEditedFormRef` 或取消令牌。

  ---

- [x] **`L5-P3-1` [P3] iOS Share Extension `clampUtf16` 直接按 UTF-16 offset 截断可能拆开 surrogate pair / grapheme cluster** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/plugins/with-ios-share-and-widgets.js:108-111`
  - **证据**：`String.Index(utf16Offset: limit, in: value)` 不保证落在 Character 边界，`value[..<idx]` 在 emoji/组合字符边界可能拆出非法/替换字符；JS `truncateUtf16Safe` 和 Kotlin `truncateUtf16Safe` 都检查了 high surrogate，iOS 没有。
  - **影响**：含 emoji 的分享文本/图片名在 131072/512/255 边界可能损坏字符或显示乱码。
  - **建议修复**：按 `Character` 边界截断（`value.prefix(limit)` 按字符数，或检查 `isHighSurrogate` 回退 1 个 UTF-16 unit）；与 JS/Kotlin 共享规则并添加边界单测。

- [x] **`L5-P3-2` [P3] iOS Share Extension 多个生命周期竞态：`openHostApp` 后立即 `completeRequest`、`viewDidAppear` 可重复 stage、随机字节失败被忽略** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/plugins/with-ios-share-and-widgets.js:99-105,176-186,274-293`
  - **证据**：
  - `generateHandle()` 忽略 `SecRandomCopyBytes` 返回状态，失败时 handle 为 `shr_000...`（极端情况）。
  - `stageIncomingItems()` 每次 `viewDidAppear` 都执行且无 in-flight 去重，重新出现时可能生成第二个 handle/重复深链。
  - `application.open(url, options: [:], completionHandler: nil)` 异步发起后立即 `extensionContext?.completeRequest(...)`，扩展可能在 URL open 处理前结束（可能丢失跳转）。
  - **影响**：偶发分享跳转丢失、重复 staging；随机失败仅理论风险但属于安全降级。
  - **建议修复**：检查 `SecRandomCopyBytes == errSecSuccess`；用 `hasStaged` 状态锁保证只 stage 一次；在 `open` completion 回调中（主线程）再调用 `completeRequest`，并在 completion 超时时兜底。

- [x] **`L5-P3-3` [P3] iOS `widgetUserDefaults()` 在 App Group 不可用时静默写 `UserDefaults.standard`，widget 永远读不到** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/modules/inkade-offline-shell/ios/InkadeOfflineShellModule.swift:461-463`
  - **证据**：`UserDefaults(suiteName: inkadeAppGroupId) ?? UserDefaults.standard`；Widget Extension 固定从 `UserDefaults(suiteName: appGroupId)` 读。主 app 若 entitlements 配置缺失/模拟器异常，写 standard 仍返回成功，无任何告警，widget 空白。
  - **建议修复**：`suiteName` 初始化失败时返回明确错误/抛异常或记录诊断；不要 fallback 到 standard（双份状态会破坏 widget 数据）。

- [x] **`L5-P3-4` [P3] native staged 附件读取方法未校验 `consumed`/TTL 与 handle-JSON 绑定** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/modules/inkade-offline-shell/ios/InkadeOfflineShellModule.swift:544-566`、Android `InkadeOfflineShellModule.kt:... readStagedShareAttachmentBase64`（约 `:505-530`）
  - **证据**：`readStagedShareAttachmentBase64` 只验证 handle 格式、json 文件存在和 basename 正则，不校验 json 中 `consumed`/`createdAt` TTL，也不验证 `name` 等于 json 的 `attachment.uri`。虽然 JS 当前调用顺序限制无法直接利用，但 native API 自身违反“consume 后不可再读附件”的边界。
  - **建议修复**：复用 `readStagedShareIntent` 的 consumed/TTL 校验，并校验 `name` 与 JSON `attachment.uri`/`name` 一致。

- [x] **`L5-P3-5` [P3] 重复实现 `resolveOwnerKey` / `resolveMobileCrashDraftOwnerKey`** _(Lane 5 (Mobile/Native/Plugins) · 已修 `2f05f4fc`，剩余 `editor-canvas-recovery.ts` 姐妹项见 `EXT-25`)_
  - **位置**：`apps/mobile/src/editor/crash-drafts.ts:145-154` 与 `apps/mobile/src/editor/useCrashDraftPersistence.ts:20-29`
  - **证据**：两处几乎逐行相同的 endpoint + principal 拼接逻辑（且 `useCrashDraftPersistence` 未导出，未来修改易分叉）；台账跨文件重复组未列此组。
  - **建议修复**：统一导出 `resolveMobileCrashDraftOwnerKey(connection?)` 并补充 local-only owner 分支（见 L5-P0-1），删除重复函数。

- [x] **`L5-P3-6` [P3] `ProjectFormSheet` 颜色选择 chip 使用裸英文 key（i18n 违规）** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/features/projects/ProjectFormSheet.tsx:499-507`
  ```tsx
  {COLOR_KEYS.map((colorKey) => (
    <MobileChip ... label={colorKey} ... />
  ))}
  ```
  - **证据**：`COLOR_KEYS = Object.keys(SPACE_COLOR_HEX)`，直接显示 `indigo`/`violet` 等英文标识，未走 `@inkade/i18n`；违反 AGENTS 第 7 条“所有用户可见文案必须走 i18n”。
  - **建议修复**：为每个颜色 key 增加 `zh-CN`/`en-US` 标签 key（如 `mobile.projects.colorIndigo`）并通过 `t(...)` 显示。

- [x] **`L5-P3-7` [P3] `useDocumentSaveLifecycle.reconcilePendingSettlements` 对 `engine.getMutationSettlement` 异常未保护，异步订阅回调可能 unhandled rejection** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/editor/useDocumentSaveLifecycle.ts:176-210`（`engine.subscribe(() => { void reconcilePendingSettlements(); })`，循环内 `await engine.getMutationSettlement(...)` 无 try/catch）
  - **证据**：若 engine 查询抛错，`void reconcilePendingSettlements()` 产生未处理 Promise rejection；同一订阅在引擎每次 notify 触发，可能并发多个 reconcile。
  - **建议修复**：对每个 settlement 查询 `try/catch`（记录警告并 continue）；用 in-flight ref 避免并发重入。

- [x] **`L5-P3-8` [P3] `LibraryHighlightsFeed` 截断标题按 UTF-16 code unit 切片，可能拆开 emoji** _(Lane 5 (Mobile/Native/Plugins) · 已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/features/library/LibraryHighlightsFeed.tsx:300?`（`deriveTaskTitleFromHighlight` 中 `singleLine.length > 80 ? `${singleLine.slice(0, 77)}…` : singleLine`，实际行号请在文件 `deriveTaskTitleFromHighlight` 处核对）
  - **证据**：与 `useDocumentActions` 的 `buildSelectionTaskTitle` 安全的 code-point 循环不同，直接 `slice(0,77)` 可能截断 surrogate pair。
  - **建议修复**：复用统一的 grapheme/UTF-16-safe 截断 helper。

  ---

- [x] **`L6-P3-26` [P3] `local-vault-bootstrap` 的 `writeActiveSessionModeIntent` 不接收 `readKey`，注入的测试/隔离 KV 被绕过** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `ensureOrCreateActiveLocalVaultId` 接受 `readKey`/`writeKey` 并传给 `registerLocalVault`（`local-vault-bootstrap.ts:39-44`），但 `writeActiveSessionModeIntent("local_only", options?.writeKey)` 只传 `writeKey`（`:34`, `:45`）；该函数签名只有 writeKey（`local-vault-registry.ts:265-270`）。当调用方使用自定义 `readKey` 时，intent 写入默认全局存储，读写域不一致。

- [x] **`L6-P3-27` [P3] `local-vault-flag` 能力联合与 Set 手工双写、sessionMode 联合重复声明** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `LocalOnlyRestrictedCapability` union（`local-vault-flag.ts:23-30`）与 `LOCAL_ONLY_RESTRICTED_CAPABILITIES` 字符串数组（`:32-40`）无 `satisfies Record<LocalOnlyRestrictedCapability, true>` 约束；`assertLocalOnlyCapabilityAllowed` 的 `sessionMode` 联合（`:60`）重复 `MobileSessionMode`（`local-vault-session.ts:25-30`），任一处新增枚举会漂移。`testingFlagOverride` 全局可变（`:10-21`）。

- [x] **`L6-P3-28` [P3] `pickLocalVaultMediaAttachment` 拍照超限使用语音文案 + 错误分支直接暴露内部 Error.message** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `CaptureMediaTooLargeError` 统一使用 `mobile.capture.voiceTooLarge`（`local-vault-capture.ts:179-180`），即使 `kind === "photo"`；其他异常优先 `err.message`（`:181-182`），可能把 expo-file-system 内部路径/错误直接展示给用户。

- [x] **`L6-P3-29` [P3] `handleLocalVaultCaptureSubmit` 以 `cleanContent` 作为唯一空校验，纯标题 task 被拒绝** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `if (!cleanLocal || !params.session) show emptyError`（`local-vault-capture.ts:387-390`）；而 task 分支支持 `form.title.trim()` 作为标题并有 `descriptionMarkdown = form.title.trim() ? cleanContent : ""`（`:238-239`）。用户只填任务标题不填正文会被拒绝。

- [x] **`L6-P3-30` [P3] `completeAtomicRemoteSwitch` 在 `handleNonEmptyLoginWithoutUpload` 失败后没有恢复本地状态** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `saveCredentials` 成功但 `updateLocalVaultStatus`/dispose 失败时 catch 只 toast（`useConnectFirstBindController.ts:249-260`）；重试会再次覆盖，且 `resetSharedMobileHttpTransport` 可能已发生；无明确回滚/诊断状态。

- [x] **`L6-P3-31` [P3] `local-vault-detail-queries` 详情 hook 的 `reader` 用 `useCallback` 稳定（未触发 C1），但 `refreshKey` 只含实体 ID 不含 `enabled` 变化/依赖过滤条件** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `useLocalVaultDocumentDetail`/`TaskDetail`/`ProjectDetail` 的 `reader` 依赖只有 `documentId`/`taskId`/`projectId`（`local-vault-detail-queries.ts:129-131`, `:197-199`, `:258-260`）；若未来 reader 引入筛选/空间参数而忘记加入依赖，`useLocalVaultReplicaValue` 的 effect 依赖（`local-vault-queries.ts:957`）不会刷新；当前 `readLocalVaultProjectDetail` 依赖 project 字段在实体加载后才确定但本次 reader 只依赖 projectId 安全（内部读取）。

- [x] **`L6-P3-32` [P3] `zip-export` `sanitizePathSegment`/`sanitizeFilename` 未处理 Unicode 归一化/大小写碰撞** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `sanitizePathSegment` 只做 lowercase+替换（`local-vault-zip-export.ts:87-95`），`"Ä"` 等非中文非 ASCII 字符被替换为 `-` 可能使多个不同 space/title 落成同一 fallback/path；`buildUniqueDocumentPath` 只处理文档路径重复（`:314-328`），space manifest 的 `slugPath` 重复无检测。

- [x] **`L6-P3-33` [P3] `exportLocalVaultBackupZip` `packageBlobs` 的 `catch` 把非完整性异常也当 `read_error`** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `classifyBlobFailureReason` 仅识别 `LocalVaultBlobIntegrityError` 的 `missing_file`/`hash_mismatch`（`local-vault-zip-export.ts:291-297`），`readVerifiedBlob` 的编程错误（例如 `TypeError`、fs API 变更）被归为附件缺失并继续导出，可能掩盖真实运行时 bug（只在 `LocalVaultArchiveBudgetError` 重新抛出，`:424-428`）。

- [x] **`L6-P3-34` [P3] `first-bind-migration-helpers` 的 `findCountMismatch` 只判 `actual < expected`，允许远端多出任意实体** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `if (actual[key] < expected[key])`（`first-bind-migration-helpers.ts:246-249`）；若目标工作区在迁移期间被其他客户端写入（或 pristine seed 未真正 purge、重复创建），readback 仍通过。虽然 preflight 要求 empty，但 `resume` 跳过 pristine prompt（`:455-463`），该项无法发现并发脏数据。

- [x] **`L6-P3-35` [P3] `resolveMigrationProjectStatus` 把 `"archived"` 映射为 `completed`** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `first-bind-migration-helpers.ts:485`；丢失 archived 语义（`ProjectStatus` 无 archived 但有 `archivedAt`，服务端有 archive endpoint），迁移后项目从归档变成已完成，业务状态改变。

- [x] **`L6-P3-36` [P3] `persistMigrationPhase` 在 `binding: null` 时 row 与 checkpoint 写入不同 binding** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - row 使用 `input.binding ?? input.expectedBinding`（`first-bind-migration-helpers.ts:339-343`），checkpoint 却直接写 `binding: input.binding`（`:360`）；当前 runner 多数调用传 expectedBinding，但若后续调用传 null，SQLite 与 KV 双源 binding 会分裂，破坏 H5 的双源一致性假设。

- [x] **`L6-P3-37` [P3] `local-vault-session` 的 `isWriteAllowed` 把外部回调放在最后但未捕获其异常** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `return input.isWriteAllowed ? input.isWriteAllowed() : true;`（`local-vault-session.ts:118`）；外部回调抛错会让像 `assertWritable` 的写入失败以非预期错误冒泡，而不是按只读关闭处理。

- [x] **`L6-P3-38` [P3] `local-vault-capture` 的 `readNativeMediaBytes` 在 Blob/File 分支先整块读入再检查大小（File 分支读后检查，Blob 分支只信 `asset.byteSize`）** _(Lane 6 (Vault/First-Bind) · 已修 `82acf25f`)_
  - `asset.data instanceof Blob` 返回 `new Uint8Array(await asset.data.arrayBuffer())`，没有对实际 `arrayBuffer.byteLength` 与 `MAX_CAPTURE_MEDIA_BYTES` 复核（`local-vault-capture.ts:122-124`）；若 `asset.byteSize` 元数据错误，可能把超大内容读入内存后再失败/继续。

  ---


---

## 12. Wave 5B — 5 组跨文件重复实现与 23 个贴墙/巨型函数/高 CC 拆解清单

### 12.1 跨文件重复实现收敛

- [x] **`DUP-1` `Record<string, unknown>` 原语读取器三份拷贝**：已收敛至 `local-vault-record-readers.ts`（`82acf25f`）。
- [x] **`DUP-2` SQLite 事务包装重复**：已复用 `runInLocalVaultTx`（`82acf25f`）。
- [x] **`DUP-3` `isExpoSqliteOpenModule` 守卫重复**：已收敛至 `expo-sqlite-helpers.ts`（`82acf25f`）。
- [x] **`DUP-4` `expo-file-system` 路径切分与写入重复**：`adapter` 已收敛单一 `openDocumentBackupTarget` helper（`82acf25f`）。
- [x] **`DUP-5` FTS 刷新块 4 次复制 + UTF-16 截断重复**：已抽 `refreshDocumentFtsInTx` 与共享 `truncateUtf16Safe`（`82acf25f`）。

### 12.2 贴墙大文件与高圈复杂度拆解（建议目标：文件 <= 850L、函数 <= 250L、CC <= 28）

- [x] `apps/mobile/src/storage/sync-sqlite-store.ts`（`989L -> 994L -> 733L`，`82acf25f`）
- [x] `apps/mobile/src/capture/useCaptureSubmission.ts`（`993L -> 388L`，主函数 `228L/cc=14`，`6ff4004e`）
- [x] `apps/mobile/src/shell/local-vault-queries.ts`（`967L -> 799L`，`82acf25f`）
- [x] `apps/mobile/src/storage/local-vault-store.ts`（`960L -> 667L`，`82acf25f`）
- [x] `apps/mobile/src/api/first-bind-migration-adapter.ts`（`952L -> 828L`，`82acf25f`）
- [x] `apps/web/src/pages/TrashPage.tsx`（`907L -> 948L`，已拆至 `699L`，`1e5c73d3`）
- [x] `apps/clipper/src/ui/options/OptionsSitesSection.tsx`（已拆至每函数 `<= 250L`，`01e71048`）
- [x] `apps/clipper/src/ui/sidepanel/useSidePanelAdeActions.ts`（已拆至每函数 `<= 250L`，`01e71048`）
- [x] `apps/clipper/src/ui/sidepanel/useSidePanelContextSync.ts`（已拆至 `250L/maxFn=220L`，`01e71048`）
- [x] `apps/clipper/src/ui/sidepanel/useSidePanelHighlights.ts`（已拆至 `maxFn=247L`，`01e71048`）
- [x] `apps/clipper/src/ui/options/OptionsCaptureSection.tsx`（已拆至每函数 `<= 250L`，`01e71048`）
- [x] `apps/mobile/src/features/daily/useDailyTabState.ts`（`maxCC = 35 -> 19`，`6ff4004e`）
- [x] `apps/server/src/services/audit-rollback/preview.ts`（`687L`，`maxCC = 35 -> 25`，`679fc459`）
- [x] `packages/sdk/src/react/replica/task-cache-optimism.ts`（`maxCC = 35 -> 27`，`afde8316`）
- [x] `packages/sdk/src/react/queries/unified-search-executors.ts`（`maxCC = 35 -> 24`，`afde8316`）
- [x] `packages/editor-host/src/mobile-editor-host-dispatch.ts`（`maxCC = 35 -> 26`，`afde8316`）
- [x] `apps/web/src/features/daily/useDailyWorkspace.ts`（`maxCC = 34 -> 17`，`afde8316`）
- [x] `apps/web/src/pages/GraphPage.tsx`（`maxCC = 34 -> 19`，`afde8316`）
- [x] `apps/clipper/src/core/clip-sync.ts`（`maxCC = 34 -> 18`，`1e5c73d3`）
- [x] `apps/mobile/src/features/tasks/MobileTaskDetailScreen.tsx`（`maxCC = 33 -> 25`，`6ff4004e`）
- [x] `apps/mobile/src/editor/useDocumentQueriesAndSync.ts`（`maxCC = 33 -> 21`，`6ff4004e`）
- [x] `apps/server/src/services/import/parsers/obsidian.ts`（`maxCC = 33 -> 28`，`679fc459`）
- [x] `apps/mobile/app/+native-intent.tsx`（`maxCC = 33 -> 14`，`188L`，`82acf25f`）

---

## 13. Wave 6 — 健康门禁与 `check-ratchet-lock` 盲区封堵方案

- [x] **`GATE-1` 锁定 gate 配置常量自身** _(已修 `fab59edf`)_：在 `scripts/check-ratchet-lock.ts` 增加配置快照，锁定 `hardMaxLogicFileLines`、`MAX_MOBILE_ROUTE_SHELL_LINES`、`SIZE_EXEMPT_FILES`、`SCAN_DIRS`、`WORKSPACE_ROOTS`、`SOURCE_EXTENSIONS`、`CODE_SMELL_SELF_SCAN_EXCLUDED_RE`、路径分类表与 allowlist 预算；并在 `scripts/run-static-checks.ts` 中把 `ciAuto` 透传给 ratchet-lock。
- [x] **`GATE-2` 统一未处置错误分类器 + `ignoreExpectedError` 棘轮** _(已修 `fab59edf`)_：新增 `ignoreExpectedError` 分理由/总量上限；修复 `isSilentCatch` 放行任意 `catch (e) { doSomething(e) }` 的漏洞；严格限制 `logger.*` 判定方法名；将非空 `.catch(() => { ... })` 纳入检查。
- [x] **`GATE-3` 堵死 `intentional-fallback:` 自由文本扩量** _(已修 `fab59edf`)_：在 `hasIntentionalFallbackComment` 阻断嵌套函数边界穿透，并冻结存量或迁移至带指纹/原因/过期期的结构化 allowlist。
- [x] **`GATE-4` 补齐类型逃逸、三元绕过与 `JSON.parse` 检测** _(已修 `fab59edf`)_：新增 `as any`、括号包裹 `(x as unknown) as T`、`@ts-ignore/@ts-expect-error/@ts-nocheck`、`x ? x : "" / [] / {} / null`、`typeof x === "string" ? x : ""`、`|| []` / `|| {}`、`globalThis.JSON.parse` 检测；收紧 `isNestedTernaryBoundary`。
- [x] **`GATE-5` 补齐 CJK 审计与匿名回调 CC** _(已修 `fab59edf`)_：`isCjkCopyLiteral` 增加 `JsxText` 与带插值 `TemplateExpression`；`isMeasuredFunctionNode` 覆盖内联回调（`useEffect`/`.map`/JSX props）；CC 决策集合补 `||=`/`&&=`/`??=`；并增加函数行数软墙告警/棘轮。
- [x] **`GATE-6` 扩展扫描文件范围与 Hook 依赖静态守护** _(已修 `fab59edf`)_：将 `.jsx/.cjs/.mts/.cts` 及原生 `.kt/.swift`（含 `apps/mobile/plugins/*.js` 生成物测试与 `try?`/`runCatching` 守卫）纳入检查；补 `useLocalVaultReplicaValue` 类稳定回调检查与 `Math.random()` ID 禁用规则。

### 附：Lane 6 原始门禁盲区明细与最小改法

### 4.1 实际漏洞（按文件/行号）

1. **Silent catch 只能抓“完全惰性”的 catch，任意非 inert 调用/条件分支都会绕过**
   - `scripts/lib/code-health-report.ts:327-345`：`isSilentCatch` 先豁免 helper/日志/`intentional-fallback`，随后仅当每个 statement 都满足 `isInertCatchStatement`（`:202-235`：return/empty/void/无效 helper 赋值/未调用局部函数）才计为 silent。
   - 因此 `catch (e) { doSomething(e); }`、`catch (e) { if (x) return; }`、`catch (e) { setState(...); }` 一律**不计 silent**（因为 expression statement 的调用不是 inert）；它们同时也不计入 `loggedOnlyCatches`（只有纯 `logger` 调用才算，`code-smell-metrics.ts:215-227`），形成双门禁盲区。
   - `code-health-report.ts:125-138` 的 `isLoggingCallExpression` 把任意 `logger.*`（包括 `logger.setLevel()`/`logger.noop()`）以及任意 `foo.logger.*` 当成日志；`code-smell-metrics.ts:193-203` 的 `isLoggingCall` 也只识别字面 `logger`/`console.*`；`log.warn`、`reportError(err)`、`logger.error(format(err))`（参数含调用被 `hasNonLoggingWork` 判为非纯日志）都不被统计，可静默绕过两条计数。

2. **`intentional-fallback:` 仍是永久的自由文本免死金牌**
   - 统计只匹配子串（`code-health-report.ts:281-301`），上限 260 只是总量；`hasIntentionalFallbackComment` 在整个 catch block 内任意注释找子串（`:303-325`），不校验 reason 语义、不要求有对应 handler/错误码，且会穿透嵌套函数（`forEachCommentInNode` 没有 `isFunctionBoundary` 限制）；甚至注释写在嵌套回调里也能豁免外层 catch。`ignoreExpectedError()` 的“reason code”也只校验调用合法性（`expected-error-audit.ts`），没有调用量/理由语义棘轮。

3. **CJK 硬编码审计漏掉 JSX 文本与带插值模板**
   - `isCjkCopyLiteral` 只接受 `StringLiteral` / `NoSubstitutionTemplateLiteral`（`code-health-report.ts:487-500`），且目标只含 `.ts/.tsx`（`:351-360`）。React 最常见的 `<Text>你好</Text>` 是 `JsxText`（不是 StringLiteral），`` `${name} 你好` `` 是 `TemplateExpression`（head/span 不是 NoSubstitutionTemplateLiteral），两者完全绕过 `hardcodedCjkStrings`。另外 `scripts/` 不在 `WORKSPACE_ROOTS`，`apps/mobile/plugins/*.js` 等 `.js` 也不在 CJK 审计目标中。

4. **类型逃逸未覆盖 `as any`、括号包裹的 `as unknown as`、`@ts-ignore/@ts-expect-error/@ts-nocheck`**
   - `code-health-report.ts:462-485` 只统计 `as never`、直接的 `as unknown as`（要求 `node.parent` 直接是 `AsExpression`，`(x as unknown) as T` 因 ParenthesizedExpression 被漏）、非空 `!`；`as any` 完全无计数，`@ts-*` 指令全仓无扫描（`code-health-report.ts`/`code-smell-metrics.ts` 无 `@ts-` 逻辑）。Ledger 当前 `as any/@ts-ignore` 为 0 仅是人工快照，无棘轮保护。

5. **CC 复杂度只测量“命名/声明函数”，内联回调完全豁免**
   - `isMeasuredFunctionNode`（`code-health-report.ts:422-434`）只接受 FunctionDeclaration、Method、Constructor、get/set、变量声明初始化的函数、export default；`useEffect(() => {...})`、`.map(x => {...})`、`setTimeout(async () => {...})`、JSX prop 里的内联箭头函数没有独立测量。把这些逻辑塞进 callback 即绕过 `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY` / `HARD_CAP_CC`。另外 `cyclomaticComplexity` 未计 `||=`/`&&=`/`??=` 与 optional chaining 分支（`:374-387` 的决策集合在 `:62-75` 不含这些）。

6. **Code-smell 指标覆盖缺口**
   - 自排除正则 `CODE_SMELL_SELF_SCAN_EXCLUDED_RE = /^scripts\/(?:lib\/code-smell-[^/]+\.ts|check-code-smell-report\.ts)$/`（`code-smell-metrics.ts:20-21`）把所有以 `scripts/lib/code-smell-` 开头的新文件整体排除在 `scannedFiles` 与全部指标之外；应精确白名单两个文件名。
   - `SOURCE_EXTENSIONS`（`:24`）和 `check-code-health.ts:42` 都不含 `.jsx/.cjs/.mts/.cts`，`.kt/.swift` 原生文件也不参与行数/复杂度/错误文案；`scripts` 也不在 CJK 审计目录。
   - fallback 只覆盖 `?? ""/[]/{}` 与 `|| ""`（`code-smell-metrics.ts:401-417`），漏掉 `|| []`、`|| {}`、`?? null/undefined/0/false`、`x ? x : ""`/`typeof x === "string" ? x : ""`；`.catch` 只识别空/返回空值的单表达式 handler（`:245-259`），不识别非空 `.catch(() => { ... })`、`.catch(noop)`；nested ternary 的 `isNestedTernaryBoundary` 把 Call/Array/Object 当边界（`:103-115`），`foo(a ? b : c ? d : e)` 内层嵌套可绕过。
   - `asUnknownAsEscapes` 同 `code-health-report` 的括号/`as any` 盲区；`JSON.parse` 识别仅 `Identifier("JSON")`（`isJsonParseCall` 约 `:117-128`），`globalThis.JSON.parse(...) as T` / 元素访问 / 别名调用可绕过；`jsonParseAsUnknown` 不按 `JSON.parse` 的 `as unknown` 单独计入棘轮（reportOnly，Ledger 已提）。
   - `.eslint-disable` 统计只识别 `eslint-disable`/`-line`/`-next-line`（`:26, 286-300`），不统计 `@ts-ignore/@ts-expect-error/@ts-nocheck` 以及 `eslint-disable` 块注释中的变体（块注释正则要求 anchor 开头虽允许 `^\s*`，但 `/* eslint-disable */` 被 slice 后可以命中；`// @ts-expect-error` 完全没有）。

7. **Ratchet lock 锁定范围不完整，存在“调门禁本身”逃逸**
   - `FILES` 只锁 `check-code-health.ts` 的 `HEALTH_RATCHET_CEILINGS`、coverage、mutation、MCP（`check-ratchet-lock.ts:21-26`）；`HEALTH_MONOTONIC_UPPER_CAPS` 只包含 `MAX_AS_NEVER_ESCAPES`、`MAX_DOT_CATCH_EMPTY`、`HARD_CAP_LOGIC_FILE_LINES`、`HARD_CAP_CC`（`:64-70`）。
   - **未锁**：`hardMaxLogicFileLines=1000`（`check-code-health.ts:52`）、`MAX_MOBILE_ROUTE_SHELL_LINES=220`（`:74`）、`SIZE_EXEMPT_FILES`（`:49`，加入任意路径可同时豁免 giant/hard-cap 行数检查且无 stale 检查外的棘轮）、`SCAN_DIRS`/`WORKSPACE_ROOTS`/`SOURCE_EXTENSIONS`（`:40-42`，删掉 `scripts` 或 `.mjs` 即缩小全部门禁）、`CODE_SMELL_SELF_SCAN_EXCLUDED_RE`（`code-smell-metrics.ts:20-21`）、`SCAN_ROOTS`/`SOURCE_EXTENSIONS`、`CODE_SMELL_PATH_CLASSIFICATION`（把 domain 改 display 可降 ceiling）、`CODE_SMELL_ALLOWLIST` 的预算参数（`maxEntries:0` 只在 scan 传参，未在 ratchet-lock 锁定）。
   - `run-static-checks.ts:32-34` 调用 `check:ratchet-lock` 时没有把 `--ci-auto`/`--require-distinct-base` 传给它（尽管 `ciAuto` 变量在 `:40-43` 计算，只传给了 test-hygiene/drizzle）；本地/非 CI 默认 `baseRef="HEAD"` 时 `auditRatchetLock` 是 HEAD 对工作树自比，已提交的 ceiling 抬升会通过。CI `.github/workflows/ci.yml:34` 单独传了 `--ci-auto`，但 `check:static -- --ci-auto`（`:42`）仍跳过 ratchet-lock（`ci.yml:42` 传 `--skip-ratchet-lock`），实际保护依赖单独的 workflow step；若该 step 被跳过/分支事件异常，锁失效。
   - `auditNewKeyBudgetHistory` 锚定 `8202060e`（`check-ratchet-lock.ts:29`），但锁定文件列表修正（新增 `code-health-report.ts`、`code-smell-metrics.ts`、`run-static-checks.ts` 的关键常量）仍需扩展。

### 4.2 最紧的最小门禁改法（无编辑，仅设计）

1. **把 gate 配置本身纳入可校验快照**：在 `check-ratchet-lock.ts` 增加一个 `CONFIG_CONST_SNAPSHOT`，对 `check-code-health.ts` 的 `hardMaxLogicFileLines/MAX_MOBILE_ROUTE_SHELL_LINES/SIZE_EXEMPT_FILES/SCAN_DIRS/WORKSPACE_ROOTS/SOURCE_EXTENSIONS`、`code-smell-metrics.ts` 的 `SCAN_ROOTS/SOURCE_EXTENSIONS/CODE_SMELL_SELF_SCAN_EXCLUDED_RE`、`code-smell-path-classification.ts` 的路径分类表做 `readConst` + 只许不增大/集合只许减小（复用 `evalAst`/`lockHealthMonotonicCaps`）。同时让 `run-static-checks.ts` 把 `ciAuto` 透传给 ratchet-lock（并传 `--require-distinct-base` / `--ci-auto`），或把 ratchet-lock 的默认 base 改为可解析的 merge-base；缺基线 fail-closed。

2. **给所有 catch 建一个统一“未处置错误”判定**：把 `isSilentCatch` 改为基于 `CatchClause` 的**结果分类器**：仅当 catch 内包含 `throw`/`return` 错误处理结果/显式 `ignoreExpectedError(reason)`（reason 必须在 `EXPECTED_ERROR_REASON_CODES` 且白名单上限按文件/理由计数）/日志且日志调用是 `console.(log|warn|error)` 或签名的 `logger.<level>` 时计入“已处置”；其他任意 catch 归入 `unhandledCatch` 新零容忍指标（或将 `loggedOnlyCatches` 扩展为所有无 rethrow/无返回错误值的 catch）。`logger.*` 改为仅允许 `warn/error/info/debug`，禁止任意方法名；`format(err)` 等调用参数也计为日志参数而非非日志执行（或明确白名单）。同步把 `@ts-ignore/@ts-expect-error/@ts-nocheck` 与 `as any`、`(x as unknown) as T` 加入 `assertionEscapes`。

3. **补齐 CJK / 类型 / 复杂度解析**：
   - `isCjkCopyLiteral` 增加 `ts.isJsxText(node)` 与 `ts.isTemplateHead/TemplateMiddle/TemplateTail` 的文本拼接检查（并将 `scripts`/`.js` 纳入或至少单独 gate `apps/mobile/plugins` 与 `packages/i18n` 之外的 UI 路径）。
   - `isMeasuredFunctionNode` 增加任意 `ArrowFunction/FunctionExpression`（包括 call args / JSX props / class fields），或至少对匿名回调按节点计数；CC 决策集合补 `||=`、`&&=`、`??=`、`?.`（按项目约定），把 `HARD_CAP_CC` 对匿名回调也生效。
   - `code-smell-metrics` 的 `isNestedTernaryBoundary` 移除 `CallExpression/ArrayLiteral/ObjectLiteral` 边界（只保留函数/JSX 边界），fallback 检测补 `||/??` 的 `[]/{}`/`null`/`undefined`/`0`/`false` 与 `x ? x : literal`，`.catch` 检测扩展到所有非 rethrow handler；`CODE_SMELL_SELF_SCAN_EXCLUDED_RE` 精确化。

4. **让 `intentional-fallback:` 不再可自由文本扩量**：改为 AST allowlist（类似 `CODE_SMELL_ALLOWLIST`，要求 file+fingerprint+reason+owner+expiry，零免额），或冻结当前 260 条并禁止新增，同时在 `hasIntentionalFallbackComment` 中用 `isFunctionBoundary` 阻断嵌套注释豁免。

---

---

## 14. 既有台账交叉复核表（零驳回）

| Ledger 条目 | 结论 | 复核证据（HEAD `file:line`） |
| --- | --- | --- |
| **C1** `useLocalVaultReplicaValue` 内联 reader 无限循环 | **CONFIRMED** | `useLocalVaultReplicaValue` effect 依赖包含 `reader`（`apps/mobile/src/shell/local-vault-queries.ts:935-957`，依赖列表 `:957`）；`useLocalVaultSearchData` 的 docs/spaces 两处内联箭头（`:821-834`）；`apps/mobile/app/trash.tsx:27-30` 内联箭头；`apps/mobile/src/features/tasks/TaskDetailMetaSection.tsx:492-502` 两处内联箭头；`apps/mobile/app/search.tsx:81` 调用 `useLocalVaultSearchData` 间接命中 queries 两处。每个 reader 返回新数组 → `setData(next)` → re-render → 箭头函数新引用 → effect 重新执行，循环成立。其余调用方（`local-vault-detail-queries.ts:129-140/197-208/258-269`、`local-vault-capture.ts:351-358`、`NativeProjectsList.tsx:191-211`、`useDailyTabState.ts:89-93/294-314`、`NativeTasksListParts.tsx:166-202`、`MobileTasksTabScreen.tsx:96-109`、`useTasksWidgetIntegration.ts:120-134`、`useLibraryTabState.ts:199-247`、`LibraryTrashList.tsx:491-500`）均使用 `useCallback`，不在循环面内。 |
| **C2** 本地→远端迁移静默丢字段 + blob 全文替换 | **CONFIRMED → UPGRADED** | 实际字段丢失比 Ledger 更广：`buildSpaceCommit` 发送 name/slug/parentId/icon/color/defaultKind/sortOrder（`first-bind-migration-adapter.ts:210-235`），丢 `archivedAt` 及 schema 支持的 `guidanceDocId`（`packages/core/src/types/space.ts:65-74`）；`buildDocumentCommit` 只发 spaceId/kind/title/contentMarkdown/tags/pinned/dailyDate/sourceUrl（`:248-266`），丢 `docStatus/icon/slug/properties`（服务端 create schema 支持，`packages/core/src/types/document.ts:328-341`）及 `aliases/visibility/trashedAt/sourceMeta`；`buildProjectCommit` 只发 name/summary/status/slug/keyPrefix/icon/color/startDate/targetDate/sortOrder（`:303-336`），丢 schema 支持的 `properties/leadId/descriptionDocId/guidanceDocId`（`packages/core/src/types/project.ts:84-100`）及本地 `tags/trashedAt/archivedAt`；`buildTaskCommit` 只发 spaceId/title/statusId/priority/orderKey/projectId/parentTaskId/dueDate/scheduledDate/descriptionMarkdown/tags/parseQuickSyntax（`:338-389`），丢 create schema 支持的 `dueTimeMin/scheduledSlot/scheduledStartMin/durationMin/timezone/properties/recurrenceRule/recurrenceMode/estimate/assigneeId/milestoneId/scheduledEndDate/sourceKind`（`packages/core/src/types/task.ts:200-227`），并丢 `canceledAt/trashedAt`，`completedAt` 时间戳通过 `/complete` 变为服务器当前时间；`buildEntityLinkCommit`（`:395-420`）额外丢 `anchor`/`reanchorStatus`（create schema 支持，`packages/core/src/types/entity-link.ts:51-70`）。`rewriteBlobReferences` 全文 `split(localBlobId).join(remoteBlobId)` 确认（`:159-169`），会误伤代码/正文，且 ID 前缀重叠时按 Map 插入顺序可二次替换；例如先替换 `att_local_x` 会破坏 `att_local_x2`。 |
| **C3** `readExistingVersionInTx` 损坏数据吞异常后覆盖整行 | **CONFIRMED → UPGRADED** | `local-vault-sqlite-ops.ts:339-359`：`catch` 内 `ignoreExpectedError(err, "parse_invalid")` 后返回 `data: {}`（`:355-358`）；此外无异常路径 `isPlainRecord(parsed) ? parsed : {}`（`:350-354`）对合法但非对象 JSON 也返回 `{}`。所有 upsert 在 `local-vault-store.ts:401-413`、`:441-472`、`:686-718`、`:767-790`、`:807-835` 等以 `...prev`/`readStr(prev,...)` 合并，空对象导致更新写回只保留新字段、旧业务数据永久缺失。 |
| **H1** `export-markdown-file` I/O 错误标为 `unsupported_platform` | **CONFIRMED（小修正）** | 9 处 `ignoreExpectedError` 实际为 `apps/mobile/src/editor/export-markdown-file.ts:123,147,161,186,210,231,245,265,283`；其中 `:161` 为 `cleanup_best_effort`，其余 8 处为 `unsupported_platform`。Ledger 文中列出的 7 个行号不完整，但“把 I/O 错误标为不支持平台”成立。 |
| **H2** `att_share_${Date.now().toString(36)}` 同毫秒碰撞 | **CONFIRMED（行号漂移）** | 实际在 `apps/mobile/src/capture/staged-share-attachment.ts:192`（非 191）；`attachmentId` 只含 `Date.now().toString(36)`，同毫秒两附件必碰撞。 |
| **H3** Widget sync 双重挂载 + `tasks.get` 吞异常 | **CONFIRMED（行号漂移）** | `apps/mobile/src/features/tasks/useTasksWidgetIntegration.ts:211` 调用 `useMobileWidgetSnapshotSync()`，`apps/mobile/app/(tabs)/_layout.tsx:60` 再次调用；`tasks.get` catch 在 `useTasksWidgetIntegration.ts:280-283` 以 `ignoreExpectedError(err, "not_found")` 吞错（Ledger 写 `:277` 实际是 refreshKey 行，但行为成立）。 |
| **H4** Web split dialog 静默吞错/并发/错误分类 | **CONFIRMED** | `DocumentCardSplitDialog.tsx:440-443` `.catch(() => { setExecuting(false); })`；`:181-…` `Promise.all` 批量请求；`:408-409` 重复 `hints.find`；`document-card-split.ts:218-248` 搜索异常标 `network_offline`/`unsupported_platform`；`:289-294` `isVersionConflictError` 使用消息正则 `/409|conflict|version/i`。 |
| **H5** `cancelFirstBindMigration` / `initiallyFrozen` / atomic switch / bind 无断点 | **CONFIRMED → UPGRADED** | `cancelFirstBindMigration` 先 `options?.sourceHandle?.setFrozen(false)`（`first-bind-migration-runner.ts:795`）后 `abortDualSourceMigrationRuns`（`:796-804`），abort 抛错即脑裂；且控制器 `useConnectFirstBindController.ts:134` 调用 cancel 时根本未传 `sourceHandle`，`runStageBackup:195` 的 frozen 无法解除。`openLocalVaultStore` 在 registry corrupt 时 `registryEntry=undefined → initiallyFrozen=false`（`local-vault-store.ts:166-172`），fail-open。`executeAtomicSwitchForward` registry 非 ok 或找不到 vault 时跳过 `migrated_snapshot` 更新（`first-bind-migration-runner.ts:159-170`）仍写 `remote`/`completed`（`:171-177`）。`runStageBindBlobs` 每次遍历全部 blob 无 checkpoint（`:328-350`）。另新增：`handleKeepLocalOnly`（`useConnectFirstBindController.ts:118-127`）不 abort/unfreeze；失败后的 `paused_retryable` 路径也不解冻。 |
| **H6** `parseJsonOrThrow` 吞 200 非法 JSON / `countRemoteEntityLinks` 单页 / `countVerifiedRemoteBlobs` N+1 | **CONFIRMED → UPGRADED** | `parseJsonOrThrow`（`first-bind-migration-adapter.ts:539-557`）catch 后 `payload=null` 并在 200 返回 null；`countListItems` 对 null 返回 0（`:559-564`）；`extractArrayItems` 对 malformed 返回 []（`:566-570`），导致 `ensureWorkflowStates` 静默得到 []（`:730-743`）。`countRemoteEntityLinks` `initialItems.length < 500` 才直接用 length（`:687-690`），否则仅按每个 local src 单次请求 `limit=500`（`:705-714`），无 `nextCursor/hasMore` 分页，单源 >500 或无本地 src 的远端链接会漏计。`countVerifiedRemoteBlobs` 逐文档串行 `GET /api/v1/attachments?entityType=document&entityId=...`（`:737-759`），N+1 且无去重并发。核查真实路由：`GET /api/v1/documents?limit=1` / `GET /api/v1/tasks?limit=1&includeCompleted=true` 响应确有 `total`（`packages/core/src/types/document.ts:110-115`、`task.ts:193-198`），所以当前计数成立；`GET /api/v1/spaces` 返回 `{spaces}` 且服务层默认过滤 archived（`apps/server/src/services/space-service.ts:103-113`），目前因 C2 丢 `archivedAt` 反而计数一致——一旦修 C2 就会暴露 readback mismatch。`GET /api/v1/attachments` 全量返回无 total（`routes/v1/attachments.ts:216-223`）。 |
| **H7** Store/queries schema 漂移、upsert 丢字段、delete/scope、savedViews、FTS、completedAt | **CONFIRMED（含补充）** | `upsertProject` 写 `title`/`statusId:"active"`（`local-vault-store.ts:782-783`），reader `normalizeLocalVaultProject` 读 `name ?? title`、`statusId` 默认 `in_progress` 且 `toProjectStatus("active")` 返回 `in_progress`（`local-vault-queries.ts:317,330,297-308`）；`upsertSpace` 不展开 `...prev`（`local-vault-store.ts:404-415`）；`upsertCustomObject` `coverBlobId ?? prev` 不能清空且 `visibility` 硬编码 user（`:828,830`）；`deleteDocument` 不清理 entity_link/blobs，且 outline 查询只有 `entity_type/scope_root_id` 无 `scope_root_type`（`:574-586` 及 `:578-581`）；`readLocalVaultSavedViews` `filter:{}`、`visibleColumns/columnWidths/sortRules:null`（`local-vault-queries.ts:537-542`）；`upsertDocument` 把 markdown 写入 `contentText`（`local-vault-store.ts:445,458`）、`upsertTask` 把 markdown 写入 `descriptionText`（`:709-711`）、`patchOutlineNodes` 写入 contentText（检查 `:626-...`）；`normalizeLocalVaultTask` 在 `statusId==="done"` 且无 completedAt 时伪造 now（`local-vault-queries.ts:286`）。补充：`normalizeLocalVaultTask` 还硬编码 `parentTaskId:null`（`:259`）导致 detail subtasks 永远为空，`scheduledSlot` 等字段硬编码 null（`:273-285`）。 |

---

---

## 15. 待动态/真机验证项（静态审计无法替代）

- [ ] iOS Share/Widget Extension `Info.plist` 缺失键修复后跑真实 Xcode 归档/BuildSettings 校验（`L5-P1-7`）。
- [ ] Chrome/Firefox 真机验证带端口自托管地址（如 `http://localhost:3456`）的 `permissions.contains/request`（`L4-P2-7`）。
- [ ] MV3 Service Worker 保活与异步图片镜像/离线 flush 在 worker 回收下的恢复测试（`L4-P1-4`）。
- [x] `zip-archive-codec.ts` 针对 `0x0008` data-descriptor CRC 篡改的黑盒单测（已落地 `82acf25f`，`zip-archive-codec.test.ts` 全绿）。
- [ ] Hermes 环境 `globalThis.crypto.getRandomValues` 可用性核查（`L6-P2-22`）。
- [x] `apps/mobile/scripts/verify-android-release-security.ts` 在缺失 `android/` 目录时改 fail-closed 后的 CI 适配（已落地 `82acf25f`，`android-release-security.test.ts` 全绿）。
- [x] 涉及 Sync V4 / 迁移状态机的改动合流前须运行 `verify-sync-protocol` TLA+/TLC 与 `bun run verify:mobile-editor`（已于 `f46fc3d1` 实测通过：TLC 98,784 distinct states 19/19 rules HOLDS + `prepare:mobile-editor && verify:mobile-editor` PASS）。


---

## 16. 补盲审计新增实锤条目（Unchecked Gaps & 同源横向扫描，`EXT-1..EXT-23`）

> 审计基线：`HEAD de363af0`；零重复覆盖此前 224 项，新增 **23 项**（P0: 0 / P1: 2 / P2: 13 / P3: 8），总整改目标 **247 项**。同源 `M2` 绕棘轮三元已产出 145 处 / 66 文件精确位置清单并归入 `M2` 统一清理。

- [x] **`EXT-1` [P1] [Wave 3] Mobile ZIP 解压缺少 CRC32 与最终解压大小校验，`0x0008` data-descriptor 载荷篡改可静默通过** _(已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/storage/zip-archive-codec.ts:29-33, 115-235, 271-352`
  - **修复**：`DeclaredZipEntryMeta` 保存中央目录 CRC 与尺寸；流式解压计算并比对 CRC32，`final` 校验 `entryBytes === declared.uncompressedSize`；`0x0008` 解析并校验数据描述符，不匹配一律抛错；补篡改载荷与 `0x0008` 负向单测。

- [x] **`EXT-2` [P1] [Wave 1] 备份导出对带 `tagAllowlist` 的 token 把全部项目误过滤为 0** _(已修 `59c296d2`)_
  - **位置**：`apps/server/src/services/export/tasks-and-relations.ts:101-121`
  - **修复**：在 `tagAllowlist !== undefined` 时通过 `kernel.object.listTagsForEntity(workspaceId, "project", project.id)` 拉取项目标签并传入 `evaluateScopeAccess`（与 `loadAuthorizedProject` 一致），补 `tagAllowlist` 项目导出/恢复回归测试。

- [x] **`EXT-3` [P2] [Wave 4A] 项目/关系备份导出恢复丢失 `leadId`/`descriptionDocId`/`guidanceDocId`/`archivedAt` 原时间/`reanchorStatus`** _(已修 `59c296d2`)_
  - **位置**：`apps/server/src/services/export/tasks-and-relations.ts:37-53, 86-98`；`apps/server/src/services/import/parsers/tasks-relations.ts:140-167`；`apps/server/src/services/import/commit/tasks-and-relations.ts:181-198`
  - **修复**：导出/解析/提交三端补齐上述字段与原始 `archivedAt` 时间恢复（不可恢复字段纳入诊断），补 roundtrip 断言。

- [x] **`EXT-4` [P2] [Wave 4A] `comments.create` / `replies` 缺少服务端与 SDK 幂等机制（阻塞 Clipper personalNote 幂等）** _(已修 `679fc459`)_
  - **位置**：`packages/core/src/types/entity-comment.ts:111-150`；`apps/server/src/routes/v1/entity-comments.ts:156-167, 210-231`；`apps/server/src/services/entity-comment-service.ts:396-468`；`packages/sdk/src/resources/entity-comments.ts:90-103`
  - **修复**：为 `comments.create` / `replies` 补齐 `Idempotency-Key` + `computeRequestHash` 与 SDK `idempotencyKey` 透传（并支持受校验确定性 `cmt_*` ID），补 201→200 replay 与 409 mismatch 单测。

- [x] **`EXT-5` [P2] [Wave 4A] `GET /api/v1/attachments` 只传部分过滤参数退化为全量返回，`orphanOnly` 被组合过滤静默覆盖** _(已修 `679fc459`)_
  - **位置**：`packages/core/src/types/route-queries.ts:190-194`；`apps/server/src/routes/v1/attachments.ts:215-224`；`apps/server/src/services/attachment-service.ts:773-796`
  - **修复**：`listAttachmentsQuerySchema` 用 `.superRefine` 强制 `entityType`/`entityId` 成对出现并拒绝与 `orphanOnly` 混用，服务层补防御断言与单测。

- [x] **`EXT-6` [P2] [Wave 4D] 迁移目标预检忽略已完成/已取消/回收站任务、归档项目与自定义对象，非空目标可能误判为空** _(已修 `679fc459`)_
  - **位置**：`apps/server/src/services/migration-target-service.ts:59-71`
  - **修复**：预检分别开启 `includeCompleted: true, includeTrashed: true`（任务）、`includeArchived: true`（项目）、`includeTrashed: true`（文档）并统计自定义对象与空间用户内容，补各类非空单测。

- [x] **`EXT-7` [P2] [Wave 4A] `prepareInlineBlobRefs` 把任意 DB/基础设施异常吞为 `not_found` 并在事务内退役现有 inline 附件绑定** _(已修 `679fc459`)_
  - **位置**：`apps/server/src/services/inline-blob-refs.ts:54-68, 148-168`
  - **修复**：仅对明确 `NOT_FOUND`/`FORBIDDEN` 忽略，其余异常重新抛出中止写入；`reconcileInlineBlobRefsInTx` 不无条件固定 `hasBlobMarker: true`；补故障注入单测。

- [x] **`EXT-8` [P2] [Wave 4D] Mobile Daily rollover 回链批次失败被 `ignoreExpectedError` 静默，仍标记成功并 dismissed** _(已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/features/daily/useDailyTabState.ts:428-437`
  - **修复**：回链失败不再吞错并禁止标记 dismissed（显式降级/可重试），补 batch 失败回归测试。

- [x] **`EXT-9` [P3] [Wave 0/5] Public Site 大纲节点响应 `...node` 透出 `embeddedEntity` 内部实体 ID/类型** _(已修 `2f05f4fc`)_
  - **位置**：`apps/server/src/services/public-site/selection.ts:503-538`
  - **修复**：改为显式字段白名单映射（`embeddedEntity: null`），在 `public-boundary.test.ts` 补断言。

- [x] **`EXT-10` [P3] [Wave 5] 其余 `ignoreExpectedError` 错标项（MCP 冲突快照 / 迁移源计数 / 视频字幕 / 图片镜像）** _(已全清 `679fc459` / `1e5c73d3` / `01e71048`)_
  - **位置**：`apps/server/src/mcp/errors.ts:184-239`、`apps/web/src/features/desktop/LocalToRemoteMigrationWizard.tsx:84-109`、`packages/clipper-core/src/adapters/video-transcript.ts:197-204, 248-259`、`apps/clipper/src/core/image-mirror.ts:132, 539`
  - **修复**：仅明确预期错误归类 expected，其余记录结构化诊断或上抛。

- [x] **`EXT-11` [P2] [Wave 4C] Clipper quarantine slot 的 export/delete 未做身份与所有权校验** _(已修 `01e71048`)_
  - **位置**：`apps/clipper/src/core/scope-quarantine.ts:331-346`、`apps/clipper/src/core/connection-gate.ts:473-487`
  - **修复**：复用 live 身份/归属校验路径（或显式本地再认证边界），补多账号切换单测。

- [x] **`EXT-12` [P2] [Wave 4C] Clipper `discard`/`migrate` 连接切换顺序非原子，失败可留旧账号草稿或队列归属错乱** _(已修 `01e71048`)_
  - **位置**：`apps/clipper/src/core/connection-gate.ts:367-397`、`apps/clipper/src/core/scope-quarantine.ts:434-446, 535-569`
  - **修复**：`discard` 先清/封存旧 artifacts 再持久化新设置（或支持补偿回滚），`migrate` 同理并覆盖 drafts/tagCache，补故障注入单测。

- [x] **`EXT-13` [P3] [Wave 5] Clipper tag cache 作用域隔离、迁移、备份与损坏结构校验缺口** _(已修 `01e71048`)_
  - **位置**：`apps/clipper/src/core/connection-gate.ts:346-359`、`apps/clipper/src/shared/storage/tag-cache.ts:47-55`、`apps/clipper/src/core/scope-quarantine.ts:212, 434-446, 488-489, 580-585`
  - **修复**：将 `tagCache` 纳入 `hasContent`/迁移/备份校验和，`activeScope === null` fail-closed，`normalizeSlot` 校验 `tags` 数组结构。

- [x] **`EXT-14` [P2] [Wave 4C] `unified-clip` 更新已有文档在未设 `preserveExistingTags` 时缺失 `baseVersion/expectedVersion`** _(已修 `1e5c73d3`)_
  - **位置**：`apps/clipper/src/core/unified-clip.ts:150-183, 392-407`、`apps/clipper/src/core/clip-sync.ts:180-215, 385-405`
  - **修复**：只要存在 `existingDocumentId` 即读取并透传 `version`/`contentSha256` 至 `prose.patch` 与 `updateMetadataOnly` 的 `expectedVersion`，补并发冲突单测。

- [x] **`EXT-15` [P2] [Wave 4C] Clipper 非异步图片镜像上传失败/结果未知被忽略，文档永久引用缺失附件** _(已修 `1e5c73d3`)_
  - **位置**：`apps/clipper/src/core/image-mirror.ts:586-651`、`apps/clipper/src/core/clip-sync.ts:392-420, 513-528`
  - **修复**：区分上传成功/失败集合，先上传成功或失败回退原 URL/记录可重试任务，绝不将失败计入 `mirroredImages`。

- [x] **`EXT-16` [P3] [Wave 5] `prepareClipImages` 顺序 `split/join` 重写 URL 会误伤前缀 URL 与正文/代码块** _(已修 `01e71048`)_
  - **位置**：`apps/clipper/src/core/image-mirror.ts:340-347`
  - **修复**：按 URL 长度降序单遍、仅在非代码块 Markdown 图片目的地边界替换，补前缀 URL 与代码块回归单测。

- [x] **`EXT-17` [P2] [Wave 0/4D] iOS Share Extension 无附件大小上限/无 TTL 清理，JSON 写盘失败仍打开宿主 App** _(已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/plugins/with-ios-share-and-widgets.js:125-167, 176-283`
  - **修复**：与原生 10MB 读取上限对齐大小校验、写盘失败不跳宿主、补 App Group staging 目录 TTL/容量清理与插件单测。

- [x] **`EXT-18` [P3] [Wave 0/5] iOS Xcode 插件删除主 target 所有其它 `dstSubfolderSpec=13` copy-files phase** _(已修 `2f05f4fc`)_
  - **位置**：`apps/mobile/plugins/with-ios-share-and-widgets.js:617-635`
  - **修复**：仅去重本插件生成的 `IOS_EMBED_EXTENSIONS_PHASE_NAME` 阶段，保留第三方扩展阶段，补单测。

- [x] **`EXT-19` [P2] [Wave 4D] `LocalVaultBlobStore` 缺少跨操作锁：并发 put 绕过预算、put/delete 存在删活文件 TOCTOU** _(已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/storage/local-vault-blobs.ts:296-402, 463-478`
  - **修复**：增加 vault 级异步 mutation mutex 覆盖预算检查→写文件→SQLite upsert/delete→删文件全临界区，补并发确定性单测。

- [x] **`EXT-20` [P3] [Wave 5] `putBlob` 对已损坏 final sidecar 不自愈；`bindBlobToDocument` 更新 0 行静默成功** _(已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/storage/local-vault-blobs.ts:343-349, 405-413`
  - **修复**：final 校验失败删除损坏文件并用新 tmp 原子替换；`bindBlobToDocument` 校验 `changes === 1` 否则抛错。

- [x] **`EXT-21` [P2] [Wave 4D] 原生桥接会话令牌 `createMobileBridgeSessionToken` 回退使用 `Math.random`** _(已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/editor/editor-canvas-url.ts:150-168`
  - **修复**：禁止生产路径 `Math.random` 回退，强制 CSPRNG / 原生随机字节，不可用时 fail-closed，补单测。

- [x] **`EXT-22` [P3] [Wave 5] 其余生产路径 `Math.random()` 生成 ID/键/文件名/probe（12 处，排除 `L1` 与 `EXT-21`）** _(已全清 `59c296d2` / `679fc459` / `6ff4004e` / `01e71048` / `afde8316`)_
  - **位置**：`apps/mobile/src/capture/{native-media-adapter.ts:218,offline-voice-queue.ts:414}`、`packages/sync-engine/src/browser/{browser-tab-rpc.ts:166,wa-sqlite-backend.ts:429}`、`apps/server/src/services/sync/server-instance-id.ts:72`、`apps/clipper/src/core/dnr-rules.ts:34`、`apps/web/src/lib/embed-bridge/protocol.ts:202`、`apps/web/src/lib/sync-runtime/{web-session-fence.ts:143,tab-rpc.ts:41}`、`apps/web/src/features/daily/daily-outline-helpers.ts:23`、`apps/web/src/features/shell/{new-doc-draft-session.ts:26,schema/schema-draft-utils.ts:71}`
  - **修复**：统一迁移至安全随机/ULID/CSPRNG 生成器。

- [x] **`EXT-23` [P3] [Wave 5] `useTasksWidgetIntegration` 新缓存观察器与常驻 `useMobileWidgetSnapshotSync` 双重写 widget 且匹配过宽** _(已修 `82acf25f`)_
  - **位置**：`apps/mobile/src/features/tasks/useTasksWidgetIntegration.ts:95-184, 198-233, 290-327`
  - **修复**：收敛为单一 widget snapshot writer，仅匹配今日任务成功态查询并按 `updatedAt/version` 合并，消除双写与空快照闪烁。

- [x] **`EXT-24` [P2] [Wave 4A] `packages/db` SavedView mapper 将畸形 `filter_json` 静默归一化为 `{}`（导致公开站点 `selection.ts` 误放行）** _(已修 `679fc459`)_
  - **位置**：`packages/db/src/repositories/sqlite/stores/object/` saved-view mapper（Wave 0 施工扩散发现）
  - **修复**：识别畸形 `filter_json` 并保留失败标记或 fail-closed，避免公开站点将损坏过滤规则视为“无过滤全发布”。

- [x] **`EXT-25` [P2] [Wave 3] `apps/mobile/src/editor/editor-canvas-recovery.ts` 仍保留独立旧版 `ownerKey` 解析器** _(已修 `6ff4004e`)_
  - **位置**：`apps/mobile/src/editor/editor-canvas-recovery.ts`（Wave 0 施工扩散发现）
  - **修复**：统一复用 `resolveMobileCrashDraftOwnerKey()`（含 `local::<vaultId>` 隔离），彻底消除双份 ownerKey 解析逻辑。

- [x] **`EXT-26` [P2] [Wave 4C] Clipper MV3 `manifests.ts` 缺少 `"alarms"` 权限，真实 Chrome 环境 `chrome.alarms` 不可用** _(已修 `01e71048`)_
  - **位置**：`apps/clipper/scripts/manifests.ts`（Wave 2 Lane C 施工扩散发现）
  - **修复**：在 MV3 manifest 权限中补齐 `"alarms"` 并补 manifest 构建断言测试。

- [x] **`EXT-27` [P2] [Wave 4C] `packages/sdk` `contextPacks.renderAdhoc` 与 `threadBindings.list` 未透传 `AbortSignal` 至底层 fetch** _(已修 `afde8316`)_
  - **位置**：`packages/sdk/src/resources/` 对应资源方法与 `http-transport.ts`（Wave 2 Lane B / `L4-P3-2` 扩散发现）
  - **修复**：为 `renderAdhoc` / `threadBindings.list` 补齐可选 `{ signal?: AbortSignal }` 透传，打通 Web 与 Clipper 端到端请求中止。

### 终审双席盲审新增发现（`EXT-28..EXT-42`）

- [x] **`EXT-28` [P1] 公网 Wikilink 嵌套方括号 alias 与 HTML 块绕过脱敏泄漏私有标题** _(已修 `517b5f17`)_
  - **位置**：`apps/server/src/lib/wikilink-ast.ts:40, 86`、`apps/server/src/services/public-view-renderer.ts`
  - **修复**：支持平衡方括号扫描外层 `[[...]]`，并对 Markdown `html` 节点内 `[[...]]` 与摘录前 HTML 标签同步脱敏。

- [x] **`EXT-29` [P1] Audit Rollback `inspectLinkUndo` / `inspectWorkflowStateUndo` 存在跨空间 403/404 Oracle** _(已修 `517b5f17`)_
  - **位置**：`apps/server/src/services/audit-rollback/entity-inspect.ts:156-195, 240-269`
  - **修复**：对齐 `inspectCommentUndo`，在 `!existing` 与 `assertScope(..., "write")` 前先验 `hasScopeAccess(..., "read")` 并返回 `NOT_FOUND`。

- [x] **`EXT-30` [P1] Sync-Engine 直接请求去重默认 `sessionGeneration ?? 0` 与 Tab-RPC 活跃代际冲突阻断合法重放** _(已修 `517b5f17`)_
  - **位置**：`packages/sync-engine/src/core/engine-drafts.ts:205`、`packages/sync-engine/src/sqlite/outbox-dedup.ts:225`
  - **修复**：向直接入队路径传入真实活跃代际（或在缺省时对齐上下文/ledger 活跃代际），避免合法重试触发 `RPC_STALE_GENERATION`。

- [x] **`EXT-31` [P1] 导入 guidance 忽略 rejection reason 导致 `external_clip` 文档被 owner 导入提权为 `owner_authored`** _(已修 `517b5f17`)_
  - **位置**：`apps/server/src/services/import/commit/tasks-and-relations.ts:209-245`
  - **修复**：仅在 `missing_attestation` 且文档本身已是 `owner_authored` 时补 attest，其余一律 fail-closed 记 error 降级 `partial`。

- [x] **`EXT-32` [P1] `ScopeTreePicker` 产出 `allowedTrustTiers: []` 与 `packages/core/src/types/scope.ts:42` `.min(1)` 冲突导致 400** _(已修 `517b5f17`)_
  - **位置**：`packages/core/src/types/scope.ts:42`、`apps/web/src/features/agents/ScopeTreePicker.tsx:59`
  - **修复**：将 `allowedTrustTiers` 校验与服务端空集 fail-closed 语义统一（`.max(5).optional()`），补齐前后端契约单测。

- [x] **`EXT-33` [P1] Clipper 弹窗 dirty 表单确认替换模板/重抓时被 `userEditedFormRef` 守卫静默跳过** _(已修 `517b5f17`)_
  - **位置**：`apps/clipper/src/ui/popup/usePopupActions.ts:186-208`、`apps/clipper/src/ui/popup/usePopupBootAndDraft.ts:81, 84, 179-195`
  - **修复**：确认替换调用前先解除编辑守卫（或传显式 `forceReplace`），失败时在 `catch` 恢复。

- [x] **`EXT-34` [P1] Mobile local task 附件存入 `document_id` 导致 First-Bind 迁移/回读/ZIP 绑定全部错按 Document 失败** _(已修 `517b5f17`)_
  - **位置**：`apps/mobile/src/capture/local-vault-capture.ts:274-282, 338`、`apps/mobile/src/api/first-bind-migration-runner.ts:386-397`、`apps/mobile/src/api/first-bind-migration-adapter.ts:495-506, 711-722`、`apps/mobile/src/storage/local-vault-blobs.ts`
  - **修复**：持久化并识别绑定实体类型（`document` vs `task`），分别走对应实体映射、`/bind` 实体类型、`readbackCounts` 与 ZIP manifest 绑定。

- [x] **`EXT-35` [P1] First-Bind `trash_document` 在实体提交内立即软删导致后续 outline-node 创建与附件绑定必 404** _(已修 `517b5f17`)_
  - **位置**：`apps/mobile/src/api/first-bind-migration-payloads.ts:290-295`、`apps/mobile/src/api/first-bind-migration-adapter.ts:553-555, 742`、`apps/mobile/src/api/first-bind-migration-runner.ts:658-661`
  - **修复**：将软删/归档等阻塞子写入的生命周期动作延后至实体提交与附件绑定全部完成之后执行。

- [x] **`EXT-36` [P1] 全工作区 ZIP 导出/导入丢失 Space 的 `guidanceDocId`/`archivedAt`/`sortOrder` 且仍报 `complete`** _(已修 `517b5f17`)_
  - **位置**：`packages/core/src/types/export.ts`、`apps/server/src/services/export-service.ts:515-523`、`apps/server/src/services/import/parsers/obsidian.ts:125-133`、`apps/server/src/services/import/commit/space-tree.ts:107-118`
  - **修复**：manifest 类型/服务端导出/解析/物化全链路补齐 `sortOrder`、`archivedAt` 与文档导入后的 `guidanceDocId` 映射。

- [x] **`EXT-37` [P2] SDK `replica-inbox-feed-sync` 中 `actionableCount` 在 CommentReply/AgentUpdate 翻转时与服务端公式漂移** _(已修 `517b5f17`)_
  - **位置**：`packages/sdk/src/react/replica/replica-inbox-feed-sync.ts:168-208`
  - **修复**：严格对齐 `inbox-feed-service.ts:715` 的 `actionableCount` 口径。

- [x] **`EXT-38` [P2] `ArticleEditorOverlays` 未透传 `documentId` 给 `InlineLookupPopover`，切文档关闭 effect 未激活** _(已修 `517b5f17`)_
  - **位置**：`packages/editor/src/article/article-editor/ArticleEditorOverlays.tsx:191-198`
  - **修复**：透传 `documentId` 并同步 `prepare:mobile-editor && verify:mobile-editor`。

- [x] **`EXT-39` [P2] `buildOutlineNodeCommit` 未对 `noteMarkdown` 执行 `rewriteBlobReferences`** _(已修 `517b5f17`)_
  - **位置**：`apps/mobile/src/api/first-bind-migration-payloads.ts:346`
  - **修复**：对大纲节点的 `noteMarkdown` 同步执行边界限定单遍 `rewriteBlobReferences`。

- [x] **`EXT-40` [P2] `handleNonEmptyLoginWithoutUpload` 切换远端后未中止 KV/SQLite 中残留的 `blocked_non_empty` run** _(已修 `517b5f17`)_
  - **位置**：`apps/mobile/src/features/connect/useConnectFirstBindController.ts:397-423`
  - **修复**：在仅登录远端切换流程中同步清理/中止旧的 `blocked_non_empty` run 记录。

- [x] **`EXT-41` [P2] `useCaptureSubmitFlow` / `capture-submit-executors` 外层空校验仍拒绝纯标题 task** _(已修 `517b5f17`)_
  - **位置**：`apps/mobile/src/capture/useCaptureSubmitFlow.ts:376-380`、`apps/mobile/src/capture/capture-submit-executors.ts:325-328`
  - **修复**：允许 `task` 模式仅填标题无正文通过校验，彻底闭环 `L6-P3-29`。

- [x] **`EXT-42` [P2] `local_only` 任务状态切为完成时未写入 `completedAt`，与 Space Hub / 任务列表完成态判定错位** _(已修 `517b5f17`)_
  - **位置**：`apps/mobile/src/features/tasks/useMobileTaskActions.ts:117-150, 418-427`
  - **修复**：本地状态切入完成类写入当前 ISO `completedAt`，切出完成类显式置 `null`。

- [x] **`EXT-43` [P1] Mobile ZIP 导出的 task 级附件绑定在服务端导入时缺失 task 还原阶段并误报 `missing_document`** _(已修 `f6eedf2f`)_
  - **位置**：`packages/core/src/types/export.ts`、`apps/mobile/src/storage/local-vault-zip-export.ts`、`apps/server/src/services/export-service.ts`、`apps/server/src/services/import-service.ts`、`apps/server/src/services/import/commit/attachments.ts`
  - **修复**：`WorkspaceAttachmentBinding` 升级为 document/task 判别联合，文档阶段跳过 task 绑定并在 `commitImportedTasksAndRelations` 之后新增 `restoreImportedTaskAttachmentBindings`（含 fail-closed Scope 写校验与缺失/越权 `partial` 诊断），补齐 Mobile ZIP → Server 往返实测。

- [x] **`EXT-44` [P1] First-Bind 延迟 `trash_task` 按 `topoIndex` 升序执行，父任务 `trashTaskTree` 级联软删导致子任务 `PATCH` 报 404** _(已修 `f6eedf2f`)_
  - **位置**：`apps/mobile/src/api/first-bind-migration-payloads.ts:423-428`
  - **修复**：`collectDeferredLifecycleActions` 对 `trash_task` 按 `topoIndex` 降序（子先父后）排序，补齐三层祖孙单元与真实 Hono E2E。

- [x] **`EXT-45` [P1] 导出文档 frontmatter 缺失 `trustTier`，无 `sourceUrl` 的 `external_clip` 导出后经 owner 重导入被提权为 `owner_authored`** _(已修 `f6eedf2f`)_
  - **位置**：`packages/core/src/frontmatter.ts:270-316`、`apps/mobile/src/storage/local-vault-zip-export.ts`、`apps/server/src/services/import/{types,parsers/obsidian,commit/commands,commit/scope-preflight}.ts`
  - **修复**：双端导出与 `importMarkdownWithFrontmatter` 透传合法 `trustTier`（不进 `properties`），服务端 `scope-preflight` 与 `commands` 统一通过 `resolveRestoredDocumentTrustTier`（`pickMinimumTrustTier` 只降不升）强制阻断提权并复核写范围与 `guidanceDocId` 拒绑。

- [x] **`EXT-46` [P2] 公网 Wikilink 扫描对同行不平衡畸形方括号（如 `[[Secret Plan|see [unclosed]]`）跳过脱敏导致原样透传** _(已修 `f6eedf2f` / `f46fc3d1`)_
  - **位置**：`apps/server/src/lib/wikilink-ast.ts:143-156`、`apps/server/src/services/public-view-renderer.ts:154-205`
  - **修复**：`splitObsidianWikiLinkTokens` 仅当 `|` 之前不含嵌套 `[[` 时才兜底同行 `nextClose`（保留 `[[unclosed [[Secret Plan]]` 对内层独立解析），并在 `sanitizeWikilinkAlias` 中通过 `hasUnmatchedDoubleBracket` 对未配对 `[[`（如 `[[Secret Plan|[[Private Two]]`）强制 fail-closed 返回 `""`，封死全部 Site/Share/HTML/Feed/excerpt 泄漏。
