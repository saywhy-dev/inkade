# Inkade 服务端内存架构调整与优化改造方案（v4.0 Final · Darwin + Linux cgroup v2 全量实证定稿）

> 状态：**Plan v4.0 Final**（已通过两轮 × 双路盲审、Gate S0 Darwin arm64 实测，以及 **Colima + Ubuntu 24.04 / Kernel 6.8 / cgroup v2（`2C/2G` 与 `1C/1G + 2G swap`）完整实证验证**；**整体架构确认 100% 可行，直接放行进入 P1**）
> 关联基准：`docs/ARCH-PLAN.md` §6、`scripts/bench-release-perf.ts`（`PERF_BUDGETS_MS`）、`docs/DEPLOYMENT.md`、`Dockerfile`、`docker-compose.yml`、`docker-compose.split.yml`
> 许可证约束：严格仅 MIT / Apache-2.0 / BSD / ISC（**零新增第三方运行时依赖**，并**删除** `@orama/orama`）

---

## 1. 已验证事实基线（两轮盲审 + 探针实测汇合）

以下表格同时保留 **`Darwin arm64 / Bun 1.3.14`** 与 **`Linux arm64 / Ubuntu 24.04 / Kernel 6.8 / cgroup v2 / Bun 1.3.14`** 双平台实测（严格分列，严禁混算）：

| 维度 | Darwin arm64 实测 | Linux cgroup v2 实测 | 关键结论 |
| :--- | :--- | :--- | :--- |
| 裸 Bun / 核心模块 | bare `23.2–29.0 MB` · `core/index` `144.8 MB` (`63.3k fn`) | bare `39.13 MB` (`8.63 MB` anon) · `core/index` `144.5 MB` (`104.1` anon) | Linux `VmRSS` 含 ~30 MB 文件映射段；私堆压力应以 `RssAnon`/`cgAnon` 同看 |
| **`app.ts` 懒加载 `/mcp`（3 次中位数）** | `322.14 → 271.55 MB`（**`-50.59 MB`**） | `378.50 → 328.60 MB`（**`-49.90 MB` RSS / `-68.84 MB` anon**） | 双端一致最高 ROI 单点优化 |
| **3k 写 + `5×1.5 MiB` 解析（`1C/1G+2G swap`）** | `432 → 1,513 MB`，GC 后钉死 `1,655 MB` | 进程内：`cgPeak=1,024 MB`, **`swapPeak=153.7 MB`**, 回收 `464.3 MB`；**子进程 `job-parse.js`：API 稳住 `371.7 MB`, `swapPeak=0 MB`！** | 子进程隔离彻底根治主进程膨胀与 swap 抖动；但 `htmlComment` 因 `<!-- -->` 整篇 bailout 单子进程飙至 **`626.88 MB`**，**修 `parse-once.ts` 为 P3 硬门槛** |
| **`--smol` 单开 vs `DFG/FTL=0`** | `--smol` 单开无效（`545 MB`）；`DFG/FTL=0` 轻负载省 `78 MB` 但向量慢 `9.4–10.6×` | **`--smol` 单开（全速 JIT）：`rec 357.9 MB`（`-106.4 MB`）、`vec20k=20.89 ms (1.00×)`、`swapPeak=0`**；叠 `DFG/FTL=0` 降至 **`260.0 MB`（`216.1` anon）**，向量慢 `~9×` | **`micro` 默认启用 `bun --smol`（保留全速 JIT）**；`DFG/FTL=0` 仅作无向量场景显式 opt-in |
| **`CompactVectorIndex` vs Orama** | `5k×1536d`: `183.9 → 56.0 MB` (`3.28×`) · `50k×128d`: `558.4 → 100.0 MB` (`5.59×`) · 固定开销 `+1,584–1,622 B` | `5k×1536d`: `136.5 → 48.6 MB` (`2.81×`) · `50k×128d`: **`284.9 → 89.5 MB` (`3.18×`, `7.3×` 更快)** · `50k×1536d`: **`350.0 MB` (`+1,196 B`)** | **`vec.byteLength + 2048`** 双端均留安全边际；SQLite typed 扫描增量仅 `-0.6–+1.4 MB` |
| **16k 条目流式 ZIP** | 纯 `level:0` `+13.3–32.2 MB` | 纯 `level:0`: `62.5→64.37 MB`（**超 `64 MiB`!**）`+58 MB`；混合 `level:1`: **`60.29→15.88 MB` (`3.8×`)**, `623.5 ms`, **`+82.1 MB` RSS**（高频 flush+GC 无效） | 必须放入 **`job-export.js`** 短命子进程，退出即全还 OS |
| **剥离镜像与打包实测 Bug** | `worker-clean 0.145 MB / 37 MB`；`external: ["@shikijs/*"]` 崩 | `worker-clean 48.6 MB`、`job-pdf 73.5 MB`、`job-export 126.2 MB`（`shiki/langs/*`、`themes/*` 解析全绿）；**新抓 2 个 P0 阻断**：① `prune` 依赖 `zod` 在 `--filter` 下崩溃；② `gpt-tokenizer` 从 `apps/server` 解析报 `MISSING` | 两项均为 v4.0 必改项；`packages/db/drizzle` 裁剪后仍在，须随 `useInlineMigrations: true` 删除 |
| **Dual Binary & `oom_kill`** | 单体 `137/149 MB` vs 独立 `32.6/53.4 MB` | 单体 `140.6 MB` vs 独立 `42.9/63.5 MB`（省 `77–98 MB`）；`192m` cgroup 实测父存活、子 **`SIGKILL`**、`oom_kill=+1` | Desktop 确定采用双编译二进制 |

---

## 2. 已拍板硬决策与内存目标（SLO）

### 2.1 不可动摇的拍板决策

| 决策项 | 结论 |
| :--- | :--- |
| 默认 Token 计数策略 | `estimate`（全链路默认零加载 `cl100k_base`，省 `~75–82 MB`；仅显式 `bpe` 且运行时校验可加载时启用） |
| 短命子进程隔离范围 | **`PDF` + `>= 128 KiB` 非纯文本结构化文档 + `>= 2 MiB` 任意文档/大 FTS 分词（UTF-8 字节判定）+ 大 ZIP/DOCX/Garden 导出** |
| 最低正式支持档位 | **`2C/2G` 主力 + `1C/1G + 2g swap` 轻度**（Docker `memswap_limit` 为 RAM+swap 总量：`1g RAM + 2g swap` ⇒ `memswap_limit: 3g`） |
| 架构与代码原则 | 从现有整体链路出发一次性落地；**零补丁式代码、零永久 shim、零双写桥**；验证策略采用 **分层验真（Gate S0 先验高风险分叉，确定性浪费直接落真代码 A/B）** |

### 2.2 典型场景内存目标（已按 Linux cgroup v2 `Ubuntu 24.04 / Bun 1.3.14` 校准）

| 场景 | 现状（Linux cgroup v2） | 目标稳态（Linux `VmRSS` / `anon`） | 峰值 / 60s 回落 | 硬红线 | 推荐档位 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 空库冷启动（含 Web 静态） | `338–389 MB` (`293–343` anon) | `150–220 MB` (`110–180` anon) | `< 250 MB` | `< 280 MB` | `1C/1G + 2G swap` |
| 个人日常（3k–10k 文档，无高维向量） | `355–380 MB` | `200–280 MB` (`160–240` anon) | `< 350 MB` | `< 400 MB` | `1C/1G(swap)` / `2C/2G` |
| 重度 / 小团队（20k–50k，1536d 有界） | 可破 `2 GB+` | `450–680 MB` | `< 920 MB` | `< 1.05 GB` | `2C/4G`（团队 `4C/8G`） |
| 极端重压（1.5–2 MiB 写 / 50 MiB PDF / 64 MiB ZIP） | `cgPeak=1,024–1,163 MB`, `swap=154 MB` | API 稳态 `< 290 MB`, `swap=0` | API 峰 `< 380 MB`；整容器 `< 750 MB`（修 `parse-once` 后） | 零 OOM | `2C/2G`–`4G` |
| Split `inkade-worker` 单副本 | 启动 `161.5 MB` | 空闲 `45–75 MB` | 单任务峰 `< 320 MB`（`beginDrain()` 自回收） | `mem_limit 512M–1G` | `2C/4G`+ |

*注：Linux 上若仅靠 `/mcp` 懒加载（`-49.9 MB`）+ 摘除 `ai/docx/unpdf/shiki/orama`，冷启预计 `~220–260 MB`；欲压进 `150–200 MB`，P1/P2 后需视实测拆解 `types/audit.ts`（`17.5k fn`）与 `types/route-queries.ts`（`16.4k fn`）。*

**不退化底线**：严格守住 `scripts/bench-release-perf.ts`（`PERF_BUDGETS_MS`：`healthDuringWrite/Search P95 < 100ms`、`largeWrite P95 < 1.5s`、`largeSearch P95 < 500ms`、`concurrentNormalSearch P95 < 150ms`）；全功能保留；SQLite 单写者与 fail-closed Scope Pushdown 不妥协。

---

## 3. 分层验证策略与 Gate S0（先验 5 大分叉，再放行大规模改造）

为精确回答 **「是不是真因？是否真有用？对功能有无影响？」** 且避免无效的全量前置 POC，所有改造点分为三类：

- **A 类（Gate S0 · 5 个 Spike，已于 `Darwin arm64` 与 `Linux Ubuntu 24.04 / Kernel 6.8 / cgroup v2` 双端全部实测闭环）**：

| Spike | 裁定 | 双端实测结论与 v4.0 锁定修订 |
| :--- | :--- | :--- |
| **S1 · 模块图与按域懒加载** | **Conditional Go** | 仅懒加载 `mcp/http-handler.ts`：Darwin **`-50.59 MB`**、Linux **`-49.90 MB` RSS / `-68.84 MB` anon**；`core/src/index.ts` 摘 `bridges+mcp+sync` `-34.5% fn`；去 root `"shiki"` 减 `10.013 MB`；`validateContract` 工厂（500×5 字段）`-92% fn` |
| **S2 · 全链路工作负载 + `--smol` / `DFG/FTL=0`** | **Linux + Darwin 完成 · `GO`** | Linux `1C/1G+2G swap`：**进程内解析**撞满 `1,024 MB` 且 **`swapPeak=153.7 MB`**；**`job-parse.js` 子进程隔离**令 API 稳住 **`371.7 MB` / `swapPeak=0 MB`**；**Linux 单开 `--smol`（全速 JIT）**把回收 RSS 压至 `357.9 MB`（`vec20k=20.89 ms`, `1.00×`！）⇒ `micro` 默认改 **`bun --smol`（保留全速 JIT）**，`DFG/FTL=0` 降为无向量场景 opt-in |
| **S3 · `CompactVectorIndex` vs Orama** | **GO（公式 `+ 2048`）** | Linux `5k×1536d` `2.81×`、`50k×128d` **`3.18×` 且快 `7.3×`**（`89.5 MB / 0.84 ms`）、`50k×1536d` `350.0 MB / 2.24 ms`（`oh=+1,196–1,365 B`）；Darwin `+1,584–1,622 B` ⇒ 双端统一 **`vec.byteLength + 2048`** |
| **S4 · 5 独立入口 + 裁剪镜像 + 双二进制 + OOM** | **GO（附 2 项 P0 修正）** | Linux 剥离镜像 `shiki/langs/*`+`themes/*` 解析全绿（`job-export 126.2 MB`, `worker-clean 48.6 MB`, `job-pdf 73.5 MB`）；双二进制省 `77–98 MB`；`192m` cgroup 实测父存活、子 `SIGKILL`、`oom_kill=+1`；**新增必修**：`prune` 去 `zod` 依赖 + `gpt-tokenizer` 锚定 `packages/core` |
| **S5 · Token 估算器校准** | **GO（双角色拆分）** | 现行 `limit×3` 违规 `71/91`（`21.98%`，最高 `5.508×`）；**定案**：硬截断用 `computeUtf8ByteLength`（`0/81` 违规 / `100.00%`）；分块用 `practicalV2`（`287.6 MB/s`） |

- **B 类（确定性 Bug / 冗余拷贝，不写一次性 POC，直接小批落真代码 + 单测 A/B）**：`logger.ts` 拆 `db/hono`、`task-specs.ts` 拆纯元数据、`BlobProcessorError` 独立、`image-ocr.ts:169` 去 25 MiB 拷贝、`spaces.ts:604` + `document-transfer.ts:76,150` 去 3× 拷贝、`import-hub.ts` 去 85 MiB Base64 往返、`listAuthorizedVectorEntityKeys` + `kind` 过滤、`BoundedLruCache` 字节权重 + `CentroidLruCache` + `PublicSiteService`（含 `siteIndexCache` 去双存）、`SseHub` per-workspace 墓碑、`RemoteWorkerRunner.beginDrain()`、`useInlineMigrations: true`、修复 `parse-once.ts` 注释整篇 bailout 与 `computeUtf8ByteLength` 字节阈值。
- **C 类（等 A/B 完成后重测新基线再拍板）**：是否深拆 `packages/core/src/types/*.ts` 其余部分、DOM 引擎（`domino`/`linkedom`）去重、是否将 `feeds.ts` RSS 高亮迁入子进程。

---

## 4. 全局目标架构（v4.0 Final · Darwin + Linux cgroup v2 全量实证）

```mermaid
flowchart TB
  Client["Web / Mobile / CLI / ADE MCP"] --> Edge["Caddy / Nginx (关 SSE 缓冲)"]
  Edge --> API["dist/index.js (inkade-api · 零 unpdf / 零 Shiki 语法 / 零全量内联)"]

  subgraph Core["瘦身控制面 (目标 150-280 MB)"]
    API --> Profile["MemoryProfile (cgroup v2 + S2 实测 JIT 策略)"]
    API --> DomainLazy["按域懒加载: /mcp 动态 import · /sync 惰性 · validateContract 工厂"]
    API --> LazyMods["集中懒加载: ai-runtime / docx / shiki-core / clip-html"]
    API --> Token["TokenCounter (默认 estimate, Unicode 上界校准, 只读模式查询)"]
    API --> Vec["CompactVectorIndex (保留 536L 状态机, 单存 Float32Array, 滞回 degraded)"]
    API --> Caches["BoundedLruCache(带权重): Centroid + PublicSite + SseHub(per-ws 墓碑)"]
    API --> DB["SQLite WAL (主写者 + 显式 useInlineMigrations: true)"]
    API --> SnapDB["导出专用短命 readonly 连接 (WAL MVCC 点时间快照)"]
  end

  subgraph Stream["端到端流式 I/O"]
    API --> Blob["BlobObjectStore (putIfAbsentStream / 增量 SHA / prepareLocalReadPath)"]
    API --> Zip["混合流式 ZIP (二进制 level:0 + 文本 level:1, 异步 FileSink, 5 因子清单)"]
  end

  subgraph Compute["5 独立隔离入口 (零相互污染, 子进程退出 100% 归还 OS)"]
    API --> Runner["ComputeJobRunner (排队/执行分离 + AbortSignal + 剥离 BUN_JSC_*)"]
    Runner --> JPdf["dist/job-pdf.js (仅 unpdf)"]
    Runner --> JParse["dist/job-parse.js (>=128KiB 结构化 / >=2MiB 任意 UTF-8 + FTS + embedLocal)"]
    Runner --> JExport["dist/job-export.js (DOCX / Garden Shiki / 大压缩 ZIP)"]
    API -.->|split 模式| Worker["dist/worker.js (worker-safe + task-kinds-pure + beginDrain)"]
  end

  JPdf --> Staging["dataDir/compute-staging (0700/0600 · O_NOFOLLOW · fd:3 信封)"]
  JParse --> Staging
  JExport --> Staging
```

### 4.1 5 个独立构建入口 + 双编译 Sidecar（彻底解决 P0-2 / P1-3 / P1-4）

放弃将 `unpdf`/`docx`/`shiki` 焊死进一个 `7–14.7 MB` 单体 `compute-job.js` 的设计，改用 **5 个严格隔离的独立 Docker 入口**（`Bun.build({ target: "bun", splitting: false })`）：

| 入口产物 | 源入口 | 允许/禁止边界（metafile 门禁断言模块路径） | external 策略（Docker） |
| :--- | :--- | :--- | :--- |
| `dist/index.js` | `apps/server/src/index.ts`（显式导出 `startServer()`） | HTTP/Auth/SQLite/流式；**禁含 `unpdf`、`shiki/langs/*`、`shiki/themes/*`、`job-*`、`@orama/orama`** | `["shiki/langs/*", "shiki/themes/*", "gpt-tokenizer", "gpt-tokenizer/*"]` |
| `dist/worker.js` | `apps/server/src/worker.ts` | split 远程计算（动态 `import("./pdf-extract.js")`）；**禁含 `@inkade/db`、`hono`、`drizzle-orm`、`zod`、`docx`、`shiki`** | `[]`（独立打包 `pdf-extract` 或拆小入口） |
| `dist/job-pdf.js` | `apps/server/src/compute/job-pdf.ts` | 仅 `unpdf` + 最小纯契约；**禁含 `docx`、`shiki`、`zod`、`@inkade/db`** | `[]` |
| `dist/job-parse.js` | `apps/server/src/compute/job-parse.ts` | `compute-lite`（零 `zod`）+ `rag.ts`（`embedLocal`）；**禁含 `unpdf`、`docx`、`shiki`、`zod`** | `[]` |
| `dist/job-export.js` | `apps/server/src/compute/job-export.ts` | `docx`（脱钩 core 根桶）+ 共享 `shiki/core` + `fflate`；**禁含 `unpdf`、`@inkade/db`** | `["shiki/langs/*", "shiki/themes/*"]` |

**硬性打包规则**：
1. **绝不外置 `@shikijs/*`**（探针证实未 hoist 会生成顶层 `import "@shikijs/core"` 直接崩在 `noop`/`pdf`！）。仅外置 **`shiki/langs/*` 与 `shiki/themes/*`**，统一通过 `shiki/langs/<lang>.mjs`、`shiki/themes/<theme>.mjs` 加载（复用从 `packages/editor/src/core/shiki-highlighter.ts` 抽取的共享纯 `shiki/core` + `createJavaScriptRegexEngine` 模块，改造 `garden-export/markdown-render.ts` 去掉 `"shiki"` 根导入与 core 根桶导入）。
2. **`gpt-tokenizer` 与 `prune-docker-runner-modules.ts`（Linux 实测 P0 修正）**：Docker 显式 `external: ["gpt-tokenizer", "gpt-tokenizer/*"]`（`index.js` 降 `1.52–1.60 MB`）。**Linux 裁剪镜像实测抓出两项阻断**：(a) `bun install --production --filter '@inkade/server'` 后 `/app/node_modules/` 仅含 `.bun`（无 hoist `zod`），故 **`prune-docker-runner-modules.ts` 必须重写为零第三方依赖**（纯 TS 校验）并由 `dist/external-manifest.json` 驱动（同时删去无用的 `packages/db/drizzle/`）；(b) `gpt-tokenizer/encoding/cl100k_base` 仅存在于 `/app/packages/core/node_modules`，从 `/app/apps/server` 解析报 `MISSING`，故须通过 `createRequire(join(corePkgRoot, "package.json"))` 锚定或显式在 `apps/server/package.json` 声明并通过 `external-manifest.json` 保留（同时在剥离镜像 CI 中跑 `bpe` 模式冒烟）。Desktop Sidecar 按目标内嵌 `gpt-tokenizer`，Shiki 语法按优先白名单裁剪内嵌。
3. **Desktop Sidecar 架构（Gate S0 S4 Pivot → 双编译小二进制）**：S4 实测单二进制 `sidecar-main`（`88.91 MB`）在子进程模式下仍支付 **`+96–104 MB` 额外 RSS**（`parseNoop 136.97 MB`、`pdfExtract 149.27 MB`，且 `sidecarPdfNoop` 出现 `code=1`），而独立编译的轻量化计算二进制（`62.77 MB`）仅 **`noop 32.63 MB` / `pdfExtract 53.39 MB`**。故 Desktop 改为 **双编译二进制：`inkade-sidecar`（HTTP/DB 主服务，导出 `startServer()`）+ `inkade-compute`（独立计算入口，按 `process.argv[2]` 分发 `pdf`/`parse`/`export`）**；同步更新 `scripts/build-sidecar.ts:32,107-108,535-545` 替换旧 `LARGE_DOC_WORKER_ENTRY` 与 stderr 断言；各 job 模块保留 `runXxxJob(args)` 与 `if (import.meta.main)` 供 Docker 5 入口直跑。
4. **显式 inline 迁移**：在 `apps/server/src/index.ts:122-135` `resolveStandardServerAppOptions` 显式传 `useInlineMigrations: true`（与 Sidecar 一致，不再依赖打包后 `DEFAULT_MIGRATIONS_FOLDER` 不存在的隐式回退）；同步更新 `docs/DEPLOYMENT.md:222`、`packages/db/src/migrations-inline.test.ts:865` 边界说明，Docker runner 不再保留不可达的 `packages/db/drizzle/`。
5. **通信通道隔绝第三方 `stdout` 噪声**：实测 `unpdf` 会直接打印 `Warning: Indexing all PDF objects`；子进程终态信封改用 **`fd:3`（或 `<jobId>.envelope.json` 文件）** 传输，绝不解析原始 `stdout`。

### 4.2 `@inkade/core` 按域切断 + 惰性加载（替代逐字段 `lazySchema`，解决 P0-1 / P1-1 / P1-8）

1. **不做破坏全仓的逐字段 `lazySchema` 重写**！改用三层低破坏、高收益方案（先过 Spike S1）：
   - **层 1（最大 ROI）**：
     - **复用现有 `@inkade/core/worker-safe`**（已有 30 消费者与 3 处治理测试守护，**不**另建重复的 `fts-lite.ts`！只需将 `computeUtf8ByteLength` 从 `chunking.ts:68` 移到纯模块并由 `worker-safe` 导出）。
     - 新增 `@inkade/core/compute-lite`（含 `parseDocumentOnce`、`isPlainProseWithoutMarkdownSyntax`、`chunkEntityContent` 仅 `estimate`）：**必须把 `chunking.ts:26` 的 `DOCUMENT_KINDS` 改为从 `domain-constants-pure.ts` 导入**（消除 `types/common.ts:1` 的 Zod 泄露！），并在 `pure-subpaths.test.ts` 中加入闭包断言（零 `zod`/`unpdf`/`gpt-tokenizer`/`chrono-node`/`rrule-temporal`/`temporal-polyfill`/DOM；诚实注明含 `remark`/`unified`/`yaml`）。
     - 拆分 `packages/core/src/task-schedule-pure.ts`（含 `normalizeTaskRecurrenceRruleBody` 与全部纯类型）保留在根桶，仅将依赖 `chrono-node`/`rrule-temporal`/`temporal-polyfill` 的运行时解析函数迁至 **`@inkade/core/schedule-runtime`**；同步在 `packages/db/.../task-ops.ts:11,88`、`apps/server/src/services/calendar-service.ts:1`、`calendar-service-ics.ts:1-2` 改为调用点动态 `import()`（完整跨包调用清单见 §5）。
     - 从 `packages/core/src/index.ts` 摘除服务端不用的 `embed-bridge`、`mobile-bridge` 值导出（或改为独立子入口）。
     - 服务端通过 codemod 分域迁移高频纯常量/类型导入（`412` 处根桶导入优先迁 `worker-safe`/`pure`/`domain-constants-pure`）。
   - **层 2（MCP / Sync / 路由懒构建，保留原始 `z.object` 契约）**：
     - `apps/server/src/app-routes.ts:19` 对 `/mcp` 改为首次请求动态 `import("./mcp/http-handler.ts")`；`packages/core/src/mcp/tools` 改为 `getToolDefinitions()` 按需构造（`check:mcp-ssot` 仍全量审计，**不破坏 `z.infer`、`.shape`、`toJSONSchema` 与 `contract-parity`**）。
     - `/sync/*` 路由首次请求动态加载 sync schema 模块。
     - `validateContract*` 扩展支持 `() => z.ZodType` 工厂（首次命中该端点时才构造校验器，原始 `z.object` 仍可供 `.extend()`/`z.infer` 使用）。
   - **层 3（视 P1/P2 Linux 实测按需推进）**：仅当 P1+P2 后 Linux 启动 RSS 仍高于 `150–220 MB` 目标（`110–180 MB` anon），才针对最大的 `types/audit.ts`（`17.5k fn`）、`types/route-queries.ts`（`16.4k fn`）做透明 Proxy 或分离。

### 4.3 `ComputeJobRunner` 与确定性阈值分派（解决 P0-2 / P1-5 / P1-7 / P1-12）

**彻底删除「128 KiB–2 MiB 主线程合作式让步」的不实假设！**

| 判定条件（**一律用 `computeUtf8ByteLength` 字节数，严禁 `.length`**） | 执行载体 |
| :--- | :--- |
| `< 128 KiB` UTF-8 文本解析/分块/FTS | 主线程 |
| `>= 128 KiB` UTF-8 非纯文本结构化文档（parse/chunk/FTS） | **短命子进程 `job-parse.js`** |
| `>= 2 MiB` UTF-8 **任意文档（含纯文本/`no-space`/CJK）与大 FTS 分词** | **短命子进程 `job-parse.js`** |
| 全部 PDF（`blob_extract_pdf`） | **短命子进程 `job-pdf.js`**（经 `BlobObjectStore.prepareLocalReadPath` 交接） |
| 混合压缩 Workspace ZIP（大文本）、DOCX（`>= 1 MiB` 或多图）、Garden ZIP | **短命子进程 `job-export.js`** |
| `< 1 MiB` 纯文本 DOCX / 小范围导出 | 主进程懒加载 `docx`（受导出并发门控 `1`） |
| Split `inkade-worker`（`remote`） | 进程内执行（**仅此一套回收机制**：`RemoteWorkerRunner.beginDrain()` + `INKADE_WORKER_MAX_RSS_MB`；`extractPdf` 透传 `signal`；`fetchBlob` 流式落盘 `/tmp` staging 或明确 50 MiB 预算与 `mem_limit` 余量） |

**同步调用链与生命周期闭环**：
1. **迁移全部 13 个直接 `parseDocumentOnceCached`/`parseDocumentOnce` 调用点**（`document/create.ts:48`、`write-validation.ts:38,86,311`、`pre-write-guards.ts:144,287`、`prose-tree/document-create.ts:230`、`document-update-plan.ts:253`、`object/tag-doc-mutation.ts:238`、`sync/sync-push-document.ts:489`、`sync-push-document-merge.ts:140,332`、`import/commit/commands.ts:370`、`wikilink-rebind.ts:101`、`release-probes/input-boundary.ts:327`）及 **`packages/db/.../helpers/fts.ts:166,495`**：统一在 `CommandPipeline.prepare` 异步阶段调 `ComputeJobRunner`，将 `options.parsedDocument` 与 `precomputedTokens` 传入同步 repo（禁止在 SQLite 事务内解析大文档；`tag-doc-mutation` 批处理改异步预解析分批提交）。
2. **`job-parse.js` JSONL 结果与 `embedLocal` 契约**：大文档解析/分块/本地向量统一流式写出 JSONL（每行 1 个 chunk Draft + 可选 `Float32` Base64 本地向量，或二进制 `.f32` 伴随文件），主进程按批（每批 `64` 条或 `256 KiB`）读取写入 SQLite 后释放，保留 `index-helpers.ts:302-320` 的 **stale-write guard #1/#2**。
3. **排队/执行超时分离 + `AbortSignal` + 租约丢失 abort + 停机保证**：
   - `LocalJobLoop` 移除包裹 `runtime.run` 的外层 `withTaskDeadline` `Promise.race`；排队等待期间维持心跳，执行超时从 `Bun.spawn` 开始计；队列繁忙返 `COMPUTE_BUSY` 退避重排（不烧 `attempts`）；`export` 设为低优先级。
   - `startLeaseHeartbeat` 在 `renewed === false` 时立即 `abort` 子进程（`SIGTERM` → 2s → `SIGKILL`）。
   - `app-lifecycle.ts` 的 `shutdown()` 用 `try/finally` 确保 **`computeJobRunner.beginShutdown()` 完成杀进程并清理 staging 后才允许 `teardown()` 关闭 SQLite**（同步调整 `graceMs` 对齐 kill 窗口）。
4. **`BUN_JSC_*` 子进程隔离**：`ComputeJobRunner` **显式剥离 `BUN_JSC_useDFGJIT` / `BUN_JSC_useFTLJIT` / `BUN_JSC_useJIT`**，让短命子进程始终全速 JIT（完即退出归还 OS，避免解析慢 2.9× 触发超时！）。
5. **跨平台 OOM 与 staging 安全**：按 `signalCode === "SIGKILL"` / exit `137` / Windows 异常码 + `peakRssMb` 分类（维持 `nonRetryableExtractionCode` 语义）；`compute-staging/` 目录 `0700`、文件 `0600`、`cwd` 隔离、`O_NOFOLLOW` + `realpath` 校验、单任务/总目录配额与可用磁盘预检、启动期单写者清空前代残留（记录耗时与脱敏告警）。明确威胁模型：剥 env 防误读密钥与 DB，非 OS namespace 沙箱。
6. **修 `parse-once.ts` 整篇 bailout + 强限子进程并发（Linux 实测 P0）**：Linux `1C/1G+2G swap` 实测 `htmlComment`（`<!-- -->` 触发整篇 bailout，36k wikilinks）单跑子进程即飙至 **`626.88 MB` RSS**（容器 `cgPeak=970.67 MB`），`linkRef` 达 **`447.98 MB`**；必须修复 `parse-once.ts` 局部切分并新增 `linkRef` 预拆分（压回 `~160–200 MB`），**`ComputeJobRunner` 在 `micro`/`standard` 档位强限并发 `= 1`**；`bench:release-perf` 新增 5 份 `1.5 MiB` 结构化 fixture。

### 4.4 `CompactVectorIndex`（完整移植状态机，取代 `@orama/orama`，解决 P0-3 / P1-2 / P1-10 / P2-2 / P2-3）

1. **完整移植 `OramaIndexService`（536 行）全部并发/安全语义**：保留 `opTail`/`rebuildTail`/`activeRebuildBuffers` 回放、`entityChunkIds`↔`chunkIdToEntityKey` 双向映射、`detachConflictingChunkOwners`、重复 chunk ID 恢复、跨维度/跨 model slot 驱逐、`upsertEntityEntriesIfActive`、全局 `enforceGlobalBudget` LRU、搜索期读**不可变 `bucket` 快照**（`yield` 时校验 epoch/不原地改数组，避免暴露半更新态）、零/NaN `magnitude` 防护、`limit` `[1,100]`、余弦阈值 `>= 0.01`、同分稳定排序、空授权集 fail-closed；将现有 **9 个测试（577 行）** 逐一移植为 `compact-vector-index.test.ts` + golden parity 测试。
2. **对齐与防钉死 `decodeFloat32TypedVector`**：`mappers/entities.ts:78-86` 新增 `decodeFloat32TypedVector()`，**必须拷入独立且 `byteLength` 恰好等于向量长度的新 `ArrayBuffer`**（仅当 `byteOffset % 4 === 0 && raw.byteLength === raw.buffer.byteLength` 时才允许零拷贝），同时杜绝 `RangeError` 与钉死 SQLite Slab。
3. **校准预算与 `overBudgetDegraded` 状态机**：
   - **双端实测校准公式**：默认估算 **`vec.byteLength + 2048` B/chunk**（Darwin `50k` 固定开销 `+1,584–1,622 B`，Linux `50k` `+1,196–1,365 B`，`+2048` 双端均留安全边际），计入**全局所有 slot + staging + tags/字符串**。
   - 预水合 SQL `SELECT COUNT(*)` **严格匹配**水合过滤（`ec.trashed_at IS NULL`、`er.trashed_at IS NULL`、visibility/non-system、`dimensions === activeDimensions`）。
   - `overBudgetDegraded` 按 `(workspace, model, dim)` 绑定；**重置条件**：`clearAll`、切换模型、显式 `reindex`、或删除文档跌破 **75% 滞回水位**；degraded 期间写入/删除只落 SQLite。
4. **全路径去全量 `number[]` 解码**：
   - `rag-index-ops.ts` 新增 **`listAuthorizedVectorEntityKeys`**（零 `vector_blob` 读取/解码）替换 `chunk-query.ts:31-56`；
   - 新增 **`listEntityChunkVectorsTyped`**（keyset 分页、`Float32Array`、补全缺失的 **`kind` 过滤**），同时服务 **SQLite 降级扫描**（复用单次扫描、自适应批次 `yield`、`AbortSignal`、并发门控、RRF `chunkId` 合并）、**`semantic-search-service.ts:515-570`（`getRelatedDocuments`）** 与 **`graph-service.ts:780-830`**。
5. **全仓 37 处 Orama 引用同步清理**：含 `services/index.ts:29`、`service-contracts.ts:132`、`document/types.ts:84`、`semantic/types.ts`、`release-probes/session-trash.ts:246-267`、`scripts/run-mutation-tests.ts:255`、9 个测试文件、Web `useIntelligenceSettings.ts:131`（`"orama-hybrid"` → 统一引擎标识）、`descriptors.ts:193`、`packages/i18n/src/locales/{zh-CN,en-US}/settings.ts` 及对应 UI 测试。

### 4.5 端到端流式导出/导入/上传 + 缓存权重 + Token 校准（解决 P0-3 / P1-6 / P1-7 / P1-11 / P2-1 / P2-4 / P2-6）

1. **三阶段混合流式导出（修 `level: 0` 预算矛盾与一致性）**：
   - **真 MVCC 快照（Phase 0）**：在 SQLite WAL 模式下打开一条**专用短命 `readonly` 连接**（`new Database(dbPath, { readonly: true })` + `BEGIN;`，**绝不阻塞主写者，绝不跨 `await` 持写者事务，彻底消除 `updatedAt` 游标漂移/漏导/重导！**），按 keyset 写出明确 schema 的 `compute-staging/<jobId>/manifest.jsonl`（含版本/内容元数据与授权过滤结果）后立即 `close()`。`dbSchemaJournalIdx` 经 `req.json` 传给子进程。
   - **混合压缩 + 异步写入**：不可压缩二进制附件（PNG/JPEG/PDF/ZIP/MP4/WebP）走 `ZipPassThrough`（`level: 0`）；可压缩文本（`.md`/`.json`/`.html`/`.xml`）走 **`ZipDeflate({ level: 1 })`**，保护 `IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES = 64 MiB` 与 `TOTAL_BYTES = 128 MiB`（`16,000` 条目预算）；使用**异步 `FileSink` / 有界队列**（禁同步 `writeSync` 阻塞；Bun 中 `sink.end()` 返回 `number | Promise<number>`，须用 `Promise.resolve(sink.end())`）。**Linux 实测 16k 条目 `60.29→15.88 MB`（`623.5 ms`）但固有留存 `+82.11 MB` RSS（高频 flush+GC 无效），因此大导出必须运行在 `job-export.js` 短命子进程，退出即全还 OS**。
   - **三阶段顺序**：Phase 1 流式写入附件与独立对象 blob（S3 逐份暂存即删，边读边校验 SHA-256，并发删记 `missingAttachments` → `partial`）产出 `entryByAttachmentId` → Phase 2 逐行重读 `manifest.jsonl` 重写 `./_attachments/...` 链接写入 `.md`/`_inkade/*.json`/`attachments.json`/`objects.json`（读完即 `unlink` `manifest.jsonl`）→ Phase 3 汇总全部 **5 项 `completeness` 因子**写 `warnings.json` 与 `backup-manifest.json` 收尾 Central Directory。
   - **统一流式响应 helper**：消除 **`routes/v1/document-transfer.ts:76-77,150-151`** 与 **`routes/v1/spaces.ts:604-605`** 两处 3× 拷贝（`ReadableStream` + `statSync` `Content-Length` + `cancel()`/错误幂等 `close`/`unlink`）。
   - **Garden `export_heavy` 与 RSS `feeds.ts:183`**：Garden ZIP 逐篇串行写出至 staging（去 `Promise.all`）并传路径表给 `job-export.js`；RSS `feed.xml` 在主进程仅使用受限白名单语言（或无高亮纯代码块回退），避免冷请求拉起 `587 ms` Shiki 与语法驻留。
2. **流式上传/导入与 `BlobObjectStore` 契约**：
   - `BlobObjectStore` 新增 `putIfAbsentStream`（local 原子 rename；`s3-object-store.ts` 基于 `aws4fetch` 通过有界临时盘或 S3 Multipart 实现，**不假设 1 行可改**）与内部 `prepareLocalReadPath`；`AttachmentService` 新增增量 SHA-256 `uploadStream`/`downloadStream`（兼容 `Idempotency-Key`）。
   - **`import-hub.ts:52-84`** multipart 路径彻底删除 `Buffer.from(bytes).toString("base64")` → `decodeStrictBase64` 往返；编写并单测无新依赖的流式 multipart 解析状态机（处理 boundary/字段/文件大小/畸形/中断取消）覆盖 `attachments`、`pdf`、`document-transfer`、`import-hub`、`audio-ingest`；评估 `safeUnzipEntries` 逐 entry 落盘；JSON `contentBase64` 明确收紧小载荷上限（不虚构 `JSON.parse` 之上流式 Base64）。
   - 删除 `blob/image-ocr.ts:169-170` 二次 `Uint8Array` 拷贝；修正 `routes/http-body-limit.ts:13` 过时注释。
3. **集中懒加载 `ai-runtime.ts` 与 `clip-html-parser.ts`**：
   - `ai-runtime.ts` 一次性收敛全 6 处 `ai` / `@ai-sdk/*` 静态导入（`ai-provider-factory.ts`、`lib/ai-stream.ts`、`blob/image-ocr.ts`、`briefing/commands.ts`、`pdf-service.ts`、`semantic/embedding-providers.ts`）。
   - `lib/docx/index.ts`（去 core 根桶值导入）、`lib/clip-html-parser.ts`（异步化影响 `import/parsers/html.ts`、`ingest/feed-parser.ts`、`clipper-service.ts`）、`blob/processor-registry.ts:206`（摘除静态 `createPdfProcessor`）全量改造；`logger.ts` 拆分出 `http-logger-middleware.ts` 与零依赖 `isTestRuntime()`；`task-specs.ts` 拆出 `task-kinds-pure.ts`；`BlobProcessorError` 移出 `processor-types.ts`。
4. **Token 保守上界估算器（S5 校准，修复 P1-7 / P1-9）**：
   - 抽离 `packages/core/src/token-counting.ts`；`chunkEntityContent` 默认改为 `"estimate"`（记录 chunker 版本以标识存量差异）；`getTokenCountingMode()` 纯只读返回 `effectiveMode`（显式 `bpe` 不可加载时 fail-closed 拒启动；提供测试重置 seam）；修复 `MAX_BPE_COUNT_INPUT_CHARS = 16_384`（`bpe` 模式下改为分段精确编码或显式记录回退）。
   - **双角色估算契约（Gate S0 S5 定案）**：(a) **`truncateToTokenBudget`（`estimate` 模式）**使用 **`computeUtf8ByteLength(text)` 字节硬上界 + 代理对安全二分**（利用 `cl100k_base` 含全部 256 单字节 token 的数学性质，**held-out 全语料 `0/81` 违规 / `100.00%` 保证**，包括生僻 CJK Ext-B、Emoji ZWJ 与随机 ASCII 乱码，avg `util=44.3%`）；(b) **`chunkEntityContent`（`estimate` 模式）**使用 **`practicalV2` 轻量分类估算**（`287.6 MB/s`，真实英文/中文/混合/JSON/TS/SQL 均值 `1.05–1.60×`，避免过度切碎 520-token 分块）。若需严格 `<= 1.6×` 英文利用率且零越界，须显式开启 `bpe` 模式。
5. **缓存权重与 `SseHub` per-workspace 墓碑（修复 P1-11 / P2-6）**：
   - 扩展 `apps/server/src/lib/bounded-cache.ts` 支持 `maxTotalWeight`/`measureWeight`（+单测），接入 `CentroidLruCache`（`Float32Array` + 共享字节池）与 `PublicSiteService`（**`siteIndexCache` 与 `siteDocCache` 同步去除 `payload` + `jsonBody` 双存**）。
   - **`SseHub.buffers`**：加 `maxWorkspaces` 与空闲驱逐，使用 **per-workspace 有界墓碑表** `Map<WorkspaceId, number>`（记录被驱逐工作区的 `evictedThroughSeq`，**禁止单个全局 watermark 误伤其他健康工作区！**），`revokeWorkspaceSubscribers` 删除工作区时清理对应墓碑。
   - `SyncBlobStore.principalUsage`、`SyncPushService.lastPrunedAtByWorkspace` 加容量/TTL；`SyncPullService.{bootstrapCache,cvrPlanCache}` 已有 `MAX_CACHED_PLANS=32, TTL=15m`（`pull/types.ts:29-30`）保留不动；`lastTouchedByTokenId`（`principal.ts:85-88` 已有 1,000 FIFO）与 `SyncChecksumsService`（10k）保留不动。
   - `compress-middleware.ts` 缺失 `Content-Length` 时用有界 reader（`maxBytes + 1`）回退透传（处理 `cancel()`、清理错头、避免双峰拼接）；`sync-push-service.ts:250` 透传 `rawWireBytes`；诊断面监控 `sync-blob-store.ts:672` `readAssembledUtf8`。

### 4.6 `MemoryProfile` 与可观测性

沿用单一真源 `apps/server/src/lib/memory-profile.ts`（`auto|micro|standard|large`，cgroup v2 → v1 → `os.totalmem()`；显式参数 > `MemoryProfile` > `INKADE_SQLITE_CACHE_KB` > 默认值；测试环境注入确定性 profile；`soft_heap_limit` 仅主连接启动设置一次且仅约束 SQLite C 堆）。**Linux cgroup v2 实测裁定**：**`micro` 默认启动 `bun --smol` 且保留全速 JIT**（Linux 实测回收后 `357.9 MB`、`vec20k=20.89 ms (1.00×)`、`swapPeak=0`）；**`BUN_JSC_useDFGJIT=0 BUN_JSC_useFTLJIT=0` 仅作显式 opt-in**（如 `INKADE_LOW_MEM_NO_TIERED_JIT=1`，供无大向量检索的极低内存节点将回收态压至 `~260 MB`）。

诊断面暴露：`memoryProfile`、`detectedLimitBytes`、`rss/heapUsed/external/arrayBuffers`、`tokenCounterMode`、`vectorIndex { slots, chunks, estBytes, maxBytes, degradedCount, degradedReasons }`、`centroidCacheBytes`、`publicSiteCacheBytes`、`sse { workspaces, subscribers, tombstones }`、`subprocess { active, queueDepth, kills, last5PeaksMb }`、`computeStaging { bytes, files, lastCleanupAt, lastCleanupMs }`、`syncCaches` 大小。

---

## 5. 全链路文件与门禁变更矩阵（精确核对）

| 领域 | 新增 / 改造文件 | 同步删除 / 测试 / 门禁 |
| :--- | :--- | :--- |
| `packages/core` | `token-counting.ts`、`compute-lite.ts`、`task-schedule-pure.ts`、`schedule-runtime.ts`、`worker-safe.ts`（扩 `computeUtf8ByteLength`，**不重复建 `fts-lite.ts`**）、`chunking.ts`（默认 `estimate`、`DOCUMENT_KINDS` 改引 `domain-constants-pure.ts`、修 `16_384`）、`markdown/parse-once.ts`（修 `<!-- -->` bailout）、`guidance.ts`、`context-packs.ts`、`index.ts`、`mcp/tools/*`（按需构造）、`package.json` | 全仓 Token 迁移与测试：`entity-schema-discover.ts`、`guidance-service.ts`、`services/ask/retrieval.ts`、`services/context-pack/{collect,render-adhoc}.ts`、`lib/context-pack-assembler.ts`、`chunking-ingest.test.ts:87`、`chunking-estimate.test.ts`、`guidance.test.ts`、`sync-core.test.ts`、`context-pack-chunking.test.ts`、`context-pack-assembler.test.ts`、`domain-algorithms.property.test.ts`、`rag-ask-connect.test.ts`、`context-pack-render-adhoc.test.ts`、`packages/sdk/src/resources/context-packs.test.ts`、`pure-subpaths.test.ts`、`errors.test.ts`、`local-codecs-pure.test.ts` |
| `schedule-runtime` 跨包调用方 | `packages/db/src/repositories/sqlite/stores/work/task-ops.ts:11,88`、`packages/db/src/tasks-repository.test.ts`、`apps/server/src/application/pre-write-guards.ts`、`services/task/{mutations,recurrence,types}.ts`、`services/calendar-service.ts`、`calendar-service-ics.ts`、`calendar-ics-export.ts`、`apps/web/src/components/QuickCaptureFormFields.tsx`、`apps/web/src/features/tasks/{components/TaskAttributeFields.tsx,composer/task-composer-intent.ts,composer/useTaskComposerState.ts,useAgendaEventProjection.ts}`、`apps/mobile/src/features/tasks/{TaskCreateSheet.tsx,task-quick-syntax.ts}` | `tasks-quick-syntax-parity.test.ts`、`tasks-recurrence.test.ts`、`tasks-board-and-agenda.test.tsx`、`tasks-components-interactions.test.tsx`、`packages/core/src/{frontmatter-artifact-url.property,task-recurrence,task-recurrence-preview,tasks}.test.ts` |
| `packages/db` | `client.ts`（`tempStore`、`softHeapLimitBytes`）、`mappers/entities.ts`（独立拷贝 `decodeFloat32TypedVector`）、`stores/search-rag/rag-index-ops.ts`（`listAuthorizedVectorEntityKeys` + `listEntityChunkVectorsTyped` + `kind` 过滤）、`helpers/fts.ts:166,495`（预分词透传）、`stores/prose-tree/{document-create,document-update-plan}.ts`、`stores/object/tag-doc-mutation.ts` | 零 Drizzle 迁移修改；更新 `client-wal-config.test.ts`、`app-wal-checkpoint.test.ts`、`migrations-inline.test.ts:865` 边界说明 |
| `packages/editor` & `packages/i18n` | 抽取共享纯 `shiki/core` + JS regex 加载器（复用 `shiki-highlighter.ts`）；`packages/i18n/src/locales/{zh-CN,en-US}/settings.ts` 同步引擎文案 | `useIntelligenceSettings.ts:131`、`descriptors.ts:193`、`registry-descriptors.test.ts:131`、`useIntelligenceSettings.test.tsx:365` |
| `apps/server` 引导 / 日志 / 缓存 | `index.ts`（导出 `startServer` + `resolveStandardServerAppOptions` 显式 `useInlineMigrations: true`）、`services/compute/job-entry.ts`（供 `inkade-compute` 独立编译）、`logger.ts` + `http-logger-middleware.ts`、`lib/memory-profile.ts`、`lib/bounded-cache.ts`（权重 LRU + 单测）、`app.ts`、`app-routes.ts`（`/mcp` + `/sync` 懒加载）、`app-lifecycle.ts`（`try/finally` `beginShutdown`）、`worker.ts`（`worker-safe` + `task-kinds-pure` + 动态 `pdf-extract`） | `realtime/sse-hub.ts`（per-workspace 墓碑）、`services/public-site-service.ts` + `public-site/{types,feeds}.ts`（双桶去双存 + RSS 策略）、`services/sync/{sync-blob-store,sync-push-service}.ts`（`principalUsage`、`lastPrunedAtByWorkspace`、`rawWireBytes`、`:672` 监控） |
| `apps/server` 计算面（删 23 处 `LargeDocWorker`） | `services/compute/{compute-job-runner,job-entry,job-pdf,job-parse,job-export,job-protocol}.ts`、`services/worker/{task-kinds-pure,task-specs,task-executors,local-job-loop,remote-worker-runner,remote-worker-client}.ts`、`services/blob/{processor-errors,processor-types,pdf-extract,processor-registry}.ts` | **删除** `large-doc-worker.ts` / `large-doc-worker-entry.ts`；全量迁移：`app-lifecycle.ts`、`create-services.ts`、`service-contracts.ts`、`document-service.ts`、`document/{create,write-validation,patch-section,revisions,types}.ts`、`application/pre-write-guards.ts`、`fts-index-job-runner.ts`、`semantic-search-service.ts`、`semantic/{index-helpers,types}.ts`、`sync/{sync-push-commands,sync-push-entity-types,sync-push-document,sync-push-document-merge}.ts`、`import/commit/commands.ts`、`wikilink-rebind.ts`、`mcp/handlers/{docs-packs,tool-command}.ts`、`routes/v1/documents.ts`、`release-probes/input-boundary.ts`、`scripts/lib/bench-release-perf-runtime.ts:64,87` |
| `apps/server` 向量（删 37 处 Orama） | `services/semantic/compact-vector-index.ts`、`semantic/{chunk-query,index-helpers,search-exec,search-helpers,centroid-cache,types}.ts`、`semantic-search-service.ts:515-570`、`graph-service.ts:780-830` | **删除** `orama-index-service.ts`、`semantic/orama-schema.ts`、`@orama/orama` 依赖；迁移：`services/index.ts:29`、`service-contracts.ts:132`、`document/lifecycle.ts:244`、`document/types.ts:84`、`release-probes/session-trash.ts:246-267`、`orama-index-service.test.ts`（移植 9 测试为 `compact-vector-index.test.ts`）、`orama-vector-only.test.ts`、`search-exec.test.ts`、`lifecycle-post-commit.test.ts`、`trash-generation.test.ts`、`scale-indexing-wake.test.ts`、`search-graph-bounds.test.ts`、`server-contracts-and-lifecycle.test.ts:337` |
| `apps/server` 懒加载与流式 I/O | `lib/ai-runtime.ts`（收敛 6 处 `ai`）、`lib/docx/index.ts`、`lib/garden-export/{index,markdown-render}.ts`、`lib/clip-html-parser.ts`、`services/export-service.ts`、`services/export/{standalone-objects,tasks-and-relations}.ts`、`services/attachment-service.ts`、`services/blob/{object-store,s3-object-store,image-ocr}.ts`、`routes/http-io.ts`、`routes/http-body-limit.ts`、`routes/v1/{document-transfer,spaces,import-hub,attachments,pdf,audio-ingest}.ts`、`lib/compress-middleware.ts`、`services/import/parsers/obsidian.ts:29`、`services/ingest/feed-parser.ts`、`services/clipper-service.ts` | 共享临时文件流式响应 helper（消除 `document-transfer.ts` & `spaces.ts:604` 3× 拷贝）；`import-hub` 去 Base64 往返；`image-ocr:169` 去二次拷贝 |
| 构建 / 容器 / 门禁 | `scripts/build-server.ts`（5 入口 + `external-manifest.json`）、`scripts/bench-memory-docker.ts`、`scripts/build-sidecar.ts:32,107-108,535-545`、`scripts/prune-docker-runner-modules.ts`、`scripts/check-artifacts.ts:596`、`Dockerfile`、`docker-compose.yml`（`memswap_limit`/`pids_limit`）、`docker-compose.split.yml`、`knip.json`（根 scripts + `apps/server` entries）、`docs/DEPLOYMENT.md:222`、`package.json` | 同步更新：`apps/server/src/packaging-config.test.ts:86-89`、`services/worker/split-process-e2e.test.ts:267,293`、`scripts/static-guardrails.test.ts:1027`、`scripts/prune-docker-runner-modules.test.ts`、`scripts/run-mutation-tests.ts:255-256`、`scripts/__tests__/build-sidecar-smoke-contract.test.ts`、`scripts/bench-release-perf.ts`（加 1.5 MiB 结构化 fixture） |

---

## 6. 务实实施阶段与验收标准（预估 2.5–3.5 周）

| 阶段 | 工期 | 交付 | 退出验收标准（全过才进下一阶段） |
| :--- | :--- | :--- | :--- |
| **Gate S0 · 双端全量 Spike（Darwin + Linux cgroup v2）** | **已完成** | `s0/*.json` + `linux-s0/*.json` + 双端实证报告 | **全部闭环**：锁定 `micro` 默认 `bun --smol`（全速 JIT）、`CompactVectorIndex` **`+ 2048`**、双二进制 Sidecar、Token 双角色契约、`prune` 去 `zod`、`gpt-tokenizer` 锚定 `packages/core` 及 `parse-once` + 并发 `=1` |
| **P1 · B 类零风险止血 + 依赖解耦** | 3–4d | 拆 `logger.ts`、`task-specs.ts`、`BlobProcessorError`、`image-ocr` 去拷贝、`ai-runtime.ts`、`BoundedLruCache` 权重 + `Centroid`/`PublicSite` 去双存、`SseHub` per-workspace 墓碑、`useInlineMigrations: true`、S1 放行的按域懒加载 + `worker-safe` 复用 + `compute-lite` + `schedule-runtime` | `check:static`、`check:knip`、`lint`、`typecheck`、`test` 全绿；重跑 Linux 基线确认 Delta；`worker.js` 零 `db/hono/drizzle/zod` |
| **P2 · Token 校准 + 替换 Orama 为 `CompactVectorIndex`** | 4–5d | `token-counting.ts`（默认 `estimate` + S5 校准 + fail-closed `bpe`）+ 全部调用/测试迁移；完整移植状态机版 `CompactVectorIndex` + `listAuthorizedVectorEntityKeys` + `listEntityChunkVectorsTyped`（含 `kind`）+ 滞回 `degraded` + 37 文件/9 测试/Web i18n 清理 | held-out 真实 `cl100k_base` 零越界；`estimate` 零加载断言；`compact-vector-index.test.ts` + golden parity 全绿；`50k×1536d` 降级不重建且 `health P95 < 100ms` |
| **P3 · 5 独立入口 + `ComputeJobRunner` + 双二进制 Sidecar** | 4–6d | `build-server.ts` 5 入口 + `external-manifest.json` + **零 `zod` 重写 `prune`（兼删 `packages/db/drizzle/`）+ `gpt-tokenizer` 解析锚定 `packages/core`** + 共享 `shiki/core` + 双二进制（`inkade-sidecar` + `inkade-compute`）+ `ComputeJobRunner`（`fd:3` 信封、剥 `BUN_JSC_*`、**`micro/standard` 并发 `=1`**、排队/执行分离、`AbortSignal`、`beginShutdown`）+ 修 `parse-once` 注释/`linkRef` + 迁移 13 处直接同步解析/`helpers/fts.ts`/23 处 `LargeDocWorker` + `inkade-worker` `beginDrain()` + 全部 6 处门禁更新 | Dockerfile 真实跑通 `index.js`/`worker.js`/`job-pdf.js`/`job-parse.js`/`job-export.js`（含 Shiki 高亮与 `bpe` 模式）；`build:sidecar --smoke` 绿；连续 5×50 MiB PDF + 10×2 MiB CJK/结构化写后 API 增量 `<30 MB`、并发无死信；`bench:release-perf`（含 5 新结构化 fixture）全绿 |
| **P4 · 端到端流式导出/导入/上传 + 压缩防护 + CI 棘轮** | 4–5d | `BlobObjectStore` 流式 API + 专用 `readonly` SQLite 快照 + 三阶段混合压缩流式 ZIP + `document-transfer`/`spaces.ts` 统一流式helper + `import-hub` 去 Base64/流式 multipart + `compress-middleware` 有界透传 + `docs/DEPLOYMENT.md` + Linux CI 内存棘轮 | 64 MiB ZIP（正常/缺附件/并发编辑删除/权限撤销/超预算/取消/磁盘不足）与 50 MiB PDF multipart 通过；`bench-memory-docker.ts` 达标 §2.2 SLO 且延迟硬预算全绿 |

---

## 7. 第 2 轮盲审闭环核销表

| 第 2 轮发现 | 来源 | v4.0 Final 闭环方式 |
| :--- | :--- | :--- |
| 逐字段 `lazySchema` 破坏 692 Schema / 202 `z.infer` / 165 组合 / `.shape` / MCP；412 处根桶未迁 | agy P1-1 · pi P0-1, P1-1 | §4.2 改用「按域懒加载 + `validateContract*` 工厂 + `worker-safe`/子入口迁移 + Spike S1 门槛」 |
| `1.5 MiB` 结构化 Markdown 阻塞 `0.33–6.4 s`；64 KiB `12–109 ms`；13 处直接同步解析 + `helpers/fts.ts` | agy P0-1 · pi P0-2 | §4.3 废除合作式让步，`>=128 KiB` 结构化与 `>=2 MiB` 任意 UTF-8 全进 `job-parse.js`，列全 13 处迁移 + `parse-once` 注释修复 + 5 新 fixture |
| `CompactVectorIndex` 须保留 536L 状态机/9 测试；公式低估 `1.36–1.57×`；对齐防钉死；`degraded` 重置；`getRelatedDocuments`/`graph-service`/`embedLocal`；37 文件引用/i18n | agy P1-4 · pi P0-3, P1-2, P2-2, P2-3 | §4.4 全部补齐（v4.0 双端校准 **`+2048`**、75% 滞回重置、独立 `ArrayBuffer`、`listEntityChunkVectorsTyped`、`embedLocal` JSONL、37 文件清单） |
| `external: ["@shikijs/*"]` 崩在 `noop`/`pdf`；单体 `7–14.7 MB` 令 PDF +31 MB；`worker.js` 仍含 `zod 0.81 MB`；`markdown-render.ts` 根导入 `1.48 MB` | agy P0-2, P1-3 · pi P1-3, P1-4, P2-4 | §4.1 拆为 **5 独立隔离入口**、仅 external `shiki/langs/*`+`themes/*`（绝不 external `@shikijs/*`）、拆 `task-kinds-pure.ts`、复用 `shiki/core` loader、`fd:3` 隔绝 `unpdf` 噪声 |
| `level: 0` 必撞 `64 MiB` 硬预算；fflate 16k 占 `+13.3–25.8 MB`；keyset 非快照；manifest/磁盘 I/O | agy P0-3, P1-5 · pi P1-6 | §4.5(1) 改为混合压缩（二进制 `level:0` + 文本 `level:1`）、异步 `FileSink`、修正内存口径 `~15–35 MB`、专用短命 `readonly` SQLite 快照连接 |
| `DFG/FTL=0` 令向量慢 `7.2–8.9×`、解析慢 `2.5–2.9×`；`useJIT=0` 正则 `15.8×`；子进程 env 策略 | agy P1-2, P3-2 · pi P1-5 | §1、§3 S2、§4.3（子进程显式剥离 `BUN_JSC_*`；`micro` 由 S2 裁定；警示禁 `useJIT=0`） |
| `gpt-tokenizer` 字面量 import 内联 `1.52–1.60 MB`；`16_384` 回退；生僻 CJK/emoji/JSON 低估；`chunking-ingest.test.ts` 等漏列 | agy P1-6 · pi P1-7, P1-9 | §4.1(2)、§4.5(4)、§5（分目标 external、分段精确/标明回退、Unicode 上界 + held-out 对标真实 `cl100k_base`、补全测试） |
| `fts-lite` 与 `worker-safe` 重复；`chunking.ts:26` 引 `types/common` 带 Zod；`schedule-runtime` 跨包调用方漏列 | agy P1-8, P2-1 · pi P1-8, P1-1 | §4.2(1)、§5（复用 `worker-safe`、修 `domain-constants-pure.ts`、补全 16+ 跨包文件） |
| `BoundedLruCache` 无权重；`siteIndexCache` 双存；`SseHub` 全局 watermark 误伤 B；`useInlineMigrations` 缺接线；`build-sidecar` 旧断言；行号微偏与 `bench-release-perf-runtime` | agy P2-2, P2-3, P2-4 · pi P1-10, P1-11, P1-12, P2-6, P2-7 | §4.5(5)、§5、§6（全部补齐并修正 `sync-blob-store.ts:672`、`obsidian.ts:29`、`check-artifacts.ts:596`） |
| `import-hub`/`safeUnzip` 128 MiB 驻留与流式 multipart 缺设计；Sidecar `job-entry` 双入口契约；`memswap_limit`/`pids_limit` | pi P2-1, P2-5, P2-8 | §4.1(3)、§4.5(2)、§5（`runXxxJob` + `if (import.meta.main)`、multipart 状态机、`memswap_limit: 3g`） |
