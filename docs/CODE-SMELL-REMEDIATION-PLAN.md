# Inkade 防御式代码与类型建模坏味道：单分支多阶段清零方案

> 状态：调研完成后的施工方案（待批准开工）。基线：`main@4d29013e`（与 `dev@4d29013e` 同 SHA；原审计快照为 `4024a306`，期间其他线程已先后提交 `bf3d4075` 与 `4d29013e`）。开工前以当时最新 `main` 为准并重测基线。
> 关联文档：[`docs/CODE-SMELL-INVENTORY.md`](./CODE-SMELL-INVENTORY.md)（问题清单）、[`docs/DEVELOPMENT-STANDARDS.md`](./DEVELOPMENT-STANDARDS.md)、[`docs/CODE-HYGIENE-LIVING-SPEC.md`](./CODE-HYGIENE-LIVING-SPEC.md)。
> 调研方式：5 路只读并行审计（边界解析、类型建模、机械 codemod、工具链与门禁、UI/React 与测试卫生）+ TypeScript Compiler API 实测。数字为生产 `.ts/.tsx` 扫描快照，含 `test-utils`（仅排除了 `*.test.*`/`*.spec.*`/`dist`/`e2e`/`fixtures`/`.d.ts`）；Wave 0 落地棘轮时以 `scripts/check-code-health.ts` 实际口径为准，并在最新 `main`（当前 `4d29013e`）上重新实测基线。

## 0. 目标与“清零”的定义

### 0.1 目标

- **单分支**：只开一条集成分支 `refactor/code-smell-zeroing`，在独立 worktree 内完成全部阶段；不反复切分支。
- **多阶段**：按依赖顺序分 Wave 0–6，每个 Wave 拆成 ≤40–60 个生产文件的 commit；每个 commit 可独立验证、独立回滚。
- **功能不变**：机械变换以 `tsc` + 测试 + 逐文件 diff 证明局部等价；语义变换必须先钉契约/测试，再迁移所有调用方，禁止保留兼容 fallback。
- **清零坏味道**：对每一类模式给出“归零 / 只降不升棘轮 + 白名单 / 延后”的明确目标，不把合法模式当成坏味道硬改。

### 0.2 “清零”不是把所有字面模式改成 0

调研确认以下模式大量属于合法用法，不能机械清零：

- **可选属性**：PATCH/query 输入、React Props、平台能力探测（`webext.ts` 20 个可选方法）本身合理。要清零的是**实体/返回值把必填写成可选**、**三态混用**和**可选方法泛滥**。
- **`?? ""` / `?? []` / `?? {}`**：展示层默认值很多是产品语义。要清零的是**业务/领域路径用默认值掩盖缺失或错误**；展示层不强制全量迁 helper，按 DISPLAY_PATH_GLOBS 独立指标只降（见 Wave 4a）。
- **`void promise`**：JSX 事件处理器占 501/1,417，多数是合理 fire-and-forget。要清零的是**无 catch/无取消/可能吞错的高风险路径**，以及 `void (async () => ...)()` 这类未保护 async IIFE。
- **`useEffect`**：677 处中真正 I/O 约 10%，主要问题是 188 处 props/派生/重置同步（152 文件），不是全部 effect。
- **`boolean` 状态**：326 个 boolean `useState` 里绝大多数是独立 UI 开关；只有 4–7 个文件是真正的多操作互斥状态。
- **`Record<string, unknown>` / `Partial<T>`**：第三方库边界、通用 JSON、Props 等可能合法；要清零的是领域实体的宽泛类型。
- **`as unknown as`**：部分环境 shim、Zod brand、第三方适配合法；目标是收敛为有名字的类型化 adapter，而不是消灭所有断言。

因此，本方案的最终验收表（见第 6 节）对每项都写明“目标值 + 允许保留的形态 + 守卫方式”。

## 1. 调研基线（Wave 0 冻结）

### 1.1 模式基线

| 模式 | 实测基线 | 备注 |
| --- | ---: | --- |
| 嵌套三元（最外层链） | 413 条 / 305 文件（另一轮 AST 为 411；Wave 0 以脚本实测为准） | 深度 2：369，深度 3：42，深度 ≥4：0；JSX 上下文 104 处 |
| 测试文件嵌套三元 | 330 条 / 154 文件 | 主 ESLint 配置会扫描 `*.test.*`，开启 `no-nested-ternary` 时一并计入（总计约 743 条 / 459 文件） |
| `typeof` / `instanceof` | 3,167 / 464 | 其中 `isXxx` 类型谓词 277 个，42 个函数体 `typeof` ≥ 3 次 |
| `as unknown as` | 47（health 口径 55，含 scripts 8） | 环境 shim、Zod brand、第三方适配、测试 harness 等 |
| `JSON.parse(...) as` | 51 | 全部 `JSON.parse` 105 处；`as unknown` 22、`as Record` 5、具体类型 24 |
| 非空断言 `!` | 176（health 口径 190，含 scripts 14） | 索引访问 117、属性访问 33、调用 17、标识符 9；测试文件另有 4,123 处，不在 health 统计范围 |
| `?? ""` / `?? []` / `?? {}` / `\|\| ""` | 1,228 / 800 / 151 / 69 | `\|\|` 全仓 8,439；`==` 86 全部为 `== null`/`!= null` |
| 空 `catch` / 空 `.catch(() => {})` | 182 / 79 | 空 catch 全部带注释；health `silentCatches` 163 |
| `intentional-fallback:` 注释 / `ignoreExpectedError` | 321 / 21 | health `intentionalFallbackCatches` 324（含 scripts 口径） |
| `switch` / `assertNever` / `_exhaustive` | 219 / 0 / 11 个函数 | 129 个 switch 无 `default`；12 个显式 `never` 关键字 |
| `Record<string, unknown>` / `Partial<` | 824 / 285 | 含 payload/props/测试工具；领域实体宽泛类型需收敛 |
| `void` 表达式 | 1,417 | 501 在 JSX 事件、151 在 effect、270 自带 catch/finally、1,012 无 catch 且不在 try |
| `Date.now()` / 空 `new Date()` / `Math.random()` | 188 / 228 / 15 | 排除 test-utils/test-helpers；`new Date(arg)` 约 146 处 |
| `useEffect` | 677 / 374 文件 | props/派生/重置候选 188 处 / 152 文件；真实 I/O 约 10% |
| boolean `useState` | 326 / 241 文件 | 只有 4–7 个文件有 ≥2 个操作类 boolean |
| 弱断言测试文件 | 510 / 1,007 | `not.toBeNull` 1,102、`toBeTruthy` 374、`toBeDefined` 301；`mock.module` 仅 7 处 |

**口径说明（Wave 0 必须统一）**：

- **health 棘轮口径**：`scripts/check-code-health.ts` 扫描 `packages/*`、`apps/*`、`scripts/**`，排除 `*.test.*`/`*.spec.*`/`.d.ts`/locales；因此 `as unknown as`、`!`、`??` 等指标包含 `scripts/**`，不包含测试文件。上面生产审计数字与 health 口径存在差异（如 `as unknown as` 47 vs 55、`!` 176 vs 190），Wave 0 必须按脚本实际扫描值锁定 ceiling，不能直接抄生产审计数字。
- **ESLint 口径**：主配置覆盖 `packages/**`、`apps/**`（含测试文件），`scripts/**` 另有配置；开启 `no-nested-ternary` 会同时命中 330 条测试嵌套三元。因此 Wave 1a 必须把测试文件纳入清零批次（或显式加 test override 并记录为延后，不推荐）。
- **测试代码范围**：health 不统计测试文件；测试里的 4,123 处 `!`、类型断言等不在本分支 health 清零目标内；新写/触碰的测试仍需遵守 `check:test-hygiene` 与现有 ESLint。

### 1.2 类型建模基线

| 指标 | 实测基线 | 备注 |
| --- | ---: | --- |
| 可选属性 / 必填属性 | 11,864 / 29,032 | 可选占 29.0%；`exactOptionalPropertyTypes: true` 强制显式 `\| undefined` |
| `?: T \| undefined` | 9,439 | 大部分是配置副作用，不全是坏味道 |
| `?: T \| null \| undefined` | 1,323 | 三态：未提供 / 置空 / 不变；匿名 type literal 254 个 |
| Zod `.nullable().optional()` | 314 字段 / 103 schema | `task.ts` 46、`thread.ts` 28、`outline.ts` 25、`sync/schemas-ops.ts` 21 |
| 可选方法签名 | 173 | `webext.ts` 20（合理）、`PlatformSessionAdapter` 14、`ArticleEditorHandle` 13 |
| `ArticleEditorHandle` | 13 个可选方法 + 65 个 Props 可选属性 | 实现在 `buildArticleEditorHandle` 全部提供；23 个生产引用文件、26 处 `?.` 调用 |
| 重复 shape | `SyncChangeRecordInput` 3 份 | `sync-audit/types.ts:36`、`blob.store.ts:148`、`object.store.ts:357` |
| `UpdateTaskBodyInput` vs `updateTaskInputSchema` | 27 字段完全重复，14 个三态 | 应删手写接口，改为 `z.input` 派生 |
| `ObjectsListQuery` | 10 个字段带 `\| null` | 运行时 `listObjectsRouteQuerySchema` 只接受 `.optional()` |

### 1.3 边界解析基线

- 已覆盖：REST JSON/query/param（37/39 路由，334 处 `validateContract*`）、MCP 工具入参（40 工具）、Sync V3 请求与 op、Import JSON、Embed/Mobile bridge；`packages/core` 76 个文件导出 672 个 `*Schema`。
- 主要缺口：SDK HTTP 响应 `response.json() as T`（Sync 响应 Schema 已定义未使用）、sync-engine SQLite 持久化 `as` 强转、Web/Mobile/Desktop/Clipper 本地存储手写 `typeof`、multipart FormData、Import ZIP 5 个 manifest、MCP JSON-RPC envelope、Clipper runtime 消息。
- 可删除的重复 guard 实例：Sync Push handler 22 次重复 parse、Threads 命令重复 patch parse、MCP rawArgs 预解析 `typeof`、Attachments multipart 手写校验、Import ZIP 5 个 manifest reader、SDK replica 16 个 `isStoredXxx`、ReplicaSyncMeta 三份校验、Tab RPC 双份协议守卫、Web/Mobile fence/draft 四份解析。

### 1.4 现有门禁与余量

| 指标 | live | ceiling | 余量 |
| --- | ---: | ---: | ---: |
| `giantLogicFiles` | 0 | 0 | 0 |
| `silentCatches` | 163 | 165 | 2 |
| `hardcodedCjkStrings` | 94 | 97 | 3 |
| `typeAssertionEscapes` | 245 | 246 | 1 |
| `highComplexityFunctions` | 21 | 21 | 0 |
| `maxCyclomaticComplexity` | 49 | 49 | 0 |
| `intentionalFallbackCatches` | 324 | 324 | 0 |
| `asNeverEscapes` | 3 | 3 | 0 |

**任何 codemod 引入新的 `!`、`as unknown as`、silent catch、CJK 文案或高复杂度函数都会立即失败。** 这是分波执行时最重要的护栏。

> **A0 Wave 0b 实测基线（`4d29013e` + tag `code-smell-w0-budgets`，`scripts/check-code-smell-report.ts` 2,860 生产/脚本文件）**：
> `jsonParseAs=43`（另有 `jsonParseAsUnknown=24`）、`nestedTernaries=458`（测试另 `335`）、`domainFallbackHits=987`、`displayFallbackHits=661`、`residualFallbackHits=777`、`loggedOnlyCatches=96`、`eslintDisableDirectives=19`（含测试/e2e 共 `41`）、`allowlistEntries=0`、`allowlistHits=0`；report-only：`asUnknownAsEscapes=55`、`nonNullAssertions=190`（合计 245，与 `typeAssertionEscapes` 精确对齐）、`nullishEmptyString=1284`、`nullishEmptyArray=911`、`nullishEmptyObject=160`、`orEmptyStringFallbacks=70`、`recordStringUnknown=884`、`partialTypes=293`、`voidExpressions=1445`、`voidAsyncIife=55`、`switchesTotal=220`（无 default `130`）、`emptyCatches=194`、`dotCatchEmpty=79`。受保护变异靶标覆盖（`--audit-all-protected`）：`checked=220, covered=132, zeroMutantBarrels=6, unprotected=82`。

## 2. 分支、worktree 与提交策略

### 2.1 分支与 worktree

- 分支：`refactor/code-smell-zeroing`（CI 触发规则包含 `refactor/**`）。
- worktree：主仓同级兄弟目录（例如 `inkade-wt/code-smell-zeroing`），不放在主仓内部；从最新 `main`（当前 `4d29013e`）创建。
- 当前 `dev` 工作树：其他线程已把原 19 个 `apps/web` + `e2e` 改动提交为 `bf3d4075`，并继续提交了 `4d29013e`（openspec archive）；现在只剩 2 个未跟踪文档（`docs/CODE-SMELL-INVENTORY.md`、`docs/CODE-SMELL-REMEDIATION-PLAN.md`）。
  - 不要修改/丢弃其他线程的提交；把两个未跟踪文档移入新 worktree 并在 Wave 0 提交（避免合并时“未跟踪文件将被覆盖”冲突）。
  - Wave 0 开工前再次确认 `git status` 与 `main`/`dev` SHA；若其他线程继续推进，从最新 `main` 创建 worktree 或在新分支 rebase 后重测基线。
- 单分支策略：所有阶段都在 `refactor/code-smell-zeroing` 上提交；每个 Wave/切片打 checkpoint commit（必要时打 tag）。合并时可按波次拆 PR 或按 commit 评审；分支始终只有一条。

### 2.2 提交粒度

- 每个 commit ≤40–60 个生产文件；纯文档/配置 commit 除外。
- 一个 commit 只做一类事：`codemod 改写`、`守卫/棘轮`、`Schema 收敛`、`调用方迁移`、`删除旧代码` 分开提交，便于独立 revert。
- 每个 commit 必须通过 fast 门禁；每个 Wave 收口跑 milestone；每个大阶段末跑 full。
- 跨 ≥3 个 workspace 包或触及核心契约/存储/同步状态机前，先做一轮独立只读对抗 Spec Review；评审结论记录到 `docs/` 或 PR 描述。

### 2.3 门禁矩阵

| 层级 | 时机 | 最小命令集 |
| --- | --- | --- |
| fast | 每个 commit | `bun run lint:changed`、`bun run check:health:strict`、受影响测试（`bun run test -- <changed tests>`）；改动 docs 加 `check:privacy-hygiene`；改动棘轮加 `check:ratchet-lock --base-ref main`；改动受保护核心时：`bun run test:mutation --mutate <changed files 与 DEFAULT_MUTATION_TARGETS 的交集>`，**并额外跑 CI-equivalent 校验**（对 raw changed protected files 做靶标覆盖 dry-run 检查；若 CI PR 会 fail-closed 的无靶标文件未补靶标，本地必须同样失败，不能只靠交集规避） |
| milestone | 每个 Wave 收口 / PR | `bun run check:static`、`bun run lint`、`bun run typecheck`、`bun run test`、`bun run check:ratchet-lock --base-ref main`、`bun run test:mutation --mutate <本波改动文件与靶标交集>` + CI-equivalent 靶标覆盖校验 |
| full | 大阶段末 / 合并前 | milestone + `bun run test:coverage`（已含 check:coverage，不重复）、`bun run test:e2e`、`bun run prepare:mobile-editor && bun run verify:mobile-editor`、`bun run build:web`、`bun run build:plugins`、`bun run --filter @inkade/clipper build && bun run --filter @inkade/clipper verify`、`bun run verify:e2e`、`bun run check:artifacts --require-fresh=ade-plugins,web-dist,cli-dist,mobile-editor-dist,clipper-dist`、Sync 波次/full 跑 TLC（`SyncProtocol.tla` 12 条不变量 0 违例，并加入 CI workflow）；**最终合入硬验收**：全量 `bun run test:mutation` + Android smoke（或书面环境限制/豁免记录）+ iOS smoke CI 结果 |

补充约束：

- `check:coverage` 要求 LCOV 不早于 HEAD 提交（2s 容差）：先 commit 再生成 coverage，避免 `STALE_LCOV`。
- 干净 worktree 中 `check:artifacts` 对未构建产物会 skip；本地残留旧 `dist` 会实际执行 verify 并可能因 stale 失败。
- 一次性 codemod 脚本放在仓库外临时目录（或完成后删除），不要裸放 `scripts/**`：`scripts/**` 会被 `check:code-health`、`tsconfig.scripts.json`、`check:knip` 扫描。`scripts/check-code-health.ts` 已 990 行（硬顶 1000 行，`giantLogicFiles` ceiling=0），Wave 0a 必须先抽出非 ceiling 的 report/collector 到 `scripts/lib/code-health-report.ts` 释放空间；**保留 `HEALTH_RATCHET_CEILINGS` 对象字面量在原文件**（`check-ratchet-lock` 静态解析）；新增采集器放 `scripts/lib/code-smell-metrics.ts`。`eslint.config.mjs` 982 行不是 1000 行逻辑墙对象，但改动仍应保持最小。
- `ts-morph` / `jscodeshift` / `ast-grep` / `semgrep` 均未安装且不需要引入；用已有 TypeScript 6.0.3 Compiler API。`semgrep` 官方 CE 为 LGPL-2.1，触犯许可证门禁。

### 2.4 工具链与 codemod 结构

- 一次性 codemod：TS Compiler API 脚本，默认 dry-run；`--write` 才落盘；输出逐文件 diff + JSON 报告；应用前后比较语法/语义诊断（新增诊断即拒绝写入）；幂等性验证（连续两次 dry-run 第二次 0 编辑）；单次限制 ≤60 个生产文件；原子写入 + 失败回滚。
- 机械变换规则：
  - **嵌套三元**：语句/返回上下文改 `if/else` 早返回；变量初始化优先提取局部纯函数或 `let` + `if/else`（注意闭包捕获/TDZ）；JSX 104 处提取 `renderX()` 局部函数或前置 `let node`，禁止箭头 IIFE；保留分支求值顺序、短路、`await`/`yield`、注释与类型收窄；左嵌套 `(a ? b : c) ? d : e` 与含副作用的分支不自动改。
  - **`==`**：86 处全是 `== null`/`!= null`；直接加 `eqeqeq`（允许 null），0 源码 diff。
  - **`!`**：只删除 checker 证明完全冗余的子集；117 处索引断言需显式 guard / `firstOrThrow` 类型化 helper，不得改成 `?.`/`??` 静默改变行为。
  - **`JSON.parse as T`**：必须钉死 schema 来源、失败行为（抛错 / 4xx / fallback）、未知字段策略、可选/可空语义；不能机械替换。
  - **`as unknown as`**：不自动清除；按环境 shim / Zod brand / 第三方适配 / 域边界 / 测试 harness 分类，收敛为命名 adapter。
  - **`??` / `||`**：`|| ""` 只有在类型证明左值是 `string | null | undefined` 时才能换 `?? ""`；`?? ""`/`?? []`/`?? {}` 是语义决策，进入 Wave 4。
  - **`switch`**：只对封闭判别联合补 `assertNever`；外部 string/number 的 switch 不加会抛错的 default。

### 2.5 执行轨道：Poteto Engineering（workflow-harness）

本方案按用户指定的 **Poteto Engineering** 路由执行，使用 workflow-harness 的 4+1 工具：

- 阶段：`frame`（目标复述/域建模）→ `implement`（减法实现，`wh_gate` fast）→ `blind_review`（2 seats，0 blocking）→ `deliver`（`wh_gate` milestone，本地提交）。
- 每个 Wave/切片：改完 → `wh_gate` fast → `wh_review` 2 seats 只读盲审（P0/P1 清零）→ `wh_workspace.commit` 本地提交；**禁止 push**。
- 跨 ≥3 包或改 wire/核心契约的切片：在 implement 前先对切片 Spec 跑一次只读对抗式 `wh_review`（即仓库要求的 Spec Review），结论记录到 commit/PR 说明。
- **模型约束**：所有子线程/评审席位统一 `provider=pi`、`model=magpie/group/deepseek-v4.1-flash-free`、reasoning=`max`；两席用不同 focus skill 区分（如 `blast-radius` + `principle-prove-it-works` / `principle-redesign-from-first-principles`），不引入其他 provider/model。
- 单分支执行：worktree 建好后把本线程工作目录切到该 worktree（`update_environment_directory`），全部提交在 `refactor/code-smell-zeroing`；每个 Wave 收口打 checkpoint tag，必要时 rebase 到最新 `main` 并重跑 fast/milestone。
- 流程轨道选择：本项目走 Poteto Engineering（交互式主模型近身推进），不启动 Spec Harness 无人值守长跑；若后续改为无人值守/多模块并行隔离，再切 Spec Harness + 外部 OpenSpec 账本。

## 3. 阶段总览

| Wave | 主题 | 子切片 | 估算生产文件 | 前置依赖 | Spec Review |
| --- | --- | --- | ---: | --- | --- |
| 0 | 分支、基线、health 重构、最小指标、`eqeqeq`、文档修订、worker-safe 修复 | 0a/0b/0c/0d | ~12 | 无 | **必须**（0d 改 worker-safe 跨 core/sync-engine/apps/web 3 包生产代码） |
| 1 | 机械清零：嵌套三元（生产 + 测试）、穷尽基础、冗余 `!` | 1a / 1b / 1c | 305 生产 + 154 测试 + ~25 + 少量 | Wave 0 | **1a/1b 必须**（跨全部 workspace）；1c 按切片 |
| 2 | 边界解析：REST/Import/MCP/Embed、Sync/SDK/持久化、本地/Desktop/Clipper（2C-1） | 2A / 2B / 2C-1 | ~100–120 | Wave 0/1 | **2A/2B/2C-1 必须** |
| 3 | 类型建模：编译期收紧、实体必填、PATCH 手写契约清理（不改 JSON wire）、Sync 判别集中、v4 本地迁移（W3-2c，原 2C-2） | 约 16–21 片 | ~430–640（含重叠） | Wave 1b / 2A / 2B / 2C-1 | **所有跨 ≥3 包/改 wire 切片必须** |
| 4 | fallback / 错误 / 断言收敛（含 scripts+fixtures） | 约 9–13 片 | ~250–400（含重叠） | Wave 2/3 | **跨包/改契约切片必须** |
| 5 | UI/React/可测试性（限定范围，见 5.5） | 1 片 | ~13 生产 + 5–7 测试 | Wave 2/3 | **必须**（跨 5 包 + editor/mobile 产物） |
| 6 | 最终守卫、文档、全量验证 | 0 | scripts/docs | 全部 | 否（仅 docs/守卫；若改核心代码按切片） |

> 总工作量：预计 40–60 个 commit（含测试文件嵌套三元批次）；不是一次会话能完成，但在单分支上可连续推进。每个 Wave 结束时打 checkpoint。

**顺序理由**：先机械清理可读性/守卫基础 → 边界解析让上游类型可信、删除重复 guard → 类型建模让三态/可选/字面量收敛 → fallback/错误收敛（很多 fallback 在 Wave 2/3 后自然消失）→ UI/测试补强 → 最终收紧棘轮。反过来先清 fallback 会误改大量合法默认值，且边界仍会重新产生兜底。

## 4. 分阶段详细方案

### Wave 0：分支、基线、health 重构与最小守卫

**目标**：除 Wave 0d 的 `worker-safe` zod 泄漏修复外，不改生产代码；建立单分支 worktree、把 health 脚本瘦身到安全预算内，并只引入高信号、带基线的指标。

1. 创建 `refactor/code-smell-zeroing` worktree（从最新 `main`，当前 `4d29013e`）；移入 `docs/CODE-SMELL-INVENTORY.md` 与本文档。
2. 固化基线：在当前最新 `main` 上重新跑生产/health/ESLint 三套扫描，把数字写入本文档第 1 节（原 `4024a306` 快照只作参考）。
3. **Wave 0a（P0 修复）：先瘦身 `scripts/check-code-health.ts`，不改任何指标**。该文件 990 个换行（split 后 991）、`hardMaxLogicFileLines=1000`（另有 `HARD_CAP_LOGIC_FILE_LINES=1500`）、`giantLogicFiles` ceiling=0，只剩 9 行；且 `check-ratchet-lock.ts` 的 `FILES.health` 静态解析该文件中的 `HEALTH_RATCHET_CEILINGS`，还静态解析 `MAX_AS_NEVER_ESCAPES` 等 `HEALTH_MONOTONIC_UPPER_CAPS` 常量与 `LEGACY_HIGH_COMPLEXITY_FREEZE_LIST` 原文。做法：把现有 collector/report/print/parse 中非 ceiling 的纯函数抽到 `scripts/lib/code-health-report.ts`（释放 ≥100 行），**保留 `HealthRatchetCeilings`/`HEALTH_RATCHET_CEILINGS`、`HEALTH_MONOTONIC_UPPER_CAPS` 常量（`MAX_AS_NEVER_ESCAPES` 等）与 `LEGACY_HIGH_COMPLEXITY_FREEZE_LIST` 原文在原文件**；**同时保留 `scripts/static-guardrails.test.ts` 顶层导入的所有符号**（完整列表见该测试 import；re-export 或同步改测试导入）；`scripts/m0-structural-gates.test.ts` 合成 `check-code-health.ts` 仍包含 `HEALTH_RATCHET_CEILINGS` 字面量。同步 `knip.json`/`tsconfig.scripts.json`/`static-guardrails.test.ts` 合成 fixture（只含 7 key 的源会因新增必填 key 抛 Missing，需更新）与 pinned 断言；保持 `check:static` 16 项不变（不新增 gate）。
4. **Wave 0b（P0/P2 修复）：只接入最小指标**。不一次冻结 10 个全局指标：
   - 接入 health：`jsonParseAs`（生产 51 + scripts 16，含 fixtures；见 Wave 4g）、`nestedTernaries`（生产+scripts；测试由 ESLint 主守卫）；保留现有 `typeAssertionEscapes`（245）/`intentionalFallbackCatches`（324）/`silentCatches`（163）；**不新增 `switchesWithoutDefault`**；不拆 `typeAssertionEscapes` 独立 ceiling（`asUnknownAsEscapes`/`nonNullAssertions` 仅报告拆分，不设独立 ceiling）。
   - 在 Wave 0b 由 `scripts/check-code-smell-report.ts` 输出基线，**并把 `domainFallbackHits`/`displayFallbackHits`/`residualFallbackHits` 以 live 基线（只降不升，不设 0）接入 health + 新 key 预算锁定**；`nullishEmpty*`/`orEmptyStringFallbacks`/`recordStringUnknown`/`partialTypes`/`voidExpressions` 仍先 report-only（不进 ceiling）到 Wave 4 再引入最终 ceiling。**Wave 4a 清理完成后**才把 `domainFallbackHits`（allowlist 外命中）收紧到 0；display/residual 始终只降不升（residual 增长直接失败，迫使新代码显式归类）。`ignoredExpectedErrors` 在 Wave 4b 分类完成后引入预算。
   - **新 key 锁定机制（P1 修复，锚定到独立 prep commit + 冻结预算）**：在 `scripts/check-ratchet-lock.ts` 内硬编码冻结的 `NEW_KEY_BUDGETS` **之前，先做独立 Wave 0-prep 提交**：该提交只加入最终绝对预算表（逐 key 数字，由 Spec Review 审定并在本计划/PR 记录），打 tag `code-smell-w0-budgets`；check-ratchet-lock 增加 `--new-key-budget-ref`（CI/本地固定传该 tag，branch 内不得修改该常量）；对 base 缺失的新 key 要求 current ≤ 该标签预算，且历史遍历 `git rev-list --first-parent <budget-ref>..HEAD` 逐 commit 检查新 key 不得高于预算、预算常量不得偏离 tag（负向测试覆盖首 commit budget=999999+ceiling=999999 必须失败、只抬 ceiling/只抬预算/同抬、以及 Wave 0b 自身必须通过）；预算表与 key 不同 commit 引入，不新增 FILES surface。新增 key 时同步更新 `HealthRatchetCeilings` 接口、`ALL_CEILING_KEYS`、`parseHealthRatchetCeilingsFromSource` 显式 `getMetric` 列表、`ZERO_CEILINGS`、合成 fixture、pinned ceilings/live<=ceiling；Wave 4b 的 `ignoredExpectedErrors_*` 仅以 ≤ tag 预算引入。
   - 采集器放 `scripts/lib/code-smell-metrics.ts`（同步 `knip.json`/`tsconfig.scripts.json`）；更新 `HealthReport`/`measure`/`buildHealthReport`/`CEILING_METRICS`/`parseHealthRatchetCeilingsFromSource`/`printSummary`/`ZERO_CEILINGS`/pinned ceilings/合成 fixture/live<=ceiling 断言。
   - **scripts/fixtures 口径**：health 当前包含 `scripts/**`（含 `scripts/fixtures/**` 的 9 个文件，且扫描 `.mjs/.js`）；已知存量：scripts 22 个 `typeAssertionEscapes`（8 `as unknown as` + 14 `!`）、16 个 `JSON.parse as`、3 个 `intentional-fallback:` 注释（在 `check-artifacts.ts`/`check-mcp-ssot.ts`）。Wave 4g 专门处理 scripts+fixtures；**显式列出 self-scan 排除路径**（`scripts/lib/code-smell-*.ts`、`scripts/check-code-smell-report.ts`、`scripts/check-code-health.ts` 自身新采集器代码、`scripts/fixtures/**` 除外口径需与 health 一致）并加断言，避免自计数。
   - **allowlist 机制（P1 修复，防游戏且可度量）**：`scripts/lib/code-smell-allowlist.ts` 使用 typed schema：`rule`、`file`、`nodeFingerprint`（**确定性算法：`rule + 相对路径 + 归一化 AST 路径（节点类型/属性链）+ 节点文本 SHA-256 前 16 位`；Finding 增加同字段；匹配按 fingerprint，行号漂移不失效**，仅用于少量域/第三方/scripts 例外）、`reason`、`owner`、`expiresOn`（必填，过期 fail-closed）、`maxEntries/maxHits` 预算（按规则/包分项，per-rule/per-package 预算以扁平数字 key 或报告分项上限落地）。**展示层 2k+ 存量与未分类存量不走逐节点 allowlist**：在 `scripts/lib/code-smell-path-classification.ts` 固化 `DOMAIN_PATH_GLOBS`/`DISPLAY_PATH_GLOBS` 完整表（单一事实源，本文不以“等”作为验收依据），每个文件必须被归类为 `domain` / `display` / `residual` 三类之一（默认 residual，不允许无归类黑洞）；产出 `domainFallbackHits` / `displayFallbackHits` / `residualFallbackHits` 三个独立指标（同一分类也用于 Record/Partial 等指标）。allowlist 条目数/命中数作为扁平数字 key 写入 `HEALTH_RATCHET_CEILINGS`（`allowlistEntries`/`allowlistHits`）并纳入冻结预算锁定；stale/expired/oversized allowlist 负向测试。ESLint 规则（no-nested-ternary 等）不读取 allowlist，保持零容忍；只对 health 指标中的合法域外/第三方/scripts 例外使用 allowlist。
5. `eslint.config.mjs` 主工作区与 scripts 配置加入 `eqeqeq`（`null: "ignore"`），开启 `linterOptions.reportUnusedDisableDirectives`；新增 `eslintDisableDirectives` 计数（**Wave 0b 实测基线：当前全仓 42 条/33 文件，其中非测试 19 条/scripts+packages+apps；`reportUnusedDisableDirectives` 的 unused 数量单独报告**；ceiling=实测 live 基线只降不升，不是 0），并加 `scripts/lib` 统计脚本（采集全部 eslint-disable 指令数 + unused 子指标 + 按包分布），接入 HealthReport/CEILING_METRICS/冻结预算/§5 矩阵/Wave 6；加“新增一条 eslint-disable 必须红”的负向测试。
6. **Wave 0c：mutation 靶标覆盖 dry-run**（P1）：`scripts/lib/mutation-runner.ts` 当前没有 dry-run 模式；新增 `--audit-target-coverage`/独立 `scripts/lib/mutation-target-coverage.ts`，对 raw changed protected files 检查 `DEFAULT_MUTATION_TARGETS` 覆盖/纯 barrel 豁免，本地 fast/milestone 与 CI-equivalent 一致。同时枚举 Wave 2/3/4 将触碰的受保护文件（仓库现有约 88 个受保护源无靶标），在对应切片前置补靶标（≥85% kill rate）或经用户/架构批准调整 CI 过滤规则并同步文档/测试；不能只靠交集规避。
7. **Wave 0d：先修 `worker-safe` 的 zod 泄漏（P1）**：`packages/core/src/worker-safe.ts:8` 改为 `export * from "./ids-pure.ts"`（仓库已有 Zod-free 的 `ids-pure.ts`，现有 5 个消费者只用 `asWorkspaceId`/`ignoreExpectedError`/`CJK_CHAR_REGEX`）；验证 `sync-engine/src/browser/{worker-protocol,wa-sqlite-backend,namespace-registry}.ts`、`sync-engine/src/sqlite/{tx,fts-tokenizer}.ts` 导入与测试；保持 `worker-safe` 作为唯一纯入口，`expected-error-audit.ts` 白名单无需改。随后 `assertNever`/新 codec 可直接从真正 Zod-free 的 worker-safe 导出（或按需另建零依赖子入口）；在 `apps/web` Vite worker / `wa-sqlite-worker` 构建实际产物加 zod marker/体积断言（不只 Clipper verify-bundles）。

### Wave 1：机械清零

#### Wave 1a：嵌套三元清零（生产约 413 链 / 305 文件 + 测试约 330 / 154 文件；ESLint 违规复核约生产 462 / 测试 340；e2e 另 1 条）

> 口径：括号内是**出现次数（链）**，不是文件数；ESLint 规则计数与 AST 链计数不同（Wave 0 以 ESLint 实测违规数为准，同时输出文件数/链数/ESLint 违规数三列）。e2e 另有 1 条：**纳入清理并开启 e2e 配置的 `no-nested-ternary`**（不再悬而未决）。

按“叶子包 → UI/编辑器 → 应用 → 测试文件”推进，每批 ≤40–60 文件。**P2 提示**：可把各包的 Wave 1a 批次与其后续 Wave 2/3 切片排序交错，减少同一文件被多次触碰；但 `no-nested-ternary` 规则在全部清零后才统一开启。

1. 叶子包 69 文件拆 **2 批**（≤40–60/批）：`packages/core`（17）、`packages/db`（20）、`packages/sync-engine`（7）、`packages/sdk`（8）、`packages/clipper-core`（3）、`packages/ade-kit`（3）、`packages/cli`（3）、`packages/editor-host`（8）；补充扫描 `scripts/**`（`.ts/.js/.mjs`，实测 4 处间接嵌套：`scripts/fixtures/datasets/rich/{content-work.ts:173,seed.ts:676}`、`scripts/lib/{exec-parallel.ts:155,fs-walk.ts:68}`）与 e2e 1 条；Wave 0 钉死 nestedTernaries 的 AST 定义与 ESLint 规则口径（当前 `no-nested-ternary` 只报直接 consequent/alternate，未必覆盖括号/二元包裹的间接嵌套，必要时加自定义规则 parity 测试），把 scripts/lib 与 scripts/fixtures 纳入批次。
2. UI/编辑器：`packages/ui`（14）、`packages/editor`（69，拆 2 批）。
3. 应用：`apps/clipper`（23）、`apps/server`（78，拆 2 批）、`apps/web`（158，按 feature 拆 3–4 批）。
4. 测试文件：154 个测试文件中的 330 条（按包并入对应批次或单独 3–4 批）；主配置 `no-nested-ternary` 会扫描 `*.test.*`，不能在规则开启后遗留测试报错；如确实要延后测试，必须加显式 test override 并在计划中登记为“未清零”，不推荐。

每批验收：

- 目标范围 `no-nested-ternary` 为 0；`bun run typecheck` 通过；受影响测试通过。
- diff 只含条件表达式→`if/else`/helper 的等价改写；不新增 `any`/`!`/`as`/`??` fallback；不改变求值顺序/副作用/`await`/`yield`；JSX 不引入 IIFE。
- 触及 `packages/ui`、`packages/editor`、`packages/editor-host` 时跑 `bun run prepare:mobile-editor && bun run verify:mobile-editor`。
- 全部完成后：主配置开启 `no-nested-ternary: "error"`；评估退役 `inkade-arch/no-deep-ternary`（深度 ≥4 当前 0 命中）；如退役需同步删除/更新 `scripts/eslint-plugin-inkade-architecture.test.ts:319` 的规则测试与插件注册，否则保留该规则并说明它是更严格的未来防线。`nestedTernaries` health ceiling 收紧为 0（生产 + scripts）；测试文件由 ESLint 规则保证 0。

#### Wave 1b：穷尽判别基础（约 15–25 文件）

- 在 `packages/core` 增加统一 `assertNever` helper（优先放已有文件或确认新文件落在 coverage bucket 内；若新建受保护核心路径文件，需补 mutation target，避免 `test:mutation --mutate` fail-closed）；**Wave 0d 已把 `worker-safe.ts:8` 改为 `export * from "./ids-pure.ts"`，确认 worker-safe 真正 Zod-free 后再从 worker-safe 导出 `assertNever`**（无需新子入口/改白名单）；若选择另建零依赖子入口，需同步 core exports/knip/dependency-cruiser/coverage/mutation/expected-error-audit 白名单。迁移 11 个已有 `_exhaustive: never` 函数（`open-objects/json-schema.ts`、`schedule.ts`、`scope-rules.ts`、`scope.ts` **3 处**、`view-query.ts`、`sdk/realtime.ts`、`apps/server/src/mcp/mcp-apps-urls.ts`、`apps/server/src/import/bundle.ts`、`web/sync-presenters.ts`）。`assertNever` 必须被实际引用，避免 `check:knip` 死导出。
- 开启 `@typescript-eslint/switch-exhaustiveness-check`（先基线，确认 `considerDefaultExhaustiveForUnions`/`requireDefaultForNonUnion` 等配置符合预期）；只对封闭判别联合补 `default: assertNever`；对外部 string/number 的 switch 不加会抛错的 default。
- 先修 12 个已确认未穷尽的判别 switch（`op-metadata.ts:181`、`object-replica.ts:95`、`document-sync-status.ts:63,82,222`、`alias-rewriter-helpers.ts:99,171`、`mobile-editor-host-dispatch.ts:398`、`wa-sqlite-worker.ts:270`、`article-commands.ts:45` 等），逐个确认行为不变。
- 验收：`switch-exhaustiveness-check` 基线可复现；封闭判别联合的 switch 全部有 `assertNever`（不以 `switchesWithoutDefault` 计数）；相关测试通过；`check:knip`/`check:coverage` 通过（新增 helper/测试不破坏桶阈值）。**必须做一次只读 Spec Review**（跨 core/sdk/server/web/sync-engine，按 AGENTS 跨 ≥3 包规则）。

#### Wave 1c：冗余 `!` 清理（严格限制）

- 先跑 `@typescript-eslint/no-unnecessary-type-assertion`（已启用）基线；只删除 checker 证明完全冗余的 `!`。
- 不改 117 处索引断言（留给 Wave 4c）；不批量把 `!` 改 `throw`/`?.`。
- 验收：`tsc` 通过、目标测试通过、`typeAssertionEscapes`（含 `!`）严格下降、无新增断言/fallback；`nonNullAssertions` 报告拆分仅作观测，不设独立 ceiling。

### Wave 2：边界解析

> 原则：共享 Schema 一律放 `packages/core`（`contract-parity.test.ts` 禁止路由内联 Zod）；Clipper page UI 受 zod marker 禁令与 bundle 预算约束；Mobile 不新增 zod 依赖，复用 core 导出或 Zod-free normalizer。每个子波可再拆 2 个 commit 以保持 ≤40–60 文件。

#### Wave 2A：REST 双模上传 + Import Hub + MCP/Embed（约 45–50 文件，可拆 2 个 commit）

- 范围：core validators/import/export/mcp/embed/mobile-bridge（~8）、server `http-io.ts`/`contract-route.ts`/`validation.ts`（3）、`routes/v1/{import-hub,document-transfer,pdf,audio-ingest,attachments,ingest-feeds-webhooks,sync,account,threads}.ts`（9）、`services/import/{parsers/obsidian,commit/attachments,standalone-object-zip}.ts`（3）、MCP/Embed（8）、删除 REST service 层重复 parse（~15–18）。
- 关键改造：
  - multipart FormData 统一映射为字段对象后由 core Schema parse 一次；删除各路由 `typeof fd.get`/`instanceof Blob`/空串分支。
  - Import ZIP 5 个 manifest 增加 core Schema，保留 warning/逐项过滤语义（不要从“忽略坏条目”变成整包失败）；删除 `sourceType → format` 兼容别名（零兼容策略）。
  - MCP 把 `toolDef.inputSchema.parse(rawArgs)` 提前到 audit/SSE target 提取之前；删除 `sse-target.ts`/`audit-runner.ts` 的 raw `typeof`；JSON-RPC envelope 用 Schema 解析一次。
  - Attachments 复用 `attachmentIdSchema`/`sha256HexSchema`/`entityAttachmentRoleSchema`；删除手写 helper。
  - 删除 REST service 层同 Schema 重复 parse（~15–18 个 service），保留派生字段合并后再校验的少数显式边界。**删除前先枚举所有内部调用者**（MCP/Import/Sync/CLI/测试），service 改为接收已解析类型；确实需要原始输入的入口保留显式 parse 边界，避免把错误时机从路由层转移到深层。
  - 统一错误映射：Zod 解析失败 → `InkadeError("VALIDATION_ERROR")`/现有 REST 4xx `issues` 结构；MCP JSON-RPC 保持 `-32700`/`-32600`/`-32602` 标准码；Sync 保持协议错误码；新增边界测试锁住错误码与 `issues` 形状。
  - editor-host `unwrapBridgeSessionEnvelope` 复用 core mobile-bridge envelope。
- 风险：空白字段/非字符串字段从“容忍”变拒绝（明确 4xx 结构）；MCP 错误优先级变化；删除 service reparse 改变内部调用报错时机。需要契约测试 + 相关单测 + embed/mobile-editor/clipper E2E。
- 测试：`contract-parity.test.ts`、`packages/core/src/contracts/*.test.ts`、validators 测试、`mcp/domain-drift.test.ts`、`server/mcp/drift-guard.test.ts`、import 相关测试、`embed.spec.ts`、`mobile-editor-bridge.spec.ts`。

#### Wave 2B：Sync V3 协议 + SDK 响应 + sync-engine 持久化（约 42–48 文件，必须 Spec Review）

- 范围：core `sync/schemas.ts`/`schemas-ops.ts`/`types/sync.ts`（3）、server sync（9）、sync-engine sqlite/core/browser（~16）、SDK/Web（~14）。
- **SDK 响应校验设计约束（本次评审修正）**：`packages/core/src/contracts/endpoint.ts` 明确是 **Zod-free**（phantom types），`packages/sdk` 没有 zod 依赖且 `requestContract` 有 282 个调用点；**不要**新增可选 hook/第二通道，也不要承诺删除 `requestJson<T>` 的 `response.json() as T`（它是通用 transport 的既有边界，全量按端点加 Schema 会引入 Zod/包体/282 点迁移）。本波只做：
  1. 处理 3 处直接 `JSON.parse as`（`sse.ts:112`、`resources/bootstrap.ts:109`、`resources/ai.ts:77`）与 sync-engine 持久化/mapper 边界的 `parseJsonUnknown as`；
  2. Sync 响应（push/pull/checksums）在 server/engine 主线程等已有 Zod 的边界层 parse；**Worker/Tab RPC/SDK/Clipper 使用真正的 Zod-free codec/normalizer**：Wave 0d 先修 `worker-safe.ts:8` 为 `ids-pure.ts`（现有 5 处 Worker/browser 导入复用，不加新子入口/不改白名单），新 codec 放修好后的 worker-safe 或 sync-engine/SDK 自含；不得值导入 core 根 barrel，不得把 Zod 拉进 Worker/SDK/Clipper 注入脚本；**范围界定**：SDK 目前已有 163 处值导入 core 根，本分支只约束新增 codec 不再引入 zod，SDK 全图去 zod 另开分支；在 `apps/web` Vite worker / `wa-sqlite-worker` 实际构建产物加 zod marker/体积断言（不只 Clipper verify-bundles）。
  3. 保留 `requestContract` Zod-free 与 `requestJson` transport cast 作为受信任边界，并在文档中明确这是本分支不处理项（后续如需全量响应校验，另开分支做 Zod-free validator registry）。
- 关键改造：
  - 处理 `sse.ts:112`、`resources/bootstrap.ts:109`、`resources/ai.ts:77` 等直接 `JSON.parse as`；Sync 响应在 server/engine 主线程按已有 `syncPushResponseSchema`/`syncPullResponseSchema`/`syncChecksumsResponseSchema` parse；**不删除** `requestJson<T>` 的 `response.json() as T`（保留为受信任 transport 边界）。
  - sync-engine 主线程（`sqlite/**`、`core/**`）用 core `syncMutationOpSchema`/`syncPushMutationResultSchema`/`syncConflictDetailSchema` parse 一次；删除 `parseJsonUnknown(...) as` 强转；`ReplicaSyncMeta` 定义单一 Schema，替换三份手写校验。**`browser/**` 与 `wa-sqlite-worker` 不得值导入 core 根 barrel（dependency-cruiser 规则），改用 Zod-free codec。**
  - 删除 Sync Push handler 22 次重复 `Schema.parse`（alias rewrite 后统一再校验一次或证明重写保持不变量）。
  - Tab RPC/Worker RPC 共享一套 **Zod-free codec**（不是 Zod Schema）；删除双份浅守卫；保留 fail-closed 行为。
  - SDK replica 16 个 `isStoredXxx` 收敛为边界 `parseStoredEntity`（归属 sync-engine 主线程/SDK 读取边界的 Zod-free parser）；**坏数据跳过+诊断仅限可重建 replica**；outbox/draft/fence 不可静默跳过，必须 fail-closed + 诊断/恢复/迁移。
  - 本地持久化旧行：旧格式一次性迁移/诊断，稳态严格 parse，不保留永久宽容 fallback；D5 fail-closed 护栏保持。
- 风险：畸形/旧版响应从静默 undefined 变显式协议错误；本地 outbox/replica 旧行可能不通过新 Schema；alias rewrite 后不变量；跨标签页/Worker 消息版本；SDK/Worker 包体预算；`browser/**` 导入边界。必须做只读对抗 Spec Review。
- 测试：Sync 协议/属性测试（`engine-v3-semantics`、`engine-v2.pbt`、`engine.pbt`、`protocol-mismatch-guard`、`replica-store-parity`、`sdk-transport`）；新增 parse-serialize 等价属性测试与旧行 fixture；服务端 push/pull/integrity/cutover 测试；`browser-tab-rpc-validation`、`tab-rpc.test.ts`；离线 chaos E2E。

#### Wave 2C：本地持久化 + Desktop/Clipper 边界（仅 2C-1 解析收敛；约 25–30 文件；2C-2 迁移冻结改为 Wave 3.2 的 W3-2c；必须 Spec Review）

- 范围（2C-1）：core/SDK 共享 session-fence/draft **Zod-free codec**（2 新 + 8 子集）、Web sync-runtime、Mobile storage/api、Desktop normalizer、Clipper runtime/storage 的解析收敛（不冻结最终迁移）。
- **依赖修正（P1，消除循环）**：§3 依赖改为 Wave 3 只依赖 `2A/2B/2C-1`；原 2C-2（v4 本地迁移 + 旧格式 fixture）**整体移入 Wave 3.2 的 W3-2c**，排在 W3-2a1/W3-2b3 形状/协议决策之后；迁移前 2C-1 保持不拒绝活跃旧数据（宽容读+诊断），W3-2c 同片完成“迁移/清理 + 严格 parser 切换 + D5 恢复 + fixture”，避免二次迁移或提前拒读活跃 outbox/draft/fence。
- 关键改造：
  - 单一 fence/draft **Zod-free codec**（放修好后的 worker-safe 或 SDK 自含；不引入 zod 到 SDK/Clipper page/Worker）+ 2C-1 解析收敛；W3-2c 再冻结旧格式一次性迁移/诊断与稳态严格 parse；删除 Web/Mobile/SDK 四份手写字段守卫。
  - Desktop sidecar/bridge/markdown-mirror/migration 统一 normalizer；保留 fail-fast 错误信息。
  - Clipper runtime 消息与 storage 统一 **Zod-free normalizer**；page UI 禁止引入 Zod marker（bundle 预算 650KB/1250KB），必要时放 background/options；保留现有 fail-closed 行为；verify-bundles 增加 marker/体积断言。
- 风险：Clipper bundle 预算；Desktop 壳/sidecar 版本偏差；Mobile 无 zod 依赖；Worker/Tab RPC 不能值导入 core 根 barrel。必须 Spec Review。
- 测试：Web/Mobile fence/draft/session 测试、SDK controllers 测试、Desktop bridge/migration 测试、Clipper storage/offline-queue 测试（2C-1 只做解析收敛；旧格式迁移 fixture 归 W3-2c）；`apps/clipper` bundle verify；相关 E2E。

### Wave 3：类型建模

> 先做纯编译期切片，再做会改 wire format 的切片。所有改 REST/Sync/MCP wire 的切片必须一次迁移所有调用方与测试，不保留旧字段兼容解析。每片 ≤40–60 生产文件。

#### Wave 3.1 纯编译期收紧（低风险，先做）

| 切片 | 内容 | 估算文件 | 风险 / 备注 |
| --- | --- | ---: | --- |
| W3-1a | `ArticleEditorHandle` 13 个可选方法改必填（`buildArticleEditorHandle` 已全部实现）；**含测试 stub/工厂**（P2：原估算只算生产文件，漏掉会编译失败的测试 stub） | ~15–20 生产 + 测试 | 无 wire；需 `prepare:mobile-editor`/`verify:mobile-editor` |
| W3-1b | 平台适配能力接口收窄：`PlatformSessionAdapter`（14 可选）、`FindEngineAdapter`（5）、`LocalReplicaStore`（6） | 拆 2 片（~35 + ~25） | 先确认真实能力差异；保留真正平台可选的；跨 sdk/mobile/web/sync-engine，**必须 Spec Review** |
| W3-2a2 | 运行时总提供字段的实体必填化（**仅不在 W3-2a1/2b1/2b2/2b3 范围的字段**）：`AuditLogRecord`（10 三态）、`TaskRecord.scheduledEndDate`、`nextCursor`、搜索/投影记录。`SyncPullEntityRecord.spaceId`、`AdeThreadBinding`、`Space.guidanceDocId`、`WakeEnvelope`、`Outbox` 已归其他 3.2 切片，不重复列 | ~25–35 | 以编译期收紧为主；核对全部构造点；涉及 Sync Zod schema 的收紧与对应 wire 切片同片 |
| W3-4 | Query/DB 内部三态收敛：`ObjectsListQuery` 去 10 个 `null`、合并 3 份 `SyncChangeRecordInput`、DB create/update options 统一 | ~30–40 | 不改 REST JSON；涉及 scope/audit/DB store，**必须 Spec Review** |

#### Wave 3.2 实体/响应形状统一（会改 REST JSON 省略→显式 null，高风险）

**统一表示决策（本次评审定案）**：领域响应字段统一为“显式 `null` 表示无值”，所有 mapper 输出完整字段，消除 REST 条件省略与 Sync 显式 null 两种形状；确实不应出现的字段改为判别联合分支。**因此 W3-2a1 会同时改变 REST 与 Sync 响应 JSON；必须按下方协议版本注意把四个 Sync 常量同步升到 4、更新 TLA+/TLC、D5/namespace/本地迁移与 `docs/INTEGRATION-GUIDE.md`/`ARCHITECTURE.md` 契约测试；不接受只改一侧或静默半改。** Spec Review 只审字段清单与迁移细节，不再决定方向。`inkade.embed.v1`/mobile bridge 若受影响需同步版本/文档。

| 切片 | 内容 | 估算文件 | Spec Review |
| --- | --- | ---: | --- |
| W3-2a0 | **解码前强制前置**：`rg` 枚举全部 `SYNC_SCHEMA_VERSION`/`PROTOCOL_LITE_SYNC_PROTOCOL_VERSION` 消费者（**含 24 个使用 SYNC_SCHEMA_VERSION 断言本地 meta/namespace/draft 的测试文件**：`apps/web/src/lib/{sync-runtime-lifecycle,sync-runtime,sw-helpers}.test.ts`、`packages/sync-engine/src/core/{engine,engine-lifecycle-unit,protocol-mismatch-guard,atomic-write-tx,engine-v2.pbt}.test.ts` 等）并分类 wire vs local；新增 `LOCAL_SYNC_STORAGE_VERSION=3` 并迁移**所有**本地持久化/D5/meta/契约/namespace 消费者（完整清单见下方 Sync 版本注意）；加 parity 测试禁止本地路径直接引用 wire 常量；本片不改 wire 版本 | ~30–40 | 必须（跨 core/sync-engine/apps/web/mobile；必须先于 W3-2a1） |
| W3-2a0b | **测试常量分流预提交（不硬编码未来版本）**：建立 `SYNC_WIRE_PROTOCOL_VERSION = SYNC_MAX_PROTOCOL_VERSION`（引用活常量，而非硬编码 4）与 `LEGACY_WIRE_PROTOCOL_VERSION=3`、`LOCAL_SYNC_STORAGE_VERSION=3` 三个 fixture 桶；将 49 测试/191 处 `protocolVersion: 3` 分成 wire-current（改引用活常量，当前自动=3，a1b 升 4 后自动变 4）/ local（引用 LOCAL，继续=3）/ legacy-v3（`protocol-mismatch-guard`、`browser-storage`、`sync-v3-cutover-integration` 的旧输入 fixture 保留 `LEGACY_WIRE_PROTOCOL_VERSION=3`，禁止被替换）；不改断言值，a0b 单提交全绿；a1b 升四个 wire 常量时测试自动跟随，并加 parity 测试禁止残留硬编码 3/4 与 legacy 误替 | ~50 | 必须（与 W3-2a0 同波；文件数≤60） |
| W3-2a1 | `DocumentSummaryBase` 7 个三态、`OutlineNode` 4 个、`Space` 4 个、`AttachmentRecord` 4 个（类型/mapper 收紧；**旧副本迁移归 W3-2c，W3-2a1 保持宽容读**）、`ViewerContextSnapshot`、`DocumentGraphEdge`；统一 mapper 的省略 vs 显式 null。**拆 W3-2a1a（仅 TS 类型/内部 mapper，不改 JSON 字节，≤45 文件）与 W3-2a1b（显式 null 输出 + 四 wire 常量升 4 + schema literal/协商/TLA+/TLC/docs + 最少断言更新，≤60 文件；共享测试常量已在 a0b 预提交）** | ~35–45 + ~40 | 必须（跨 core/db/server/sdk/web/mobile + wire）；只升四个 wire 常量（不升本地 namespace，见下） |
| W3-2b1 | `AdeThreadBinding` 9 可选/7 三态（补 `targetTitle`、显式 null）、`DispatchEntityCommentResponse`/`SubmitArtifactCommentResponse` 改判别联合、`ReplyEntityCommentBodyInput` | ~35–45 | 必须（跨 ade-kit/editor/server/sdk） |
| W3-2b2 | `WakeEnvelope` 6 三态、`WakeSourcePayload`、`EntityChangedPayload` 9 三态、`EnqueueWakeInput` 11、`OutboxMutationRecord` 6 | ~25–35 | 必须（事件 SSE/realtime/wake 契约） |
| W3-2b3 | `SyncPushMutationResult` 13 可选字段按 `status` 改判别联合；`SyncPullResponse` 3 个可选；`SyncPullEntityRecord.spaceId` **required nullable**（`SpaceId \| null`，保留 tombstone null） | ~20–30 | 必须（Sync 响应契约 + sync-engine 消费）；若判别只收紧 TS/Zod 且 JSON 字节不变需契约测试证明；改 wire 则与 W3-2a1 共用同一 v4 升版 + TLA+ 迁移（不重复升版） |
| W3-2c | **v4 本地存储迁移（原 2C-2）**：新增冻结的 `LEGACY_LOCAL_SYNC_STORAGE_VERSION=3`，给 `computeSyncNamespaceId`/`computeSyncNamespace`/`resolveSyncNamespace` 加显式版本参数（列入 `packages/core/src/sync/deterministic-ids.ts:123`、`packages/sync-engine/src/core/namespace.ts:44`、`browser/namespace-registry.ts:123` 清单），保证迁移时能同时算旧 v3 源键与新 v4 目标键并记入迁移记录。物理键矩阵必须覆盖：`env-and-namespace.ts:240-261`、`wa-sqlite-backend.ts:97-109`（`inkade-sync-${ns}.sqlite`/`inkade-idb-${ns}`）与 `:661,730-732,900-943`、`:109,880-885` CacheStorage、`browser-sqlite-executor.ts:426` `inkade-sqlite-${ns}`、`opfs-blob-storage.ts:160,284` `inkade-blobs/${ns}`/`inkade-blobs-${ns}`、`runtime-methods.ts:69-88` `inkade:sync:client-id:v1:${namespace}`（丢失会改变 clientId 幂等身份）、`desktop-mirror-adapter.ts:28-34` `...ns:${encodeURIComponent(namespace)}`、`namespace-registry.ts:24-25,152-154` `inkade:sync:last_active_namespace`/`known_namespaces`、Mobile `sync-sqlite-store.ts:88,427-433` 契约/库名、Web/Mobile fence/draft keys。拆 W3-2c1 Web存储/OPFS/CacheStorage、W3-2c2 Mobile SQLite/契约、W3-2c3 sync-engine/IDB/OPFS SQLite/Desktop/Clipper；每片：复制/迁移（同时保留 v3）→ 校验/比对 → 切换绑定 → 验证后才清理 v3；回滚测试覆盖清理前窗口；迁移完成后再将 LOCAL/namespace/契约/meta 切到 4 + 严格 parser | ~30–45（拆 3 子片，每片≤45） | 必须（依赖 W3-2a1/2b3；**唯一 v4 本地迁移归属切片**；严格 parser 不得在迁移完成前拒读活跃 outbox/draft/fence） |

#### Wave 3.3 PATCH 手写契约清理与类型噪声收敛（不改 JSON wire）

> 评审修正：JSON 只有“省略=不变 / null=清空”两态；`exactOptionalPropertyTypes` 造成的 `| undefined` 是 TS 噪声，不是需要重写 wire 的三态。**删除全局 `PatchField<T>` 重写 80+ 字段与协议升级计划**；只在真正多态字段使用判别联合。

- 主要工作：
  1. 删除手写重复 contract（如 `UpdateTaskBodyInput` 27 字段与 `updateTaskInputSchema` 完全重复），统一用 `z.input`/`z.infer` 派生；清理重复的 `| undefined` 噪声（先确认调用方是否显式传 undefined，必要时保留）。
  2. 保留现有 REST/Sync JSON 语义（省略=不变、null=清空），不改 wire、不升 Sync 协议；只在确有非 JSON 多态语义的局部用判别联合。
  3. 真正多态返回值/输入（`SyncPushMutationResult` 按 status、`DispatchEntityCommentResponse`/`SubmitArtifactCommentResponse`、`SessionBootUnauthenticatedResponse` 等）在 Wave 3.2 的对应切片处理；MCP `manage_task` 的 action + nullable optional 单独作为 W3-3e（外部宿主 JSON Schema 变化，需 Spec Review）。
- 切片：
  - W3-3a 任务：删 `UpdateTaskBodyInput`，用 `updateTaskInputSchema` 派生；核对 SDK/React/Web/Mobile 类型；~10–20 文件。
  - W3-3b 文档/对象：删重复手写 contract/别名，统一 `z.input`；~15–25 文件。
  - W3-3c 项目/空间/工作流/已保存视图：同上；~15–25 文件。
  - W3-3d 大纲/评论/链接/线程：同上；~20–30 文件。
  - W3-3e MCP action 判别联合：`manage_task` 5 个 nullable optional + `superRefine`、`delegate_task`/`cancel_task`、`mcp/tools/ade.ts` 12、`mcp/schemas.ts` 10；~12–20 文件，外部宿主契约，最后做，**顶层保持扁平 JSON Object，判别联合只在 handler/TS 层，不触发 MCP schema bloat 上限**，更新 `docs/INTEGRATION-GUIDE.md`、`check:mcp-ssot`、MCP 测试。
- 验收：手写重复 contract 0；`contract-parity`/类型检查通过；W3-3a–d 无 JSON wire 变化；`UpdateTaskBodyInput` 引用清零；相关测试通过。**共享面钉死（P2）**：`packages/core/src/sync/schemas-ops.ts:299-302` 直接取 `updateTaskInputSchema.shape` 等；删手写 contract 时不得改变这些共享 schema 的 shape/wire，必须用 contract-parity 测试证明；MCP `manage_task` 顶层必须保持扁平 JSON Object（判别联合只在 handler 内部/TS 类型层，不改顶层 JSON Schema 形状，注意 MCP schema bloat 上限）。

**Sync 协议版本注意（针对实际改 Sync wire 的 W3-2a1/W3-2b3/W3-2c）**：必须同时考虑四个常量：`SYNC_MIN_PROTOCOL_VERSION` / `SYNC_MAX_PROTOCOL_VERSION`（`packages/core/src/types/sync.ts:12-13`）、`SYNC_SCHEMA_VERSION`（同文件 `:14`）、`PROTOCOL_LITE_SYNC_PROTOCOL_VERSION`（`packages/core/src/protocol-lite.ts:6`），当前均为 3；以及 `z.literal(SYNC_MAX_PROTOCOL_VERSION)`（`packages/core/src/sync/schemas.ts:122,269`）、协商（`sync/protocol.ts:89-90`）、`entity-registry.ts:444` 与 `entity-registry.test.ts:63-64` 的硬编码 `!== 3`、`docs/INTEGRATION-GUIDE.md:129` 与 `docs/ARCHITECTURE.md:160` 的 protocolVersion 3、**49 测试文件/191 处 `protocolVersion: 3` 断言（含 3 个 e2e spec：`enterprise-kernel.spec.ts`/`offline-sync-chaos.spec.ts`/`realtime-offline-auth-journeys.spec.ts`）**。`workspaceSchemaVersion` 是服务端 schemaVersion，不是 D5 协议版本。

**关键解耦（P1 修复，必须覆盖全部本地消费者，不只 3 处 namespace）**：`SYNC_SCHEMA_VERSION` 还驱动本地持久化/D5 状态机，必须由 W3-2a0 新增的 `LOCAL_SYNC_STORAGE_VERSION`（仍为 3）接管，完整清单：
- namespace/确定性 ID：`packages/core/src/sync/deterministic-ids.ts:123`、`packages/sync-engine/src/core/namespace.ts:44`、`packages/sync-engine/src/browser/namespace-registry.ts:123`；
- Mobile：`apps/mobile/src/storage/sync-sqlite-store.ts:88,427-433`（`MOBILE_SYNC_CONTRACT_VALUE` 与 `DROP_REPLICA_ZONE_SQL` 契约重置）、`apps/mobile/src/api/offline-sync-controller.ts:164`（namespaceProtocolVersion）、draft/fence 存储版本；
- Web：`apps/web/src/lib/sync-runtime/runtime-methods.ts:467`、`env-and-namespace.ts:290`（`SyncNamespaceMeta.protocolVersion`）；
- sync-engine/D5：`sqlite/replica-mappers.ts:60`（`DEFAULT_REPLICA_META.protocolVersion`）、`core/engine-helpers.ts:195,344`、`core/engine-lifecycle.ts:379,400,438,495,507`、`core/memory-replica-store.ts:41`、`core/protocol-mismatch-guard.ts:308,370`；测试面含 24 个本地 meta/namespace/draft 断言文件（见 W3-2a0）与 `sync-v3-cutover-integration.test.ts:461` 等。

W3-2a0 用 `rg` 全量枚举并做 wire/local 分类 + parity 测试（禁止本地路径直接引用 wire 常量；a0b 按语义分流 fixture，不能把本地断言改成 wire 常量）；随后：
- W3-2a1/W3-2b3 只把四个 **wire** 常量升到 4（+ `z.literal`/协商/硬编码检查/测试/文档/parity 断言 + 更新 `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla` 12 条不变量，TLC 0 违例加入 W3-2b3/full gate）；`LOCAL_SYNC_STORAGE_VERSION` 保持 3，旧 v3 outbox/replica/fence/draft/meta 仍可达，不会触发 D5 mismatch/clear；
- W3-2c 先做本地 v3→v4 数据迁移（outbox/replica/fence/draft/Clipper/Desktop 存储）+ **旧 v3 namespace 物理键（OPFS/CacheStorage/SQLite/contract/localStorage）枚举与迁移** + D5 恢复/旧格式 fixture，再同片把 `LOCAL_SYNC_STORAGE_VERSION`/namespace/契约/meta 切到 4 + 严格 parser，保证每个 commit/回滚窗口不丢旧数据；
- AttachmentRecord 旧副本迁移唯一归 W3-2c；W3-2b3 复用 W3-2a1 已升的 v4，不重复升版。
不可只改一个常量。现有良好范例：`SyncProseBodyChoice`（XOR 互斥字段）与 `SyncMutationOp` 判别联合。

#### Wave 3.4 判别值集中（不改 wire，按领域分片）

| 切片 | 内容 | 估算文件 | 备注 |
| --- | --- | ---: | --- |
| W3-5a | `SyncMutationOp.op` 判别 helper：core `sync-ops.ts`/`op-metadata.ts`、sdk `object-replica.ts`/`document-sync-status.ts`、server `sync-push-*` 穷尽 switch | ~20–30 | 必须 Spec Review（跨 core/sdk/server） |
| W3-5b | sync-engine `op.op` 分支集中：conflict resolver、rebase-merge/outbox、compactor、dependency-graph、alias-rewriter、attachment-refs、push-phase | 拆 2–3 片，每片 ~20–30 | 必须 Spec Review（协议/冲突核心） |
| W3-6 | 领域判别 helper：`DocumentKind`（`doc.kind` 60 处）、`entityType`、`ConnectionState`（63 文件）、`Principal.kind`（56 文件）、`scopeType`；替换裸比较，不改类型/wire | 4–5 片 15–30 | **延后/移出本分支**：低收益包装，只增加间接与 review 负担；本分支只保留 W3-5a/5b 与 W3-3e 判别联合 |

### Wave 4：fallback / 错误 / 断言收敛

> 进入 Wave 4 前先重跑基线：Wave 2/3 之后很多 fallback 和断言会自然消失。所有删除必须确认“缺失/错误语义”是否改变。

#### 4a. 静默 fallback（`?? ""` / `?? []` / `?? {}` / `|| ""`）

- 分类：
  - 领域/业务路径：缺失应失败或返回显式错误 → 删除 fallback，改为显式错误/判别联合；`|| ""` 按类型换 `?? ""` 或删除。
  - 展示层：**不要求把 2k+ 展示层默认值全部迁为命名 helper，也不逐节点 allowlist**（P1/P2）；展示层由 `DISPLAY_PATH_GLOBS` 独立指标 `displayFallbackHits` 只降不升，集中 presenter/display helper 可保留现有默认值；只清理业务/领域路径（`DOMAIN_PATH_GLOBS` 的 `domainFallbackHits` 目标 0）。
  - 真需要默认值的配置/创建路径：保留并加类型约束（`?? DEFAULT_X` 而非空串/空数组魔法值）。
- 按包分片（server/db、sdk/sync-engine、web/mobile、clipper/desktop/editor），每片 ≤40–60 文件；目标：业务/领域路径 `domainFallbackHits` 按 allowlist 外命中 = 0；展示层 `displayFallbackHits` 基线只降；allowlist 只登记域/第三方/scripts 少量例外。
- 测试：每个改为失败的路径补错误断言；展示 helper 补单测；属性测试验证缺失输入不会静默变成空数据。

#### 4b. catch / 静默错误（321 条 `intentional-fallback:` + 163 silent catch + 约 22 `ignoreExpectedError`）

- **先纠正一个误区（评审 P1）**：`ignoreExpectedError` 是空函数（`packages/core/src/errors.ts`），`isSilentCatch` 见到 helper 或注释即视为非 silent；把 321 条 fallback 机械迁到它只是“指标改名清零”，错误仍被吞。必须按行为分类：
  1. 不必要的 try/catch → 直接删除；
  2. 可恢复/需观测 → 传播、记录或显式失败；
  3. 真正预期且非致命 → 才保留 `ignoreExpectedError(err, reasonCode)`，并要求有理由/测试/诊断。
- 不为了凑 321 条而扩展 reason code；只有真实语义缺口才在 `packages/core/src/errors.ts` 的 `ExpectedErrorReasonCode` 与 `scripts/lib/expected-error-audit.ts` 同步新增（带测试与文档）。
- **`ignoredExpectedErrors` 预算时机（P1 修复）**：不要在 Wave 0 以当前约 22 设 ceiling（迁移合法 catch 必然上升并撞 ratchet-lock）。在 Wave 4b 完成行为分类后，再按 reason code 给出具体 per-code ceiling，并**以扁平数字 key 写入 `HEALTH_RATCHET_CEILINGS`**（如 `ignoredExpectedErrors_storage_unavailable: N` 等）**并登记到 `check-ratchet-lock.ts` 内硬编码冻结的 `NEW_KEY_BUDGETS` 常量（含历史遍历，见 Wave 0b）**；一次性引入并只降不升；之前只报告不设 ceiling。同步核对 `silentCatches` 163 与空 catch 182 / `.catch(()=>{})` 79 的计数口径，明确哪些是合法 best-effort 清理（走 `cleanup_best_effort`）；新增 `loggedOnlyCatches` 指标（**AST 规则：catch 块仅含 console/logger 调用与注释、无 rethrow/return/非日志调用/显式错误结果；与 `isSilentCatch` 分离；Wave 0b 先实现确定规则+正反 fixture 并测基线**，基线只降，接入 HealthReport/CEILING_METRICS/冻结预算/§5 矩阵/Wave 6）防止用 console/logger 绕过。
- **成对提交（P1 操作陷阱）**：`isSilentCatch` 把 helper/注释/log 视为非 silent，而 `silentCatches` 只剩 2 个余量（163/165）；每个 commit 必须“删 `intentional-fallback:` 注释 + 同 commit 删除 try/catch 或换成真实行为/helper”，不得先删注释留下 inert catch；新增日志/console 不得作为绕过 silent catch 的手段（Wave 4b 审计 catch 总数/仅日志并吞错）。
- 按领域分 4–5 片（server/db、sdk/sync-engine、web/mobile、clipper/desktop/editor），每片 ≤40–60 文件；目标 `intentionalFallbackCatches` 324 → 0（或最小白名单），`silentCatches` → 0（行为上删除/传播/显式失败，不是只换 helper）。
- 注意：空 `catch` 182 全部带注释，先判断是否合法清理（如关闭连接）；不要把“合理 best-effort”改成抛错导致功能变化。

#### 4c. 非空断言 `!`（176 处）

- 117 处索引访问（`noUncheckedIndexedAccess`）逐个改为显式 guard / `firstOrThrow` 类型化 helper / 数据结构保证非空；33 属性访问、17 调用、9 标识符逐个确认。
- 不改运行时错误时机为静默 `?.`/`??`；若需要提前抛错，必须有测试与错误类型。
- 按包分片；目标 health 口径 `typeAssertionEscapes` 中 `!` 部分 → 0（`nonNullAssertions` 仅作报告拆分观测，不设独立 ceiling）。

#### 4d. 类型断言与 `JSON.parse as`

- `as unknown as` 47 处：按环境 shim / Zod brand / 第三方适配 / 域边界 / 测试 harness 分类，收敛为命名 adapter 或 `satisfies`；剩余无法消除的必须有 allowlist 理由。目标 `asUnknownAsEscapes` → 0（或最小 allowlist）。
- `JSON.parse(...) as` 51 处：全部改为 core Schema parse 或 `parseJsonUnknown` + 类型收窄；失败行为按边界契约（抛错/4xx/诊断）。目标 `jsonParseAs` → 0。
- 分片：server/cli、sync-engine/sdk、web/mobile/clipper、core/editor/desktop、**packages/db / clipper-core / editor-host**（P2：原分片漏了这 3 个包的 4 处 `JSON.parse as`），以及 scripts+fixtures（4g）。

#### 4e. `void promise`（1,417 处，只清高风险）

- 不做全量改写；只修已核实高风险路径：
  - `packages/sdk/src/react/sync/pending-create.ts:83`（async IIFE 无 try/catch，可能卡 pending gate）
  - `packages/sync-engine/src/core/engine*.ts` 的 `void ctx.recordDiagnostic(...)`（`appendDiagnostic` 可 reject）
  - `apps/mobile/src/api/client.ts` 的 `void flushOfflineQueueNow(...)`（无 catch）
  - `apps/clipper/src/ui/sidepanel/useSidePanelAdeActions.ts`（4 秒 interval 异步 IIFE 无 in-flight/abort 守卫）
- 防回流：扩展 `inkade-arch/no-unhandled-mutate-async` 覆盖 **新增** async IIFE 与已知 promise helper（`recordDiagnostic`、`flushOfflineQueueNow`）；**现有 55 处 `void (async` 建基线/allowlist 只降不升（或后续分批修复），不对 55 处无条件 error 造成 lint 红**；为这 4 组高风险路径加回归测试（reject 时不产生 unhandled rejection、pending gate/interval 不重叠）；不启用全量 `no-misused-promises`。目标：已核实高风险未处理 rejection → 0；JSX 事件处理器中的合理 fire-and-forget 保留。

#### 4f. `Record<string, unknown>` / `Partial<T>`

- 领域实体/返回值：替换为具体 interface / 判别联合 / branded type；`Partial<T>` 只保留在真正的 PATCH/query 输入（合法可选，不再改显式命令联合）。
- 第三方库适配（Tiptap attrs、JSON Schema、payload/props）：收敛为命名类型（如 `JsonObject`/`TiptapAttrs`）或 Schema parse 后的类型；目标领域路径 0 处裸 `Record<string, unknown>`，保留最小 allowlist。
- 按包分片；与 Wave 2/3 重叠的文件优先在 Wave 2/3 一起改，避免二次触碰。

#### 4g. scripts + fixtures 存量（P1 补充）

- health 当前包含 `scripts/**`（含 `scripts/fixtures/**` 9 个文件）：已知 `typeAssertionEscapes` 22（8 `as unknown as` + 14 `!`）、`JSON.parse as` 16、`intentional-fallback:` 3（`check-artifacts.ts`/`check-mcp-ssot.ts`）；新指标在 fixtures 的计数以 Wave 0 报告为准。
- 处理策略：能安全清理的清理（如 `check-mcp-ssot.ts:333`、fixtures 中可改显式类型/guard 的断言）；确实属于测试夹具/工具脚本的合法用法写入 allowlist（占预算，不接受无上限白名单）。纳入 Wave 4 分片，避免 `typeAssertionEscapes=0`/`jsonParseAs=0`/`intentionalFallbackCatches=0` 在 scripts 上无法达成。

### Wave 5：UI/React/可测试性（限定范围）

调研结论：全量 677 `useEffect`、326 boolean、510 个弱断言测试文件属于后续独立工作；本分支只纳入调研确认的高价值、低风险切片（约 13 个生产文件 + 5–7 个测试文件，符合 ≤40–60 文件粒度）；高风险异步已在 Wave 4e 统一处理，不在此重复。

| 类别 | 纳入项 | 文件 |
| --- | --- | --- |
| 时间注入 | `apps/web/src/lib/submission-dedupe.ts`、`apps/server/src/auth/principal.ts`、`packages/sync-engine/src/core/attachment-gc.ts`（错误事件时间戳） | 3 生产 |
| boolean 状态机 | `apps/mobile/src/features/settings/SyncHealthContent.tsx`、`apps/mobile/src/editor/DocumentAiAdeSheet.tsx`、`apps/mobile/src/editor/useDocumentPdfStudy.ts`、`packages/editor/src/outline/outline-editor/OutlineMirrorDialog.tsx` | 4 生产 |
| `useEffect` 试点 | `apps/web/src/pages/settings/useIntelligenceSettings.ts`、`apps/web/src/components/AuthGate.tsx`、`apps/web/src/pages/settings/WorkspaceSettings.tsx`、`apps/mobile/src/editor/DocumentRelationsSheet.tsx`、`packages/editor/src/core/DocumentFindBar.tsx`、`packages/editor/src/template/FilterPipelinePopover.tsx` | ~6 生产 |
| 测试补强 | submission-dedupe 冷却边界、principal 过期边界、SyncHealthContent 状态机、pending-create 失败路径、mobile PDF 文档切换、修 `apps/web/src/features/docs/document-autosave-flight.test.ts` 的 `trustTier: "human"` fixture 漂移 | 5–7 测试 |

**UI/可测试性验收（本次评审修正）**：改 `useEffect`/boolean 状态前先写行为测试（旧行为与新行为等价/预期变化）；**涉及 `packages/editor`/`packages/editor-host`/`apps/mobile` 改动必须跑** `bun run prepare:mobile-editor && bun run verify:mobile-editor`（不是“仅可见 UI 时”）；涉及 UI 时同步跑 `bun run check:i18n`、`check:icons`、`check:css-tokens`、`check:motion`、Web↔Mobile parity、`docs/ui-baseline/` 受影响截图更新、E2E（含 a11y）与 `apps/clipper` `bun run verify`（bundle 预算 + zod marker 禁入 page UI）。本 Wave 跨 5 包，**必须做只读对抗 Spec Review**。

**明确延后**（记录在案，不在本分支清零）：

- 全量 `useEffect`（677 处 / 374 文件）与全量 boolean 状态（326 处 / 241 文件）改造。
- SDK 15 文件 48 处时间注入、emergency draft 814 行文件、wake deadline/ask-service 遥测时间。
- 全量 `void` 清理 / `no-misused-promises`。
- 510 个测试文件的弱断言、27 个 `makeDoc`/15 个 `makeTask`/8 个 `makeQueryClient` 重复 fixture、128 个测试文件 `setTimeout`、7 个 `mock.module`。
- `Math.random()` 全域替换（15 个生产点多数是 ID/nonce）。

### Wave 6：最终守卫、文档与全量验证

1. 收紧棘轮：`nestedTernaries=0`、`typeAssertionEscapes=0`（含 `as unknown as`/`!`；`asUnknownAsEscapes`/`nonNullAssertions` 仅报告拆分）、`jsonParseAs=0`、`intentionalFallbackCatches=0`（或最小 allowlist）、`silentCatches=0`、`orEmptyStringFallbacks=0`、`ignoredExpectedErrors` 按 Wave 4b per-code ceiling 只降不升、`loggedOnlyCatches` 基线只降、`eslintDisableDirectives` 上限只降、`allowlistEntries`/`allowlistHits` 只降；`domainFallbackHits`（Wave 4a 后）=0，`displayFallbackHits`/`residualFallbackHits` 只降；`voidExpressions` 保留基线但新增 async IIFE 守卫；封闭联合穷尽性由 `switch-exhaustiveness-check` + `assertNever` 守（无 `switchesWithoutDefault` 指标）。
2. 开启/复核 ESLint 规则：`no-nested-ternary`（Wave 1a 完成后开启）、`eqeqeq`（Wave 0 开启）、`switch-exhaustiveness-check`（Wave 1b 开启）、`@typescript-eslint/no-unnecessary-condition`（先 warn/JSON 基线，只降不升，不直接 error）、`react-hooks/set-state-in-effect` / `no-deriving-state-in-effects`（先基线棘轮，再决定是否 error）；`reportUnusedDisableDirectives` 保持 error 并锁定 eslint-disable 上限。
3. 更新 `scripts/static-guardrails.test.ts` 的 pinned ceilings；运行 `bun run check:ratchet-lock --base-ref main`。
4. 修正文档漂移：`docs/DEVELOPMENT-STANDARDS.md:72` 的 mutation 目标数（359/369 vs 脚本 383 现役/393 总）；`docs/CODE-HYGIENE-LIVING-SPEC.md:59` 的 coverage 桶数/变异目标数（21/36 vs 脚本 23/383），以及其中过期的 19 门禁/15 workspace 等计数；`docs/MOBILE-ARCHITECTURE.md:23` 的 mobile editor 上限（<=7 MiB vs 代码 7.00 软线/8.50 硬顶）与已退役路径；以脚本常量为准。
5. 删除仓库外临时 codemod；确认 `git status` 干净；更新 `docs/CODE-SMELL-INVENTORY.md` 最终状态（已清零项 + 保留 allowlist 项）。
6. 全量门禁：`bun run check:static`（含 `check:knip`、`check:i18n`、`check:icons`、`check:css-tokens`、`check:motion`、`check:deps`、`check:health:strict`、`check:artifacts`）、`bun run lint`、`bun run typecheck`、`bun run test`、`bun run test:coverage`、`bun run test:e2e`、`bun run prepare:mobile-editor && bun run verify:mobile-editor`、`bun run build:plugins`、`bun run build:web`、`bun run --filter @inkade/clipper build && bun run --filter @inkade/clipper verify`、`bun run verify:e2e`、`bun run check:artifacts --require-fresh=ade-plugins,web-dist,cli-dist,mobile-editor-dist,clipper-dist`、Sync 波次/full 跑 TLC（`SyncProtocol.tla` 12 条不变量 0 违例，并加入 CI workflow）；**最终合入硬验收**：全量 `bun run test:mutation` + Android smoke（或书面环境豁免）+ iOS smoke CI 结果。**所有产物构建与 coverage 生成在最终 commit 之后执行**，避免 freshness/stale。
7. 更新外部契约与文档：`docs/INTEGRATION-GUIDE.md`（MCP/embed/SDK 契约）、`docs/ARCHITECTURE.md`/`docs/CODE-HYGIENE-LIVING-SPEC.md` 中受影响部分、`docs/ui-baseline/`（如 UI 视觉受影响）；确认 `check:mcp-ssot`/`check:version-parity` 通过。

## 5. 最终验收目标矩阵

| 指标 | 基线 | 本分支目标 | 守卫 |
| --- | ---: | --- | --- |
| 嵌套三元 | 413 生产 + 330 测试 | 0（生产/scripts 走 health，测试走 ESLint） | ESLint `no-nested-ternary` + health `nestedTernaries=0` |
| `as unknown as` | 47（health 55） | 0（或最小命名 adapter allowlist） | `typeAssertionEscapes` 合并 ceiling（`asUnknownAsEscapes` 仅报告拆分） |
| `JSON.parse(...) as` | 51 | 0 | health `jsonParseAs` + Schema parse |
| 非空断言 `!` | 176（health 190） | 0（health 口径；测试文件不在 health 范围） | `typeAssertionEscapes` 合并 ceiling（`nonNullAssertions` 仅报告拆分） |
| `?? ""` / `?? []` / `?? {}` / `\|\| ""` | 2,234 总计（1,228/800/151/69） | `domainFallbackHits`（DOMAIN_PATH_GLOBS，Wave 4a 后）按 allowlist 外命中 0；`displayFallbackHits`/`residualFallbackHits` 基线只降；所有文件必须归入 domain/display/residual 三类 | Wave 0b 三类基线（report-only）+ Wave 4a 后 health 域/展示/残差指标 + allowlist 预算锁 |
| `loggedOnlyCatches` | Wave 0b 实测基线（AST 规则见 Wave 4b） | 只降不升（禁止用 console/logger 绕过 silent catch） | health/report + CEILING_METRICS + 冻结预算 |
| `eslintDisableDirectives` | 42 全仓 / 19 非测试（Wave 0b 实测） | 基线只降不升（unused 单独报；不是 0） | health/report + `reportUnusedDisableDirectives` + 冻结预算 |
| allowlist 条目/命中 | Wave 0 测 | `allowlistEntries`/`allowlistHits` 只降；per-rule 预算 | HEALTH_RATCHET_CEILINGS + 冻结 NEW_KEY_BUDGETS + 过期 fail-closed |
| `\|\| ""` | 69 | 0（类型安全替换） | health `orEmptyStringFallbacks=0` + `eqeqeq` |
| `==` / `!=` | 86 | 0（允许 `== null`） | ESLint `eqeqeq` |
| `switch` 无 default（封闭联合） | 129 总计 | 封闭联合 0 未穷尽 | `switch-exhaustiveness-check` + `assertNever` |
| `intentionalFallbackCatches` | 324 | 0（或最小 allowlist） | health 棘轮 + `no-silent-catch` |
| `silentCatches` | 163 | 0（行为上删除/传播/显式失败，不是只换 helper） | health 棘轮 + `no-silent-catch` |
| `ignoredExpectedErrors` | 约 22 | Wave 4b 分类后按 reason code 设具体 per-code ceiling（只降不升，不追求 0） | health 棘轮 + ratchet-lock 锁预算 |
| `void` 高风险未处理 rejection | 已核实 4 组 | 0 | 扩展 `no-unhandled-mutate-async`（async IIFE + recordDiagnostic/flushOfflineQueueNow）+ 回归测试 |
| 三态 `?: T \| null \| undefined` | 1,323 | 保留 JSON PATCH 省略/null 合法语义；清理重复手写 contract 与 TS `\| undefined` 噪声；真正多态字段改判别联合 | 类型检查 + contract-parity + Spec Review |
| Zod `.nullable().optional()` | 314 | 仅真正多态字段改判别联合（不强制全清合法 nullable optional） | Schema 测试 + 代码审查 |
| `ArticleEditorHandle` 可选方法 | 13 | 0 | 类型检查 |
| `SyncChangeRecordInput` 重复 | 3 份 | 1 份 | 单一事实源 + 测试 |
| `UpdateTaskBodyInput` 手写重复 | 27 字段 | 0（由 Zod 派生） | 类型检查 + contract-parity |
| `Record<string, unknown>` | 824 | 领域路径 `domainFallbackHits`/Record 指标 0；第三方/JSON 最小 allowlist | Wave 4 后 health `recordStringUnknown` 只降 + allowlist 预算 |
| `Partial<T>` | 285 | 实体/返回值 0；PATCH/query 输入保留合法可选 | Wave 4 后 health `partialTypes` 只降 + allowlist 预算 |
| 全量 `useEffect` / boolean 状态 | 677 / 326 | 仅 Wave 5 试点；其余延后 | 先基线棘轮，不强制清零 |
| 弱断言测试文件 | 510 | 仅 Wave 5 补强；其余延后 | mutation testing + 后续分支 |

## 6. 风险登记与缓解

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 健康棘轮零余量（asNever 3/3、highCC 21/21、maxCC 49/49、fallback 324/324） | codemod 引入任一新项即 CI 红 | 每个 commit 跑 `check:health:strict`；codemod 不新增 `!`/`as`/`catch`/`??`；JSX 提取不增加圈复杂度；任何新增断言/fallback/CJK/silent catch 都会消耗极小余量或直接失败，不能依赖余量 |
| `scripts/check-code-health.ts` 已 990 行（硬顶 1000）；`check-ratchet-lock` 静态解析该文件 `HEALTH_RATCHET_CEILINGS` | 新增指标/移动 ceiling 导致自身超限或 ratchet-lock 解析失败 | Wave 0a 先抽非 ceiling 函数到 `scripts/lib/code-health-report.ts` 释放 ≥100 行；**保留 `HEALTH_RATCHET_CEILINGS` 对象字面量在原文件**；不新增 gate（保持 16 项）；同步 `ZERO_CEILINGS`/合成 fixture/pinned ceiling/live<=ceiling |
| `ignoreExpectedError` 是空函数；`ignoredExpectedErrors` 在迁移时必然上升 | 指标改名清零，或新 ceiling 撞 ratchet-lock | 先行为分类；`ignoredExpectedErrors` 在 Wave 4b 分类后按 reason code 设 per-code ceiling；删注释与改行为必须同 commit（silentCatches 只剩 2 余量） |
| Wave 3.2 显式 null / W3-3e MCP action 改 wire | REST/Sync/MCP 客户端、本地 Outbox、测试全链路受影响 | 决策：W3-2a1 统一显式 null（REST+Sync），同步升四个 Sync 常量到 4 + TLA+/TLC + D5/namespace/本地迁移 + docs；W3-3e 顶层保持扁平 JSON Object；Spec Review 只审字段/迁移细节 |
| W3-2a2/W3-2b3 `SyncPullEntityRecord.spaceId` 越界 tombstone | 改成非空会破坏 fail-closed 无存在性预言机 | 明确 required nullable `SpaceId \| null`（只去 `?`/`undefined`，保留 `null`）；新增 scope-tombstone 契约测试 |
| Wave 2B/2C Zod-free 约束与 Worker/Tab RPC/SDK/Clipper 共享 Schema 冲突 | `check:deps` 失败或 Zod 被打进 Worker/SDK/Clipper bundle | Wave 0d 先修 `worker-safe.ts:8` 为 `ids-pure.ts`（5 处现有导入复用，白名单不变）；Worker/Tab RPC/SDK/Clipper 用真正 Zod-free codec；Zod parse 只在 server/engine 主线程/已有 Zod 边界；apps/web Vite worker / wa-sqlite-worker 产物 marker+体积断言；SDK 全图去 zod 另开分支 |
| Wave 2C 迁移冻结早于 Wave 3.2 形状决策 | 2C 刚冻结的严格 parser/fixture 在 3.2 后二次迁移 | 2C-1 只做解析收敛；原 2C-2 移入 Wave 3.2 的 W3-2c（唯一 v4 本地迁移切片，依赖 W3-2a1/2b3），迁移完成前不拒读活跃旧数据 |
| mutation 本地交集与 CI raw changed-file 门禁不一致 | 本地绿、PR 红；大量受保护文件无靶标 | 本地增加 CI-equivalent 靶标覆盖 dry-run；列出本分支将触碰的受保护文件并前置补靶标（≥85% kill rate）或经批准调整 CI 过滤；不能只靠交集 |
| 阶段总览 Spec Review 列与 AGENTS 跨 ≥3 包强制规则冲突 | 执行者跳过强制评审 | §3 表已标：1a/1b、2A/2B/2C、所有跨 ≥3 包/改 wire 的 Wave 3/4/5 切片必须 Spec Review；§2.5/§8 一致 |
| allowlist 可被无限加条目游戏/与 ESLint 脱节 | 清零验收不可度量 | typed allowlist（AST 指纹/必填过期/owner/预算）；条目数+命中数纳入 ratchet-lock；ESLint 零容忍不读 allowlist；stale/expired/oversized 负向测试；领域指标按 allowlist 外命中计数 |
| health 含 scripts/fixtures（22 断言/16 JSON.parse/3 fallback） | 只按生产分片导致 0 目标无法达成 | Wave 4g 处理 scripts+fixtures（清理或占 allowlist 预算）；三口径计数写清楚 |
| full gate 未构建 clipper-dist 却 require-fresh | 干净 worktree 必然 unbuilt 失败 | 全量门禁先 `bun run --filter @inkade/clipper build && verify`，所有构建/coverage 在最终 commit 后执行 |
| 本地持久化 strict parse 丢数据 | 升级后草稿/fence/outbox 丢失 | W3-2c 产出逐存储迁移矩阵；W3-2a1/b3 只升 wire 常量，`LOCAL_SYNC_STORAGE_VERSION` 保持 3 直到 W3-2c 原子迁移+切严格 parser；一次性迁移后稳态 strict parse，不保留永久宽容 fallback；失败不静默；专项 fixture 测试 |
| Sync V3 协议/冲突语义 | 数据同步错误或冲突处理回归 | Spec Review；四常量统一升版 + 硬编码检查/测试/文档 + TLA+/TLC 0 违例 + 离线 chaos E2E；定点 mutation |
| Clipper bundle / zod marker / Mobile 无 zod | 构建或预算门禁失败 | 共享 Schema 放 core/background；Zod-free normalizer；跑 `apps/clipper` verify 与 `verify:mobile-editor` |
| 测试保护不足（510 文件弱断言） | 语义改动无法被测试发现 | 每个语义切片先补契约/边界测试；属性测试（fast-check）；定点 mutation |
| 大改动 review 疲劳 | 遗漏回归 | 单分支但小 commit；每片 ≤40–60 文件；逐文件 diff；checkpoint |
| 临时 codemod 污染 scripts | knip/health/typecheck 失败 | codemod 放仓库外临时目录；永久守卫抽到 lib 并登记测试 |
| `check:coverage` LCOV 过期 | CI `STALE_LCOV` | 最终 commit 后再生成 coverage；`check:artifacts` 注意残留 dist |
| 其他线程并发提交 / 当前工作树变化 | 基线漂移、评审 READONLY_VIOLATION | 当前 `main`/`dev` 已推进到 `4d29013e`，只剩 2 个未跟踪文档；Wave 0 前重新确认 HEAD/status 并重测基线；新 worktree 从最新 main 建 |
| health 口径 vs 生产审计口径不一致（含 scripts、排除测试） | 基线抄错导致棘轮误报或漏报 | Wave 0 用 `check-code-health.ts` 实测值锁定；文档同时标注生产/health/ESLint 三个口径 |
| 测试文件嵌套三元（330/154；ESLint 复核约 340）未计入原计划 | 开启 `no-nested-ternary` 后测试大面积报错 | Wave 1a 纳入测试文件批次；e2e 1 条已决定纳入清理并开启规则；不留 test override 漏洞 |
| SDK 响应全量 Zod 化违背 Zod-free/包体预算 | SDK/Worker/Clipper bundle 膨胀、282 个调用点难迁移 | 保留 `EndpointDescriptor` Zod-free 与 `requestJson` transport cast（受信任边界）；只处理 3 处直接 `JSON.parse as` + sync-engine 边界；Worker/Tab RPC/SDK 用 Zod-free codec |
| 新增 helper/Schema 触发 coverage/mutation/knip 门禁 | `check:coverage`/`test:mutation`/`check:knip` 失败 | Wave 0 起把 `check:knip`、coverage bucket、protected mutation fail-closed 纳入验收；`--mutate` 只传 changed files 与靶标交集，并做 CI-equivalent 覆盖校验；新文件补测试/靶标；`assertNever` 从修好后的 worker-safe（ids-pure）导出 |
| 单分支长期存在与 main 漂移 | 后期合并冲突、门禁过期 | 每 Wave 收口 rebase/merge main 并重跑 fast/milestone；checkpoint tag |
| 外部宿主契约/文档未同步（MCP/embed/SDK/UI baseline） | 外部宿主或视觉回归 | 列入 Wave 3.3/6 验收：`docs/INTEGRATION-GUIDE.md`、`docs/ui-baseline/`、`build:plugins`、`check:mcp-ssot`、`check:version-parity` |

## 7. 本次计划评审发现的遗漏与修正（2026-12-19，六轮）

第一轮（5 路调研 + 自查）已补入测试嵌套三元、health/ESLint 口径、SDK Zod-free 约束、错误映射、本地持久化版本、reason-code 审计、Poteto 轨道、main 漂移等。第二轮（Poteto blind review，2 席）又发现并已修正以下问题：

**P1（阻断，均已修正）**

1. **`check-code-health.ts` 已 990 行（硬顶 1000）**：原计划往里加 10 个指标会自失败。最终方案：Wave 0a 先抽出非 ceiling 的 report/collector 到 `scripts/lib/code-health-report.ts`（保留 `HEALTH_RATCHET_CEILINGS` 对象字面量在原文件供 ratchet-lock 静态解析，保持 16 项门禁）；Wave 0b 只接入最小指标（`jsonParseAs`），其余噪声指标先 report-only；同步 `knip.json`/`tsconfig.scripts.json`/`ZERO_CEILINGS`/`static-guardrails.test.ts`。
2. **`ignoreExpectedError` 是 no-op**：原计划“321 条 fallback 迁 helper → 0”只是指标改名。改为先按行为分类（删 try/catch / 传播 / 显式失败 / 真正预期才保留）；`ignoredExpectedErrors` 在 Wave 4b 分类后按 reason code 设 per-code ceiling（不在 22 时先设）；不为凑数扩 reason code。
3. **`PatchField<T>` 重写 80+ 字段 wire 属过度改造**：JSON 只有“省略=不变 / null=清空”两态，`| undefined` 是 TS 噪声。W3-3 收缩为删除重复手写 contract、改 `z.input` 派生、清理类型噪声，不改 JSON wire、不升 Sync 协议；只在真正多态字段用判别联合（W3-3e MCP action 单独处理）。
4. **fast gate 的 `test:mutation --mutate <changed files>` 会 fail-closed**：`PROTECTED_MUTATION_PREFIXES` 下无靶标文件会直接失败。改为只传 changed files 与 `DEFAULT_MUTATION_TARGETS` 的交集；切片要改无靶标受保护文件时先补靶标/测试。
5. **`switchesWithoutDefault` 指标与“外部 switch 不加 default”矛盾**：删除该 health 指标；封闭判别联合穷尽性只由 `switch-exhaustiveness-check` + `assertNever` 守。
6. **Sync 版本策略漏 `PROTOCOL_LITE_SYNC_PROTOCOL_VERSION`**：同步升版必须同时考虑四个常量 `SYNC_MIN/MAX_PROTOCOL_VERSION`、`SYNC_SCHEMA_VERSION`、`PROTOCOL_LITE_SYNC_PROTOCOL_VERSION`，以及 `z.literal`/协商、`entity-registry.ts:444` / 测试的硬编码 `!== 3`、`deterministic-ids.ts:123`/`namespace.ts:44`/`namespace-registry.ts:123` 的 namespace 键与 docs；`workspaceSchemaVersion` 不是 D5 协议版本；改 Sync wire 需同步 TLA+/TLC。

**P2/P3（已修正/记录）**

7. **SDK 响应范围收缩**：保留 `requestJson<T>` 的 `response.json() as T` 作为受信任 transport 边界；只处理 3 处直接 `JSON.parse as`（`sse.ts:112`、`bootstrap.ts:109`、`ai.ts:77`）+ sync-engine 边界；删除可选 hook/第二通道设计。
8. **allowlist 机制**：新增 `scripts/lib/code-smell-allowlist.ts`（typed schema、AST 指纹、必填过期、预算，纳入 ratchet-lock）；`recordStringUnknown`/`partialTypes` 等噪声指标在 Wave 4 再设最终 ceiling（Wave 0 只报告基线），不再“可选却在验收矩阵当守卫”。
9. **嵌套三元计数口径**：包级数字是出现次数不是文件数；AST 413/330 与 ESLint 复核约 462/340 有差异，Wave 0 以 ESLint 实测违规数为准并输出文件数/链数/ESLint 违规三列；e2e 另 1 条单独决定。
10. **本地持久化版本矩阵**：W3-2c 产出逐存储迁移矩阵（旧格式识别、一次性迁移 vs 可清空、失败恢复/诊断、旧格式 fixture）；稳态严格 parse，不保留永久宽容 fallback；wire 四常量与本地 namespace/storage 版本解耦。
11. **Wave 3.2 显式 null 的外部版本策略**：已定案 W3-2a1 统一显式 null（REST+Sync），并同步升四个 Sync 常量 + TLA+/TLC + D5/namespace/本地迁移 + `docs/INTEGRATION-GUIDE.md`；不接受只改一侧。
12. **W3-6 领域判别 helper 延后**：低收益包装，移出本分支；本分支只做 W3-5a/5b（SyncMutationOp）与 W3-3e（MCP action）。
13. **Wave 4e 与 Wave 5 重复列高风险异步**：统一归入 Wave 4e，Wave 5 不再重复。
14. **工作树现状/基线**：其他线程已把 19 个 web/e2e 改动提交为 `bf3d4075`，并继续提交了 `4d29013e`；当前 `main`/`dev` 都在 `4d29013e`，只剩 2 个未跟踪文档；Wave 0 从最新 main 建 worktree 并重测基线。
15. **Wave 6 文档漂移指错文件**：`DEVELOPMENT-STANDARDS.md:72` 是 mutation 359/369 vs 383/393；`CODE-HYGIENE-LIVING-SPEC.md:59` 是 coverage 21 桶/36 目标 vs 23/383；`MOBILE-ARCHITECTURE.md:23` 是 <=7 MiB vs 7.00 软线/8.50 硬顶。

### 第二轮盲审（rev_dad1637064a7，P0=1 / P1=14）已吸收的修正

- **P0 health 990 行**：Wave 0a 先抽出非 ceiling 的 report/collector 到 `scripts/lib/code-health-report.ts`，保留 `HEALTH_RATCHET_CEILINGS` 对象字面量在原文件（ratchet-lock 静态解析），保持 16 项门禁；同步 `ZERO_CEILINGS`、合成 fixture、pinned ceiling、live<=ceiling。
- **P1 ignoredExpectedErrors 冲突**：不在 Wave 0 以 22 设 ceiling；Wave 4b 行为分类后按 reason code 给具体 per-code ceiling；删注释与改行为同 commit（silentCatches 只剩 2 余量）；不拿日志/helper 当绕过。
- **P1 Sync 四常量 + TLA+**：统一 `SYNC_MIN/MAX_PROTOCOL_VERSION`、`SYNC_SCHEMA_VERSION`、`PROTOCOL_LITE_SYNC_PROTOCOL_VERSION`，同步 `z.literal`、协商、`entity-registry.ts:444`/测试硬编码、namespace/确定性 ID、docs；W3-2a1/2b3 改 Sync wire 时升版到 4 并更新 `SyncProtocol.tla` 12 条不变量 + TLC 0 违例。
- **P1 Zod-free Worker/SDK/Clipper**：Wave 0d 将 `worker-safe.ts:8` 改为 `export * from "./ids-pure.ts"`（现有 5 处导入复用、白名单不变）；Worker/Tab RPC/SDK/Clipper 用真正 Zod-free codec/normalizer；Zod parse 只在 server/engine 主线程/已有 Zod 边界；apps/web Vite worker/wa-sqlite-worker 构建 marker/体积断言；`assertNever` 从修好后的 worker-safe 导出；坏数据跳过仅限可重建 replica，outbox/draft/fence 必须 fail-closed/迁移；SDK 全图去 zod 另开分支。
- **P1 Wave 2C 顺序**：拆 2C-1（解析收敛，不冻结迁移）与 2C-2（W3-2a1/2b3 形状/协议决策后迁移冻结），避免二次迁移。
- **P1 mutation CI 一致性**：本地增加 CI-equivalent 靶标覆盖 dry-run；列出将触碰的受保护文件并前置补靶标（≥85% kill rate）或经批准调整 CI 过滤，不能只靠交集。
- **P1 Spec Review 表**：§3 表已改为 1a/1b、2A/2B/2C、所有跨 ≥3 包/改 wire 的 Wave 3/4/5 切片必须 Spec Review；与 §2.5/§8 一致。
- **P1 allowlist 可操作/防游戏**：typed schema + AST 指纹 + 必填过期 + 预算；条目数/命中数纳入 ratchet-lock；ESLint 零容忍不读 allowlist；领域指标按 allowlist 外命中计数；stale/expired/oversized 负向测试；eslint-disable 上限 + reportUnusedDisableDirectives。
- **P1 health scripts/fixtures**：新增 Wave 4g 处理 scripts+fixtures（已知 22 断言 / 16 JSON.parse as / 3 fallback），新采集器/allowlist 排除自计数。
- **P1 full gate clipper-dist**：全量门禁先 `bun run --filter @inkade/clipper build && verify`，所有构建/coverage 在最终 commit 后执行；full gate 增加 TLC。
- **P1/P2 其他**：`SyncPullEntityRecord.spaceId` 明确 required nullable（保留 tombstone `null`）；Wave 3.2 统一显式 null 已定案并升四常量；Wave 3.3 钉住 `sync/schemas-ops.ts:299-302` 共享 schema 面；W3-3e 顶层保持扁平 JSON Object；W3-1a 含测试 stub；Wave 4d 补 db/clipper-core/editor-host；Wave 4a 不强制全量展示层 helper；Wave 4e 增加高风险路径回归测试与规则覆盖；Wave 5 补全路径/强制 Spec Review/editor 产物门禁；Wave 0 只冻结高信号指标（其余 report-only 到 Wave 4）；Wave 1b 修正 `scope.ts` 3 处与 `apps/server/src/mcp/mcp-apps-urls.ts` 路径；Wave 6 规则措辞/文档漂移/10 项剩余 P2/P3 已记录。

### 第三轮盲审（rev_ec98fbf0dd55，P0=1 / P1=10）新发现并已吸收

- **worker-safe 不是 Zod-free（P1）**：`worker-safe.ts:8` 经 `ids.ts` 顶层导入 zod；最终方案（更简单）：Wave 0d 直接把 `worker-safe.ts:8` 改为 `export * from "./ids-pure.ts"`（已有 ids-pure；现有 5 处 Worker/browser 导入复用；expected-error-audit 白名单无需改），在 apps/web Vite worker/wa-sqlite-worker 产物加 zod marker/体积断言；明确 SDK 已有 163 处 core 根值导入，本分支只约束新增 codec。
- **2C-2 与 Wave 3.2 依赖成环（P1）**：§3 依赖改为 Wave 3 只依赖 `2A/2B/2C-1`；原 2C-2 移入 Wave 3.2 的 `W3-2c`（唯一 v4 本地迁移归属切片，依赖 W3-2a1/2b3），迁移前 2C-1 不拒读活跃旧数据；W3-2c 同片完成迁移+严格 parser 切换+D5 恢复+旧格式 fixture。
- **allowlist 与 2k+ 展示层存量冲突（P1）**：定义 `DOMAIN_PATH_GLOBS`/`DISPLAY_PATH_GLOBS` 双指标：`domainFallbackHits` 按 allowlist 外命中 ceiling=0（`DOMAIN_PATH_GLOBS` 明确列出），`displayFallbackHits` 仅基线只降、不逐节点 allowlist；allowlist 仅用于少量域/第三方/scripts 例外，预算作为扁平数字 key 写入 `HEALTH_RATCHET_CEILINGS`（`allowlistEntries`/`allowlistHits`）自动被 ratchet-lock 锁定；`ignoredExpectedErrors` per-code 预算同样用扁平数字 key（`ignoredExpectedErrors_*`）；新增 `eslintDisableDirectives`、`loggedOnlyCatches` 指标上限。
- **Wave 0a 其他静态解析面（P2）**：保留 `static-guardrails.test.ts` 从 `check-code-health.ts` 导入的全部符号（re-export 或同步改测试），`m0-structural-gates.test.ts` 合成源保留 `HEALTH_RATCHET_CEILINGS` 字面量；Wave 0c 增加 mutation 靶标覆盖 dry-run（mutation-runner 当前无 dry-run，需新增 `--audit-target-coverage`），枚举约 88 个无靶标受保护源并在切片前置补靶标或经批准调整 CI 过滤。
### 第四轮盲审（rev_e8d7aed39db7，P0=1 / P1=12）新发现并已吸收

- **worker-safe 现有 5 处导入**：不是新增 codec 的问题，而是 `worker-safe.ts:8` 仍 re-export `ids.ts` 拉入 zod；改为 Wave 0d 直接改成 `export * from "./ids-pure.ts"`（仓库已有 Zod-free ids-pure），5 处现有导入复用，白名单不变；Worker zod marker 落到 apps/web Vite worker/wa-sqlite-worker 实际构建。
- **新 key 相对 main 不受 ratchet-lock 锁**：`check-ratchet-lock` 只比较 base 已存在的 key；新增 key 可 first-intro 后静默抬高。最终方案（第五轮修正）：在 `check-ratchet-lock.ts` 内硬编码冻结 `NEW_KEY_BUDGETS`（不新增 FILES surface），并遍历 `git rev-list --first-parent <merge-base>..HEAD` 逐 commit 比较新 key/冻结预算，任一抬高即失败；负向测试覆盖真实 git 历史和“只抬 ceiling/只抬预算/两者同抬”；同步 `HealthRatchetCeilings` 接口/`ALL_CEILING_KEYS`/`parse`/`ZERO_CEILINGS`/合成 fixture，Wave 4b `ignoredExpectedErrors_*` 也登记。
- **allowlist/domain 分类不可度量**：改为 `scripts/lib/code-smell-path-classification.ts` 固化完整 domain/display 表（不以“等”作为验收）；所有文件归入 domain/display/residual 三类（默认 residual，不允许无归类黑洞）；Wave 0b 输出三类基线并将 domain/display/residual 以 live 基线接入 health（只降，不设 0），Wave 4a 清理后 domainFallbackHits（allowlist 外）收紧到 0；同一分类用于 Record/Partial 等指标；allowlist fingerprint 算法/self-scan 排除/per-rule 预算与冻结预算锁定。
- **v4 常量与本地 namespace 冲突**：新增 `LOCAL_SYNC_STORAGE_VERSION` 解耦；W3-2a1/W3-2b3 只升四个 wire 常量到 4，本地 namespace/storage version 保持 3；W3-2c 先迁移 v3→v4 本地数据再原子切 namespace/storage version + 严格 parser；AttachmentRecord 旧副本迁移唯一归 W3-2c，W3-2a1 保持宽容读；风险表旧“Wave 2C Spec”改为 W3-2c。
- **其他 P2/P3**：W3-2a1 拆 a1a/a1b（避免 35–45 生产 + 46 测试同 commit 超 60）；W3-2a2 去掉重叠字段；Sync 测试面更新为约 49 文件/191 处（含 e2e）；Wave 1a 叶子包 69 文件拆 2 批并扫 scripts/e2e；Wave 0c 列入 §8；`loggedOnlyCatches`/`eslintDisableDirectives` 接入 HealthReport/CEILING_METRICS/§5 矩阵/Wave 6；全量 gate 硬门禁含 TLC/clipper build；Wave 6 文档漂移补 CODE-HYGIENE 19 门禁/15 workspace、MOBILE retired path。

### 第五轮盲审（rev_74c0e1a16b6d）新发现并已吸收

- **本地持久化解耦不完整（P1）**：`SYNC_SCHEMA_VERSION` 还驱动 Mobile `sync-sqlite-store` 契约/`DROP_REPLICA_ZONE_SQL`、offline-sync-controller、Web `SyncNamespaceMeta.protocolVersion`/`runtime-methods`、sync-engine `DEFAULT_REPLICA_META.protocolVersion`/`engine-helpers`/`engine-lifecycle`/`regime`/`memory-replica-store`/`protocol-mismatch-guard`/cutover 测试等；新增 W3-2a0 前置切片全量枚举并改用 `LOCAL_SYNC_STORAGE_VERSION=3`，加 parity 测试禁止本地路径引用 wire 常量；W3-2a0b 纯机械把 49 测试/191 处 `protocolVersion: 3` 字面量换成共享 fixture/常量；W3-2a1 拆 a1a（仅 TS 类型/内部 mapper，不改 JSON）与 a1b（显式 null + wire 常量 + TLA+/TLC/docs 原子提交）；W3-2c 才迁本地 v3→v4。
- **新 key 锁定仍不可锚定（P1）**：新增文件型 surface 在 base 缺失会 fail，manifest 与 ceiling 同 commit 可同抬。改为在 `check-ratchet-lock.ts` 内硬编码冻结 `NEW_KEY_BUDGETS`（不新增 FILES surface）+ 遍历 `git rev-list --first-parent <merge-base>..HEAD` 逐 commit 比较新 key/冻结预算，任一抬高失败；负向测试覆盖真实 git 历史与“只抬 ceiling/只抬预算/两者同抬”。
- **其他修正**：full gate 去掉重复 `check:coverage`（`test:coverage` 已含）；最终合入硬验收含全量 mutation + Android/iOS smoke（或书面豁免）+ CI TLC；Wave 0d 改生产代码，§3 标 Wave 0 Spec Review **必须**；Wave 1a 纳入 scripts 4 处间接嵌套（`scripts/fixtures/datasets/rich/*`、`scripts/lib/*`）并统一 AST/ESLint 口径；`eslintDisableDirectives` 基线 42/19（不是 0），`loggedOnlyCatches` 定义 AST 规则+正反 fixture+冻结预算；`void (async` 现有 55 处建基线只降（新增代码 error）；Wave 0b 把 domain/display/residual 以 live 基线接入 health；Wave 0c mutation dry-run 写入 §8 验收；inventory 旧数字（switch 221、空 catch 3、UpdateTaskBodyInput 147）列入 Wave 0 文档修订清单；§7 标题/display helper/e2e 矛盾全部统一。

### 第六轮盲审（rev_004bed30b51b）新发现并已吸收

- **W3-2a0 漏 24 个本地 meta/namespace/draft 测试文件**：把 `apps/web/src/lib/{sync-runtime-lifecycle,sync-runtime,sw-helpers}.test.ts`、`packages/sync-engine/src/core/{engine,engine-lifecycle-unit,protocol-mismatch-guard,atomic-write-tx,engine-v2.pbt}.test.ts` 等 24 个使用 `SYNC_SCHEMA_VERSION` 断言本地状态的文件纳入 W3-2a0；W3-2a0b 建立 `SYNC_WIRE_PROTOCOL_VERSION=4` 与 `LOCAL_SYNC_STORAGE_VERSION=3` 两套共享 fixture，按语义分流 49 文件/191 处字面量，禁止单一常量混淆；加 parity 测试。
- **W3-2c 漏旧 v3 namespace 物理键迁移**：新增迁移矩阵覆盖 `env-and-namespace.ts:240-261` outbox transfer、`wa-sqlite-backend.ts` `CacheStorage("inkade-att-${namespace}")`、`opfs-blob-storage.ts` `inkade-blobs/${namespace}`/`inkade-blobs-${namespace}`、Mobile `sync-sqlite-store.ts:88,427-433` 契约/库名、Web/Mobile fence/draft keys；拆 W3-2c1 Web、W3-2c2 Mobile、W3-2c3 sync-engine/Desktop/Clipper，每片复制/迁移→校验→切换→最后清理 v3，不先删旧键；迁移完成后才切 LOCAL/namespace/契约/meta=4 + 严格 parser。
- 其余第五轮 P2/P3 修正保留（full gate `test:coverage` 去重、全量 mutation+Android/iOS smoke 硬验收、CI TLC、Wave 0d Spec Review 必须、Wave 1a scripts 4 处、eslint-disable 42/19、loggedOnlyCatches AST 规则+fixture、void async IIFE 55 处基线只降、Wave 0b 分类指标基线、Wave 0c dry-run 验收、inventory 旧数字修订等）。

## 8. 立即开工顺序（Wave 0 清单）

1. 从最新 `main`（当前 `4d29013e`）创建 `refactor/code-smell-zeroing` 的独立 worktree；移入 `docs/CODE-SMELL-INVENTORY.md` 与本文档。
2. 在当前最新 `main` 上重跑生产/health/ESLint 三套基线并更新本文档第 1 节（含 2,234 fallback 的 domain/display/residual 分类基线）。
3. **Wave 0a**：把 `scripts/check-code-health.ts` 中非 ceiling 的 report/collector 纯函数抽到 `scripts/lib/code-health-report.ts`，**保留 `HEALTH_RATCHET_CEILINGS`、`HEALTH_MONOTONIC_UPPER_CAPS` 常量与 `LEGACY_HIGH_COMPLEXITY_FREEZE_LIST` 原文在原文件**；保留 `static-guardrails.test.ts` 导入的全部符号（re-export 或同步改测试）与 `m0-structural-gates.test.ts` 合成源字面量；同步 `knip.json`/`tsconfig.scripts.json`/`static-guardrails.test.ts` 合成 fixture 与 pinned 断言；保持 `check:static` 16 项；跑 `check:health:strict`/`check:ratchet-lock`/`check:knip`。
4. **Wave 0b**：新增 `scripts/lib/code-smell-metrics.ts`、`scripts/lib/code-smell-path-classification.ts`、`scripts/lib/code-smell-allowlist.ts`、`scripts/check-code-smell-report.ts`（最小 health 指标 `jsonParseAs` + `nestedTernaries` + `domainFallbackHits`/`displayFallbackHits`/`residualFallbackHits` live 基线 ceiling；`nullishEmpty*`/Record/Partial/void 先 report-only）；扩展 `check-ratchet-lock` 的冻结 `NEW_KEY_BUDGETS` + 历史遍历与负向测试；接入 `HealthReport`/`CEILING_METRICS`/`parseHealthRatchetCeilingsFromSource`/`printSummary`/`ZERO_CEILINGS`/pinned ceilings/合成 fixture/live<=ceiling；不新增 `switchesWithoutDefault`；不拆 `typeAssertionEscapes` 独立 ceiling；`ignoredExpectedErrors` 留到 Wave 4b。
5. `eslint.config.mjs` 加 `eqeqeq`（`null: "ignore"`）与 `reportUnusedDisableDirectives`；新增 `eslintDisableDirectives` 计数脚本/基线。
6. **Wave 0c/0d**：新增 mutation 靶标覆盖 dry-run（`--audit-target-coverage`，明确输出格式/退出码：raw changed protected file 无靶标 fail、纯 barrel/retired 豁免通过；无靶标 fail-closed/barrel 豁免的负向单测）并枚举约 88 个无靶标受保护源；把 `worker-safe.ts:8` 改为 `export * from "./ids-pure.ts"`，验证 5 处导入与 apps/web Vite worker / wa-sqlite-worker 产物 zod marker/体积断言；`assertNever` 从此纯入口导出。
7. 跑 Wave 0 验收：`bun run check:health:strict`、`bun run check:ratchet-lock --base-ref main`、`bun run check:privacy-hygiene`、`bun run check:knip`、`scripts/static-guardrails.test.ts`；**显式跑新 mutation dry-run 验收入口**（如 `bun run test:mutation --audit-target-coverage --mutate <raw changed protected files>`）及无靶标 fail-closed 负向测试；确认 `check:static` 仍为 16 项；跑 sync-engine worker/tab 测试；更新 inventory 旧数字（switch 221、空 catch 3、UpdateTaskBodyInput 147 等）并在 Wave 0 文档修订清单复核。
8. 准备 Wave 1a 的 TS Compiler API codemod（仓库外临时脚本），先 dry-run 输出生产约 413 链/305 文件 + 测试约 330/154 文件 + e2e 1 条（ESLint 实测违规为准）的逐文件报告，确认第一批叶子包（拆 2 批、≤40–60 文件）diff；每个 Wave 收口按 Poteto Engineering 跑 `wh_gate` fast → `wh_review` 2 seats → 0 blocking → `wh_workspace.commit`。
