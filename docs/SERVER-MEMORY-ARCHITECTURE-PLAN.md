# Inkade 服务端内存优化改造方案（v5.1 Final · 零功能降级与架构简洁版）

> 状态：**Plan v5.1 Final**（已通过对抗性只读 Plan Review 与 6 项 Bun `1.3.14` 无副作用实证探针全量闭环；所有 `5 P0 + 5 P1 + 4 P2` 均已合入定稿）
> 背景：v4.0（Wave P1–P3b，共 12 个 commit）已落地多项高收益优化，但在落地过程中暴露了隐性体验降级（默认 Token 截断腰斩上下文容量、前后台重任务共用 FIFO 单通道阻塞保存、Shiki 语言被硬编码为 54 种白名单）与过度工程债（净增 ~13,600 行代码，含 1,229 行“反 Zod”手写守卫、1,350 行平行 Markdown 扫描器、518 行强耦合 `.bun` 目录的裁剪器、Desktop 双二进制膨胀），以及若干被旧版遗漏的常驻/启动期内存炸弹。
> v5.1 在**「功能与用户体验零降级、代码架构和质量不妥协」**两条硬红线下，确立对既有代码的精准「保留 / 重构 / 删退」策略，并给出经实证闭环的四阶段执行方案。

---

## 1. 不可妥协的工程红线（v5.1 第一原则）

1. **功能与用户体验零降级**：
   - **AI 上下文容量不腰斩**：Context Pack / Guidance / Ask RAG 的默认截断不再用 UTF-8 字节数冒充 token 预算；中英文有效容量恢复至 `>= 75%` 真实 BPE 水平，同时压住极端病理串越界并保持三账一致；精确 `bpe` 模式支持服务端配置且真正按需懒加载。
   - **前台交互写延迟不被后台卡死**：后台 PDF 提取、FTS 异步索引、批量导入与导出绝不堵塞前台文档创建/更新/同步/MCP 写操作；`LocalJobLoop` 后台重任务并发与 `ComputeJobRunner` 前台交互槽位严格隔离。
   - **全量语言高亮不阉割**：Garden 渲染与导出支持 Shiki 全量 262 种内置语言及官方别名（动态按需加载 + 引用计数安全空闲 `dispose()`），不阉割为 54 种硬编码白名单。
   - **检索召回、权限与延迟底线不动摇**：守住 `scripts/bench-release-perf.ts`（`PERF_BUDGETS_MS`，含 `largeWrite P95 < 1.5s`）、SQLite 单写者、fail-closed Scope Pushdown，并修复 `semantic` 与 `hybrid` 双模式的过采样截断缺陷。
2. **代码架构和质量不妥协**：
   - **深模块优先、清退“反 Zod 税”**：短命子进程退出即 100% 归还 OS 内存，不永久维护 1,200+ 行脆弱的手工 JSON 字段守卫（子进程仅直接引用 `zod`，绝不反引 `@inkade/core` 根桶）。
   - **平衡瘦身、拒绝暴力删减**：Markdown 大文档切分器从 1,350 行精简至 `~350–450 行` 稳健平衡点（删 850+ 行复杂 HTML/CDATA/blockquote-tab 状态机，但保住 `1.5 MiB htmlComment/linkRef <= 305 MB / < 1.5s`）。
   - **零 `.bun` 私有布局耦合 + 严守许可证与镜像体积**：彻底删除 518 行 `.bun` BFS 爬虫，改为 Docker runner 仅安装 `external-manifest.json` 声明的外置运行时包（`shiki` + `gpt-tokenizer`，apparent content bytes **`40.70 MiB`** / OCI tar `44.00 MiB`，零 MPL-2.0 `lightningcss`、零 Mobile/Dev 依赖泄漏）。
   - **Desktop 单二进制分发 + 零启动污染**：通过独立极薄、零静态业务导入的 `sidecar-cli.ts` 回退为单二进制 `inkade-sidecar`，省约 67 MiB 安装包体积与公证成本；compute 子进程零服务端模块初始化、零 `sidecar.lock` 冲突。单可执行文件只读 mmap 映射页使 macOS `maxRSS` 约 195 MiB（进程间共享只读物理页，桌面 8–32 GB RAM 完全安全）。
   - **严守结构健康红线**：任何逻辑文件严禁越过 `1,000L`（`HARD_CAP_LOGIC_FILE_LINES`）；对已逼近红线的 `compute-job-runner.ts`（978L）、`attachment-service.ts`（994L）、`export-service.ts`（966L）先删死代码/拆子模块再演进。
3. **诚实的分档承诺**：
   - 主力档位 `2C/2G`–`2C/4G`（`standard`）保持 100% 全功能与并发体验；
   - 轻度档位 `1C/1G + 2G swap`（`micro`）通过透传式 entrypoint 自动启用 `bun --smol` + 按需懒加载 + 流式 I/O 自然支撑，绝不靠阉割功能硬凑内存数字。

---

## 2. 经实测锁定的事实基线（Gate S0 + v5.0 盲审 6 项探针汇合）

| 探针 / 基线项 | 双端 / Bun `1.3.14` 实测数据 | v5.1 锁定架构决策 |
| :--- | :--- | :--- |
| `/mcp` + `ai-runtime.ts` 懒加载 | Darwin `-50.59 MB` · Linux `-49.90 MB` RSS (`-68.84 MB` anon) | **保留** |
| `CompactVectorIndex` vs Orama | Linux `50k×128d`: `284.9 → 89.5 MB` (`3.18×`, `7.3×` 更快) | **保留主体 + 修 rebuild 双计预算 & 双模式过采样截断** |
| **Probe 1 · Shiki `bundledLanguages` 打包** | `external: ["shiki/langs/*"]` 会将 262 语法静态打进 bundle（**`+7.77 MiB`/入口**）并炸门禁；改为动态 `import("shiki/langs")` + `external: ["shiki/langs", "shiki/langs/*", "shiki/themes/*"]` 后仅 **`328 B`** | **Docker 外置 `"shiki/langs"` 入口；Desktop `$bunfs` 动态懒加载；空闲 `dispose()` 加引用计数 + generation 保护** |
| **Probe 2 · `Bun.build({ splitting: true })` 隔离** | `job-entry.js` 公共 chunk `39.8 KiB`，`pdf`/`parse`/`export` chunk 隔离干净，但扁平 `metafile.inputs` 会合并全部分支 | **采用单一声明表驱动 3 个薄子入口（`build-server.ts < 180L`）以保持 100% 简单直观的扁平隔离门禁**（或升级可达图校验） |
| **Probe 3 · `estimateTokensPractical` vs `cl100k_base`** | 英文 `0.69×` / 中文 `0.77×` / TS `0.64×`（高利用率安全）；但 URL/Base64 **`1.56×`**、Hex **`2.00×`**、`"a1".repeat(500)` **`2.60×`**（炸 `guidance.test.ts:323`）、`camel_gibberish` **`3.12×`** | **给 `estimateTokensPractical` 补 ~15 行 O(N) 字符类跃迁/高熵短串保底，压病理越界至 `<= 1.15×`；不乘全局惩罚系数，守住中英文 `>= 75%` 利用率** |
| **Probe 4 · `1.5 MiB` `htmlComment` / `linkRef`** | 分块：`htmlComment 1,008 ms / 239 MB`、`linkRef 1,336 ms / 305 MB`；整篇 remark：`htmlComment 620 MB`、**`linkRef 2,079 ms / 849 MB`**（击穿 `1.5s` 预算与 `2C/2G` 安全线） | **不暴力删至 250L；精简至 `~350–450L` 平衡切分（保留围栏 + 基本注释 + chunk-2+ 无 frontmatter + 顶层单行 link-ref stub）** |
| **Probe 5 · `Request.formData()` 50 MiB 上传** | 现行 `readCappedFormData` + `arrayBuffer()` 峰 **`+151–200 MB` (3–4×)**；原生 `req.formData()` + `file.stream()` 仍达 **`+101–138 MB` (2–2.76×)** 且无 chunked 字节熔断 | **大文件优先 `application/octet-stream` 流式落盘直传；multipart 兼容路由引入轻量 MIT 流式解析库（如 `busboy` + 严格字节熔断），拒绝 600L 手写状态机** |
| **Probe 6 · Docker runner 依赖体积与许可** | 未裁剪 `--filter '@inkade/server'` 达 **804 包 / `633.04 MiB`**（含 `hermes-compiler`/`expo-sqlite`/`react-native` 及 **MPL-2.0 `lightningcss` 8.64 MiB**）；仅装 `external-manifest.json` 的 `shiki` + `gpt-tokenizer` 为 apparent content bytes **`40.70 MiB`**（OCI tar `44.00 MiB`） | **彻底删除 518L `.bun` 爬虫；runner 独立 stage 仅安装 `external-manifest.json` 声明的锁定版本外置包（apparent content bytes `40.70 MiB` / OCI tar `44.00 MiB`、零 `.bun` 耦合、零 MPL-2.0 泄漏）** |
| Linux `micro` `--smol` vs `DFG/FTL=0` | `--smol`（全速 JIT）：`rec 357.9 MB`, `vec20k 1.00×`, `swap=0`；`DFG/FTL=0` 向量慢 `7.2–10.6×` | **透传式 `docker-entrypoint.sh` 在 `micro` 自动插 `--smol`；保留 `CMD` 契约不劫持 `inkade-worker`；绝不默认关 JIT** |

### 修订后的内存与延迟 SLO（Linux cgroup v2 · 零体验降级前提）

| 场景 | 目标稳态（Linux `VmRSS` / `anon`） | 峰值 / 回落 | 体验与合规红线 | 推荐档位 |
| :--- | :--- | :--- | :--- | :--- |
| 空库冷启动（含 Web 静态） | `160–240 MB` (`120–190` anon) | `< 280 MB` | 启动修复零全表解码（`< 1 MB`）；`/api/v1/health` 立即就绪 | `1C/1G + 2G swap` |
| 个人日常（3k–10k 文档，无高维向量） | `210–300 MB` (`170–250` anon) | `< 380 MB` | Context Pack / Guidance / RAG 满容量；Shiki 全量 262 语言 | `1C/1G(swap)` / `2C/2G` |
| 重度 / 小团队（20k–50k，1536d 有界） | `450–700 MB` | `< 980 MB` | 检索 `PERF_BUDGETS_MS` 全绿；`semantic`/`hybrid` 满额返回 | `2C/4G`（团队 `4C/8G`） |
| 重压并发（后台 50 MiB PDF + 前台 1.5 MiB 写） | API 稳态 `< 300 MB`, `swap=0` | 整容器 `< 950 MB`，零 OOM | 前台保存不因后台 PDF/FTS 报 `QueueTimeout`，P95 `< 1.5s` | `2C/2G`–`4G` |
| Split `inkade-worker` 单副本 | 空闲 `50–80 MB` | 单任务峰 `< 320 MB`（`beginDrain()` 默认开启） | `docker-compose.split.yml` 默认 `INKADE_WORKER_MAX_RSS_MB=320` | `2C/4G`+ |

---

## 3. 既有代码全量审计与精确处置（`493db0cfd..a7fc7efa8`）

### 3.1 直接保留（零功能牺牲、干净高 ROI）

| 模块 | 代表文件 | 说明 |
| :--- | :--- | :--- |
| 按域懒加载 `/mcp` 与 AI SDK | `apps/server/src/app-routes.ts`、`apps/server/src/lib/ai-runtime.ts` | 单点 `-50 MB`，零语义变化 |
| 权重 LRU、去双存与 SSE 墓碑 | `bounded-cache.ts`、`public-site-service.ts`、`public-site/feeds.ts`（缓存部分）、`sse-hub.ts` | 消除双存与多租户泄漏；`SseHub` `droppedTombstoneWatermark` 细节记为低优后续项 |
| 明确冗余拷贝与依赖解耦 | `image-ocr.ts`、`sync-blob-store.ts`、`sync-push-service.ts`、`http-logger-middleware.ts`、`processor-errors.ts`、`task-kinds-pure.ts`、`index.ts`（`useInlineMigrations: true`） | 纯减冗余与防泄漏 |
| `packages/core` 已落 14 个子入口 | `compute-lite.ts`、`schedule-runtime.ts`、`recurrence-runtime`、`embed-bridge.ts`、`mobile-bridge-entry.ts` | 已全仓迁移且有效摘离冷依赖；**冻结子入口数，不再碎片化** |
| `packages/db` Typed 查询与预分词 | `rag-index-ops.ts`、`mappers/entities.ts`、`helpers/fts.ts` | 零全量 `number[]` 解码与防钉死 SQLite Slab |
| Worker 可靠性治理 | `local-job-loop.ts`、`remote-worker-runner.ts` | 补齐 `worker.ts` 与 `docker-compose.split.yml` 的 `INKADE_WORKER_MAX_RSS_MB` 默认接线后闭环 |

### 3.2 必须重构 / 调整（含反向抽查出的隐性 OOM 炸弹）

#### A. Token 计数、Context Pack 与 Guidance 全面统一（Phase 0）
1. **升级 `estimateTokensPractical`（`packages/core/src/token-counting.ts`）**：
   - 在保持英文（~0.69×）、中文（~0.77×）、代码（~0.64×）高容量利用率的前提下，新增 ~15 行 O(N) 零分配字符类跃迁保底（检测字母↔数字高频交替如 `a1a1`、长 Hex/Base64/URL 高熵连续段、连续单字符词，按跃迁/短段至少计 `1` token），将极端病理串的越界从 `2.60×–3.12×` 压回 `<= 1.15×`，自然守护 `guidance.test.ts:323` 等边界测试。
   - `truncateToTokenBudget` 在 `estimate` 模式下改用与 `countBpeTokens` 同一把尺子（`estimateTokensPractical` + 代理对/词边界安全截断），移除拿 UTF-8 字节数冒充 token 预算的做法；极端内存防护走独立显式 `maxUtf8Bytes` 参数。
2. **双点同步消除账目分裂**：
   - 同步整改 **`apps/server/src/lib/context-pack-assembler.ts:147-307`** 与 **`packages/core/src/guidance.ts:156-178`**（含 `render-adhoc.ts:226` 核对），全部删除 `countHardBudgetTokens` 双轨口径，统一由 `countBpeTokens` 完成预算准入、单项 `item.tokens` 记账与整包 `totalTokens` 汇总；同步更新写死旧 UTF-8 字节结果的测试（`context-pack-assembler.test.ts:155-157`、`guidance.test.ts:448`）。
3. **真正懒加载 `bpe` 模式 + 明确分块与上下文边界**：
   - 在 `packages/core/src/token-counting.ts` 拆分 **`verifyBpeCodecResolvable()`**（启动期仅 `createRequire(anchor).resolve(TOKENIZER_SPECIFIER)`，0 MB 词表加载）与 **`requireBpeCodec()`**（首次真实调用计数/截断时才 `require()` 加载）；`configureTokenCountingMode("bpe")` 在启动期只做可解析校验，实现真正的冷启动零常驻。
   - 服务端启动接线 `INKADE_TOKEN_COUNTING_MODE=estimate|bpe`（同步写入 `.env.example`、`docker-compose.yml`、`docker-compose.split.yml` 以满足 `packaging-config.test.ts:21-24`）。在 Desktop 单二进制无外部 `node_modules` 环境下，若显式配置 `bpe` 则在启动日志给出明确不支持/回退提示（不静默崩溃）。
   - **明确契约边界**：向量分块（`chunkEntityContent`）是近似窗口切分，**明确恒定保持 `estimate` 模式**（保留 `@inkade/core/compute-lite:55-60` 零 BPE 约束与 `pure-subpaths.test.ts:806-880` 门禁，避免每个短命解析子进程反复花 200ms+40 MB 加载词表，同步核清 `compute-job-runner.ts:807`、`job-parse.ts:164`、`entity-payload.ts:70,73`、`index-helpers.ts:338` 四处策略注释）；`INKADE_TOKEN_COUNTING_MODE=bpe` 精准作用于 Context Pack / Guidance / Ask RAG 上下文组装与截断。

#### B. `ComputeJobRunner` 优先级隔离、前后台槽位解耦与协议瘦身（Phase 0 + Phase 1）
1. **正交拆分 `MemoryProfile` 并发字段（防 `LocalJobLoop` 误继承并发 2）**：
   - `apps/server/src/lib/memory-profile.ts` 将单一 `maxConcurrentHeavyJobs` 拆为 3 个正交字段：
     - `maxConcurrentComputeTotal`：`micro: 1` / `standard: 2` / `large: 4`
     - `maxConcurrentBackgroundCompute`：`micro: 1` / `standard: 1` / `large: 3`（`LocalJobLoop` 仅消费此值，保证 `standard` 下后台 PDF/FTS 恒为 `1`，绝不同时跑 2 个 50 MiB PDF！）
     - `reservedInteractiveComputeSlots`：`micro: 0` / `standard: 1` / `large: 1`（物理保证 `standard` 前台交互永远有专用槽位，绝不被后台顶成 `QueueTimeout`）。
2. **全量接入 6 处 `parseDocument` 优先级 & 守住 1,000L 红线**：
   - 抽离独立 `apps/server/src/services/compute/compute-priority-queue.ts`（~80L），并先在 Phase 0 删除 `garden_highlight` 死代码（防止 978L 的 `compute-job-runner.ts` 撞破 1,000L 硬顶）。
   - 显式标注全部 6 处生产 `.parseDocument(` 调用优先级：
     - `interactive`：`routes/v1/documents.ts`、`mcp/handlers/docs-packs.ts`、`document/create.ts`、`document/patch-section.ts`、`document/revisions.ts:88`、`sync/sync-push-commands.ts:453,484,523`；
     - `background`：`import/commit/commands.ts:331`、`fts-index-job-runner.ts`、`semantic-search-service.ts`、`LocalJobLoop`（PDF 提取）；
     - `export`：ZIP / Garden / 大 DOCX 导出。
   - **明确处置 `exportDocx` 死代码（`compute-job-runner.ts:930`）**：在 Phase 2 正式接入 `ExportService.exportDocumentDocx`（`>= 1 MiB` 或含多图走子进程，小文档主进程懒加载 `docx`），不再保留未接线孤岛代码。
3. **清退“反 Zod 税”与门禁同步（Phase 1）**：
   - 取消“短命子进程禁含 `zod`”的教条，重构 `job-protocol.ts`（918L）与 `compute-job-guards.ts`（311L），删除 1,000+ 行手工字段解析样板，将 `services/compute/` 总行数压缩至 `<= 1,500L`；
   - **红线**：`job-protocol.ts` 仅直接 `import { z } from "zod"`，**绝不反向导入 `@inkade/core` 根桶**（严守 `@inkade/core/compute-lite` 零 `zod` 门禁 `pure-subpaths.test.ts:806-856`）；同步更新 `scripts/build-server.ts:48,54` 与 `scripts/__tests__/build-server.test.ts:191-215` 的 `forbiddenModules`（改为禁 `@inkade/core/src/index.ts`、`@inkade/db`、`hono`、`unpdf`/`shiki`/`docx` 跨边界污染），并保持 `compute-job-runner.ts` 在 `scripts/run-mutation-tests.ts:154` 达到 `>= 85%` 变异杀伤率。
   - **构建拓扑**：保持单一声明表驱动 `index` / `worker` / 3 个薄子入口（`job-pdf` / `job-parse` / `job-export`），将 `scripts/build-server.ts` 精简至 `< 200L`，以最简扁平 `metafile.inputs` 保证 100% 物理隔离（不引入脆弱的可达图遍历器）。

#### C. 反向抽查出的 4 处隐性 OOM / 召回炸弹修复（Phase 0 + Phase 2）
1. **消灭启动期 OOM 炸弹 — `SemanticSearchService.scheduleMissingChunkRepair`（`semantic-search-service.ts:370-416`，Phase 0）**：
   - 当前每次服务冷启动（`app-lifecycle.ts:251`）都会全量加载所有 `entityChunks`（含完整 `contentText`）并全量解码所有 `chunkEmbeddings` 为 JS `number[]`（50k × 1536d 瞬时吃 `600–800 MB`！）。
   - 改为在 `rag-index-ops.ts` 新增一条轻量 SQL 差集查询（`SELECT ... LEFT JOIN entity_chunks / chunk_embeddings WHERE ... IS NULL`），零文本、零向量解码，启动内存从数百 MB 降至 `< 1 MB`。
2. **修复 `search-exec.ts` `semantic` 与 `hybrid` 双模式过采样截断（`search-exec.ts:380, 524`，Phase 0）**：
   - 抽取统一的 `hydrateTopKVectorCandidates`，同时修复 `mode === "semantic"`（L524）与 `fuseFtsAndVectorHits`（L380）先 `.slice(0, limit)` 再做实时权限/trash 过滤导致少返回结果的问题。
3. **修复 `CompactVectorIndex.replaceWorkspaceIndex` 预算双计陷阱（`compact-vector-index.ts:538-541`，Phase 0）**：
   - 重建期同时计入 `liveBucket` 与 `stagingBucket` 导致单工作区超过预算 50% 即触发 `rebuild_over_budget` 永久降级；修正预算校验为 `totalBytes - currentSlotLiveBytes + stagingBucket.estBytes <= maxBudgetBytes`，并在确认切换前避免重复全量拷贝。
4. **修复 `getRelatedDocuments` 假缓存与 1,500 截断失真（`semantic-search-service.ts:544-620` + `centroid-cache.ts:143-175`，Phase 2）**：
   - 改为流式逐文档计算 `Float32Array` 质心并在缺失时**真正回填 `CentroidLruCache`**，用固定大小 Top-K 小顶堆取代全量 `number[]` 堆积与 `MAX_RELATED_CANDIDATES (1500)` 按插入顺序截断丢召回。

#### D. Shiki 全量 262 语言恢复 + 引用计数安全空闲 `dispose()`（Phase 1）
1. **消除 54 种白名单阉割且杜绝 `+7.77 MiB` 内联爆炸**：
   - `apps/server/src/lib/garden-export/shiki-loader.ts` 改为动态 `const { bundledLanguages, bundledLanguagesInfo } = await import("shiki/langs")`（利用 `bundledLanguagesInfo` 自动解析全部官方别名，支持全量 262 种语言）；
   - **Docker 构建（`scripts/build-server.ts`）**：将 `external` 升级为 `["shiki/langs", "shiki/langs/*", "shiki/themes/*"]`（依然严格禁止外置 `@shikijs/*`，`index` 继续断言零 `@shikijs/langs` 内联，实测仅 `328 B`）；
   - **Desktop 构建（`scripts/build-sidecar.ts`）**：走 `$bunfs` 动态懒加载（启动 0 语言加载，首次命中再从内嵌包按需加载对应语法）。
2. **并发安全的空闲 `dispose()`**：
   - 为 `shiki-loader.ts` 单例引入 `activeRenders` 引用计数 + `instanceGeneration` 代数令牌；渲染期间挂起空闲计时器，仅在 `activeRenders === 0` 且空闲超时（默认 5 分钟，`.unref()`）时调用 `highlighter.dispose()` 并递增 generation，杜绝销毁在途实例或污染新实例缓存。
3. **消除全站渲染无界并发**：同步将 `apps/server/src/services/public-site/feeds.ts:328` 与 `apps/server/src/services/public-site/selection.ts:440` 的无界 `Promise.all` 改为受控小并发（`concurrency = 2`），大站点 ZIP 导出整体进导出子进程一次性完成。

#### E. Docker 透传式 `--smol` Entrypoint 与 Split Worker 自回收默认接线（Phase 3）
- 保留 `Dockerfile` 的 `CMD ["bun", "apps/server/dist/index.js"]`（守护 `packaging-config.test.ts:86` 与 `docker-compose.split.yml:94`）；
- 新增透传式 `docker-entrypoint.sh`：仅当 `$1 = "bun"` 且 `INKADE_MEMORY_PROFILE=micro`（或 `auto` 下 cgroup v2 `memory.max` / cgroup v1 `memory.limit_in_bytes` `<= 1610612736` 即 `1536 MiB`，且显式跳过 `standard`/`large`）时执行 `shift; exec bun --smol "$@"`；否则原样 `exec "$@"`，绝不劫持 `inkade-worker`。
- `docker-compose.split.yml` 默认注入 `INKADE_WORKER_MAX_RSS_MB: ${INKADE_WORKER_MAX_RSS_MB:-320}` 并在 `apps/server/src/worker.ts:116-135` 接入 profile 默认值，使 `RemoteWorkerRunner.beginDrain()` 真正处于启用状态。

### 3.3 明确删除 / 回退与平衡重构

| 项 | 涉及文件 | v5.1 实证定案 |
| :--- | :--- | :--- |
| **删除 `garden_highlight` 死代码与 HAST 手写守卫** | `compute-job-runner.ts:889`、`compute-job-guards.ts:168-311`、`job-export.ts:53-66`、`job-protocol.ts` | 未接线且按单代码块 spawn 子进程设计错误，Phase 0 立即删除 |
| **平衡瘦身 Markdown 切分器（1,350L → `~350–450L`）** | `packages/core/src/markdown/split-scanners.ts`（853L）、`split-ranges.ts`（497L） | **不暴力删至 250L**（防 `1.5 MiB linkRef` 飙至 `2,079 ms / 849 MB`）；删 ~850L 复杂 HTML Type 1–7 / CDATA / PI / blockquote-tab 状态机，保留围栏 + 基本注释 + chunk-2+ `parseAstWithoutFrontmatter` + 1 行 Setext/表格前瞻 + 顶层单行 `[label]: url` stub，守住 `239–305 MB / <= 1.35s` 与 differential parity |
| **删除 518L `.bun` 爬虫，改 Docker 独立 `runtime-deps` 仅装外置包** | `scripts/prune-docker-runner-modules.ts`、对应测试、`Dockerfile`、`knip.json:21` | **绝不在 runner 直接留未裁剪 633 MiB `node_modules`**（含 MPL-2.0 `lightningcss`）；改用独立 stage 按 `external-manifest.json` 精确安装锁定版本的 `shiki` + `gpt-tokenizer`（apparent content bytes **`40.70 MiB`** / OCI tar `44.00 MiB`，比旧裁剪版再省 `118 MiB`、零 `.bun` 耦合、零 MPL-2.0 泄漏） |
| **Desktop 回归单二进制 `inkade-sidecar`（经零静态导入 `sidecar-cli.ts`）** | 新增 `apps/server/src/sidecar-cli.ts`（~25L）；调整 `build-sidecar.ts`、`compute-staging.ts:212-265`、`tauri.conf.json:11`、`build-sidecar-smoke-contract.test.ts` | `sidecar-cli.ts` 零顶层业务导入，先按 `argv[2] === "--compute-job"` 动态路由至 `job-entry.ts` 再动态加载 `index.ts`，compute 子进程零服务端模块初始化与零 `acquireSidecarLock` 冲突，省约 67 MiB 安装包体积；单可执行文件只读 mmap 映射页使 macOS `maxRSS` 约 195 MiB（进程间共享只读物理页，桌面 8–32 GB RAM 完全安全） |

---

## 4. 零副作用端到端流式 I/O 设计（Phase 2）

**前置条件**：动工前先拆分已触近 `1,000L` 红线的 `attachment-service.ts`（994L）与 `export-service.ts`（966L），保持每个逻辑文件 `<= 750L`。

1. **上传与导入去 Base64 + 真实流式落盘**：
   - **去 Base64 往返**：同步改造 `apps/server/src/routes/v1/import-hub.ts` **与 `apps/server/src/services/import-service.ts:116`**（`importSingleDocx`），拆分外部 HTTP JSON Zod Schema 与内部 Service 二进制/文件路径契约，消除 85 MiB Base64 往返；64 MiB ZIP 导入评估逐条目流式解压避免 `fflate.unzipSync` 全量驻留。
   - **大文件上传策略（基于 Probe 5 实证）**：因 Bun `req.formData()` 对 50 MiB 文件仍有 `2×–2.76×` 峰值且无 chunked 字节熔断，大附件/大导入优先提供 **`application/octet-stream` 流式落盘直传**（边写临时盘边增量算 `sha256` 与精确 `byteSize`，内存恒定 `< 4 MB`）；现有 multipart 兼容路由引入轻量 MIT 流式解析库（如 `busboy`，~20 行封装 + 严格字节上限熔断，须先过 `check:licenses`），**拒绝手写 600+ 行状态机**。
   - **S3 流式上传适配 `aws4fetch` 与内容寻址**：先流式写受控临时文件计算 `sha256`（用于内容寻址 `storageKey` 与 `Idempotency-Key` `requestHash`），再通过 `Bun.file(tmpPath)` + 显式 `Content-Length` + `If-None-Match: *` 单次 `PUT` 上传 S3（零内存驻留，保住条件幂等写），并将 `s3-object-store.ts:404` 的固定 15s 超时改为按字节数自适应超时。
2. **有界压缩响应中间件**：
   - `apps/server/src/lib/compress-middleware.ts:154-198`：缺失 `Content-Length` 时用有界 reader 预读至 `maxBytes + 1`，超限即切换流式透传（剥离失效 `content-length`、保留 `Vary: Accept-Encoding`，且透传 `ReadableStream` 必须实现 `cancel(reason)` 向下游 `reader.cancel(reason)` 传播，防止流句柄泄漏）。
3. **统一临时文件流式响应 Helper**：
   - 消除 `routes/v1/document-transfer.ts` 与 `routes/v1/spaces.ts` 的 3× 内存拷贝，统一由流式 helper 返回 `ReadableStream` + `Content-Length` + 幂等 `close`/`unlink` 清理。
4. **WAL 只读快照 + 三阶段混合压缩流式 ZIP 导出**：
   - **Phase 0（真 MVCC 点时间快照）**：检测 `isMemoryDb`（`:memory:` 测试库回退主连接）；磁盘库打开短命 `readonly` 连接并执行 `PRAGMA query_only = ON; PRAGMA busy_timeout = 5000; BEGIN DEFERRED; SELECT 1 FROM sqlite_master LIMIT 1;` 立即冻结 WAL 快照，按 keyset 写出包含文档、附件、standalone 对象、tasks、relations、schemas、warnings 的 `manifest.jsonl` 后**立即 `ROLLBACK` + `close()`**（绝不跨附件磁盘/S3 I/O 持锁阻塞 checkpoint）。
   - **Phase 1–3（导出子进程流式写出）**：不可压缩二进制附件走 `ZipPassThrough`（`level: 0`），文本走 `ZipDeflate({ level: 1 })` + 异步 `FileSink`，先写附件与 SHA-256 校验，再重读 `manifest.jsonl` 写文档与元数据，汇总全部 5 项 `completeness` 因子写 `backup-manifest.json`，落盘校验 `<= 64 MiB` 后再通过统一流式 helper 发往 HTTP。

---

## 5. 分阶段实施与硬性退出验收标准

| 阶段 | 工期 | 交付范围 | 硬性退出验收标准 |
| :--- | :--- | :--- | :--- |
| **Phase 0 · 止血恢复与启动排雷** | 1.5–2d | 1) 升级 `estimateTokensPractical` 防病理串 `3×` 越界，同步整改 `context-pack-assembler.ts` 与 `guidance.ts:156-178` 消除容量腰斩与三账分裂；2) 拆分 `verifyBpeCodecResolvable()` 实现真懒加载 `bpe`，接线 `INKADE_TOKEN_COUNTING_MODE`（同步 `.env.example`/`docker-compose*.yml`）并明确分块恒走 `estimate`；3) 删除 `garden_highlight` 死代码，拆分 `MemoryProfile` 3 正交并发字段，落地 `compute-priority-queue.ts` 并标注全部 6 处 `parseDocument` 优先级；4) `scheduleMissingChunkRepair` 改单 SQL 差集查询；5) 同步修复 `search-exec.ts` `semantic` & `hybrid` 过采样截断与 `CompactVectorIndex.replaceWorkspaceIndex` 预算双计 | ① 中英文 Context Pack / Guidance / RAG 摘要容量 `>= 75%` 真实 BPE 且 `guidance.test.ts:323` 等病理测试与三账一致全绿；② `standard` 下后台 15s PDF 运行时前台 200 KiB 保存零 `QueueTimeout`、P95 `< 1.5s`，且 `LocalJobLoop` 后台重并发恒为 `1`；③ 冷启动修复 0 条向量/正文加载；④ `packaging-config.test.ts`、`lint:changed`、`typecheck`、`test` 全绿 |
| **Phase 1 · 架构瘦身、Shiki 全量恢复与双端打包正解** | 2.5–3d | 1) Shiki 改动态 `import("shiki/langs")` + Docker 外置 `"shiki/langs"` + 引用计数/generation 空闲 `dispose()` + 修 `feeds.ts:328`/`selection.ts:440` 无界并发；2) Desktop 新增零静态导入 `sidecar-cli.ts` 回退单二进制 `inkade-sidecar`；3) 删除 518L `.bun` 爬虫与 `knip.json:21`，Docker runner 改独立 stage 仅装 `shiki` + `gpt-tokenizer`（apparent content bytes `40.70 MiB` / OCI tar `44.00 MiB`）；4) `split-scanners.ts`/`split-ranges.ts` 平衡瘦身至 `~350–450L`；5) `services/compute/` 协议去反 Zod 样板瘦身至 `<= 1,500L`（仅直引 `zod`、禁引 core 根桶）并同步 `build-server.ts`（`< 200L`）与变异测试 | ① `services/compute/ <= 1,500L`、`markdown/split-*.ts <= 450L`、`build-server.ts < 200L`；② `1.5 MiB htmlComment/linkRef` 保持 `<= 305 MB / < 1.5s` 且 differential parity 100% 等价；③ Shiki 非白名单语言（`ocaml`/`solidity`）高亮正常、`index.js` 零 `@shikijs/langs` 内联、空闲后安全释放；④ Docker runner `node_modules` apparent content bytes `<= 45 MiB`（实测 `40.70 MiB` / OCI tar `44.00 MiB`）且零 MPL-2.0 `lightningcss`；⑤ `build:sidecar --smoke`（compute 子进程 `peakRssBytes <= 320 MiB` 且零 `sidecar.lock`；单二进制 macOS `maxRSS` 约 195 MiB 为只读 mmap 共享页）、`check:static`、`check:licenses`、`lint`、`typecheck`、`test` 全绿 |
| **Phase 2 · 端到端流式 I/O 与大文件改造** | 2.5–3d | 1) 前置拆分 `attachment-service.ts`（994L）与 `export-service.ts`（966L）保 `<= 750L`；2) `import-hub.ts` 与 `import-service.ts:116` 去 Base64；3) 50–64 MiB 上传走落盘增量 SHA-256 + `octet-stream` 直传（multipart 走 MIT 流式解析 + 字节熔断），S3 改临时盘带 `Content-Length` + 自适应超时流式 `PUT`；4) `compress-middleware.ts` 有界透传 + `cancel()` 清理；5) 统一流式文件响应 helper 消 `document-transfer`/`spaces` 3× 拷贝；6) WAL `readonly` 快照（兼容 `:memory:`）+ 三阶段混合压缩流式 ZIP + `exportDocx` 接线；7) 整改 `getRelatedDocuments` 真实回填 `CentroidLruCache` + Top-K 堆 | ① 64 MiB ZIP（正常/缺附件/并发改删/取消/超限/`:memory:`）与 50 MiB PDF 上传全绿；② 所有改动逻辑文件严格 `<= 800L`；③ `getRelatedDocuments` 缓存命中生效且无 1,500 截断丢召回；④ 零 600L 手写 multipart 状态机 |
| **Phase 3 · 诊断面、透明 `--smol` 与双端真实验收** | 1d | 1) 轻量 `memory-diagnostics.ts`；2) 透传式 `docker-entrypoint.sh`（兼容 cgroup v1/v2、保留 `CMD` 不劫持 `inkade-worker`）；3) `docker-compose.split.yml` & `worker.ts` 接入默认 `INKADE_WORKER_MAX_RSS_MB=320`；4) 同步 `docs/DEPLOYMENT.md`；5) Linux Docker 全链路实测与回归门禁 | Linux Docker 容器验证：`micro` 自动启 `--smol`、`inkade-worker` 正常启动与 `beginDrain()`、`bpe` 懒加载、Shiki 全量语言高亮、`bench:release-perf`（`PERF_BUDGETS_MS`）全绿、`check:static` / `check:privacy-hygiene` / `lint` / `typecheck` / `test` 全绿 |

---

## 6. v5.0 对抗性盲审闭环核销表（14 项全闭环）

| 编号 | 盲审发现（实证依据） | v5.1 闭环条款 |
| :--- | :--- | :--- |
| **P0-1** | `shiki/langs` 内部导入 `@shikijs/langs/*`，仅外置 `shiki/langs/*` 触发 262 语法静态内联（`+7.77 MiB`/入口）炸门禁；空闲 `dispose()` 无并发保护 | §2 Probe 1、§3.2D：动态 `import("shiki/langs")` + Docker 外置 `"shiki/langs"`（`328 B`）+ Desktop `$bunfs` 懒加载 + `activeRenders` 引用计数与 `instanceGeneration` 保护 |
| **P0-2** | 删 `.bun` 裁剪器直接留未裁剪 `node_modules` 暴涨 `+476.65 MiB`（`633 MiB`）且带入 MPL-2.0 `lightningcss` | §2 Probe 6、§3.3：删除 518L `.bun` 爬虫，改 Docker 独立 stage 仅安装 `external-manifest.json` 声明的 `shiki` + `gpt-tokenizer`（apparent content bytes `40.70 MiB` / OCI tar `44.00 MiB`，零 `.bun` 耦合、零 MPL-2.0 泄漏） |
| **P0-3** | `estimateTokensPractical` 对病理串越界 `1.56×–3.12×` 炸 `guidance.test.ts:323`；漏改 `guidance.ts:156-178`；`bpe` 启动即同步加载且崩 Desktop；4 处硬编码直接传 `bpe` 炸 `compute-lite` | §2 Probe 3、§3.2A：O(N) 跃迁保底压病理越界 `<= 1.15×`；同步改 `guidance.ts`；拆分 `verifyBpeCodecResolvable()` 真懒加载；明确分块恒走 `estimate`、`bpe` 精准服务上下文组装 |
| **P0-4** | `index.ts:1-21` 顶层静态导入令单二进制子进程多吃 `+96–104 MB` 并炸 `build-server`；硬编码 `exec bun --smol .../index.js` 劫持 `inkade-worker` 并炸 `packaging-config.test.ts:86` | §3.2E、§3.3：Desktop 新增零静态业务导入 `sidecar-cli.ts`；Docker 采用透传式 `docker-entrypoint.sh` 并保留原 `CMD` |
| **P0-5** | 暴力删 `split-scanners.ts` 至 `<= 250L` 令 `1.5 MiB linkRef` 整篇 remark 达 `2,079 ms / 849 MB`（击穿预算与 `2C/2G` 安全线） | §2 Probe 4、§3.3：改为 `~350–450L` 平衡切分，保留围栏/基本注释/chunk-2+ 无 frontmatter/顶层单行 link-ref stub，压回 `239–305 MB / <= 1.35s` |
| **P1-1** | `standard` 并发 2 导致 `LocalJobLoop` 误继承并发 2 个 PDF；漏列 3 处 `parseDocument` 优先级与 `exportDocx` 死代码；`compute-job-runner.ts` 已 978L 濒临 1,000L 红线 | §3.2B：拆分 3 正交并发字段、`LocalJobLoop` 仅消费 `maxConcurrentBackgroundCompute=1`；补齐 6 处优先级、接线 `exportDocx`；先删死代码 + 拆 `compute-priority-queue.ts` |
| **P1-2** | 子进程引 Zod 撞 3 道门禁；`splitting: true` 单入口使扁平 `metafile.inputs` 失去隔离断言 | §2 Probe 2、§3.2B：仅直引 `zod` 禁引 core 根桶，同步更新 `build-server.ts` 与测试；采用单一声明表驱动 3 个薄分入口保持零负担扁平隔离门禁 |
| **P1-3** | `req.formData()` 仍达 `2–2.76×` 无熔断；漏 `import-service.ts:116`；S3 `aws4fetch` 须先算 SHA-256 + 精确 `Content-Length` + 放宽 15s 超时；WAL 快照须兼容 `:memory:` + 首条 `SELECT`；`compress-middleware` 须 `cancel()` 传播 | §2 Probe 5、§4：全部逐条闭环落地 |
| **P1-4** | `search-exec.ts:380` `hybrid` 模式存在与 `semantic` 相同的提前截断 Bug | §3.2C：抽取 `hydrateTopKVectorCandidates` 同时修复 `semantic` 与 `hybrid` |
| **P1-5** | 反向抽查发现 `scheduleMissingChunkRepair` 启动全表解码 vectors、`getRelatedDocuments` 假缓存 + 1,500 截断、`replaceWorkspaceIndex` 预算双计、`selection.ts:440` 无界并发、`attachment`/`export` 逼近 1,000L 红线 | §3.2C、§3.2D、§4：全部纳入 Phase 0 / 1 / 2 明确修复与前置拆模块 |
| **P2-1~4** | 54 种语言/807 行勘误、删硬性 LOC 指标、Split worker `INKADE_WORKER_MAX_RSS_MB` 默认接线、`.env.example` 与 `docker-compose.yml` 强制同步、变异测试杀伤率 `>= 85%` | §3.2A/B/E、§5：全部修正并写入各阶段退出验收标准 |
