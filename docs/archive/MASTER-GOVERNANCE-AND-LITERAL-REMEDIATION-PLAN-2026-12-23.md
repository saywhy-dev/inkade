# Inkade 全局治理与领域字面量根治总计划（Master Spec v2.1 — Spec Review r1+r2 全量闭环）

- **制定日期**：2026-12-23（v2.1 修订：吸收独立只读对抗式 Spec Review r1 全部 21 项 Finding 及 r2 `CONDITIONAL_PASS` 全部 7 项 `R2-01..R2-07`，0 P0 / 0 P1 残留）
- **代码基线**：`dev @ 1cd19fd1`（已合入 Wave 0–6、`EXT-28..EXT-46` 与测试对齐修复）
- **定位**：收口本轮重构与防漂移治理的**全部遗留问题**，将“防腐蚀 6 条制度（Harness Engineering）”、“领域字面量 5 大盲区根治”、“跨层契约矩阵 + 差分 Oracle”、“Native Plugin fail-closed 与渲染验证”、“Entropy GC”与“`AGENTS.md` 渐进披露瘦身”收敛为一套可执行、分波次（每波 ≤40–60 生产文件）、可负向验证且零双轨冲突的单一施工蓝图。
- **关联文档**：
  - [V2-REMEDIATION-BACKLOG-2026-12-23.md](./V2-REMEDIATION-BACKLOG-2026-12-23.md)（266 项已勾选，剩余 4 项环境依赖人工验收在 Track 0 收口）
  - [HARNESS-ANTI-DRIFT-ARCHITECTURE-PLAN-2026-12-23.md](./HARNESS-ANTI-DRIFT-ARCHITECTURE-PLAN-2026-12-23.md)（原 6 条制度蓝图；本计划已按 `fab59edf` 与 `c4dbe1ad` 实装现状完成去重校准）

---

## 0. 基线校准：已实装 vs 仍缺失（禁止重复施工）

对照 `dev @ c4dbe1ad` 实装现状（经只读实证核验），明确边界：

| 领域 | `dev @ c4dbe1ad` 已实装（保持不回退，不重复施工） | 仍缺失（本计划全量落地） |
| :--- | :--- | :--- |
| **Ratchet 配置锁** | `scripts/lib/ratchet-config-lock.ts` 已锁 `check-code-health.ts` 19 项上限、`MAX_EXPECTED_ERROR_BY_REASON`、扫描目录/扩展名、`CODE_SMELL_SELF_SCAN_EXCLUDED_FILES`、`DOMAIN_PATH_PREFIXES`、`LOGGER_METHODS`（含 `fatal`）、`MATH_RANDOM_ALLOWLIST`；`scripts/run-static-checks.ts` 已向 `check:ratchet-lock` 透传 `--ci-auto` / `--require-distinct-base` | 缺 `.github/CODEOWNERS`、共享 `scripts/lib/ci-baseline.ts`、受保护路径门禁（`check-protected-paths.ts`）、Diff 体积预算门禁（`check-diff-budget.ts`）、`push + pull_request` 不可被 PR 绕过的审批信任链；`ratchet-config-lock.ts` 尚未锁 `protected-paths`、`domain-literal-*` 与自身 `GATE_CONFIG_FILES` 键集 |
| **新坏味道按文件零容忍** | `check-code-health.ts` 已锁 15 项全仓指标；`eslint.config.mjs` 已开 `no-explicit-any`、`switch-exhaustiveness-check`、`ban-ts-comment`、`no-domain-literal` | 全仓单桶计数仍允许“删 A 文件旧债掩护 B 文件新坏味道”；未启用 ESLint `9.39.5` 原生 5 分片 `.eslint-suppressions/*.json`；`ban-ts-comment` 允许 `@ts-expect-error` 而 `MAX_TS_COMMENT_DIRECTIVES=0` 存在口径冲突；缺共享 helper 驱动的高信噪比 ESLint 规则 |
| **领域字面量守卫** | `check:domain-literals --strict` 覆盖 155 个 `LiteralSet`（141 根集），实测 `26.6s / 2,937 文件`，当前 `0/0/0/0/0/0`（22 条 `OPEN_STRING_REGISTRY`，其中 8 条 `legacy_raw_record`） | **存在 5 大盲区**：完全不检类型位置联合（排除 core 后 `exact=62 / subset=95 / superset=13`，含 core 为 `75 / 117 / 11`）；不检写入点（全 7 类参考口径扣除豁免 `3,470 命中 / 604 文件`，其中 `callArg` 约 `1,201` 处；**v1 启用 6 类节点不含 `CallExpression`**，预计约 `2,269` 处，精确值以 L1 `--json` 实测为准）；`DOMAIN_FIELD_NAME_RE` 扩充后另有 6 处真实 wide 字段命中；`packages/core` 内部仍有 38+ 处裸导出 `as const` |
| **跨层字段防丢失** | `zip-archive-codec.test.ts` 已含 `0x0008` data-descriptor + CRC32 篡改测试（`82acf25f`）；`first-bind-migration-e2e.test.ts` 已具备 `pathToFileURL` 动态加载 Server harness 模式；`public-view-renderer.ts` 与 `engine-drafts.ts` 已在 `DEFAULT_MUTATION_TARGETS` | 缺编译期穷举且程序化驱动测试的 `FieldSurfaceMatrix<TRecord>`、4 组 `fast-check` 差分 Oracle、以及 4 个真缺失高危文件的变异测试靶标与保护前缀 |
| **Native / Plugin 验证** | `code-hygiene-guards.ts` 已扫 `.kt/.swift/.js`；`mobile-share-widget-plugins.test.ts`（518L）已测 plist 必需键、`with-android-share-intent` 锚点 throw、`runCatching`、`getCharSequenceExtra`；`verify-android-release-security.ts` 已在 Android CI 默认 fail-closed | 缺 2 处插件静默跳过修复（`applyAndroidWidgetManifest` 缺 manifest/application 静默返回、`applyIosExtensionTargetsToXcodeProject` 缺主 target 静默返回）；缺未展开 `${...}`/`undefined` 占位符校验、变异 plist 负向验证与接入 `check:static` 的 `verify-native-plugins.ts` |
| **Entropy GC 与 `AGENTS.md`** | `AGENTS.md` 当前 130 行 / **19,147 字节**；`check-privacy-hygiene.ts` 仅扫根 `AGENTS.md` | 缺 `scripts/report-entropy-gc.ts` 周期热点扫描；`AGENTS.md` 未按“规则→门禁/文档承接映射表”无损瘦身至 `<= 5 KB`，且隐私扫描未递归覆盖子目录 `**/AGENTS.md` |

---

## 1. 硬约束与不可破坏不变量（所有 Track 共同遵守）

1. **包依赖、8 生产 + 1 测试子路径与包体预算（解决 R2-07）**：
   - `packages/core` 共 **9 个导出子路径**（8 个生产子路径：`.`、`./contracts`、`./pure`、`./validators`、`./clipper-lite`、`./editor-lite`、`./protocol-lite`、`./worker-safe` + 1 个测试专用子路径 `./parity`），其中 **`./pure`、`./clipper-lite`、`./editor-lite`、`./protocol-lite`、`./worker-safe` 严禁引入 `zod` 或重型运行期依赖**。
   - 所有新增/升级的顶层 `defineLiteralSet` / `defineLiteralSubset` 调用**必须加 `/*#__PURE__*/`**。
   - `packages/sdk` 严禁对 `@inkade/core` 根入口做 value-import（遵守 `.dependency-cruiser.cjs` `sdk-and-clipper-core-no-core-root-value-import` 与 `sdk-bundle-zero-zod.test.ts`），仅从 `@inkade/core/pure` 引入值常量。
   - `packages/ui` 与 `packages/i18n` **严禁 import `@inkade/core`**（`ui-pure-of-domain-and-router`）；领域字面量新规则必须**按检查维度**豁免 UI/i18n（仅跳过新规则，**保留既有比较/子集扫描**以确保 4 条 `ui_package_boundary` `OPEN_STRING_REGISTRY` 永不报 stale）。
   - `packages/core/src/contracts/parity/`（契约矩阵）通过独立测试专用子路径 `@inkade/core/parity` 暴露，并在 `.dependency-cruiser.cjs` 禁止 `sdk` / `editor*` / `apps/*` 生产代码 value-import（`pathNot` 显式放行 `*.test.*`、`*.spec.*`、`__tests__`、`src/test/**`），严禁进入 `contracts/index.ts` 运行时 barrel；同步更新 `pure-subpaths.test.ts` 与 `AGENTS.md` 子路径说明。
2. **棘轮只紧不松与可解析性红线**：
   - 严禁放宽任何 `HEALTH_RATCHET_CEILINGS`、`HEALTH_MONOTONIC_UPPER_CAPS`、`DEFAULT_COVERAGE_THRESHOLDS`、`DEFAULT_MUTATION_TARGETS`、`MAX_MCP_TOOL_COUNT` 或 `OPEN_STRING_REGISTRY`。
   - 禁止新增与 `8202060e` 锚点冲突的 `HEALTH_RATCHET_CEILINGS` 键；所有新配置锁必须在源文件以纯数据数组/常量导出（供 `readConst` 静态解析，严禁对函数体做弱匹配）。
   - `scripts/run-mutation-tests.ts` 保留 `V33_*` 常量与 `DEFAULT_MUTATION_TARGETS` 在同一文件，仅抽离尾部 CLI 入口至 `scripts/lib/mutation-cli.ts` 并压缩多行条目，确保 `readConst` 零破坏且行数 `< 1000L`。
3. **单波次交付纪律与双轨防冲突**：
   - 每波生产文件变更严格控在 **`<= 40–60` 文件**，每波独立通过门禁后再提交。
   - **单一事实源（SSOT）防双轨**：Wave G2 的 ESLint 规则必须复用 `scripts/lib/` 既有纯判定函数，绝不重写第二套口径不一致的 AST 分类器。
4. **隐私与诚实底线**：
   - 仓内文档、代码注释、规则报错信息保持零个人绝对路径、零内部会话引用，`bun run check:privacy-hygiene`（扩展覆盖递归 `**/AGENTS.md`）零告警。
   - 缺真机/Xcode/浏览器扩展宿主环境的验证项显式标 `blocked_missing_env`，严禁假绿。

---

## 2. 分轨道详细设计与波次规划（已按 Spec Review 校准）

### Track 0 · V2 基线核验与交接收口（0 生产文件改动）

1. 将 `.bb-agent-toolbox/` 加入 `.gitignore`（或确认本地工具目录不入库），避免误提交。
2. 核验 `dev @ c4dbe1ad` 基线门禁：`bun run check:static`、`bun run verify:mobile-editor`，记录 `check:domain-literals` 基准耗时（当前 `26.6s / 2,937 文件`）与 `bun run lint` 基准耗时。
3. 收口 `docs/V2-REMEDIATION-BACKLOG-2026-12-23.md` 末尾剩余 **4** 项未勾选环境验收（L1543 Xcode 扩展归档、L1544 Chrome/Firefox 自托管端口权限、L1545 MV3 SW 回收恢复、L1547 Hermes `crypto.getRandomValues`；L1546 zip CRC 与 L1549 TLC 已在 `82acf25f`/`f46fc3d1` 勾选）：能实测的立即实测，缺硬件/宿主环境的统一归类为 `blocked_missing_env`（不冒充通过）。

---

### Track 1 · 考官隔离、共享 Baseline 与 ESLint 5 分片 Bulk Suppressions（2 波）

#### Wave G1 · 考官隔离、信任边界加固与配置锁升级（`governance`，~12 文件）

1. **抽离共享 `scripts/lib/ci-baseline.ts`（解决 F-20）**：
   - 从 `scripts/check-ratchet-lock.ts` 抽离 `resolveCiRatchetBaseRef` 与 `createGitRatchetRuntime` 到 `scripts/lib/ci-baseline.ts`，供 `check-ratchet-lock.ts`、`check-protected-paths.ts`、`check-diff-budget.ts`、`check-test-hygiene.ts` 共用，统一 PR `merge-base` / push `event.before` / shallow deepen 语义。
2. **新增 `.github/CODEOWNERS` + 仓库设置前置清单（解决 F-03）**：
   - 将 Tier G1（所有 `scripts/check-*.ts`、`scripts/run-*.ts`、`scripts/lib/*` 门禁库、`scripts/eslint-plugins/**`、`eslint.config.mjs`、`.dependency-cruiser.cjs`、`knip.json`、`tsconfig.base.json`、`.eslint-suppressions/*.json`、`.github/workflows/**`、`.github/CODEOWNERS`、`packages/core/src/contracts/parity/**`、`.agents/skills/verify-sync-protocol/spec/**`）与 Tier G2（冻结 Drizzle 迁移）指向真实仓库维护者（`@saywhy-dev` 对应维护者账号/团队，提交前与仓库 owner 核对）。
   - **前置托管保护声明**：`.github/CODEOWNERS` 仅在启用 GitHub Branch Protection / Rulesets（Require review from Code Owners + Require status checks + 禁止直接 unreviewed push 至受保护分支 + 默认分支 Required Workflow 防 PR 删除检查 step）后才形成外部不可绕过边界；在 `docs/DEVELOPMENT-STANDARDS.md` 记录 GitHub Rulesets 配置项。
3. **新增 `scripts/lib/protected-paths.ts` + `scripts/check-protected-paths.ts`（解决 F-03 / F-10 / F-15）**：
   - **双重触发**：同时接入 `ci.yml` 的 **`push` 与 `pull_request`**，不再只跑 `pull_request`。
   - **可信 `INKADE_TASK_KIND` 判定（解决 F-03 / R2-04：绝不信任可伪造的 commit trailer！）**：
     - 枚举值：`feature | refactor | coverage | governance`。
     - **CI `pull_request` 模式（不可绕过硬边界）**：`governance` 必须同时满足 ① PR 含 `governance` label **且** ② 存在至少 1 名 CODEOWNERS 成员的 `APPROVED` review（由 CI workflow 查询 GitHub PR reviews 注入 `INKADE_GOVERNANCE_APPROVED=1`；缺批准则即使带 label 也 fail-closed 降级为 `feature`）。合入 `main`（以及开启 Rulesets 后的 `dev`）必须走此硬边界。
     - **CI `push` 模式（诚实安全模型，不靠 trailer 授权）**：对所有 push 始终强制执行 Tier G2 不可变检查、`.eslint-suppressions/*.json` 单调收紧检查、以及 `check:ratchet-lock --ci-auto`；Tier G1 变动在 `push` 上**仅放行受控“只收紧”例外**（见下文），其余 Tier G1 架构改动在非受保护 staging 分支 `push` 时输出显式 `STAGING_TIER_G1_AUDIT` 审计告警并留待合入 `main` PR 时由 CODEOWNERS + Rulesets 硬阻断，**绝不以任何可伪造的 commit trailer 作为授权凭据**（`Governance-Wave` 如使用仅作人类可读标签，不参与鉴权）。
     - **本地开发模式**：默认对比 `HEAD` 工作树（并支持 `--base-ref <ref>`）；修改 Tier G1 时若未显式声明 `INKADE_TASK_KIND=governance`，打印可复制指令（`INKADE_TASK_KIND=governance bun run check:protected-paths`），避免误改也避免卡死合法治理波次。
   - **矩阵细化（解决 F-10 / F-15 / R2-01 / R2-02：消除死锁）**：
     - `.eslint-suppressions/*.json`：允许删减条目、降低 `count`，**并允许纯路径重命名/拆分迁移**（校验旧路径条目已删、同规则总计数不增）；严禁抬高任一规则总数或无旧路径来源的新增条目。
     - **受控“只收紧”Tier G1 例外（解除 L3/L4 `refactor` 死锁，解决 R2-02）**：允许 `feature` / `refactor` 修改 `scripts/check-domain-literals.ts`（**仅允许下调数值上限**）与 `scripts/lib/domain-literal-open-strings.ts`（**仅允许删除条目或合法收敛 category，严禁新增条目**），且必须同步通过 `check:ratchet-lock` 校验差异严格只紧不松；任何上调、改判定逻辑或新增条目均 fail-closed 阻断（配齐正负向单测）。
     - `packages/core/src/contracts/parity/**`（解决 F-10 / R2-01）：`feature` 模式允许**新建 parity 文件或只增不改的新字段条目**（无旧条目可弱化时仅做只增校验；严禁删除字段或弱化已有字段 disposition，删除/弱化必须走 `governance`）。
     - `refactor` 模式：输出测试文件 `it`/`test`/`expect`/`expect.soft`/`assert` 增减审计（净减少触发阻断，并诚实注明弱断言替换仍由代码审查/变异测试把关）。
     - `coverage` 模式：禁止修改非测试生产源文件。
4. **新增 `scripts/check-diff-budget.ts` + `.github/pull_request_template.md`（解决 F-03 / F-15 / R2-04）**：
   - 统一 diff 统计口径：CI `--ci-auto` 统计 `baseSha...HEAD`；本地统计 `git diff HEAD` + `git ls-files --others --exclude-standard`（新文件行数用文件实际逻辑行数统计），排除 `*.test.*`、`*.spec.*`、`__tests__/`、`locales/`、`docs/`、`*.snap`、`.eslint-suppressions/`。
   - 阈值与触发分层：变更生产文件 `> 40` 输出 warning、`> 60` fail；净增生产逻辑行 `> 1,500` fail。**`pull_request` 事件严格 fail-closed**（仅 `governance` label + CODEOWNERS `APPROVED` review 放行）；**`push` 事件仅输出 warning 与体积审计摘要**（不凭伪造 trailer 豁免，也不卡死 `dev` 串行提交，合入 `main` 时由 PR 硬门禁终审）。
5. **扩展 `scripts/lib/ratchet-config-lock.ts`（解决 F-08）**：
   - 将 `domain-literal-analysis.ts` 的字段正则与排除路径重构为导出纯数据数组（`DOMAIN_FIELD_NAMES`、`EXCLUDED_DOMAIN_LITERAL_DIRS`、`EXCLUDED_DOMAIN_LITERAL_FILES`），新增 `lockStringListSuperset` 与 `lockRegistryEntriesMonotonic`（按 `(file, symbol, literal)` 锁定 `OPEN_STRING_REGISTRY` 只减不增）。
   - 新增锁定：`scripts/lib/protected-paths.ts`（Tier G1/G2 只增不减）、`scripts/check-diff-budget.ts`（文件/行预算上限只降不升）、`scripts/lib/domain-literal-analysis.ts`、`scripts/lib/domain-literal-open-strings.ts`、`scripts/check-domain-literals.ts`（新维度上限只降不升）。
   - **自锁 `GATE_CONFIG_FILES`**：在 `check-ratchet-lock.ts` 校验 `GATE_CONFIG_FILES` 键集不得删减任一受保护配置键，防“删锁绕过”。
6. **接线与守卫测试同步（解决 F-17）**：
   - 接入 `package.json`、`scripts/run-static-checks.ts` 与 `.github/workflows/ci.yml`（同时更新 `ci.yml` step 标题与 `scripts/static-guardrails.test.ts:3119-3129` 期望步骤数）。
   - 新增 `scripts/protected-paths-and-budget.test.ts`：覆盖 Tier G1 拦截、`.eslint-suppressions` 单调与路径重命名迁移、parity 只增不改、untracked 新文件统计、超 60 文件 / 1,500 行拦截、`GATE_CONFIG_FILES` 删键失败、以及 `--ci-auto` 从 `c4dbe1ad` 首次引入新配置锁不误报。

#### Wave G2 · ESLint v9.39.5 5 分片 Bulk Suppressions + SSOT 零冲突规则（`governance`，~12 文件 + 5 JSON）

1. **重构 `scripts/run-lint.ts`（按 F-04 实证结论彻底修补）**：
   - 抽出 `resolveLintShardForPath(relPath)` 与 `buildFullRepoLintShards()` 共用分片定义，规范化 5 个抑制文件名（移除 `+`）：
     - `.eslint-suppressions/packages-core.json`
     - `.eslint-suppressions/packages-ui.json`
     - `.eslint-suppressions/apps-web.json`
     - `.eslint-suppressions/apps-server.json`
     - `.eslint-suppressions/apps-other-root.json`
   - **全量统一走 5 分片**：无参 `bun run lint`、无参 `bun run lint:fast`、以及 `bun run lint:prune-suppressions` **全部走 5 分片路径**；在过滤 `passThrough` 之前单独识别 `--prune-suppressions`；`--fast` 使用分片独立缓存 `node_modules/.cache/eslint/.eslintcache-<shard>`。
   - **路径路由与 `--changed` DX 契约**（基于 ESLint `9.39.5` 实测：未扫描文件不报 unused，违规减少不传 flag 退出 `2`）：
     - `--changed` 与显式路径按 `resolveLintShardForPath` 归组（`.` 或跨分片目录展开为对应全部分片）；
     - 本地 `--changed` / 显式路径默认传 `--pass-on-unpruned-suppressions`（并在违规减少时提示运行 `bun run lint:prune-suppressions`），不把偿债过程变成 `lint:changed` 阻断；
     - **全量 `bun run lint`（含 CI）严格不传 `--pass-on-unpruned-suppressions`**，违规下降未 prune 时退出 `2` 强制单调收紧。
   - 初始化确保 5 个抑制文件全部存在（空分片为 `{}`），`run-lint.ts` 缺失抑制文件时输出明确修复指令；不将 `--suppress-all` 暴露到日常 npm scripts。
2. **SSOT 零双轨冲突规则裁剪表（解决 F-07 + F-18）**：

| 关注项 | 最终 SSOT 归属 | Wave G2 动作 | 防漂移措施 |
| :--- | :--- | :--- | :--- |
| `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` | 生产文件统一 0 容忍；测试文件保留有描述 `@ts-expect-error`（解决 R2-03） | 将 `eslint.config.mjs` 中**仅生产文件**（排除 `*.test.*`/`*.spec.*`/`__tests__`/`src/test/**`）的 `ts-expect-error` 改为 `true`（全禁），与 `check-code-health.ts`（`excludeTestFiles: true` + `MAX_TS_COMMENT_DIRECTIVES=0`）完全对齐；测试文件继续保留 `"allow-with-description"` 以支持 10 个既有编译期负向类型测试文件 | 生产端 1:1 对齐 0 容忍；测试不产生 suppressions 噪声（加负向单测：生产 `@ts-expect-error` FAIL，测试有描述 PASS） |
| `LOGGER_METHODS`（含 `fatal`） | `scripts/lib/catch-logging-audit.ts` | **保留 `fatal`**（不破坏 `static-guardrails.test.ts:4438,4488` 与 `silentCatches` 基线） | 保持单一 `LOGGER_METHODS` 导出 |
| 嵌套三元（`no-nested-ternary`） | ESLint 按文件零容忍（新代码）+ `check-code-health.ts` 暂保历史基线 | `no-nested-ternary: "error"` 扩至全仓生产代码，存量 5 分片 `--suppress-all` 冻结 | 1 个里程碑后由独立 governance PR 走 `RETIRED_HEALTH_KEYS` 退役旧计数 |
| 绕 `??` 三元兜底 | 共享 `classifyWorkaroundTernary`（`code-smell-metrics.ts`） | 新增 `inkade-arch/no-ternary-fallback-evasion`，直接调用共享 TS helper（via `esTreeNodeToTSNodeMap`） | 单测验证 ESLint 与 health 命中 1:1 一致 |
| `Math.random()` / `useLocalVaultReplicaValue` 内联 / `(x as unknown) as T` | 共享 `code-hygiene-guards.ts` / `code-health-report.ts`（现已 0 容忍） | 以薄 ESLint 规则包装同一导出函数与被锁 `MATH_RANDOM_ALLOWLIST`，提供 IDE 实时自修复报错 | 绝不复制白名单；单测断言复用同一函数 |
| 函数 >250 行 | 共享 `measureFunctionSpan`（`code-health-report.ts`） | 新增薄规则 `inkade-arch/max-function-span-250` 复用同一行跨度算法（非口径不同的原生 `max-lines-per-function`），存量 125 处进 suppressions | 两端计数完全对齐，新函数 >250L 立即报错 |
| silent/unhandled catch | 暂留 `catch-logging-audit.ts` + `check-code-health.ts` 为 SSOT；ESLint `no-silent-catch` 保持空块快检 | **不在 G2 重写第二套语义**，避免两套判定打架 | 仅做文档注明，待后续里程碑如需迁入时直接委托 `catch-logging-audit.ts` |
| CJK 模板串 / JSX | `code-health-report.ts` + 现有 `i18next`/`inkade-i18n` | **不再新增第三套 CJK 规则**，避免与 `inkade-i18n` 重复 | 保持现有双门禁清晰分工 |
| `JSON.parse` | `code-smell-metrics.ts:jsonParseAs`（先仅 `as T`） | **G2 暂不上宽泛 `no-json-parse-without-schema`**（实测生产代码有 130 处/96 文件，先在 `report-entropy-gc` 盘点并定义明确允许 helper 如 `parseJsonSafe` 后再以独立小 PR 上线） | 避免冻结上百条低信噪比 suppression |

3. **Wave G2 验收**：全量 `bun run lint` 绿、负向单测验证（新文件违规 `exit 1`、全量 `lint` 违规减少 `exit 2`、`lint:changed` 违规减少 `exit 0` + 提示、`check:protected-paths` 拦 `count` 抬高）。

---

### Track 2 · 领域字面量 5 大盲区根治（杠杆波 + Core 单源波 + 5 包清零波 + 分层写入点收敛）

#### Wave L1 · 升级 TypeChecker 领域字面量门禁杠杆（`governance`，~10 文件）

改造 [domain-literal-analysis.ts](../../scripts/lib/domain-literal-analysis.ts)、[domain-literal-catalog.ts](../../scripts/lib/domain-literal-catalog.ts)、[rules-domain-literals.ts](../../scripts/eslint-plugins/architecture/rules-domain-literals.ts) 与 [check-domain-literals.ts](../../scripts/check-domain-literals.ts)，并同步 [expected-error-audit.ts](../../scripts/lib/expected-error-audit.ts)：

1. **盲区 1 · 类型位置手写联合检测（解决 F-05）**：
   - **精确排除**：仅跳过 `packages/core/src/domain-literals.ts`、`defineLiteralSet`/`defineLiteralSubset` 调用内部、`TypeParameterDeclaration.constraint`、`Pick`/`Omit` 键位置、`keyof`/`IndexedAccess`、以及（按维度豁免）`packages/ui/**`、`packages/i18n/**`（**保留 UI/i18n 既有比较扫描以维持 4 条 `OPEN_STRING_REGISTRY` 匹配**）。
   - **T1（完全等价）**：值集与某非别名根 `LiteralSet` 完全相等 → `error`（使用其导出 canonical Type）。
   - **T2（规范子集）**：`>= 2` 成员全部属于**唯一根** `LiteralSet` → `error`（对于 2 元通用词如 `read|write`、`in|out`、`asc|desc` 要求命中域字段/类型别名上下文才报）；**多根歧义子集**先按 `typeAliasName` 精确匹配（如 `HumanAgentActorType`），无别名则在 JSON 审计标为 `ambiguousTypeUnions`（非阻断）供 L2/L3 收口，杜绝误报风暴。
   - **T3（严格混合超集）**：**仅**当包含某根 `LiteralSet` **全部成员**且额外哨兵值 `<= 3` 个（如 `"all" | "open" | "resolved"`），或与域类型别名同名高重叠时报错；**取消宽泛 `>=4 & >=75%` 启发式**（避免误伤 `useDocumentViewerTelemetry.ts:18` 这类平行本地状态）。
2. **盲区 2 · TypeChecker 写入点检测（解决 F-01 / F-02）**：
   - **v1 精确节点范围与双口径基线（解决 F-01 / F-02 / R2-06）**：
     - **v1 现役 6 类节点**：覆盖 `PropertyAssignment`、`ReturnStatement`、`AssignmentExpression`、`VariableDeclaration` 初始化值、`Parameter` 默认值、`JsxAttribute`（**v1 显式排除 `CallExpression` 位置参数**，预计扣除豁免后约 `2,269` 处，精确值以 L1 首次 `check:domain-literals --json` 实测为准并回填基线）；
     - **Phase B 参考口径**：含 `CallExpression` 的全 7 类为 `3,470 命中 / 604 文件`（其中额外 `callArg` 约 `1,201` 处，明确留作 Phase B / Entropy GC 后续选项，不混入本轮 L4 分母）。
   - **`ignoreExpectedError` 双向兼容（解决 F-02）**：① 写入点规则按解析后的函数符号显式豁免 `ignoreExpectedError` 第二参数；② 同步增强 `scripts/lib/expected-error-audit.ts` 的 `resolveConstantLiteral`，同时兼容字符串字面量与 `EXPECTED_ERROR_REASON_CODES.byKey.*`，加单测确保 `check:health:strict` 计数零漂移。
   - **锁定声明式边界豁免（只减不增）**：`apps/server/src/release-probes/**`、`packages/core/src/{entity-registry,errors}.ts`、`packages/core/src/contracts/capture-source-pure.ts`、`packages/core/src/sync/op-metadata.ts`、`packages/ui/**`、`packages/i18n/**`。
   - **真实基线冻结策略**：L1 落地时先跑 `bun run check:domain-literals -- --json` 导出精确的 `writeSites`（按集合 × 包分布），将存量冻结到 `.eslint-suppressions/*.json` 并在 `check-domain-literals.ts` 设**当前实测值的只降不升上限**（不强锁 `0`）——从此**任何新增裸域写入立即阻断**！
3. **盲区 3 · `DOMAIN_FIELD_NAME_RE` 数据化扩充（解决 F-05 / F-08）**：
   - 改为纯数据数组 `DOMAIN_FIELD_NAMES` 构造正则并由 `ratchet-config-lock.ts` 锁只增不减；追加 `mode/target/intent/destination/tab/tabKey/morphMode/captureMode/draftMode/kindFilter/statusFilter/groupFilter/dateFilter/filterTab/preset/presetId/defaultHomeView/defaultView/slotDensity/colorMode/weekStartDay/sendMessageKey/paper/fontFamily/density/statusId/documentKind/resolvedTarget/boardGroupBy/quickAddPreset`。
   - 实测仅新增 **6 处**真实 wide 字段命中（`conflict-outline.ts:12`、`local-vault-entity-builders.ts:318`、`useCaptureSubmission.ts:202`、`offline-voice-queue.ts:314`），在 L1 先登记过渡或随 L3C/L3D 清零。
4. **盲区 4 · `packages/core` 内部导出枚举强约束 + 6 入口 catalog（解决 F-14 / F-16）**：
   - `domain-literal-catalog.ts` 追加扫描 `editor-lite.ts`（覆盖全部相关运行时入口）；
   - `check-domain-literals.ts` 新增 `coreRawEnumArrays` 审计项，并冻结 `file + symbol + reason` 格式的 `CORE_NON_ENUM_STRING_ARRAYS`（含 `OUTLINE_CONCURRENT_FIELDS`、`SYSTEM_FRONTMATTER_KEYS`、`FORBIDDEN_SPACE_ICON_KEYS`、`CAPTURE_SOURCE_META_KEYS`、`CONNECT_BOUNDARY_BULLET_KEYS`）；
   - 将所有新维度（`typeUnions` / `coreRawEnumArrays` / `writeSites`）纳入 `check-domain-literals --strict` 失败条件（按各自只降不升基线判定），并记录耗时基线（确保远低于 `180s` 自杀阈值，解决 F-21）。

#### Wave L2 · 单源化 `@inkade/core` 缺失 `LiteralSet`（解决 F-06 / F-16 / F-19，~30–40 文件）

1. **先钉死 `saved-view.ts` 契约值映射表（严禁破坏持久化 wire 协议！）**：
   - `TASKS_STATUS_FILTERS = /*#__PURE__*/ defineLiteralSet(["all", "open", "done"])`（`preferences` 专用）
   - `SAVED_VIEW_TASK_STATUS_FILTERS = /*#__PURE__*/ defineLiteralSet(["all", "open", "completed"])`（`saved-view.ts:37` 专用，**严禁改 `"completed"` 为 `"done"`**！）
   - `SAVED_VIEW_BOARD_GROUPS = /*#__PURE__*/ defineLiteralSet(["schedule", "priority", "status", "project"])`（`saved-view.ts:35` 全集）
   - `TASKS_BOARD_GROUP_BYS = /*#__PURE__*/ defineLiteralSubset(SAVED_VIEW_BOARD_GROUPS, ["schedule", "priority"])`（`preferences` 子集）
2. **13 个 `preferences-pure.ts` 数组升级为 `defineLiteralSet` 及全量消费面迁移**：
   - 同步迁移全部消费点（`preferences.ts`、`preferences-pure.ts`、`apps/clipper/src/shared/storage/settings.ts:241,244`、`AppearanceSettings.tsx`、`PublicSharePage.tsx`、`command-appearance-actions.tsx`、`appearance-tokens.test.ts`）从裸数组改为 `.values` / `.is(...)`，且保持 `isEnumValue` 兼容并加 clipper settings 回归单测。
   - `LIBRARY_VIEW_MODES` 下沉至 `domain-constants-pure.ts`（`types/common.ts` 重导，零循环、零 Zod），`PureUserPreferences` 改用 `LibraryViewMode` 与 `SortDirection`。
3. **跨端缺失 `LiteralSet` 显式归属与导出矩阵**：

| 新增/升级 `LiteralSet` | 定义文件 | 必须显式 re-export 入口 | 主要消除目标 |
| :--- | :--- | :--- | :--- |
| `LIBRARY_VIEW_MODES`（下沉）、`COMMENT_STATUS_FILTERS`、`EDITABLE_DOCUMENT_KINDS`、`HUMAN_AGENT_ACTOR_TYPES`（补导类型）、`SYNC_BOOTSTRAP_PULL_MODES`、`SYNC_INCREMENTAL_PULL_MODES`、`DOCUMENT_AUTOSAVE_STATUSES`、`MOBILE_CAPTURE_MORPH_MODES`、`QUICK_CAPTURE_INTENTS`、`QUICK_CAPTURE_DESTINATIONS`、`MOBILE_TASKS_VIEW_MODES`、`MOBILE_TAB_KEYS`、`SPACE_HUB_TABS` | `packages/core/src/domain-constants-pure.ts` | `pure.ts`（`export *` 自动）+ `types/common.ts` / `index.ts`（显式重导） | `hasTaskTitle` / `CAPTURE_MORPH_MODES`、17 文件 `DocumentAutosaveStatus`（SDK 走 `@inkade/core/pure`）、7 处 `COMMENT_STATUS_FILTERS`、13 文件 `human\|agent`、10 文件 `article\|outline`、QuickCapture & Tab 重复 |
| `TASKS_VIEW_MODES`、`TASKS_BOARD_GROUP_BYS`、`SAVED_VIEW_BOARD_GROUPS`、`TASKS_GROUP_FILTERS`、`TASKS_STATUS_FILTERS`、`SAVED_VIEW_TASK_STATUS_FILTERS`、`TASKS_QUICK_ADD_PRESETS`、`DAILY_VIEW_MODES`、`AGENDA_*`、`INBOX_TABS`、`DEFAULT_HOME_VIEWS`、`PRIMARY_NAV_ITEM_IDS` 等偏好集 | `packages/core/src/preferences-pure.ts` | `pure.ts:45-79`（显式名单补全）+ `index.ts` + `clipper-lite.ts:40-47`（按需） | 消灭 `preferences-pure.ts` / `preferences.ts` / `saved-view.ts` 三份重抄 |
| `TASK_RECURRENCE_RULES`、`DOCUMENT_HANDOFF_ACTIONS`、`MCP_TOOLSETS`、`TASK_FILTER_RULE_DIMENSIONS`、`TASK_PROJECTION_SECTION_KEYS`、`STORAGE_BUCKET_KEYS`、`STORAGE_MIGRATION_PHASE_VALUES`、`STORAGE_MIGRATION_SURFACE_VALUES`、`LOCAL_FENCE_REASON_VALUES`、`LOCAL_DRAFT_PROVENANCE_ORIGIN_VALUES`、`HOST_BADGE_TONES` | 原地升级（确保已有入口 re-export；不迁断导入） | `index.ts` / `pure.ts` / `clipper-lite.ts`（新增 catalog 单测校验全部导出可见） | 消灭 core 内部 38 处裸 `as const` |

4. **Wave L2 必跑闭包验证**：`sdk-bundle-zero-zod.test.ts`、`pure-subpaths.test.ts`、`clipper` build + `verify-bundles.ts`、`prepare:mobile-editor && verify:mobile-editor`、`check:knip`、`check:domain-literals --strict`、`typecheck`。

#### Waves L3A–L3E · 按包分批清零所有类型联合 + 高危半迁移比较（每波 ≤45 生产文件）

| 波次 | 范围 | 清理重点与额外必跑门禁 |
| :--- | :--- | :--- |
| **L3A** | `packages/core` + `packages/db`（~35 文件） | 13 core + 17 db `exact_core`（15 处 `SyncChangelogOp`、2 处 `WorkflowScopeType` 等）+ `subset_core`；跑 `prepare:mobile-editor`（若触及 core/pure） |
| **L3B** | `apps/server`（~40 文件） | 11 `exact_core` + `subset_core`（`sync-push-comments-links.ts`、`sync-push-entity-types.ts`、`embed-session-guard.ts`、`ask/prompts.ts`、`pdf-service.ts`、`semantic/*`、`token-service.ts`、`wake/types.ts`、`ScopeAction` 子集） |
| **L3C** | `apps/mobile`（~35 文件） | 7 `exact_core` + `subset_core` + 全量半迁移 + 扩字段 5 处命中（`capture-intent.ts`、`capture-media-executors.ts`、`capture-submit-runner.ts`、`local-vault-capture.ts`、`local-vault-entity-builders.ts`、`local-vault-queries.ts`、`useCaptureSubmission.ts`、`offline-voice-queue.ts`、`threads-helpers.ts` 改为 `Record<AdeThreadStatus, ...>`、`MobileTasksViewSwitch.tsx`、`mobile-navigation.ts`/`tab-fab-visibility.ts`） |
| **L3D** | `apps/web`（~45 文件） | 14 `exact_core` + `subset_core` + 扩字段 1 处（`conflict-outline.ts`）+ `quick-capture-*`、`tasks-*`、`agenda-*`、`inbox-*`、`library-*`、`docs/*` 17 文件 `DocumentAutosaveStatus`、`PdfPageCanvas.tsx`、`SidebarNavLink.tsx`、`graph-neighbors.ts`；追加 `build:web` + `check-web-bundle-budget.ts` |
| **L3E** | `packages/editor` + `editor-host` + `sync-engine` + `sdk` + `clipper-core` + `apps/clipper` + `apps/desktop`（~35 文件） | 剩余 12 `exact_core` + 重复元组收口（`OutboxMutationStatus`、`OutlineConflictKind`、`SessionExitAuditKind`、`ClipperOfflineQueueItemStatus` 等）；追加 `prepare:mobile-editor && verify:mobile-editor` + `clipper` build + `verify-bundles.ts` |

每波结束后下调 `check-domain-literals.ts` 对应维度上限并执行 `bun run lint:prune-suppressions`，L3E 落地后 **`typeUnions (exact/subset/superset)` 与 `coreRawEnumArrays` 锁死为 `0`**！

#### Waves L4A–L4D · 高危写入点清零与 `OPEN_STRING_REGISTRY` 旧债偿还（解决 F-01 / F-14 / R2-02 / R2-06）

- **务实分层策略（基于 v1 6 类节点精确基线，拒绝大爆炸）**：
  - **新代码零容忍**：自 L1 起所有 v1 6 类新裸写入已被 `.eslint-suppressions/*.json` 永久阻断。
  - **L4A–L4C（3 个 ≤45 文件高危清零波）**：以 L1 实测的 v1 6 类 `writeSites`（按包 × 集合分布）为分母，优先清零高风险边界写入点（`apps/mobile/src/{capture,storage,api}`、`apps/server/src/services/sync/**`、`apps/server/src/auth/**`、`apps/web/src/components/quick-capture/**`、`packages/sync-engine/src/core/**`），通过受控“只收紧”例外下调 `check-domain-literals.ts` 的 `writeSites` 棘轮基线 + `--prune-suppressions`。
  - **L4D（`OPEN_STRING_REGISTRY` 8 条 `legacy_raw_record` 专题收口）**：
    - 用 `DOCUMENT_VISIBILITIES.is` / `DOCUMENT_KINDS.is` / `CORE_ENTITY_TYPES.is` 替换并删除 6 条 replica 裸读（`rebase-replica.ts:77`、`engine-helpers.ts:305`、`engine-pull-apply.ts:205`、`outline-fts-sync.ts:78`、`replica-tasks.ts:315`、`env-and-namespace.ts:362`）；
    - 对其余 2 条 `legacy_raw_record`（`outline-schema.ts` ProseMirror attrs、`replica-hydrate.ts` TanStack queryKey filter）逐条实评：可类型化守卫的同步清零，确属外部无类型边界的将其分类改记为 `third_party_type` / `external_protocol` 并写清原因。
  - **剩余低危存量写入点**（若仍有剩余非高危包）：由 Track 4 `report-entropy-gc` 排出热点 Top 10，按每波 ≤45 文件渐进归零并在归零时锁死 `writeSites = 0`（或在用户明确指令下连续排满剩余批次一次性清零）。

---

### Track 3 · 跨层契约矩阵 + `fast-check` 差分 Oracle + 变异测试扩面（2 波）

#### Wave P1 · 矩阵驱动的 4 组差分 Oracle（`governance`，解决 F-10 / F-13 / R2-01 / R2-07，~12 文件）

1. **新增 `packages/core/src/contracts/parity/entity-field-matrix.ts` + `@inkade/core/parity` 独立测试子路径**：
   - 更新 `packages/core/package.json`（新增第 9 个导出 `"./parity": "./src/contracts/parity/entity-field-matrix.ts"`，同步 `pure-subpaths.test.ts`）并在 `.dependency-cruiser.cjs` 禁止 `packages/sdk`、`packages/editor*`、`apps/*` **生产代码** value-import `@inkade/core/parity`（`pathNot` 显式放行 `*.test.*`、`*.spec.*`、`__tests__`、`src/test/**`）。因为本波修改 Tier G1 `.dependency-cruiser.cjs` 并新增子路径，Wave P1 归类为 `governance`；后续普通功能新增字段走 `feature` 对 `parity/**` 的只增不改例外。
   - 覆盖 6 实体（`Space`、`Document`、`OutlineNode`、`Project`、`Task`、`EntityLink`）× 4 平面（`localVaultReadWrite`、`firstBindRemoteCreate`、`serverZipBackup`、`mobileZipBackup`），强制 `satisfies FieldSurfaceMatrix<TRecord>`。
   - 配套矩阵完整性守卫测试：校验每个 Record 键恰有一个 disposition，且每个 disposition 分支（`roundtrip`/`server_managed`/`remapped`/`unsupported_block_migration`）至少被一个行为测试真实执行，杜绝“只登记不验证”假合规。
2. **4 组矩阵驱动 Oracle（复用已有设施，不重复造轮子）**：
   - **Oracle 1**：`apps/mobile/src/storage/__tests__/local-vault-roundtrip.pbt.test.ts` — 从矩阵枚举全部 `localVaultReadWrite` 字段，断言写→读往返严格相等、实际落盘 JSON 键集与矩阵一致、纯文本提取正确、局部更新不覆写未传字段、损坏/非对象 JSON reject。
   - **Oracle 2**：`apps/mobile/src/api/__tests__/first-bind-parity.pbt.test.ts` — 沿用 `first-bind-migration-e2e.test.ts` 的 `pathToFileURL` 动态加载 `apps/server/src/test/harness.ts` 模式，枚举矩阵 `firstBindRemoteCreate` 字段做端到端差分、双向断言 `unsupported_block_migration`（非默认值阻断 preflight + 默认值可迁移）、prefix-overlapping blob ID 与代码块伪 ID 零误伤、`>500` entity links / 200 非法 JSON / 远端脏数据 fail-closed。
   - **Oracle 3**：扩展现有 `apps/server/src/services/import/zip-fidelity-roundtrip.test.ts`（不重复重写已在 `zip-archive-codec.test.ts:41-93` 落地的 `0x0008` CRC 测试！）— 接入矩阵 `serverZipBackup`/`mobileZipBackup` 键集断言，构造回收站、环/孤儿 outline node、`>1000` entity links、custom objects、代码块 `# heading`、同名 slug，断言 `completeness === "complete"` 当且仅当零丢弃/零有损警告。
   - **Oracle 4**：`apps/mobile/src/shell/__tests__/local-only-capability-matrix.test.ts` — 声明覆盖全部移动端主流程动作清单（文档编辑保存/崩溃草稿/大纲/任务创建完成里程碑/项目创建归档/Space Hub/附件绑定/Markdown 导出/分享），逐项断言 `local_only` 要么真实落盘重启可读、要么 UI 明确禁用并显示原因。

#### Wave P2 · 变异测试扩面（`governance`，解决 F-09 / R2-05，~6 文件）

1. **防 `run-mutation-tests.ts` 破 1000L 且零破坏 `readConst` + 单向依赖**：
   - 保持 `V33_*` 常量与 `DEFAULT_MUTATION_TARGETS` 在 `scripts/run-mutation-tests.ts` 同文件，仅抽离尾部 `if (import.meta.main)` CLI 到 `scripts/lib/mutation-cli.ts`（**由入口将 `{ targets: DEFAULT_MUTATION_TARGETS, runMutationAudit }` 作为参数传入 `mutation-cli.ts`，严禁 lib 反向 import 入口形成循环**！）并压缩多行条目，将行数压回 `<= 900L`。
2. **区分“更新已有条目”与“真新增 4 条目” + `85%` 保护前置硬规则（解决 R2-05）**：
   - **已有条目升级（严禁重复追加）**：`apps/server/src/services/public-view-renderer.ts`（L511，现 `advisory/25`）与 `packages/sync-engine/src/core/engine-drafts.ts`（L719，现 `core/80`）——先实跑 `--mutate` 摸底后按真实击杀率单调上调（不低于现值）。
   - **真新增 4 个高危靶标**：
     1. `apps/mobile/src/api/first-bind-migration-adapter.ts`
     2. `apps/mobile/src/storage/local-vault-sqlite-ops.ts`
     3. `apps/clipper/src/core/clip-sync.ts`（配齐 5 份覆盖单测）
     4. `packages/editor/src/article/menus/inline-rewrite-transaction.ts`
   - **保护前缀 85% 硬前置条件**：任何目标加入 `PROTECTED_MUTATION_PREFIXES` 后 `resolveTargetTier` 会强制要求 `tier: "core"` 且 `minKillRatePct >= NEW_CORE_MIN_KILL_RATE_PCT (85%)`、timeout rate `<= 10%`（且 `LEGACY_LOWER_CORE_FLOORS` 不可新增条目！）。因此每个目标必先实跑 `bun run test:mutation --mutate <file>`：① 达标 `>= 85%` 即以 `core` 加入 `DEFAULT_MUTATION_TARGETS` 与 `PROTECTED_MUTATION_PREFIXES`（并将前缀表纳入 `ratchet-config-lock.ts` 单调锁）；② 若实测 `< 85%`，**必须先补强对应单测至 `>= 85%` 再加入保护前缀**，严禁对已入保护前缀文件写 `tier: "advisory"` 或擅改 floor；验收运行 `bun run check:ratchet-lock --base-ref <prev>` 与针对 6 个文件的 `bun run test:mutation --mutate <files>`（与既有 6 个无关 blob `unprotected` 基线解耦）。

---

### Track 4 · Native Plugin Fail-Closed 加固 + 渲染验证 + Entropy GC（1 波，~8 文件）

#### Wave N1 · `verify-native-plugins.ts` + 插件 fail-closed 修复 + `report-entropy-gc.ts`（解决 F-11 / F-17）

1. **修复 2 处真实插件静默跳过生产缺陷**：
   - `apps/mobile/plugins/with-android-app-widget.js:277-284`（`applyAndroidWidgetManifest`）：缺 `manifest`/`application` 时 `throw Error(...)` fail-closed（不再静默返回原对象）。
   - `apps/mobile/plugins/with-ios-share-and-widgets.js:819-837`（`applyIosExtensionTargetsToXcodeProject`）：缺主 target / project 结构时 `throw Error(...)` fail-closed。
2. **新增 `apps/mobile/scripts/verify-native-plugins.ts`（并扩展既有 `mobile-share-widget-plugins.test.ts`，不重复写两套）**：
   - 纯内存调用 3 个插件导出渲染函数，复用 `scripts/lib/code-hygiene-guards.ts` 导出的共享安全正则，补充**真正缺失的 3 项契约检查**：
     - 渲染出的 `Info.plist` / Swift / Kotlin 零未展开 `${...}` / `undefined` 占位符；
     - 显式 `try?` 磁盘/持久化允许清单（只减不增）；
     - 独立校验函数 + 人工变异 plist/manifest 负向测试（证明删任一必需键或注回 `SQLITE_STATIC` 必 FAIL）。
   - 接入 `package.json`（`verify:native-plugins`）、`scripts/run-static-checks.ts`、`.github/workflows/ci.yml`（同步更新 `scripts/static-guardrails.test.ts` 步骤计数与 CI 文案）。
   - 注：`verify-android-release-security.ts` 已在 Android CI 默认 fail-closed，本波不重复改动。
3. **新增 `scripts/report-entropy-gc.ts` + `package.json`（`"report:entropy-gc"`）**：
   - 只读输出 Markdown/JSON 热点：逻辑文件 `> 750L`、函数 `> 180L`、CC `>= 28`、`.eslint-suppressions/*.json` Top 10、未收敛域字面量写入点 Top 10、裸 `JSON.parse` 130 处分布 Top 10，供后续 1–3 文件微 PR 持续还债。

---

### Track 5 · `AGENTS.md` 渐进披露瘦身与文档收敛（1 波，~8 文件）

#### Wave D1 · 无损映射瘦身 `AGENTS.md`（`19,147 B` → `<= 5 KB`，解决 F-12 / F-21）

1. **前置“规则 → 门禁/文档承接映射表”**：逐条核对当前 `AGENTS.md` 每段内容去向，确保所有**无单一机器门禁兜底的高价值红线**（GA Sync N/N-1 兼容窗口与 `backup-manifest`、`CommandPipeline` 无锁 prepare/短事务 commit、`outline` 稳定 `nodeId` 增量操作、`<1440px` split/right-rail 互斥、`perf-1000-docs.test.ts` 独占运行、`docs/ui-baseline/` 同步更新）全部保留 1 行根短句或明确定位指针，零静默丢失。
2. **无损迁出与文档交叉校准**：
   - 长篇目录与实现细节归位至 `docs/DEVELOPMENT-STANDARDS.md`、`docs/ARCHITECTURE.md`、`docs/TECH-STACK.md`、`docs/UX-DESIGN-SYSTEM.md`。
   - 保留稳定规则编号兼容既有 `docs/*.md` 引用；顺手清理过期注释（`scripts/check-web-bundle-budget.ts:33` 过期章节名、`scripts/check-licenses.ts:37,53`）。
3. **根 `AGENTS.md` 压至 `<= 5,120 B`（~75–90 短行）** + 新增极简 `apps/mobile/AGENTS.md`（<= 25 行）与 `apps/clipper/AGENTS.md`（<= 20 行），移除退役 `spec-harness` 叙事与特定宿主编排指令。
4. **扩展 `scripts/check-privacy-hygiene.ts`**：改为递归覆盖所有 `**/AGENTS.md`（保证子目录 `AGENTS.md` 同样受零隐私泄漏门禁守护）；验收实测 `wc -c AGENTS.md <= 5120`、`bun run check:privacy-hygiene` 与全相对链接可达。

---

## 3. 修订后最终波次总表与前置门禁

| 顺序 | 波次 | 性质 | 规模上限 | 关键交付与退出门禁 |
| :---: | :--- | :--- | :---: | :--- |
| **0** | Track 0 基线校准 | hygiene | 1–3 文件 | `.gitignore` 加 `.bb-agent-toolbox/`；backlog 剩余 4 项环境验收实测/诚实标 `blocked_missing_env`；记录 `check:domain-literals` & `lint` 基准耗时 |
| **1** | Wave G1 考官隔离基座 | `governance` | ~12 文件 | `ci-baseline.ts`、`CODEOWNERS`、`check-protected-paths`（push+PR+审批链+parity 只增+suppression 迁移）、`check-diff-budget`（含 untracked）、`ratchet-config-lock` 数据化+自锁、`static-guardrails.test.ts` 同步 + 负向测试 |
| **2** | Wave G2 ESLint 5 分片 Suppressions | `governance` | ~12 文件 + 5 JSON | `run-lint.ts` 全量/`--fast`/`--prune-suppressions` 5 分片统一与 `--changed` DX 策略；按 SSOT 表落共享 helper 规则 + 统一 `ban-ts-comment`；5 分片基线 + 负向测试 |
| **3** | Wave L1 领域字面量杠杆 | `governance` | ~10 文件 | `TSUnionType`（T1/T2 唯一根/T3 严格超集/UI 按维度豁免）、TypeChecker 6 类写入点（排除 `CallExpression` + 豁免 `ignoreExpectedError` + 升级 `expected-error-audit.ts`）、`DOMAIN_FIELD_NAMES` 数组化、`coreRawEnumArrays` + `editor-lite` 入 catalog + 实测基线入 `--strict` |
| **4** | Wave L2 `@inkade/core` 单源化 | `feature` | ~30–40 文件 | 修复 `saved-view` 契约映射（保 `completed` 与 4 值 `boardGroup`）、13 偏好常量升级与消费迁移、全部新增 `/*#__PURE__*/` `LiteralSet` 按出口表落地 + `sdk-bundle-zero-zod` / `pure-subpaths` / `verify:clipper-bundles` / `prepare:mobile-editor` / `check:knip` 全绿 |
| **5** | Waves L3A–L3E 按包清零 | `refactor`（含只收紧例外） | 每波 ≤45 文件 | 依次清零 `core+db` → `server` → `mobile`（含 `hasTaskTitle` 与扩字段 5 处）→ `web`（含 17 文件 `DocumentAutosaveStatus`）→ `editor/editor-host/sync-engine/sdk/clipper/desktop`；每波经受控只收紧例外下调基线，L3E 结束锁死 `typeUnions = 0` & `coreRawEnumArrays = 0` |
| **6** | Waves L4A–L4D 高危写入点 & 旧债 | `refactor`（含只收紧例外） | 每波 ≤45 文件 | 基于 v1 6 类基线：3 批高危写入点清零 + 1 批 `OPEN_STRING_REGISTRY` 8 条 `legacy_raw_record` 专题收口；经受控只收紧例外下调 `writeSites` 棘轮基线 + `--prune-suppressions`；其余低危存量入 Entropy GC 持续压降 |
| **7** | Wave P1 契约矩阵与 4 Oracle | `governance` | ~12 文件 | `@inkade/core/parity` 独立测试子路径（第 9 出口）+ `depcruise` 生产禁引（排除测试路径）+ 矩阵程序化驱动 Oracle 1–4（含 `pathToFileURL` harness 与复用既有 zip 测试） |
| **8** | Wave P2 变异测试扩面 | `governance` | ~6 文件 | `mutation-cli.ts` 参数注入抽离保单向依赖且 `V33_*` 与 `DEFAULT_MUTATION_TARGETS` 同文件；更新 2 个已有条目 + 实测 `>=85%` 后新增 4 个高危靶标并入保护前缀 |
| **9** | Wave N1 Native 插件与 Entropy GC | `governance` | ~8 文件 | 修复 `applyAndroidWidgetManifest` & `applyIosExtensionTargetsToXcodeProject` fail-closed；`verify-native-plugins.ts`（占位符/变异 plist/`try?` 清单）接入 `check:static` + `report-entropy-gc.ts` |
| **10** | Wave D1 `AGENTS.md` 瘦身 | `governance` | ~8 文件 | 规则映射表核对 → 无损迁出 → 根 `AGENTS.md <= 5 KB` + 子目录 `AGENTS.md` + `check-privacy-hygiene` 递归扫 `**/AGENTS.md` + 过期注释清理 |
