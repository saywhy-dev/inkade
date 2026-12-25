# Inkade 服务端内存优化改造方案（v5.2 评审修订版）

> **状态：执行前置版（Phase 1 暂停验收）**
>
> 当前 `dev` 的 Phase 0/Phase 1 改动具有真实收益，但尚未满足“功能与用户体验不降级、代码架构和质量不妥协”的交付条件。下一步必须先关闭本文件列出的阻断项，并在同一最终 SHA 上完成完整验收；在此之前不得进入 Phase 2，也不得以旧 SHA 的测试结果宣布完成。
>
> 本版本吸收了 Phase 1 复核中发现的 Markdown 峰值回归、Desktop smoke gate 证明力不足、预算账本未统一、治理门禁未闭环和最终验收证据不足等问题。它取代此前把这些问题标记为“已闭环”的 v5.1 计划。

---

## 1. 先决结论与当前基线

### 1.1 当前裁定

- **主线保留**：懒加载、缓存去双存、紧凑向量索引、Shiki 按需加载、短命计算进程、单 sidecar 和 Docker 外置依赖等方向继续保留。
- **Phase 1 退回验收**：不能自动推进 Phase 2。
- **当前代码是候选实现，不是已验收实现**：当前 `dev` tip `695b6f5a7` 及其父提交上的专项测试结果只能作为排查依据，不能替代本计划要求的最终 SHA 验收。
- **任何 P1、治理阻塞或关键证据缺失都停止推进**：不得通过放宽指标、换测试 SHA、只跑局部测试或把失败路径改成静默降级来“验收”。

### 1.2 已确认的阻断事实

| 编号 | 事实 | 影响 | 处理结论 |
| :--- | :--- | :--- | :--- |
| B1 | 含一个多行 `<pre>` 的混合大文档，旧版峰值约 `333.0 MiB`，合流版约 `848.6 MiB`，修复快照仍约 `841.0 MiB` | Markdown 安全回退把整篇文档重新交给高峰值解析，出现明显内存回归 | **P1，必须修复** |
| B2 | 刻意导入完整服务端入口的 Desktop 负对照仍可通过现有 smoke 检查 | 现有 gate 证明了信封行为，不能证明 compute 入口没有初始化服务端模块 | **P1，必须修复** |
| B3 | 最终复核只跑了 8 个专项测试文件，未覆盖同一 SHA 的全量门禁、Linux 实镜像、cgroup、容器并发和桌面发行包 | 无法证明跨环境、并发和打包行为没有回归 | **P1，必须补证据** |
| B4 | 候选估算、最终正文、标题、分隔符、信任包装和 citations 尚未完全由同一账本结算 | 不能承诺最终发出文本严格受预算约束 | **P2，必须统一** |
| B5 | 指定基线运行 `check:protected-paths` 时，`knip.json` 的 Tier G1 变更在 feature/refactor 模式退出 1 | 治理状态未闭环，不等同于功能 bug，但阻断发布 | **P2，必须审批或撤回** |

### 1.3 复核口径

所有性能与功能结论必须同时记录：

1. Git SHA、工作树状态、Bun 版本、操作系统/架构；
2. 输入生成方式、重复次数、统计方法和是否包含后处理；
3. 旧基线与新实现使用同一输入、同一命令、同一资源限制；
4. 结果文件和失败日志，而不是只在消息中报告一个数字。

---

## 2. 不可妥协的工程红线

### 2.1 行为优先于内存数字

1. **AI 上下文不缩水**：Context Pack、Guidance、Ask RAG 的最终发出文本必须在统一预算内；不能用 UTF-8 字节数冒充 token，也不能为了零越界把正常中英文容量腰斩。
2. **前台交互不被后台顶死**：后台 PDF、FTS、导入和导出不能让前台文档保存、同步或 MCP 写操作长时间排队或报 `QueueTimeout`。
3. **检索语义不变**：权限过滤、trash 过滤、排序、`semantic`/`hybrid` 召回数量和 fail-closed Scope Pushdown 不得因内存优化而改变。
4. **Markdown 语义不变**：切分后的 `plainText`、`excerpt`、`sections`、`inlineTags`、`wikilinks` 等字段必须与整篇 `parseAst` 在验证语料上等价；不允许静默丢结构。
5. **Shiki 不阉割**：支持官方 bundled languages 及官方别名，按需加载与空闲释放只能改变资源生命周期，不能减少语言覆盖。
6. **失败必须显式**：达到资源上限时返回可识别、可重试、可诊断的错误或 partial 标记；禁止静默截断、静默空结果或把不完整数据当成功。

### 2.2 架构与质量优先于局部瘦身

1. 短命子进程用于隔离真正的峰值任务，不为少量内存数字维护千行手写协议守卫。
2. 不维护第二套完整 Markdown 解析器；安全切分只识别明确的顶层边界，不模仿完整 CommonMark/GFM 语义。
3. 不依赖 Bun 私有 `.bun` 目录布局；Docker 使用专用生产依赖清单和 frozen install。
4. Desktop 保持单二进制，但 compute 入口必须与服务端入口有可验证的模块边界。
5. LOC 只能作为结构健康告警，不能以删代码换行数达标；行为差分和峰值预算是发布门槛。
6. 所有逻辑文件继续遵守 `HARD_CAP_LOGIC_FILE_LINES`；接近上限时先按职责拆模块，不把代码挤成不可读的一行。

### 2.3 分档承诺

- `standard`（主力 `2C/2G`–`2C/4G`）：全功能、前台交互优先、检索和上下文体验不降级。
- `micro`（`1C/1G + swap`）：使用 `--smol`、按需加载和流式 I/O 降低自然开销，**不通过阉割语言、召回、上下文或写入能力来凑数字**。
- 所有档位的内存目标都必须与行为目标一起验收，不能只报 RSS。

---

## 3. 既有改动的处置决定

### 3.1 继续保留

| 模块 | 处置理由 |
| :--- | :--- |
| `/mcp` 与 AI SDK 按域懒加载 | 高收益、无语义变化；保留启动期按需加载边界 |
| 有界缓存、SSE 墓碑、公共站点去双存 | 消除常驻浪费和泄漏；保留功能行为 |
| Typed 向量查询、预分词透传、`Float32Array` 索引 | 真实降低常驻内存并改善检索性能；继续修复预算和召回边界 |
| `LocalJobLoop`/`RemoteWorkerRunner` 的超时、租约和 drain 机制 | 可靠性收益；补齐真实 worker 默认配置后保留 |
| Shiki 官方索引动态加载、引用计数、generation 保护和受控并发 | 保持全量语言，同时避免常驻全部语言实例 |
| 单 `inkade-sidecar` + `--compute-job` 自调用 | 便于隔离峰值计算，避免双二进制的包体与签名成本 |
| Docker 独立 runtime stage 和外置依赖清单 | 以标准安装替代 `.bun` 私有布局裁剪；须补 frozen install 与许可证验收 |

### 3.2 必须先修复，当前不得视为完成

| 模块 | 必须调整 |
| :--- | :--- |
| Markdown `split-ranges.ts` / `split-scanners.ts` | 取消“单个跨行 `<pre>` 令整篇走高峰值解析”的路径；保留明确安全边界，必要时将不可安全切分的文档放入受控短命进程，并设置显式资源上限。不得静默返回不完整 AST。 |
| Desktop smoke gate | 增加正对照和负对照；负对照主动导入服务端入口时必须失败。检查模块图/构建产物边界，而不仅是 HTTP 信封、退出码和锁文件。 |
| Context Pack / Guidance / Ask RAG | 引入统一最终文本预算账本；候选阶段只能做便宜预筛，标题、分隔符、信任包装和 citations 必须在最终结算中计入。 |
| Compute 调度 | 使用 `total`、`background`、`reservedInteractive` 三个正交槽位；前台写入拥有保留槽位，后台任务使用低优先级和可取消队列。 |
| `knip.json` 及其它 Tier G1 变更 | 走 governance 审批并把证据写入变更记录，或撤回配置改动；禁止用普通 feature/refactor 模式绕过。 |
| 旧版 P4a worktree/半成品 | 只保留审计结果；不直接合入自定义 multipart 状态机、耦合旧架构的导出实现或旧版 Docker 门禁脚本。 |

### 3.3 明确删除或禁止继续扩张

- `garden_highlight` 单代码块子进程协议与未接线 HAST 手写守卫；
- 试图完整模拟 micromark/CommonMark 的平行 Markdown 状态机；
- 依赖 `.bun` 内部软链布局的 BFS/裁剪器；
- 以“零 Zod”为目标的手写 JSON 字段扫描器；协议边界允许直接使用受控的 `zod` schema，但不得反向导入 `@inkade/core` 根桶；
- 以单个 LOC、RSS 或镜像 MiB 数字为唯一成功标准的测试和文档表述。

---

## 4. 目标架构

### 4.1 统一预算账本

新增或收敛为一个可复用的预算原语，至少提供：

- 候选估算：低成本、可偏保守，用于排序和初筛；
- 最终结算：对实际将要发出的完整文本计数；
- `tokenBudget` 与 `maxUtf8Bytes` 两个独立上限；
- 每个 item 的结算值、整包 `totalTokens`、最终文本和截断原因来自同一结果；
- BPE 仅在 `INKADE_TOKEN_COUNTING_MODE=bpe` 且首次真实计数时加载；`verifyBpeCodecResolvable()` 只做可解析性检查；
- `estimate` 模式下使用校准后的 practical estimator 和安全边界，不再使用 UTF-8 字节数直接截断正常文本；
- `chunkEntityContent` 明确保持 estimate 模式，避免每个短命向量任务反复加载 BPE 词表。

### 4.2 双车道 Compute 调度

`MemoryProfile` 拆为：

- `maxConcurrentComputeTotal`：总并发上限；
- `maxConcurrentBackgroundCompute`：后台 PDF/FTS/导入上限；
- `reservedInteractiveComputeSlots`：前台保存、同步和 MCP 写入的保留槽位。

队列至少支持 `interactive > background > export` 的优先级、取消、超时、等待原因和可观测指标。`standard` 下后台最多一个重任务，并且不得占用前台保留槽位。所有生产 `parseDocument` 调用必须显式声明优先级。

### 4.3 Markdown 安全切分

1. 只识别已经证明安全的顶层边界：围栏、闭合的基本 HTML 注释、空行/标题边界和必要的 link-reference stub。
2. 不确定的跨行 HTML、表格、引用定义或嵌套结构不能在结构内部切分。
3. 不允许因为一个局部结构把整篇文档无界地退回主进程；不可安全切分时只能进入短命受控解析进程，并且仍必须使用有界解析或安全分段。不能用“进程隔离”掩盖 `848 MiB` 级别的整篇解析峰值；若无法在资源上限内保证语义完整，必须返回可识别、可重试的资源错误，禁止静默整篇解析或静默丢结构。
4. 解析结果必须做全字段 differential parity；任何差异都阻断发布。
5. 行数目标只是健康指标；如果为满足行数而删除语义保护，优先放弃行数目标。

### 4.4 Desktop 与 Docker 隔离

- `sidecar-cli.ts` 顶层不得静态导入服务端业务模块；按 argv 动态路由 `--compute-job` 与正常服务入口。
- smoke 必须包含：健康检查、SPA、CSRF、权限、compute 自调用、重启持久化、锁清理、SQLite `quick_check`、模块边界正/负对照。
- Docker 使用生产 lockfile、frozen install 和显式 `external-manifest.json`；不得以遍历 `.bun` 目录代替依赖解析。
- `--smol` 只能通过透传式 entrypoint 在 `micro`/低 cgroup 上启用，保留原 `CMD` 契约，不能劫持 `inkade-worker`。

---

## 5. 分阶段执行计划

### Gate 0 · 冻结、复现实据与清理执行面

**目标**：先让验收对象和工作区可追溯，禁止在证据不完整时继续扩散改动。

任务：

1. 记录最终候选 SHA、Bun/OS/架构、工作树和相关 worktree 状态；
2. 复跑 B1–B5 的最小探针，保存原始输出；
3. 清理或归档已中止 P4a worktree，确认没有未合入代码被计划引用；
4. 为 token、Markdown、Desktop gate、队列和 Docker 各建立同 SHA 的验收入口；
5. 任何探针与计划中的数字不一致时，以实测为准并更新计划，不得继续沿用旧数字。

退出条件：证据可追溯、工作区干净、P4a 半成品不在执行面、B1–B5 均有可重现失败样本。

### Phase 0 · 修复功能与体验阻断项

任务：

1. 完成统一预算账本，并恢复正常中英文的有效上下文容量；
2. 完成 Compute 双车道队列和前台保留槽位；
3. 修复启动期差集查询、semantic/hybrid 过采样过滤和 CompactVectorIndex 重建双计；
4. 删除 `garden_highlight` 死代码和无接线守卫；
5. 解决 `knip.json` 的治理状态；
6. 对所有改动补行为测试、边界测试和真实最终文本结算测试。

退出条件：

- 最终发出文本严格不超过配置预算，三账完全一致；
- `standard` 下后台 15 秒级 PDF 与前台 200 KiB 保存并发运行时，前台不报 `QueueTimeout`，P95 达到既定 `largeWrite < 1.5s`；
- 语义/混合检索在权限过滤后仍返回满足 limit 的结果或明确说明无足够候选；
- 指定基线运行 protected-paths 通过，或有独立治理批准记录；
- 相关专项测试、`lint:changed`、`typecheck`、`check:knip` 全绿。

### Phase 1 · 完成架构瘦身并关闭当前复核阻断项

任务：

1. **Markdown**：重做局部安全切分，消除 B1 的整篇高峰值回退；保留纯 `htmlComment`/`linkRef` 语义与性能能力；加入多行 `<pre>` 混合探针和全字段 differential parity。
2. **Shiki**：动态按需加载官方全量语言与别名，引用计数/generation 安全 `dispose()`，站点/导出使用有界并发。
3. **Desktop**：改造 smoke gate，使服务端入口负对照必失败；验证真实编译产物、compute 自调用和退出后资源清理。
4. **Compute 协议**：删除手写 JSON 守卫样板，使用薄的 Zod transport schema；保留根桶隔离和构建拓扑断言。
5. **Docker**：使用生产依赖锁定和 frozen install，核对 apparent content bytes、OCI tar、依赖版本和许可证；不恢复 `.bun` 裁剪器。

Phase 1 的硬性验收：

- 纯 `1.5 MiB htmlComment/linkRef` 探针保持已接受基线的耗时与峰值预算；
- 新增“前插一个闭合多行 `<pre>`”混合探针峰值不得超过旧版同输入基线的 `1.10×`。当前已测旧版约 `333.0 MiB`，临时目标为 `<= 366 MiB`；如同一环境重测基线变化，必须以同批基线重新计算并记录；
- 所有验证语料的 `plainText`、`excerpt`、`sections`、`inlineTags`、`wikilinks` 与整篇 `parseAst` 全字段等价；
- smoke 的服务端入口负对照失败，正对照通过；
- `build:server`、`build:sidecar --smoke`、`check:static`、`check:licenses`、`lint`、`typecheck`、`test` 均在同一 SHA 通过；
- 变更文件不得通过删测试、降低断言或静默 catch 来达标。

**Phase 1 未通过前，禁止进入 Phase 2。**

### Phase 2 · 端到端流式 I/O 与大文件改造

只有 Phase 1 同 SHA 完成后才能启动。

任务：

1. 先拆分接近 1,000 行的 `attachment-service.ts` 与 `export-service.ts`，按职责保持逻辑文件不超过健康上限；
2. 大文件优先走 `application/octet-stream` 流式落盘，增量 SHA-256、精确字节上限和可取消清理；multipart 只使用经许可证检查的轻量流式解析库，禁止自研 600 行状态机；
3. 去除导入 Base64 往返，S3 使用临时文件、`Content-Length`、条件幂等和按大小自适应超时；
4. 压缩和文件响应使用可取消的 bounded reader/stream，确保下游取消传播并清理句柄；
5. WAL 只读快照只覆盖数据库读阶段，立即关闭后再进行附件/S3 I/O；支持 `:memory:` 测试库；
6. ZIP 导出分阶段流式写出并生成 `_inkade/backup-manifest.json`，异常必须标记 `partial`；
7. 接通真正使用场景的 `exportDocx`，并修复 `getRelatedDocuments` 的缓存回填和 Top-K 截断。

退出条件：50–64 MiB 上传、64 MiB ZIP、取消、超限、并发改删、缺附件、`:memory:` 和失败清理场景全绿；无内存三倍拷贝；无手写 multipart 状态机；改动逻辑文件不超过项目健康上限。

### Phase 3 · 诊断面、低配透传与最终发布验收

只有 Phase 2 通过后才能启动。

任务：

1. 增加轻量 memory diagnostics，输出 RSS、anon、队列等待、任务类型、取消/超时和回落原因；
2. 接入兼容 cgroup v1/v2 的透传式 `docker-entrypoint.sh` 与 split worker 默认 RSS 上限；
3. 完成 `docs/DEPLOYMENT.md` 的分档说明、失败语义和运维排查路径；
4. 在真实 Linux Docker 镜像、cgroup 限制和 Desktop 编译产物上完成端到端验收。

退出条件：

- `micro` 自动启用 `--smol`，`standard`/`large` 不被误加参数；
- `inkade-worker` 的原始 `CMD` 契约保持不变，`beginDrain()` 和 RSS 回收默认生效；
- Shiki 全量语言、BPE 懒加载、前台写保护、检索权限和备份 manifest 在真实镜像中全绿；
- `bench:release-perf`、`check:static`、`check:privacy-hygiene`、`lint`、`typecheck`、`test` 以及真实镜像 smoke 全绿。

---

## 6. 统一验收协议

### 6.1 必须使用同一 SHA

验收前记录：

```text
SHA=
BUN_VERSION=
OS_ARCH=
DOCKER_IMAGE_DIGEST=
WORKTREE_CLEAN=
```

旧 SHA 的结果只能作为历史基线，不能与新 SHA 的局部结果拼接成“全绿”。

### 6.2 必须覆盖的证据面

- 功能：全量测试、差分测试、权限/Scope、失败与取消路径；
- 性能：RSS、anon、P95 延迟、队列等待、召回数量、导出耗时；
- 资源：Linux cgroup、真实 Docker 镜像、Desktop 编译产物、锁和临时文件清理；
- 质量：`lint`、`typecheck`、`check:static`、`check:licenses`、`check:privacy-hygiene`、protected-paths；
- 结构：逻辑文件健康上限、无死代码、无静默 catch、无测试削弱；
- 治理：Tier G1 变更有批准记录，或从变更中移除。

### 6.3 自动推进规则

- 每个阶段都必须先完成实现、盲审/复核、修复和同 SHA 验收。
- 任意 P0/P1、行为差分、治理阻塞、关键证据缺失或性能回归：阶段状态为 `BLOCKED`，停止自动推进。
- P2 只有在不影响功能和发布安全的情况下，才能记录为后续债务；不得把 B1–B5 降级为普通债务。
- 只有所有硬性退出条件通过，才能向下一阶段发出执行通知。

---

## 7. 给执行线程的直接指令

执行线程应以本 v5.2 文件为唯一最新计划：

1. 不要直接进入 Phase 2；先执行 Gate 0、Phase 0 和 Phase 1 阻断项；
2. 不要把旧版“14 项已闭环”、旧 SHA 全量测试或局部专项测试当作当前验收结论；
3. 优先处理 B1 Markdown 峰值回归、B2 Desktop 负对照、B3 同 SHA 完整验收，再处理 B4 预算统一和 B5 治理门禁；
4. 每个阶段完成后等待复核结果；只有本文件的退出条件全部通过才允许自动衔接下一阶段；
5. 所有结果必须给出 SHA、命令、原始证据路径、通过/失败结论和未解决风险。
