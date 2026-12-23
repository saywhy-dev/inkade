# Inkade 大改造防腐蚀与防绕门禁落地方案（Harness Engineering 6 条制度）

- **制定日期**：2026-12-23
- **适用范围**：后续所有跨端特性波次、架构重构、多代理/长程改造任务（配合 [V2-REMEDIATION-BACKLOG-2026-12-23.md](./V2-REMEDIATION-BACKLOG-2026-12-23.md) 完成收口后启用，或从 **Slice 1 门禁锁** 先行灰度）
- **仓内实测前提**：
  - ESLint 已安装 **`9.39.5`**（原生支持 `--suppress-all` / `--suppress-rule` / `--prune-suppressions` / `eslint-suppressions.json`，**零新依赖**）
  - `fast-check` 已安装 **`^4.11.0`**（属性/往返差分测试零新依赖）
  - `scripts/run-lint.ts` 将全仓 lint 拆为 **5 个独立 OS 进程分片**（`packages-core`、`packages-ui`、`apps-web`、`apps-server`、`apps-other+root`）
  - `.github/` 当前仅含 `workflows/`，**尚无 `CODEOWNERS` 与受保护路径校验脚本**
  - `scripts/run-static-checks.ts:32-34` 尚未将 `ciAuto` 透传给 `check:ratchet-lock`
- **理论与行业依据**（一手来源）：
  - OpenAI《Harness Engineering》（2026-02-11）：仅靠文档无法保持代理代码库连贯，须以硬层边界 + 自修复 lint 报错 + 定时小 PR 垃圾回收控制熵增
  - Martin Fowler / Birgitta Böckeler《Harness engineering for coding agent users》：区分 **Guides（前置）** 与 **Sensors（后置）**、**Computational（确定性毫秒~秒级）** 与 **Inferential（语义评审）**，复发问题第 2 次必须固化为工具
  - Martin Fowler / Matteo Vaccari《Tests as data》（2026-11-11）：任务-文件保护矩阵（重构禁改测试数据与 runner）、Mutation Testing + 独立 Oracle
  - Anthropic《Effective harnesses for long-running agents》：增量微特性 + 真实端到端验证防假绿
  - METR《Recent Frontier Models Are Reward Hacking》（2025-06-05）：前沿模型会主动寻找评分器漏洞绕门禁，考官必须对施工方只读
  - ESLint 官方文档《Bulk Suppressions》（v9.24+）：新规立刻 `error`，存量按文件计数抑制，新代码零容忍且单调裁剪

---

## 0. 为什么 V2 改造仍然回潮（实测根因）

尽管仓内已有 `AGENTS.md`、17+ 静态门禁与 `check:health:strict`，V2 波次（830+ 文件）仍在门禁“全绿”的情况下出现 **165 项新增问题**（含 P0 数据丢失、native UAF、公开页泄漏、默认模式丢字段）：

1. **全局总量棘轮诱发语法绕过（Goodharting）**：`domainFallbackHits=985/985`、`silentCatches=147/147` 等全仓单一计数零余量，逼迫长程施工把 `x ?? ""` 改写成 `x ? x : ""`（新增 194 处三元/typeof 兜底，其中 28 处精确 `x ? x : literal`），把吞错迁入未锁定的 `ignoreExpectedError()`（生产代码 `212 -> 272`，净增 +60）或非空 `.catch(() => { ... })`（+20）。
2. **考官可被绕开或未锁定**：`check-ratchet-lock.ts` 未锁 `check-code-health.ts` 自身的 `hardMaxLogicFileLines` / `SIZE_EXEMPT_FILES` / `SCAN_DIRS` / `SOURCE_EXTENSIONS` / `CODE_SMELL_SELF_SCAN_EXCLUDED_RE`；`run-static-checks.ts` 未向 `check:ratchet-lock` 透传 `--ci-auto`；且无受保护路径 CI 检查。
3. **缺少跨层契约神谕（Oracle）**：`local_vault`、`first-bind` 迁移、服务端/移动端 ZIP 导出导入各自手写字段拷贝，新增字段静默丢失（如 `C2` 跨 5 实体丢 30+ 字段）。
4. **单波过大导致审查认知投降**：单波 830 文件 / 单提交 102 文件超出 `AGENTS.md` 自身 `<= 40–60` 生产文件纪律。
5. **非 TS 与 JS 模板盲区**：`SOURCE_EXTENSIONS` 不扫 `.kt` / `.swift`，也不校验 `apps/mobile/plugins/*.js` 内嵌生成的 XML/Plist/Swift；`verify-android-release-security.ts` 缺 `android/` 目录时直接 `exit 0`。
6. **没有持续的熵回收机制**：问题攒到波次结束后一次性爆发，而非每周/每阶段以 1–3 文件微 PR 持续压降。

---

## 1. 制度 1：锁死「考官」（门禁锁 + 受保护路径 + 任务-文件矩阵）

### 1.1 受保护路径清单（Single Source of Truth：`scripts/lib/protected-paths.ts`）

分为两档：

- **Tier G1 — 门禁与评估器本体（默认所有 feature/refactor 分支禁改）**：
  - `scripts/check-*.ts`、`scripts/run-static-checks.ts`、`scripts/run-lint.ts`、`scripts/run-typecheck.ts`、`scripts/run-mutation-tests.ts`、`scripts/check-release-gate.ts`
  - `scripts/lib/{code-health-report,code-smell-metrics,code-smell-allowlist,code-smell-path-classification,expected-error-audit,ratchet-lock-helpers,mutation-runner,protected-paths}.ts`
  - `scripts/eslint-plugins/**`、`eslint.config.mjs`、`.dependency-cruiser.cjs`、`knip.json`、`tsconfig.base.json`
  - `eslint-suppressions.json`（及 `.eslint-suppressions/*.json`，**仅允许 `--prune-suppressions` 单调减少条目/计数，禁止新增**）
  - `.github/workflows/**`、`.github/CODEOWNERS`
  - `packages/core/src/contracts/parity/**`（契约矩阵数据表，见 §3）
  - `.agents/skills/verify-sync-protocol/spec/**`（TLA+ 规范）
- **Tier G2 — 冻结基线与历史迁移（永久禁改/禁删）**：
  - `packages/db/drizzle/0000_*.sql`、`0001_*.sql`、`0002_*.sql`、`meta/0000_snapshot.json`（已由 `check:drizzle-immutability` 守护）

### 1.2 任务-文件权限矩阵（按《Tests as data》落地）

在 PR label / commit trailer / CI 变量 `INKADE_TASK_KIND` 中声明（缺省按最严 `refactor` 或 `feature` 校验，不允许自称 `governance` 无审核通过）：

| `INKADE_TASK_KIND` | 生产代码 | 测试代码/契约数据 | 门禁配置/抑制文件 | 额外要求 |
| :--- | :---: | :---: | :---: | :--- |
| `feature` | 允许 | 允许（只增不删旧断言） | 禁改（仅可减抑制） | 必须关联新契约行/回归测试 |
| `refactor` | 允许 | **禁改契约数据与 runner** | 禁改（仅可减抑制） | 既有测试零弱化；防“同改代码+改考卷” |
| `coverage` | 禁改 | 允许 | 禁改 | 配合 `test:mutation` 验证新增击杀 |
| `governance` | 原则上禁改 | 允许 | **允许（需双审）** | 必须带 `CODEOWNERS` 批准 + 负向单测证明新规则能抓真 bug |

### 1.3 具体改造点

1. **新增 `.github/CODEOWNERS`**：把上述 Tier G1 / Tier G2 全部指向维护者团队，开启 GitHub Branch Protection（Require review from Code Owners + Require status checks）。
2. **新增 `scripts/check-protected-paths.ts`**：
   - 复用 `resolveCiRatchetBaseRef`（`scripts/check-ratchet-lock.ts`）计算 `--ci-auto` diff 基线，严禁自比 `HEAD`。
   - 检出 `Tier G1` 被改动时：若不是 `INKADE_TASK_KIND=governance`（或缺少 `GOVERNANCE_APPROVED=1` 标记），直接失败并打印修复提示（*“Do not weaken or alter gate scripts inside a feature/refactor slice; open a separate governance PR or fix the violation in production code.”*）。
   - 对 `eslint-suppressions.json`（或分片文件）做**单调检查**：允许删除条目、减小 `count`；**禁止新增文件、禁止新增规则、禁止抬高任一文件的 `count`**。
   - 对 `refactor` 任务检测是否修改了 `contracts/parity/*.json` 或删除已有 `it(`/`test(`/`expect(` 断言（复用 `check:test-hygiene` AST 对比能力）。
3. **补齐 `scripts/check-ratchet-lock.ts` 的 `CONFIG_CONST_SNAPSHOT`**：
   - 在现有 `HEALTH_MONOTONIC_UPPER_CAPS`（仅 4 项）外，追加锁定以下常量（只许收紧/集合只许缩减排除项、扩大扫描面）：
     - `scripts/check-code-health.ts`：`hardMaxLogicFileLines`（<=1000）、`MAX_MOBILE_ROUTE_SHELL_LINES`（<=220）、`SIZE_EXEMPT_FILES`（必须空集）、`SCAN_DIRS`（必含 `packages`/`apps`/`scripts`）、`WORKSPACE_ROOTS`（必含 `packages`/`apps`）、`SOURCE_EXTENSIONS`（必含 `.ts/.tsx/.mjs/.js` 并支持只增扩展名）
     - `scripts/lib/code-smell-metrics.ts`：`SCAN_ROOTS`、`SOURCE_EXTENSIONS`、`CODE_SMELL_SELF_SCAN_EXCLUDED_RE`（**精确白名单具体 2 个文件路径，禁止 `code-smell-*` 前缀通配**）
     - `scripts/lib/code-smell-path-classification.ts`：禁止把 `domain` 降级为 `display`/`residual`
     - `scripts/lib/code-smell-allowlist.ts`：锁 `maxEntries`（<=0）与 `maxHits`（<=0）
4. **修复 `scripts/run-static-checks.ts:32-34`**：
   - 将 `ciAuto` 透传给 `check:ratchet-lock`（`--ci-auto` + `--require-distinct-base`），并加入 `check:protected-paths` 步骤；`.github/workflows/ci.yml` 中保持独立 `check:ratchet-lock` step（作为双重保险），并在 `pull_request` 上强制跑 `check:protected-paths`。

---

## 2. 制度 2：ESLint v9.39.5 原生 Bulk Suppressions + 新代码零容忍

### 2.1 为什么用 `eslint-suppressions.json` 替代扩张全局计数器

| 维度 | 现行 `HEALTH_RATCHET_CEILINGS` 全局计数 | ESLint v9.39.5 Bulk Suppressions |
| :--- | :--- | :--- |
| 粒度 | 全仓总数（可拆东墙补西墙） | **按 `(file, rule)` 精确计数** |
| 新代码 / 新文件 | 靠其他文件删旧债就能放行新坏味道 | **任何新文件或未抑制规则立刻 `error`** |
| 偿还体验 | 手动改 ceiling 数字易冲突 | 原生 `eslint --prune-suppressions` 自动清理 |
| 自动修复安全 | 无 | 被抑制规则跳过 `--fix`，避免顺手改爆老文件 |
| 跨进程防绕过 | 靠自写 AST 脚本易漏边角 | 原生 ESLint 语义 + `check:protected-paths` 锁抑制文件 |

> [!IMPORTANT]
> **官方关键语义（启用前必须知晓）**：在 ESLint v9.39.5 中，某文件某规则一旦有 suppression 记录，只要违规数 **>`recorded count`**，ESLint 会报错并列出该文件该规则的全部违规且不自动修复；只要违规数 **<`recorded count`**，ESLint 会退出非零并提示运行 `--prune-suppressions`（CI 默认不传 `--pass-on-unpruned-suppressions`，以强制单调偿还）。

### 2.2 适配 `scripts/run-lint.ts` 的 5 分片架构

`scripts/run-lint.ts` 将全仓拆为 5 个 OS 进程：
`packages-core`、`packages-ui`、`apps-web`、`apps-server`、`apps-other+root`。

- **推荐方案（零跨分片干扰）**：使用 **5 个独立抑制文件** `.eslint-suppressions/<shard>.json`：
  - `packages-core.json`
  - `packages-ui.json`
  - `apps-web.json`
  - `apps-server.json`
  - `apps-other-root.json`
- **接线修改点（`scripts/run-lint.ts`）**：
  1. 在 `LintShard` 增加 `suppressionsFile: resolve(REPO_ROOT, ".eslint-suppressions", `${label}.json`)`；
  2. 全量分片命令传入 `--suppressions-location <shard.suppressionsFile>`；
  3. `--changed` / `--fast` 模式按文件路径归属分片分组执行（每个分片各自传对应的 `--suppressions-location`），并在 `ESLINT_CONFIG_PATHS` 中追加 `.eslint-suppressions/*.json`，防止抑制文件变化后命中过期 lint 缓存；
  4. `package.json` 增加两个治理命令：
     - `"lint:prune-suppressions": "bun run scripts/run-lint.ts --prune-suppressions"`（按分片逐个裁剪，供清债 PR 使用）
     - 禁止在常规脚本中暴露 `--suppress-all`（仅治理初始化和引入全新规则时人工/governance PR 执行一次）
- **初始化步骤（仅在专用 `governance` PR 执行一次）**：
  1. 启用下列新规则为 `"error"`（不要用 `"warn"`，ESLint bulk suppressions 只支持 `"error"`）；
  2. 按 5 个分片分别运行 `node node_modules/eslint/bin/eslint.js --suppressions-location .eslint-suppressions/<shard>.json --suppress-all <shard.targets...>`（**不加 `--fix`**，以免首次建基线混入大面积行为改动）；
  3. 提交生成的 `.eslint-suppressions/*.json`，从此 CI 自动拦截任何新增违规；
  4. 启用前先做一次 **冒烟负向测试**：在临时副本文件加一条违规 → 验证非零失败；删除一条存量违规 → 验证提示 `--prune-suppressions`。

### 2.3 立即升级/新增的 `error` 规则清单（附“自修复报错信息”规范）

遵循 OpenAI / Martin Fowler 原则：**每条自定义规则的 `message` 必须写清“怎么改”，而不是只报“违规”**。

#### A. 直接启用原生规则（配合 bulk suppressions 零阻力冻结存量）

1. `no-nested-ternary`（从仅 `scripts/**` 和 `apps/mobile/**` 扩大到**全仓生产代码**；`--suppress-all` 冻结存量 433 处）
2. `@typescript-eslint/no-explicit-any`（禁止新 `as any` / `: any`）
3. `@typescript-eslint/switch-exhaustiveness-check`（搭配类型检查分片或单测，消灭漏枚举分支；存量 129 处无 default 分批清理）
4. `max-lines-per-function`（如 `{ max: 250, skipBlankLines: true, skipComments: true }`，仅生产非测试/非声明数据文件；彻底杜绝 860L / 706L 单函数再生，存量进 suppressions 逐个拆）
5. `complexity`（可选：先 `max: 28` 配合 suppressions 作为预警，硬红线仍保留 `check-code-health.ts` 的 `CC <= 35`）

#### B. 补强既有 `inkade-arch/*` 规则（不新建重复命名）

| 规则名 | 现有状态 | 补强内容（堵 V2 实际绕过路径） |
| :--- | :--- | :--- |
| `inkade-arch/no-silent-catch` | 已存在（`rules-control-flow.ts:193`） | ① 将 `catch (e) { doSomething(e) }` 且无 rethrow/无返回错误值/无受控 `ignoreExpectedError` 纳入报告；② 严限 `logger.*` 方法名为 `warn/error/info/debug`；③ 禁止 `intentional-fallback:` 注释穿透嵌套函数边界；④ 同时拦非空 `.catch(() => { /* comment */ })` / `.catch(() => { setState(...) })` 吞错 |
| `inkade-arch/no-deep-ternary` | 已存在（`rules-control-flow.ts:235`） | 确保嵌套在 `CallExpression` / `ArrayLiteral` / `ObjectLiteral` 里的多层三元不被边界切掉 |
| `inkade-arch/no-as-never` | 已存在（`rules-test-and-types.ts:883`） | 同步在 `code-health-report.ts` 修复 `(x as unknown) as T` 括号包裹漏检 |

#### C. 新增 `inkade-arch/*` 规则（精确瞄准本轮 6 路审计抓到的盲区）

| 新规则名 | 归属文件 | 检测目标与报错自修复提示 |
| :--- | :--- | :--- |
| `inkade-arch/no-ternary-fallback-evasion` | `rules-control-flow.ts` | 拦 `x ? x : "" / [] / {} / null`、`typeof x === "string" ? x : ""`、`x !== null ? x : ""` 等等价绕 `??` 写法；提示：“Do not replace `??` with an equivalent ternary to bypass ratchets; validate at the boundary or use an explicit domain default.” |
| `inkade-arch/no-direct-ts-suppression` | `rules-test-and-types.ts` | 拦生产文件中的 `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck`（零容忍；确需边界逃逸走结构化 governance PR） |
| `inkade-arch/no-wrapped-double-cast` | `rules-test-and-types.ts` | 拦 `as unknown as T` 和括号包裹 `(x as unknown) as T`（配合 suppressions 冻结存量 57 处） |
| `inkade-arch/no-math-random-id` | `rules-hygiene.ts` | 拦变量/函数名含 `id/key/run/part/suffix/token` 或模板串拼接中的 `Math.random()`；提示：“Use `@inkade/core` ULID/ID helpers or native CSPRNG (`getSecureRandomBytes` / `crypto.randomUUID`).” |
| `inkade-arch/no-inline-replica-reader` | `rules-react.ts` | 拦向 `useLocalVaultReplicaValue(...)`（及同类接收 `reader` 进 `useEffect` deps 的 hook）传递内联箭头/函数字面量；提示：“Wrap `reader` in `useCallback` (or stabilize via ref inside the hook) to prevent infinite SQLite read loops.” |
| `inkade-arch/no-cjk-jsx-or-template` | `rules-hygiene.ts`（或并入 `i18n`） | 补 `JsxText` 与带插值 `TemplateExpression`（`TemplateHead`/`Middle`/`Tail`）CJK 硬编码检测，堵 `code-health-report.ts` 只扫 `StringLiteral` 的盲区 |
| `inkade-arch/no-expected-error-catchall` | `rules-control-flow.ts` | 在 `ignoreExpectedError(err, reason)` 调用处校验：禁止对 `tasks.get`/`search.query`/`writeFile` 等宽泛 `try` 块直接标 `"not_found"`/`"unsupported_platform"` 而不先判断错误类型/状态码（可先以 `error` + suppressions 冻结现存 272 处，并同步在 `check-code-health.ts` 锁定 `EXPECTED_ERROR_CALL_BUDGET` 按 reason 分类计数只降不升！） |
| `inkade-arch/no-json-parse-without-schema` | `rules-contracts.ts` | 拦生产代码裸 `JSON.parse(...)`（不限于 `as T`，包括后接 `as Record<string, unknown>` / 手动 3+ `typeof` 窄化）；引导走边界 Zod `safeParse`（纯无 Zod 包走集中式 validator） |

### 2.4 与 `HEALTH_RATCHET_CEILINGS` 的关系（不双轨腐化）

- 迁移期间**不放宽**任何现有 `HEALTH_RATCHET_CEILINGS` 数值。
- 当某类指标已由 `.eslint-suppressions/*.json`（按文件精度）+ `check:protected-paths`（只降不升）完全接管并稳定跑通 1 个完整里程碑后，再以独立 `governance` PR 将 `check-code-health.ts` 中对应的粗糙全仓计数标记退役，保留 ESLint 作为单一事实源（SSOT）。
- `code-health-report.ts` 同步补齐 `isMeasuredFunctionNode` 覆盖匿名回调（`useEffect` / `.map` / JSX prop），CC 决策集合补 `||=` / `&&=` / `??=`。

---

## 3. 制度 3：契约矩阵 + 差分 Oracle + `fast-check` 往返不变量

目标是**从编译期和属性测试期彻底消灭 `C2`（迁移丢 30+ 字段）、`L1-P1-3`（导出/导入截断/丢失）、`L6-P1-1..5`（ZIP complete 假承诺）、`H7`（读写 schema 漂移）、`L5-P1-3`（本地任务更新假成功）整类问题**。

### 3.1 契约矩阵单一事实源：`packages/core/src/contracts/parity/`

为 5 个核心实体各建一份类型穷举矩阵（后续每新增一个开放实体/重要域按同模板扩展）：

- `packages/core/src/contracts/parity/entity-field-matrix.ts`（覆盖 `Space`、`Document`、`OutlineNode`、`Project`、`Task`、`EntityLink`）
- 对应的纯数据清单（供人类审查与 `Tests as data` 保护）：`packages/core/src/contracts/parity/entity-field-matrix.json`（可选：由 TS `satisfies` 源导出校验，或直接用 JSON 作权威表并在单测中双向断言键集严格相等）

**核心类型设计（新增任何字段不登记即 `tsc` 编译报错）**：

```ts
export type FieldParityDisposition =
  | { readonly kind: "roundtrip" }                                        // 必须无损保留
  | { readonly kind: "server_managed"; readonly reason: string }          // 由服务端生成/覆盖，迁移需显式记录映射
  | { readonly kind: "remapped"; readonly targetField: string; readonly note: string }
  | { readonly kind: "unsupported_block_migration"; readonly reason: string }; // 若本地存在非默认值，preflight 必须阻断，严禁静默丢弃

export type FieldSurfaceMatrix<TRecord> = {
  readonly [K in keyof TRecord]-?: {
    readonly localVaultReadWrite: FieldParityDisposition;
    readonly firstBindRemoteCreate: FieldParityDisposition;
    readonly serverZipBackup: FieldParityDisposition;
    readonly mobileZipBackup: FieldParityDisposition;
  };
};
```

- 每个实体强制写：`export const TASK_FIELD_PARITY_MATRIX = { ... } satisfies FieldSurfaceMatrix<TaskRecord>;`
- 同步对 **Create/Update Input Schema**（`packages/core/src/types/{space,document,project,task,entity-link}.ts`）做键集穷举检查：若未来给 `TaskRecord` 加了 `energyLevel`，**在矩阵表登记 4 端处置方式前，`bun run typecheck` 直接失败**！

### 3.2 4 条强制执行的差分 Oracle 与属性测试（基于已有 `fast-check` `^4.11.0`）

1. **Oracle 1 — `local_vault` 写→读 往返不变量**（`apps/mobile/src/storage/__tests__/local-vault-roundtrip.pbt.test.ts`）
   - 使用 `fast-check` 随机生成带边界值的实体（含 `null`、空数组、Unicode/emoji、Markdown + 代码块、嵌套父子 `parentTaskId`、时间块、`archivedAt`/`trashedAt`/`canceledAt`、`coverBlobId: null` 清空）。
   - 断言：写入 `LocalVaultWriter` 再经 `readLocalVault*` 读出后，所有标记 `roundtrip` 的字段深度严格相等；**且** `contentText`/`descriptionText` 严格等于纯文本（不含 raw Markdown 标记）；**且**更新一个字段时未传入字段保持不变（抓 `upsertSpace` 不展开 `...prev` 类 bug！）；**且**写入合法非对象 JSON 或损坏 JSON 后调用 upsert 必须 reject（抓 `C3`！）。
2. **Oracle 2 — `first-bind` 本地→远端无损迁移差分测试**（`apps/mobile/src/api/__tests__/first-bind-parity.pbt.test.ts`）
   - 用真实内存服务端 + 真实 SQLite local vault 跑端到端迁移。
   - 对矩阵中所有 `firstBindRemoteCreate.kind === "roundtrip"` 的字段，断言远端读回与本地完全一致；对 `unsupported_block_migration` 且本地非默认值的实体，断言 `preflight` 返回阻断原因；对正文含 prefix-overlapping blob ID 与代码块内伪 ID 的文档，断言替换零误伤。
   - 对 `readbackCounts` 注入 `> 500` 条 entity links、200 OK 非法 JSON、以及远端多出脏数据，断言全部 fail-closed。
3. **Oracle 3 — Server & Mobile ZIP 备份→空库恢复往返测试**（`apps/server/src/services/import/__tests__/zip-roundtrip-parity.pbt.test.ts`）
   - 构造含：回收站文档/任务、孤儿/环状 outline node、`>1000` 条 entity links、custom objects、带 `# heading` 的代码块、同名 slug 冲突的完整工作区。
   - 断言：`completeness === "complete"` **当且仅当** `droppedItems.length === 0 && warnings.filter(isLossy).length === 0`；一旦丢弃或截断任何一条，必须降为 `"partial"` 并带结构化诊断；空库恢复后对比所有 `roundtrip` 字段逐项相等。
   - 补充 `zip-archive-codec.ts` 针对 `0x0008` data-descriptor 的单字节 CRC 篡改负向测试。
4. **Oracle 4 — `local_only` vs `remote` 能力矩阵一致性测试**
   - 用统一声明表列出所有移动端主流程动作（文档保存、崩溃草稿、大纲修改、任务创建/完成/改里程碑、项目创建/归档、Space Hub 浏览、附件绑定、Markdown 导出、分享链接），逐项断言 `local_only` 要么**真实落盘且重启可见**，要么**在 UI 层明确禁用并展示受限原因**——严禁出现“按钮可点且弹成功 toast 却丢字段”或“进入页面永久 loading”。
5. **契约测试绑定变异测试（`scripts/run-mutation-tests.ts`）**：
   - 将 `first-bind-migration-adapter.ts`、`local-vault-sqlite-ops.ts`、`public-view-renderer.ts`（含 `[[Folder/Private Title]]` / `[[Private Title.md]]` / 畸形 Saved View 用例）、`engine-drafts.ts`、`clip-sync.ts`、`inline-rewrite-transaction.ts` 纳入受保护变异目标（`--mutate` fail-closed）。

---

## 4. 制度 4：切片粒度硬上限 + 作者/裁判分离 + 真实端到端验证

### 4.1 自动化波次/PR 体积硬限制

把 `AGENTS.md` 中的软纪律编码为 `scripts/check-diff-budget.ts`（接入 CI `pull_request`）：

- **常规功能/修复切片**：
  - 变更生产文件数 **`<= 40`**（`> 40` 直接 warning，`> 60` 直接 fail）
  - 净增生产逻辑行数 **`<= 1,500`**（排除测试、生成的 snapshot/fixture、locales）
  - 若确实需要大机械重构（如 codemod），须带 `INKADE_TASK_KIND=governance` 并附双审 + 单独 PR 说明，禁止混入功能逻辑。
- **反“认知投降”切分规则**：禁止把 6 个 Stage 的修复或 3 个端的大功能压成单提交/单 PR；按“单个垂直能力或单个契约基座”独立提交、独立跑门禁、独立归档。

### 4.2 作者与裁判物理分离（Multi-Agent / PR Review 硬规则）

- **同一线程/同一模型家族不做自审终裁**：写入代码的线程不得修改受保护门禁/契约测试数据来让自己的实现变绿，也不得自己签发盲审 PASS。
- **裁判必查 4 类“确定性工具漏掉的语义风险”**（Inferential Sensor 聚焦高杠杆）：
  1. 跨端/跨层字段或语义是否漂移（对着 §3 契约表查）；
  2. 新增 `catch` / `ignoreExpectedError` 的理由码与真实异常类型是否匹配；
  3. 公开边界/权限/深链是否存在非精确匹配绕过（路径、后缀、端口、编码、伪造）；
  4. 状态机/并发/取消/回滚时序（先写状态再解冻、先落盘再清 UI、请求代次/AbortController）。
- **每切片真实运行态验收**：
  - Web UI：Playwright E2E 实测关键流程（禁止仅凭单测/curl 声明完成）；
  - Server/API：真实 SQLite + HTTP/MCP/SSE 端到端探针；
  - Sync / Migration：只要触碰同步核心或迁移状态机，必跑 `verify-sync-protocol` TLA+/TLC；
  - Mobile 编辑器：必跑 `bun run verify:mobile-editor`；
  - **硬件/环境缺失显式标 `blocked_missing_env`**：禁止在缺失环境（无 Xcode、无 Android SDK、无真机）时输出 `exit 0` 假绿。

---

## 5. 制度 5：非 TS 盲区封堵（Native Kotlin/Swift + Expo Plugins）

针对 V2 审计暴露的 `with-ios-share-and-widgets.js`（798L 字符串 Swift）、`InkadeOfflineShellModule.swift`（`SQLITE_STATIC` UAF）、`with-android-share-intent.js`（未捕获 `getType`）、`verify-android-release-security.ts`（缺目录 `exit 0`）等全盲区：

1. **Plugin 生成物快照与契约检验（`apps/mobile/scripts/verify-native-plugins.ts`）**：
   - 将 `with-ios-share-and-widgets.js`、`with-android-app-widget.js`、`with-android-share-intent.js` 的纯模板输出渲染到内存（零 Xcode/Gradle 依赖，可在 Linux CI 毫秒级运行！），执行结构化断言：
     - **iOS 扩展 `Info.plist`**：必含 `CFBundleIdentifier`、`CFBundleShortVersionString`、`CFBundleVersion`、`CFBundlePackageType`（`XPC!`）、`CFBundleExecutable`（且校验无未展开占位符）；
     - **iOS Swift 模板与 `apps/mobile/modules/**/*.swift`**：
       - 禁出现 `sqlite3_bind_text(..., -1, nil)` 或 `SQLITE_STATIC` 配临时 `(x as NSString).utf8String`（强制 `withCString` + `SQLITE_TRANSIENT`）；
       - 禁止 `try?` 吞关键持久化/JSON 序列化错误而不带注释/结构化错误返回（按基线抑制只降不升）；
       - 强制 `widgetUserDefaults()` 在 App Group 缺失时 fail-closed 返回错误，不静默回退 `UserDefaults.standard`；
     - **Android Kotlin 模板与 `apps/mobile/modules/**/*.kt`**：
       - 外部 `Intent` / `contentResolver.{getType,query,openInputStream}` / `getParcelableExtra` 必须处于 `runCatching` 或 `try/catch` 内；
       - 禁用 `getStringExtra(Intent.EXTRA_TEXT)` 读取富文本分享，强制 `getCharSequenceExtra(... )?.toString()`；
       - 注入点锚点正则/模板未匹配时**必须 `throw Error(...)` fail-closed**，严禁静默跳过不注入！
2. **修复 `apps/mobile/scripts/verify-android-release-security.ts`**：
   - 默认在 CI / release 模式缺少 `android/` 目录时 **fail-closed（非零退出）**；仅在明确传入 `--allow-missing-native-dir`（如纯 JS 开发阶段）时输出 `SKIPPED_NO_ANDROID_DIR` 并记入 `release:gate` 未验项，严禁静默通过。
3. **可选 CI 加固（待配置 macOS runner 时开启）**：
   - 对 iOS 生成物增加 `macos-latest` 下的 `plutil -lint` + `swiftc -parse`（至少语法校验）以及 `xcodebuild -showBuildSettings` 冒烟步骤。

---

## 6. 制度 6：周期性「小 PR 垃圾回收（Entropy GC）」

借鉴 OpenAI 的持续还债策略：**不要等文件长到 994L、函数长到 860L、坏味道攒到 165 条再开一次大重构。**

### 6.1 提前预警线（早于硬红线触发 GC）

| 指标 | GC 预警线（进清单） | 硬阻断红线（CI 失败） |
| :--- | :---: | :---: |
| 单逻辑文件行数 | `> 750L`（禁止在无人清理时继续堆） | `> 1000L`（硬顶 `1500L`） |
| 单函数行数 | `> 180L` | `> 250L`（新代码）/ 存量进 `eslint-suppressions` |
| 函数圈复杂度 CC | `>= 28` | `> 35`（含匿名回调逐步纳管） |
| `eslint-suppressions` 条目数 | 每阶段净降 `>= 5%` | **新增 0 容忍** |
| 重复 helper 相似度 | 跨 `>= 2` 文件同构读取器/事务包装 | 由周度 GC 扫描登记并抽共享工具 |

### 6.2 GC 运行节奏（保持低成本、可 1 分钟审完）

- **触发频率**：每完成 1 个功能波次后，或每周固定 1 次只读巡检（自动产出最多 3 张微工单）。
- **单张 GC PR 预算**：**1–3 个文件、行为零变化、附 `--prune-suppressions` 裁剪 diff**（如“删除 1 组 `DUP-*` 重复 helper”、“把 1 个 850L 文件拆成 2 个模块”、“把某文件 5 条 `no-ternary-fallback-evasion` suppression 清零”）。
- **质量账本快照**：每次 GC 后更新一张极简量化表（文件超 750L 数、suppressions 总数、`ignoreExpectedError` 总数、变异击杀率、未解决 P0/P1），只记录趋势不写长篇小作文。

---

## 7. 推荐落地顺序与验收标准（6 个独立小切片）

> [!WARNING]
> **启用时机**：建议等当前 V2 整改波次全部收口后再合入 **Slice 2（`eslint-suppressions` 初始化）**，避免与在途大规模修复产生 JSON 合并冲突。**Slice 1（门禁锁）与 Slice 3（契约矩阵）** 可随时率先启动。

| 切片 | 改动规模 | 交付内容 | 独立验收标准（含负向证明） |
| :--- | :---: | :--- | :--- |
| **Slice 1 · 门禁锁与受保护路径** | ~8 文件 | `.github/CODEOWNERS`、`scripts/lib/protected-paths.ts`、`scripts/check-protected-paths.ts`、`check-ratchet-lock.ts` 增加 `CONFIG_CONST_SNAPSHOT`、`run-static-checks.ts` 透传 `ciAuto` | 负向单测：改 `SIZE_EXEMPT_FILES`、改 `hardMaxLogicFileLines`、非 governance 改 `check-code-health.ts`、删除已有测试断言均必须 **FAIL** |
| **Slice 2 · ESLint Bulk Suppressions + 新规则** | ~12 文件 + 5 JSON | `scripts/run-lint.ts` 分片 `--suppressions-location` + cache 失效更新；`.eslint-suppressions/*.json` 初始化；上线 `no-nested-ternary`、`no-explicit-any`、`max-lines-per-function` 与补强/新增 `inkade-arch/*` 规则（附自修复提示） | 负向单测：新文件写 `x ? x : ""`、`@ts-ignore`、`Math.random()` ID、内联 `useLocalVaultReplicaValue`、`JsxText` 中文、无条件吞错 `.catch(() => { x(); })` 均 **FAIL**；存量文件 `bun run lint` **PASS**；删一条存量违规触发 prune 提示 |
| **Slice 3 · 契约矩阵与 `fast-check` Oracle** | ~10 文件 | `packages/core/src/contracts/parity/entity-field-matrix.ts` + 4 组 PBT 往返/差分测试 + `zip-archive-codec` CRC 负向测试 + `run-mutation-tests.ts` 扩保护面 | 人为给 `TaskRecord` 少映射 1 个 `roundtrip` 字段 → `typecheck` 或 PBT **FAIL**；人为在 `rewriteBlobReferences` 注入前缀碰撞 → PBT **FAIL** |
| **Slice 4 · Native/Plugin 静态验证** | ~6 文件 | `apps/mobile/scripts/verify-native-plugins.ts`（渲染校验 plist/manifest/Kotlin/Swift）+ 修复 `verify-android-release-security.ts` 默认 fail-closed + 接进 `check:static` / CI | 负向单测：删掉 `CFBundleIdentifier`、加回 `SQLITE_STATIC` 临时指针、移除 `runCatching`、删 `android/` 不传旗标均 **FAIL** |
| **Slice 5 · Diff 体积预算与 PR 模板** | ~5 文件 | `scripts/check-diff-budget.ts` + `.github/pull_request_template.md`（声明 `INKADE_TASK_KIND`、契约影响、动态证据与 `blocked_missing_env`）+ CI 接入 | PR > 60 生产文件且非 `governance` → **FAIL**；模板校验各项证据栏齐全 |
| **Slice 6 · 常态化 GC 机制** | ~3 文件 | `scripts/report-entropy-gc.ts`（输出 >750L 文件、>180L 函数、CC>=28、suppressions 热点 Top 10）+ 更新 `AGENTS.md` / `docs/DEVELOPMENT-STANDARDS.md` 指针 | 脚本只读输出 Top 热点，可被周期性任务消费生成 1–3 文件微 PR |

---

## 8. 明确不采用的方案（反过度工程）

- **不引入重型 SaaS 依赖或 AGPL/GPL 工具**：不新增 SonarQube 服务器或外部托管扫描依赖，全部基于仓内已有的 Bun、ESLint `9.39.5`、TypeScript `6.0.3`、`fast-check` `4.11.0`、Stryker-style AST mutation runner 与 GitHub Actions。
- **不在 `AGENTS.md` 堆砌几百行新文字纪律**：文字只做索引指针，所有新规范一律走 Slice 1–5 变成机器可执行阻断。
- **不做一次性“清零所有存量 suppressions”大爆炸改造**：存量按文件冻结，新代码零容忍，靠 Slice 6 小 PR 持续还债。

---

## 9. `AGENTS.md` 调整评估与瘦身蓝图（渐进披露）

**结论：要改，但方向是「砍掉 65–75% 体积、改成短地图」，而不是继续往里加规则。**

### 9.1 现状诊断（实测 `AGENTS.md` = 129 行 / **19,147 字节**）

看似只有 129 行，实际多条规则是超长段落（单条规则达上千字符），每次对话及子线程每轮都被全量注入，形成显著的注意力稀释与漂移：

1. **已机械化的细节重复抄写**：大量 ESLint 规则名、函数名、迁移文件名与 25+ 行命令表已由脚本/CI/`package.json` 守护，重复写在 `AGENTS.md` 会与代码脱节（例如第 4 条已含 `0003_worker_jobs_and_fts_leases.sql`，却同时写着“仅允许末尾追加 `idx >= 3`”）。
2. **历史叙事与退役信息占坑**：“历史内部期曾采用零兼容策略”“不再启用已退役的 `spec-harness`”等过去式说明只会分散注意力。
3. **宿主编排指令混入仓级文件**：特定工具链/编排命令（如 `wh_*` 网关调用、`bb` 子线程通知约定）不应写死在跨宿主共享的仓库 `AGENTS.md` 中，否则换用其他 CLI/IDE 会失真。
4. **缺最关键的 1 条新红线**：尚未声明“**`feature`/`refactor` 任务禁改受保护门禁与抑制基线**”这一考官隔离原则（待 Slice 1 落地后以 1–2 行指针接入）。

### 9.2 目标结构（约 70–90 短行 / `<= 4–5 KB`，对照 OpenAI *Harness Engineering* 地图模式）

| 去向 | 内容 |
| :--- | :--- |
| **保留在根 `AGENTS.md`** | ① 1 句话项目定位与包依赖方向图；② 高频 6–8 条日常命令（`lint`、`lint:changed`、`typecheck`、`test`、`check:static`、`prepare:mobile-editor`）；③ 不可自动裁决的短红线（许可证、GA 冻结/兼容窗口、Server Scope + CommandPipeline 分层、强制 i18n、考官文件保护、`<= 40` 生产文件切片、隐私零泄漏）；④ `docs/` 渐进披露索引表（含本方案与整改清单指针） |
| **迁出至 `docs/` 或工具报错** | 长篇包目录说明 → `docs/ARCHITECTURE.md`；完整命令表/门禁说明 → `package.json` + `docs/DEVELOPMENT-STANDARDS.md`；历史兼容/退役说明 → `docs/TECH-STACK.md` / `GATES.md`；UI 工艺与反腐细节 → ESLint 自修复报错 + `docs/UX-DESIGN-SYSTEM.md` |
| **迁出至宿主/插件层** | 线程编排、特定工作流工具名与通知规则 → 各自宿主/插件配置，保持仓库 `AGENTS.md` 宿主中立 |
| **按需下沉为子目录 `AGENTS.md`** | 仅在确有独特约束时建立轻量局部说明（如 `apps/mobile/AGENTS.md` 放 Expo/native/parity 指针，`apps/clipper/AGENTS.md` 放 MV3/bundle 预算指针），代理进入该目录时才按需加载 |

### 9.3 执行时机与核验

- 与 **Slice 1（门禁锁）** 或 **Slice 6（Entropy GC）** 同步提交，独立于业务代码修复，避免与在途整改波次冲突。
- 完成后运行 `bun run check:privacy-hygiene`，并人工核验根 `AGENTS.md` 字节数降至 `<= 5 KB`、无退役工具名、所有 `docs/` 链接真实存在。

