# Inkade 防御式代码与类型建模坏味道清单

> 历史调查，非施工顺序。任务归属与验收以[架构调整总计划 v1.1](./ARCH-PLAN.md)为准。

> 审计快照：2026-12-19，基于工作树 `4024a306`。范围：`packages/*` 与 `apps/*` 下 2,810 个生产 `.ts/.tsx` 文件（排除 `*.test.*`、`*.spec.*`、`**/dist/**`、`e2e/`、`scripts/fixtures/`、`.d.ts`）。数字是扫描线索而非逐条定罪，代码变化后会漂移；治理后以守卫脚本为准。
>
> 复核修订（2026-12-19）：并行 TypeScript AST 复核后的权威基线见 [CODE-SMELL-REMEDIATION-PLAN.md](./CODE-SMELL-REMEDIATION-PLAN.md) 第 1 节；本文部分初扫数字存在口径差异（如嵌套三元 411、`JSON.parse(...) as` 51、`void` 表达式 1,417、`==` 86、`ArticleEditorHandle` 13 个可选方法 + 65 个可选 Props）。

## 0. 结论

原始反馈的五类写法不是五个孤立问题，而是三条根因的三种表现：

1. **类型不表达约束（非法状态可表示）**：可空、可选、宽泛容器和字符串字段太多，类型允许各种非法组合，只能在运行时兜底。
2. **边界不解析，只在消费点反复验证（shotgun validation）**：不在入口用 Schema 解析一次，而是在每个 `if`、每个三元里重复挡。
3. **用兜底默认值掩盖缺失或错误（fallback masking）**：`?? ""`、`?? []`、`catch { return null }` 把缺失/失败静默成空值。

一次性全库“清零”不可行：机械等价变换可以自动化，语义变换必须按契约分批人工重写。可行路径是：**边界解析一次 → 内部信任类型 → 守卫只降不升 → 按包/领域分波次**。

## 1. 原始五类问题

### 1.1 用 `typeof` / `instanceof` / `?.` 判断字段类型

- **术语**：运行时类型守卫 / 类型收窄（runtime type guard / type narrowing）；过度使用时是防御式类型检查（defensive type-checking）、类型自省（type introspection）；`value is T` 只检查部分字段时是不健全类型谓词（unsound type predicate）。
- **实测**：`typeof` 表达式 3,167 处，`instanceof` 464 处；277 个 `isXxx` 类型谓词函数，其中 42 个函数体 `typeof` ≥ 3 次。
- **典型位置**：
  - `packages/sdk/src/react/replica/replica-reader-primitives.ts`：`isStoredDocumentRecord` 只检查 `id`、`spaceId`、`kind`、`title` 四个字段就返回 `data is DocumentRecord`。
  - `packages/core/src/preferences.ts`：`makeEnumGuard` 是集中式合法用法；问题不在守卫本身，而在同一形状被多处重复手写。
- **为什么是坏味道**：内部数据已经应该是领域类型；反复 `typeof` 说明上游类型不可信，或者类型在边界被擦掉了。浅校验的类型谓词会让编译器相信一个并未完整验证的对象。
- **治理方向**：外部输入在边界用 Zod 解析一次；内部只接收解析后的类型；确需运行时守卫时，只保留完整校验的集中式 `isXxx` / `parseXxx`。

### 1.2 多个级联三元、多个字段判空

- **术语**：嵌套三元（nested ternary / chained ternary）；空值检查泛滥（null-check proliferation）；可选链/空值合并链（optional chaining / nullish coalescing chain）。
- **实测**：嵌套三元 411 处；`if` 条件里含 ≥3 个 `!` 的 `&&`/`||` 链 360 处；`?.` 8,028 处；`??` 9,313 处。
- **典型位置**：
  - `packages/sync-engine/src/core/rebase-replica.ts`：`typeof data.contentText === "string" && data.contentText.length > 0 ? ... : typeof data.contentMarkdown === "string" ? ... : ""`。
  - `packages/ui/src/primitives/tag-pill.tsx`：`onRemove ? size === "sm" ? ... : ... : size === "sm" ? ... : ...`。
- **为什么是坏味道**：可读性随分支数指数下降，分支难测；多处判空说明上游把“可能缺失”传了下来。
- **治理方向**：展开为提前返回 / 小函数 / 查找表；把“缺失”在边界变成显式错误或判别联合，而不是层层 `?.` / `??`。
- **门禁现状**：`no-nested-ternary` 目前只在 `eslint.config.mjs` 的 `scripts/**`（第 860 行）和 `apps/mobile/**`（第 869 行）开启；`apps/mobile` 实测嵌套三元为 0，主配置未开启。

### 1.3 行内代码里嵌套多个判断、多个类型阻挡不规范值

- **术语**：手写内联校验（inline / ad-hoc validation）；散弹式校验（shotgun validation / shotgun parsing）；守卫汤（guard soup / conditional soup）；与 “Parse, don't validate” 相反。
- **实测**：1,295 个三元条件包含 `typeof` / `instanceof`；360 个多否定条件链；42 个 `typeof` ≥ 3 次的类型谓词。
- **为什么是坏味道**：同一个规则散落在多个入口，改一处漏一处；错误处理不一致；类型系统无法从这些判断里获得任何保证。
- **治理方向**：在系统边界用 Schema 解析一次，失败即拒绝；内部函数只接受已解析类型；跨字段约束放进 Schema `refine` 或领域不变量。

### 1.4 可空、可选字段泛滥

- **术语**：可选字段泛滥（optional property sprawl / optionality proliferation）；可空性蔓延（nullability creep）；“一袋可选字段”（bag of optionals）；三态混淆（optional vs nullable ambiguity）；maybe 类型传染（maybe-type contagion）。
- **实测**：可选属性 11,862 / 必填属性 29,030（约 29% 可选）；含 `null`/`undefined` 的联合类型 19,631 处；`?: T | undefined` 10,495 处；`?: T | null | undefined` 1,311 处。
- **典型位置**：
  - `packages/core/src/contracts/work-collab.ts`：147 个可选字段；`UpdateTaskBodyInput` 几乎每个字段都是 `?: T | undefined`，部分为 `?: T | null | undefined`。
  - `packages/editor/src/article/types.ts`：`ArticleEditorHandle` 13 个可选方法（另有 `ArticleEditorProps` 65 个可选属性），调用方需要逐个判存在。
  - `packages/core/src/types/task.ts`：`TaskRecord` 用“必填 + `| null`”而不是 `?:`，语义更清楚；但仍有大量可空字段（`projectId`、`assigneeId`、`dueDate` 等）。
- **口径说明**：`tsconfig.base.json` 开启 `exactOptionalPropertyTypes: true`，要显式传 `undefined` 就必须写 `?: T | undefined`；这部分数字有配置因素。可选字段本身不是问题，**PATCH 输入全可选是合理的**；问题是实体/返回值类型把必填写成可选，以及 `?:`、`| undefined`、`| null` 三态混用。
- **治理方向**：区分“未提供 / 置空 / 不变”三种语义（如 `{ set: T } | { clear: true }` 或显式 `null`）；实体字段保持必填 + 明确可空；可选方法收敛为能力接口或判别联合。

### 1.5 字段定义是枚举还是字面量

- **实测**：TypeScript `enum` 0 个；`z.enum(` 233 处；字符串字面量比较 11,472 处（含 `typeof` 的 `"string"`、`"number"` 等）。
- **字段定义方式**：主流是 `as const` 数组 + `z.enum(...)` + `(typeof X)[number]` 派生字符串字面量联合，例如 `packages/core/src/preferences.ts`、`packages/core/src/types/task.ts`。这是 TypeScript 社区主流做法（可擦除、可复用于 Zod），不是问题。
- **判断侧问题**：同一个领域值在多处裸写比较。高频字面量：`string` 1,478、`undefined` 605、`function` 375、`number` 330、`object` 293、`outline` 215、`space` 131、`task` 129、`project` 123、`user` 102、`connected` 87、`prose.patch` 68、`completed` 64、`none` 64、`outline_node` 60、`object.upsert` 59。
- **术语**：字符串化类型（stringly-typed code）、魔法字符串（magic strings）、原始类型偏执（primitive obsession）、字面量散落（literal scattering）。
- **区分**：判别联合上的 `op === "object.upsert"` 后做穷尽 `switch` 是正常收窄；坏味道是同一领域值散落多处、没有集中常量/判别函数，改值要全仓搜索。
- **治理方向**：从 `as const` / `z.enum` 派生类型与守卫；判别字段集中定义；`switch` 加穷尽检查；日期、金额、ID 等用 branded type 或值对象。

## 2. 扩散：同源坏味道地图

### 2.1 类型建模

| 坏味道 | 本质 | 仓库线索 |
| --- | --- | --- |
| 非法状态可表示（invalid states representable） | 多个 boolean、三态字段、`{ ok, data?, error? }` 能组合出非法状态 | `?: T \| null \| undefined` 1,311 处；`boolean` 字段 6,335 处 |
| 类型断言 / 双重断言（type assertion / double assertion） | 不信任类型又强行 `as`，和 `typeof` 防御是一体两面 | `as unknown as` 47 处；`JSON.parse(...) as` 51 处 |
| 宽泛容器类型（type erasure） | `Record<string, unknown>`、`unknown`、`Partial<T>` 擦掉类型，消费端再收窄 | 825 / 2,710 / 286 处 |
| 原始类型偏执（primitive obsession） | ID、日期、金额、状态用裸 `string`/`number` 表达 | 有 branded ID，但日期/状态/协议值仍大量裸 string |
| 非穷尽判别（non-exhaustive switch） | 新增枚举值静默漏处理，缺统一 `assertNever` | `switch` 220 处（无 default 130）；有 `const _exhaustive: never`，无统一 helper（`assertNever` 0 处） |
| 重复 shape / 重复校验（duplicated schema） | 同一实体多份 interface / guard / schema，违反 SSOT | 17 个 `isStoredXxx` 同构函数；42 个 `typeof` ≥ 3 次的类型谓词 |
| 上帝接口 / 可选方法泛滥（god interface） | 接口几十个可选方法，调用方要判存在 | `ArticleEditorHandle` 13 个可选方法（另有 65 个 Props 可选属性） |
| 布尔参数陷阱 / 长参数列表 / 数据泥团 | 用位置和 boolean 表达语义，调用方读不懂 | 概念相邻，未单独计数 |
| 薄封装 / 过早抽象 / 类型体操 | 只有一个实现的接口、纯转发、层层 `Omit`/`Pick`/条件类型 | 概念相邻，未单独计数 |
| 命名坏味道 | `data`、`info`、`result`、`helper`、`utils`、`manager` 语义空泛 | 239 个文件名含 `helper`/`utils`/`manager` |

### 2.2 控制流 / 错误

| 坏味道 | 本质 | 仓库线索 |
| --- | --- | --- |
| 静默 fallback（fallback masking） | `?? ""`、`?? []`、`\|\| ""` 把缺失/错误变成空值 | `?? ""` 1,228；`?? []` 800；`?? {}` 151；`\|\| ""` 69 |
| 错误吞噬（silent catch / swallowed error） | `catch` 后返回 null/空，掩盖真实错误 | 空 `catch` 194 处（含注释，`.catch(()=>{})` 79）；`silentCatches` 163/165；`loggedOnlyCatches` 96；`intentionalFallbackCatches` 324/324 |
| 非空断言 `!`（non-null assertion） | 该处理时强行断言，和过度判空相反的另一极端 | 176 处 |
| 宽松相等 / 隐式转换 | `==`、`+` 拼接等隐式转换 | `==` 86 处（全部为 `== null` / `!= null`） |
| 异常做控制流 / 过宽 try-catch | 用 `throw`/`catch` 表达正常分支 | 未单独计数 |
| 箭头反模式 / 上帝函数 | 深层嵌套 `if`、超长函数 | 已有圈复杂度门禁；文件 992/991 行贴 1000 软墙 |
| 火忘异步 / 无取消竞态（fire-and-forget） | `void promise` 不处理错误，异步无取消 | `void` 表达式 1,417 处（JSX 事件 501、effect 151；旧文本口径 681） |
| 返回三态混淆 | `null` / `undefined` / `false` 混用 | 与三态字段同源 |

### 2.3 状态 / 副作用 / 可测试性

| 坏味道 | 本质 | 仓库线索 |
| --- | --- | --- |
| 隐式全局状态 / 单例 / 可变缓存 | 时间耦合、测试间互相污染 | 未单独计数 |
| 直接调用时间 / 随机 / IO | 不可注入、不确定、难测试 | `Date.now()` 188（排除 test-utils）；`new Date()` 375（空参 228）；`Math.random()` 15 |
| 共享可变状态 / 就地修改 | 参数或返回值被原地改，副作用隐蔽 | 未单独计数 |
| 副作用藏在名字看不出的函数里 | 名字像纯查询，实际写库或发请求 | 未单独计数 |
| 魔法数字 / 隐式默认配置 | 超时、限制、预算直接写数字 | 未单独计数 |

### 2.4 UI / React

| 坏味道 | 本质 | 仓库线索 |
| --- | --- | --- |
| 多 boolean 表示互斥状态 | loading/error/success 可同时为真或全假 | 326 个 boolean `useState` / 241 文件；真正多操作集群仅 4–7 个文件 |
| `useEffect` 同步 props 到 state / 派生状态 | 应直接派生或事件驱动 | `useEffect` 677 处 / 374 文件；props/派生/重置候选 188 处 / 152 文件 |
| `key={index}` | 列表重排导致状态错位 | 3 处 |
| 内联对象/函数 props / 依赖不稳 | 重渲染或闭包过期 | 仓库已有 ESLint 稳定性规则 |
| 条件渲染嵌套三元 | 可读性差、分支难测 | 全仓嵌套三元 411 处 |
| prop drilling / 状态提升过度 | 中间层只传 props | 未单独计数 |

### 2.5 测试 / 工程卫生

| 坏味道 | 本质 | 仓库线索 |
| --- | --- | --- |
| 弱断言（只断言 truthy/长度） | 测试通过但没验证行为 | 未单独计数 |
| 测试实现细节 / mock 一切 | 重构即红，不保护行为 | 未单独计数 |
| 重复 fixture / 测试数据与生产类型脱节 | 手写假数据漂移 | 未单独计数 |
| `skip`/`only`/`waitForTimeout` | 跳过或空等测试 | 已有 `check:test-hygiene` 门禁 |
| `eslint-disable` / `@ts-expect-error` | 绕过门禁 | 19 处 / 0 处 |
| 死代码 / 未使用导出 | 只增不减 | 已有 `knip` 门禁 |
| 注释坏味道 | 解释 what 而非 why、过时注释、注释掉的代码 | 未单独计数 |
| TODO/FIXME 堆积 | 债务无主 | 1 处（很干净） |

### 2.6 数据 / API / 架构

| 坏味道 | 本质 | 仓库线索 |
| --- | --- | --- |
| PATCH 全可选三态 | 无法区分未提供 / 置空 / 不变 | `UpdateTaskBodyInput` 27 字段（14 个三态，与 `updateTaskInputSchema` 重复；`work-collab.ts` 全文件合计 147 个可选字段） |
| `{ ok, data?, error? }` 响应不判别 | 非法组合可表示 | 未单独计数 |
| 错误码 / HTTP 映射散落 | 同一错误多处映射 | 未单独计数 |
| JSON 字段无 Schema | `properties: Record<string, unknown>` 这类万能字段 | `Record<string, unknown>` 825 处（含 payload/props） |
| DB nullable 列泛滥 / EAV 万能表 | 约束不在 schema，在应用层 | 未单独计数 |
| N+1 查询 | 循环里发查询 | 已有 ESLint `no-app-n-plus-one-search` |
| 循环依赖 / 层边界破坏 | 架构边界失守 | 已有 `dependency-cruiser` |
| 大文件 / 高圈复杂度 | 难读难改 | 已有健康门禁；多文件 940–992 行贴 1000 软墙 |

## 3. 前置处理能消灭后置兜底吗？

能消灭大部分，但不能全部。目标不是“零运行时判断”，而是**判断只出现在边界与领域不变量处，且只有一处**（Parse, don't validate）。

| 场景 | 能否前置 | 前置后仍需什么 |
| --- | --- | --- |
| REST / MCP / Sync / Import / WS / embed / 本地存储等外部输入 | 能 | 边界用 Zod 解析一次；内部只接收领域类型；失败在边界变成 4xx / 协议错误 |
| 持久化旧数据 / 旧行 | 不能只在边界 | 迁移 + 启动时一次 parse/升级；读取点不再逐字段 `typeof` |
| 运行环境能力差异（DOM / Node / RN / WebView） | 能集中 | 适配层一次探测；业务层不判断环境 |
| 并发 / 竞态 / 外部服务失败 | 不能靠类型前置 | 状态机、错误联合、取消、重试 |
| 跨字段业务不变量（`end >= start`、scope 授权） | 能集中 | Schema `refine` 或领域不变量，只检查一次 |
| 第三方库边界（ProseMirror/Tiptap、SQLite 行） | 能集中 | 适配层收窄；内部不扩散 |

结论：**前置解析能消掉绝大多数“后置兜底判断”**；剩下的运行时检查应集中在边界、迁移和领域不变量，而不是散落在每个消费点。

## 4. 一次性全库改造可行性

### 4.1 机械等价（可自动 / 半自动）

- 嵌套三元展开为 `if/else` 或提前返回（注意表达式上下文）。
- 主配置开启 `no-nested-ternary`；`apps/mobile` 已实测 0 处。
- 清理 `as unknown as` / `JSON.parse(...) as T`（需类型检查配合）。
- 冗余 `!` 改显式 guard（注意：`!` 是编译期擦除，改成抛错会改变运行时行为，必须区分“逻辑上不可能”与“可能为空”）。
- `Record<string, unknown>` 收窄为具体类型（需调用方配合）。
- 合并重复的 `isStoredXxx` 同构函数（需统一 Schema）。
- `switch` 补 `assertNever` / `_exhaustive: never`。
- 命名、注释、魔法数字清理（需人工审）。

### 4.2 语义决策（必须人工 + 契约）

- `?? ""` / `?? []` 改抛错或返回 `null`：改变功能，需产品语义。
- 可选字段改必填、三态改判别联合：改变 API / wire format，需同步服务端、客户端、测试、移动端。
- fallback `catch` 改错误传播：改变错误处理语义。
- `Date.now()` / `Math.random()` 注入：改变调用链。
- 重复 Schema 合并：需确认领域约束一致。

### 4.3 为什么不能一次性

- 行为等价无法自动证明；AST 只能保证局部语法/类型等价，不能保证业务语义。
- 2,810 个文件的改动无法有效 review，回归定位成本过高。
- 仓库规则要求：WIP=1、单次交付 ≤40–60 生产文件、跨 ≥3 包前置对抗 Spec Review、独立 worktree 施工。
- 验证面广：`typecheck`、单测、E2E、Sync/移动端 parity、构建产物、mutation testing。
- 当前工作树存在未提交改动；全库重写前必须先隔离到干净 worktree。

### 4.4 建议分波路线

| 波次 | 内容 | 产出 |
| --- | --- | --- |
| Wave 0 基线 | 固化审计脚本与棘轮；建独立 worktree；记录行为契约 | 可复现指标、只降不升基线 |
| Wave 1 机械清零 | 主配置 `no-nested-ternary`；清 `as unknown as`、`JSON.parse as`、冗余 `!`；补穷尽 `switch` | 纯机械 PR，行为不变 |
| Wave 2 边界解析 | REST/MCP/Sync/Import 入口 Schema 收敛；删除内部重复 guard | 边界 parse 一次，内部信任类型 |
| Wave 3 类型建模 | 三态 → 判别联合；实体必填/可空语义；branded ID/日期/状态；PATCH 语义显式化 | 非法状态不可表示 |
| Wave 4 fallback 收敛 | 分类 `?? ""`/`?? []`/`catch`；能抛的抛，能默认的集中默认；错误类型化 | 静默失败清零 |
| Wave 5 可测试性 / UI | 时间/随机注入、异步取消、boolean 状态机、`useEffect` 派生 | 稳定测试与状态机 |
| Wave 6 清理与守卫 | 命名、死代码、注释；棘轮只降；全量验证 | 防回流 |

## 5. 工具链推荐

| 工具 | 用途 | 适合自动 | 注意 |
| --- | --- | --- | --- |
| TypeScript Compiler API（仓库已有 TS 6.0.3） | AST 审计 / codemod | 是 | 零新依赖；适合写一次性脚本 |
| ts-morph | TS AST + 类型符号操作 | 是 | 仓库未安装；需评估与 TS 6 的兼容性 |
| ast-grep | 结构化搜索 / 替换（YAML 规则） | 是（简单变换） | 无类型信息；适合扫描与模式替换 |
| semgrep | 规则扫描、CI 守卫 | 是（扫描） | 无类型信息；规则生态大 |
| ESLint（已有 `inkade-arch` 插件 + `@typescript-eslint`） | 持续守卫、`--fix` | 是（部分） | 推荐规则见第 6 节；先基线再收紧 |
| jscodeshift | 传统 codemod | 是 | 类型信息弱，不如 ts-morph |
| Zod（已有） | 边界解析、类型派生 | 是 | 用 `z.infer` 保持单一事实源 |
| fast-check（已有） | 属性测试验证 parse/serialize 等价 | 是 | 已有多个包在用 |
| mutation testing（已有 `bun run test:mutation`） | 验证测试是否真的保护行为 | 是 | 用于语义改造后的验证 |
| knip / dependency-cruiser / `check-code-health`（已有） | 死代码 / 边界 / 健康棘轮 | 是 | 现有防线 |
| OpenSpec / Spec Harness（仓库流程） | 跨包契约与对抗 Review | 流程 | 跨 ≥3 包大改前置 |

**不建议**：纯正则全库替换、LLM 无人值守全库重写、一次性大爆炸 PR。

## 6. 建议新增守卫（只收紧）

- 主配置开启 `no-nested-ternary`（当前只覆盖 `scripts/**` 与 `apps/mobile/**`）。
- `@typescript-eslint/no-unnecessary-condition`（先跑基线，只降不升）。
- `@typescript-eslint/no-unnecessary-type-assertion`。
- `@typescript-eslint/no-non-null-assertion`（或棘轮）。
- `@typescript-eslint/switch-exhaustiveness-check`。
- `@typescript-eslint/consistent-type-assertions`（禁止 `as unknown as`，或棘轮）。
- 自定义 `inkade-arch` 规则或 `no-restricted-syntax`：新增 `?? ""` / `|| ""` 默认值需显式标注理由。
- 自定义 `inkade-arch/no-record-unknown-payload`（或棘轮）。
- 将上述计数接入 `scripts/check-code-health.ts` 的 `HEALTH_RATCHET_CEILINGS` 模式，只降不升。

## 7. 复现口径

- AST 统计：使用 TypeScript Compiler API 解析 `packages/*` 与 `apps/*` 下生产 `.ts/.tsx`，排除测试、`dist`、`e2e`、`scripts/fixtures`、`.d.ts`；嵌套三元按最外层 `ConditionalExpression` 的 `whenTrue`/`whenFalse` 是否为 `ConditionalExpression` 计数；可选属性统计 `PropertySignature`/`PropertyDeclaration` 的 `questionToken`；类型谓词统计返回类型为 `TypePredicateNode` 的函数。
- 文本统计：使用 `rg` 对同一范围统计 `typeof`、`instanceof`、字符串字面量比较、`?? ""`、`Record<string, unknown>`、`Partial<`、`as unknown as`、`JSON.parse(...) as` 等模式。
- 已知口径影响：`exactOptionalPropertyTypes: true` 会强制 `?: T | undefined`；`?? ""` 等默认值很多是合理业务默认；`Date.now()`、`void promise` 等包含合理用法。所有数字都应作为线索，而不是逐条定罪。

---

## 8. Stage D 最终收敛状态（D2 棘轮收紧快照）

以下数值来自 `bun run check:health` 在 Stage D · D2 收口时的实测值与已单调收紧的 `HEALTH_RATCHET_CEILINGS`（单一事实源见 `scripts/check-code-health.ts` 与 `scripts/check-ratchet-lock.ts`）：

| 指标 | 收紧前上限 | D2 实测值 | D2 收紧上限 | 备注 |
| --- | ---: | ---: | ---: | --- |
| `giantLogicFiles` (>1000L) | 0 | 0 | 0 | 零容忍（`HARD_CAP_LOGIC_FILE_LINES = 1500`） |
| `silentCatches` | 165 | 147 | **147** | 压降 18 处，零余量锁定 |
| `intentionalFallbackCatches` | 324 | 260 | **260** | 压降 64 处，改用 `ignoreExpectedError` |
| `hardcodedCjkStrings` | 97 | 95 | **95** | 覆盖 `.ts` 与 `.tsx` UI 文案 |
| `typeAssertionEscapes` | 246 | 221 | **221** | 压降 25 处 |
| `asNeverEscapes` | 1 | 1 | **1** | 仅保留 1 处第三方适配边界（`MAX_AS_NEVER_ESCAPES = 1`） |
| `highComplexityFunctions` (>35) | 11 | 11 | **11** | D1e 已将历史 20 个拆解至 11 个 |
| `maxCyclomaticComplexity` | 40 | 40 | **40** | D1e 已从 49 压降至 40（`HARD_CAP_CC = 60`） |
| `jsonParseAs` | 2 | 2 | **2** | D1c 已从 43 压降至 2（仅保留同源受信任服务端响应与测试夹具） |
| `nestedTernaries` | 458 | 434 | **434** | 压降 24 处 |
| `domainFallbackHits` | 987 | 985 | **985** | 压降 2 处 |
| `displayFallbackHits` | 661 | 651 | **651** | 压降 10 处（其余多为合理展示默认值） |
| `residualFallbackHits` | 777 | 770 | **770** | 压降 7 处 |
| `loggedOnlyCatches` | 95 | 93 | **93** | 压降 2 处 |
| `eslintDisableDirectives` | 19 | 19 | **19** | 非测试文件冻结 |
| `allowlistEntries` / `allowlistHits` | 0 / 0 | 0 / 0 | **0 / 0** | 零白名单豁免 |

**明确按设计保留与延后项**：
- `jsonParseAs = 2`：受信任自有服务端 multipart 传输边界与服务端测试夹具；
- `asNeverEscapes = 1`：第三方适配边界（禁转为 `as unknown as`）；
- 其余 `displayFallbackHits` / 展示默认值、以及 `LEGACY_LOWER_CORE_FLOORS` 中仍为 0% 击杀率的存量测试靶标（已如实登记在 D2 盘点中），留待后续触碰对应领域时按需加强测试。
