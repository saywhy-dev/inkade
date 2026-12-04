# Inkade Control UI 方案三全量替换详细执行计划（含真实浏览器循环验证与自循环验收优化）

> **关联架构重构计划**：[`ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md`](./ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md)（`@thread:thr_v5prq4vpt7`，Phase 0–6；本计划锚定其 Phase 4–5 完成后的纯化底座与 `apps/web/src/features/*` / `packages/editor` 拓扑）  
> **静态取证与交叉核验来源（两轮共 9 路只读分析与源码级仲裁）**：  
> - **首轮 5 路全面扫描**：Slice A（48 原语映射与 API 断口，`@thread:thr_ws6jgmcdau`）、Slice B（`packages/views` & `apps/web` 页面自写与升格盘点，`@thread:thr_tvfqjwra7t`）、Slice C（`packages/ui/src/patterns` / 未来 `packages/editor` / 重型视觉面耦合，`@thread:thr_9gkqfph6ym`）、Slice D（`apps/clipper` / Desktop / Mobile / Mode B Embed / E2E 断点，`@thread:thr_ubd6t4c8ec`）、Slice E（门禁 / 图标 / Token 架构 / 上游升级通道，`@thread:thr_xsp8zhqdsm`）  
> - **二轮 4 路对抗交叉核验**：CC-1（运行时 `.js` / `textarea.tsx` / 44 Peer 版本对齐与证伪，`@thread:thr_jheq85z6vk`）、CC-2（生产跨边界 `data-slot` 打洞 / 全仓单测 / 15 个 E2E 全量扫盲，`@thread:thr_z5bkk82m8e`）、CC-3（Portal 皮肤作用域 / 14 个高阶组件真伪复审 / 27 条 CSS 硬依赖闭包，`@thread:thr_eh77982xsn`）、CC-4（跨报告矛盾终审仲裁 / 14 项漏网组件扫盲 / Phase 4–6 门禁对账，`@thread:thr_56zsn89yzt`）  
> **目标上游版本**：`@ctrl-ui/react@0.15.0`（`MIT`，7 个必装 peer 中 6 个已在仓内，唯一新增必需 peer `lucide-react@^1.87.0` `ISC`；`diff@9.0.0`、`react-resizable-panels@4.24.2`、`@tanstack/react-virtual@3.14.28`、`shiki@4.6.0`、`@tiptap/*@3.35.0` 等 10 个核心 peer 已与 `bun.lock` 精确对齐）  
> **编排引擎**：`ew-orchestrate`（Wave 0–5 分波实施与四维 Gate + Wave 6 真实浏览器循环验证与自循环验收优化闭环）

---

## 1. 目标定位、架构选型与防偏移总宪章（Anti-Drift Constitution）

### 1.1 方案三的最终架构形态（通道 3：混合架构）

本计划落实用户选定的**方案 3（全量替换 `packages/ui/src/primitives` 为 Control UI）**，核心目标是：**让 Inkade 拥有接近 ChatGPT Desktop / Control UI 级别的精细交互与多皮肤可切换能力，同时保证后续跟进 `@ctrl-ui/react` 高频上游迭代时只需极低成本即可完成升级，且不破坏 Inkade 原有的四套主题、多语言、轻量化 Clipper 扩展与三口开放契约。**

实测 `@ctrl-ui/react` 在 npm 发布后 73 天内共迭代 **56 个版本（约 1.3 天/版）**。因此组件实现源必须锁定 **通道 3（混合架构）**，而非纯 npm（只有 1 套皮肤）或全量 Registry Vendor（每次升级手工合并数百文件 + 重写 230 处 `@control/*` 别名）：

```mermaid
flowchart LR
  NPM["@ctrl-ui/react npm 包 · 唯一组件源"] --> FACADE["packages/ui/src/control-ui · 薄门面/桥接/Skin/i18n"]
  SKINS["packages/ui/src/vendor/skins · 按需官方纯CSS皮肤"] --> FACADE
  PATCH["patches/@ctrl-ui+react · 按需 bun patch 瘦身"] --> NPM
  FACADE --> PRIM["@inkade/ui/primitives · 单一 Barrel 出口"]
  COMP["packages/ui/src/composites · 11组零业务纯组合件"] --> UI["@inkade/ui · 纯无状态组件底座"]
  PRIM --> UI
  UI --> ED["packages/editor · Phase 5 抽离 · 仅15文件碰18原语"]
  UI --> WEB["apps/web/src/features · Phase 4 并回后业务层"]
  PRIM --> CLIP["apps/clipper · 薄入口+精准@source+按需Recipe"]
```

- **通道选型终审裁决**：
  - **组件唯一实现源（`@ctrl-ui/react` npm 包）**：日常上游升级只需 `bun update @ctrl-ui/react` 一行命令 + 门禁回归，不向 Git 仓库拷入 400+ 个组件源码文件，避免拖慢 `typescript-eslint` 类型检查与污染提交历史。
  - **皮肤分发层（`packages/ui/src/vendor/skins/*`）**：实测 `@ctrl-ui/react@0.15.0` npm 包内只包含 `refined` 一套皮肤（`dist/styles/skins/refined/` 与 `dist/skins/refined.js`）；`modern-apple`、`linear`、`mastra`、`cuicui` 等其余 9 套官方皮肤仅通过 `https://control-ui.dev/r/skin-*.json` 分发。通道 3 按需仅将所需的纯皮肤 CSS（及可选降级型过滤组件如 `modern-apple-glass-filter.tsx`）拉取到 `packages/ui/src/vendor/skins/<skinId>/`，纯 CSS 不触发 `no-reexport-shim` 且可一键切换试穿。
  - **薄门面与桥接层（`packages/ui/src/control-ui/`）**：承担 4 项轻量职责——① `control-ui.css`（按需 `@import` 闭合 Recipe、修正 `@source` 路径、补齐 `--z-*` 与双层 Token 桥接）；② `skin.ts`（构建 `inkadeSkin` 并映射 52 项被调用的 `@solar-icons/react` 图标）；③ `labels.ts`（注入 `@inkade/i18n` 本地化文案消除 254 条硬编码英文）；④ `adapters/`（仅收容 `InkadeButton` `loading`/variant 映射、`InkadeTextarea` `size`/`unstyled` 映射等极少数高频无缝垫片）。
  - **单一 Barrel 出口（[`packages/ui/src/primitives/index.ts`](../packages/ui/src/primitives/index.ts)）**：全仓实测 `@inkade/ui` 引用 125 处、`@inkade/ui/primitives` 引用 25 处、`@inkade/ui/primitives/<subpath>` 深路径引用 **0 处**。删除已替换原语对应的零散单文件并全部收敛由 `primitives/index.ts` 一级重导出（`packages/ui/src/index.ts` 按模块一级导出同步改写），天然满足 `inkade-arch/no-reexport-shim`（[`scripts/eslint-plugin-inkade-architecture.mjs`](../scripts/eslint-plugin-inkade-architecture.mjs) 不展开 `package.json` `exports` wildcard，会拦截 48 个单文件透传 shim，但豁免 `index.ts` barrel）。
  - **纯组合层（`packages/ui/src/composites/`）**：严格执行「零 `@inkade/core` 业务类型、零 `@inkade/sdk`、零路由绑定」，仅接收二轮纯度核验通过的 **11 组纯 UI 组合件**；其余携带业务语义的高复用件全部归位 `apps/web/src/features/*` 或 `packages/editor/`。
  - **Clipper 与补丁层**：[`apps/clipper`](../apps/clipper/package.json) 继续消费 `@inkade/ui/primitives` 轻入口与精准 `@source`，在 Wave 5 通过 `bun patch @ctrl-ui/react`（产出落盘 `patches/`）剥离 46 个 Control UI 文件顶层静态导入的 107 个 `lucide-react` fallback，回收 30–45 KB gzip 扩展体积。

### 1.2 八条不可违背的架构红线（Hard Invariants）

1. **Portal 与 `data-skin` 挂载红线（守住 Mode B Embed 与多主题）**：
   - 经 CC-3 源码核验，Control UI 全部 **19 个浮层组件**（`dialog`、`alert-dialog`、`sheet`、`drawer`、`toast`、`popover`、`select`、`dropdown-menu`、`tooltip`、`combobox`、`context-menu`、`hover-card`、`trigger-menu`、`autocomplete`、`rich-tooltip`、`navigation-menu`、`color-picker`、`menubar` 等）均通过 `skinScopeAttributes(skin)` 将 `data-skin` 显式 spread 到 Base UI `Portal` 或 `Positioner` 节点，Base UI 会在 `document.body` 下渲染携带真实 `data-skin` 属性的 `<div data-base-ui-portal>`；同时皮肤 CSS 全部使用后代选择器，**0 处直接子代选择器**，因此**浮层不会逃逸出皮肤作用域**。
   - **必须恪守 4 条子红线**：① `data-skin` 只挂在 App 内容子树根容器（如 `<div data-skin={skinId}>`），**严禁挂在 `<html>`**（保证 `skin-provider.js` 的 `useRootSkinScope` 成为 no-op）；② `<SkinProvider skin={inkadeSkin}>` 中 **严禁传入 `colorScheme`**（否则 `lockRootColorScheme` 会启动 `MutationObserver` 强行掰回 `.dark`，直接打挂 [`e2e/embed.spec.ts`](../e2e/embed.spec.ts#L226) 并破坏 `preferences-store.ts` 的宿主同步）与 **`motion`**（否则会擦除 Inkade 持久化的 `data-motion="reduced-pulse"`）；③ `skin.id` 必须与子树 DOM 属性 `data-skin` **逐字完全一致**，否则浮层静默回退到中性基础样式；④ 业务代码**严禁**直接使用裸透传的 `DropdownMenuPortal` / `ContextMenuPortal`，一律使用自带 `skinScopeAttributes` 的 `XxxContent`。
2. **双层 Token 桥接与 `--radius` 种子代数红线**：
   - **严禁删除 [`packages/ui/src/theme/tokens.css`](../packages/ui/src/theme/tokens.css)**。两套系统存在 **68 个同名 CSS 变量冲突**，但利用 CSS 特异性天然分层即可无痛共存：Inkade `:root` `(0,1,0)` 与 `.dark[data-surface]`/`[data-accent]` `(0,2,0)` 必然战胜 Control UI `theme.css` `:where(:root, [data-skin])` `(0,0,0)`。
   - **6 项必改修复（缺一不可）**：① **修正 `--radius` 语义反向冲突**：Inkade `:root` 中 `--radius: var(--radius-control)`（结果值 `6px`），而 Control UI `theme.css` 把 `--radius` 当种子标量（默认 `0px`，衍生 `calc(var(--radius) * 2~2.6)`）——若不干预，弹层圆角会膨胀 **6 倍（12–15.6px）**，因此在 `[data-skin]` 子树内必须将 `--radius` 设回种子值（如 `3px` 或由 `--radius-scale` 驱动的半值），并显式锁定 `--radius-control`/`--radius-field`/`--radius-panel`/`--radius-scene`/`--radius-popup-item-fit`/`--radius-composer`；② **补齐 `--z-*` 8 个浮层层级 Token**：Inkade 零定义，Control UI 有 41 处 `z-(--z-overlay/modal/popup/toast/tooltip/raised/sticky/nav)` 消费，必须在 `control-ui.css` 最前引入 `theme.css` 并在桥接 `:root` 兜底（否则全站浮层沉底）；③ **夺回字体栈**：Control UI 在 `:root` 定义 `--font-sans` 会吞掉 Inkade `@theme inline` 里的 `"Inter", "PingFang SC", "Noto Sans SC"` 与 `"Geist Mono"`，必须在 `:root` 显式重新声明 `--font-sans` 与 `--font-mono`；④ **消除 `@theme inline` 命名空间覆写**：`--shadow-overlay` 不受特异性保护（后 import 者覆盖），将 Inkade 侧统一改名为 `--inkade-shadow-overlay`（同步改 29 文件 37 处引用）；⑤ **桥接实体面语义错配**：Inkade 将 `--muted`/`--accent`/`--secondary` 用作极低透明度叠层，而 Control UI 用作实体填充面（例如 shimmer/hover），必须在 `[data-skin="inkade"]` 子树内用 `color-mix(in srgb, var(--foreground) N%, var(--background))` 生成动态不透明填充面；⑥ **保留 Inkade 五族专有变量及降级规则**：完整保留 `--duration-micro/quick/glide/...`、`--ease-smooth-out/...`、`--typeset-*`、`--paper-sepia*`、`--ade-*`、`--corner-shape: superellipse(1.5)`、[`tokens.css#L769`](../packages/ui/src/theme/tokens.css#L769) 的无 `corner-shape` 降级分支、以及 [`tokens.css#L785-L862`](../packages/ui/src/theme/tokens.css#L785-L862) 的 reduced-motion 双覆盖（否则 34 个 `cui-*` `@keyframes` 会一次性触发 `check:motion` 报错）。
3. **312 KB 闭合按需 CSS 与 `@source` 路径红线**：
   - **禁止**直接 `@import "@ctrl-ui/react/styles/index.css"`（含 109 个 recipe，共 **816–836 KB 未压缩纯 CSS**，Plain CSS 不被 Tailwind 摇树）。
   - Control UI 109 个 recipe 之间存在 **27 条「单提供者 CSS 变量」硬依赖**（如 `button-states.css` 强依赖 `button.css` 的 19 个变量、`page-layout.css` 跨组件依赖 `sidebar.css`），且 `recipes/*.css` 共有 **889 处**隐式引用 Tailwind v4 默认 `--spacing`。因此按需引入必须满足：**经过 Tailwind v4 编译（禁止 purge `--spacing`）+ 按依赖闭包成组引入 + `theme.css` 永远第一个 `@import` 以先声明 `@layer`**（推荐核心集：34 个 recipe + `theme.css` = **312 KB**，较全量节省 **61%**）。
   - **修正 `@source` 基准路径陷阱**：[`scripts/tailwind-v4-compiler.ts`](../scripts/tailwind-v4-compiler.ts#L301-L309) 以入口 CSS 所在目录为 `base` 解析 `@source`，而 workspace 依赖实际 hoist 在 `packages/ui/node_modules/`，照抄官方文档的 `../node_modules/@ctrl-ui/react/dist` 会在 `apps/web/src` 与 `apps/clipper/src/ui` 静默扫到 0 个候选类。因此 `apps/web` 与 `apps/clipper` 必须通过 `packages/ui/src/control-ui/control-ui.css`（或准确的相对层级）与显式白名单 `.js` 子集扫描来解决。
4. **i18n 零假绿红线（严格执行 `AGENTS.md` 规则 7）**：
   - 实测 Control UI 内部含 **254 条英文字符串**（146 个 prop 默认值、17 个字面 `aria-label`、5 处 JSX 默认子节点、~12 条开发期错误，且 `ControlUiSkin` 接口 **没有任何 `labels` / `locale` 字段**）。同时 [`eslint.config.mjs`](../eslint.config.mjs#L14-L21) 的 `UI_I18N_FILES` 当前不扫描 `primitives/` 与 `node_modules/`——若不主动纳管，CI 会呈现出「绿灯通过但界面出现英文 `Close` / `No results found` / `Previous`」的假绿状态。
   - **红线措施**：将 `packages/ui/src/control-ui/**/*.{ts,tsx}` 与 `packages/ui/src/composites/**/*.{ts,tsx}` 主动列入 `UI_I18N_FILES`；建立 `packages/ui/src/control-ui/labels.ts` 集中导出各高频交互组件的多语言默认 label 工厂并在 [`packages/i18n`](../packages/i18n/package.json) 中保持 `zh-CN` / `en-US` 100% 键对称。
5. **`packages/ui` 纯度与门禁全覆盖红线**：
   - 严格守住零 `@inkade/sdk`、零 `@inkade/core` 业务类型、零 `^export \*`；所有新增/改写目录（包含 Phase 5 新建的 `packages/editor/src`）必须同步写入 [`eslint.config.mjs`](../eslint.config.mjs) 的 `boundaries/elements` 与 [`scripts/check-motion.ts`](../scripts/check-motion.ts#L4) 的 `TARGET_DIRS`。
6. **零双实例与运行时查询同步红线**：
   - `Toast` 的 `toastManager` 在模块顶层执行 `Toast.createToastManager()`，替换期**绝不允许 Inkade 与 Control UI 双 Toast 引擎并存**，必须在单 PR 内原子切换防止静默丢通知；
   - `cn()`（[`packages/ui/src/lib/utils.ts`](../packages/ui/src/lib/utils.ts)）全仓只保留单一 `tailwind-merge` 实例，避免合并规则差异；
   - 切换 `ScrollArea` 必须在同一批改动内同步兼容/替换 4 处生产 JS DOM 查询（[`floating-menu-helpers.ts#L92`](../packages/ui/src/editor/menus/floating-menu-helpers.ts#L92)、[`reader-dom-helpers.ts#L26`](../packages/ui/src/patterns/article-reader/reader-dom-helpers.ts#L26)、[`use-list-virtualizer.ts#L151`](../packages/views/src/lib/use-list-virtualizer.ts#L151) 等）。
7. **三口开放契约与端壳边界零退化红线**：
   - 不破坏 `/mcp` + SSE、`?embed=1` + `inkade.embed.v1` + `@inkade/sdk/embed`、`@inkade/ade-kit`；
   - [`apps/clipper`](../apps/clipper/package.json) 保持 MV3 默认 CSP 合规与 `page-ui-entry.tsx` Shadow DOM（`:host { all: initial }`）隔离，绝不向扩展引入 816 KB 全量 `styles/index.css`；`apps/mobile` RN 原生壳不受影响且不跨界改动。
8. **100% 宽松协议许可与增量可回退红线**：
   - 每增删依赖必过 [`bun run check:licenses`](../scripts/check-licenses.ts)；严禁引入 AGPL/GPL/BSL/未豁免 MPL；每个 Wave 对应独立可验收、可单独回退的提交，未过四维 Gate 严禁开启下一 Wave。

### 1.3 显式 Out-of-Scope（被源码证伪的假匹配与范围冻结）

基于二轮 CC-1 与 CC-3 对 `.js` 源码的实证复审，以下组件明确**不予替换、严禁硬套**：

| 类别 | 组件 / 模块 | 不纳入替换范围的源码实证 | 替代 / 保留策略 |
| :--- | :--- | :--- | :--- |
| **被证伪假高阶匹配 (3)** | `blocks/settings`（原拟替 `SettingsLayout`） | Control UI 是 data-driven `SettingsPageDefinition[]` 注册表、无 `modal` 态、不接 TanStack Router，且拖进 19 个 recipe（181 KB CSS） | **剔除外壳替换**；保留 `SettingsLayout` 路由与 modal 态，仅可借鉴其无 CSS 纯函数 `searchSettings` 与内部 `SettingRow` |
| **被证伪假高阶匹配 (3)** | `filter-bar`（原拟替 `TasksFilterBar`） | CU `FilterBar` 是通用 `fields × operators` 查询构造器 AST，Inkade 是 7 个 URL 单向受控固定 facet；拖进 12 个 recipe（119 KB） | **剔除**；保留 `TasksFilterBar` 受控面，仅把内部按钮/Popover/Chip 换为 CU 原语 |
| **被证伪假高阶匹配 (3)** | `ui/dockable-panel`（原拟替 `RightRailManager`） | CU 是「可拖拽换边左/右 aside」，而 Inkade `RightRailManager` 是多路由容器与宽幅记忆壳；拖进 10 个 recipe（94 KB） | **剔除**；`RightRailManager` 的分屏手写改用 `ui/resizable` |
| **功能/性价比不成立 (6)** | `blocks/theme-toggle`、`SelectionActionBar`（`action-bar`）、`MiniCalendarHeatmap`（`calendar`）、`Kanban`（`flow`）、`EditorBubbleMenu`（`markdown-editor`）、`GraphPage`（`flow`） | `theme-toggle` 只覆盖 1/6 主题轴却耗 77 KB CSS；`action-bar` 无 `anchorRect`/WAAPI 形变；`calendar` 是选日器非热力格；CU 无 Kanban；`markdown-editor` 强绑内部上下文不吃外部 TipTap；Sigma WebGL 图谱非 React Flow | 保留 Inkade 自研壳/引擎，内部按钮/图标/token 跟随换血；`GraphPage` 仅将 66 处 hex 调色板改为 CSS 变量 |
| **保留不换的基础原语 (4)** | `form.tsx`（RHF 783 次）、`segmented-control.tsx`（314 次）、`preview-card.tsx`（61L 零收益）、`glide-highlight.tsx`（41 处 `data-glide-visible`） | `FormField`/`FormItem`/`FormControl`/`FormMessage` 绑定 `react-hook-form`；`SegmentedControl` 与 `tabs.tsx` 反向耦合 3 个 cva 常量；`preview-card` 换成 CU `hover-card` 仅改 slot 破 E2E 无净收益；`glide-highlight` 为 `Menu`/`Select`/`Command` 与业务树提供纯计算高亮及 `data-glide-visible` 抑制机制 | 保留在组件底座：`form.tsx` 仅内部小改吸收 CU `Label`/`FieldError`；`segmented-control` 设为 Inkade 永久原语；`glide-highlight` 先于菜单体系保持稳定 |

### 1.4 全局底线门禁命令

每个 Wave 收官与进入 Wave 6 循环前，必须按顺序通过以下全部基线命令且均以退出码 `0` 结束：

```bash
bun run check:licenses && bun run check:i18n && bun run check:motion && bun run lint && bun run typecheck && bun test && bun run build && bun --filter @inkade/clipper run verify
```

---

## 2. 与 `@thread:thr_v5prq4vpt7` 重构线的协同衔接协议

### 2.1 切入时机与前置条件

- **推荐切入时机**：等 `@thread:thr_v5prq4vpt7` 按 [`ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md`](./ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md) 完成 **Phase 0–6 全部收官**（至少 **Phase 4 与 Phase 5 必须 100% 完成并通过四维 Gate**）之后，再从最新主干分支切出独立工作分支 `feat/control-ui-upgrade` 执行本计划 Wave 0–6。
- **不在 Phase 4–5 完成前抢跑的三大硬依据**：
  1. Phase 4 将解散 `@inkade/views`（57 个 `.tsx` / 23,913 行）并入 `apps/web/src/features/*`、撤除 `PageHeaderSlot` 与 `WorkspaceRightRailSlot` Portal 注入并落地 `MasterListPane`；在此之前修改 `packages/views` 原语调用点会引发 **100% 合并冲突与双倍迁移**。
  2. Phase 5 将完成 `packages/ui` 纯化（消除 `index.ts` 中 **94 行 `export *`**、拔除唯一 `@inkade/sdk` 反向依赖 `yjs-collaboration.ts`、迁出 54 个含 `@inkade/core` 的业务 patterns）并把 **53 个文件**整合为独立的 `packages/editor`（且仅其中 15 个文件触及 18 个原语）；在此之后接 Control UI 才能保证 `packages/ui` 的零业务边界不被破坏。
  3. 当前 `git status` 显示 `@thread:thr_v5prq4vpt7` 正在活跃修改共享 worktree 的后端代码（Phase 2 Wave 2C-1），两线并开高概率触发文件与构建状态踩踏。

### 2.2 八处「防双倍返工」协同点（建议在 Phase 4–5 期间按此衔接）

二轮仲裁 CC-4 对照 [`ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md`](./ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md) 发现，以下 8 处如果在 Phase 4–5 按原文档孤立落地、再于本计划中重改，必然造成双倍返工；按表右列微调即可零浪费衔接：

| # | 原重构计划动作（Phase 4–5） | 若不协同导致的返工点 | 最小代价协同衔接方案 |
| :---: | :--- | :--- | :--- |
| 1 | Phase 4 删除 `PageHeaderSlot.tsx`（plan L275） | 全仓 **7 个视图**失去统一页头壳，各页面被迫手写一遍头栏后 Wave 4 再收拢 | Phase 4 删除 `PageHeaderSlot` 的**同一 PR 内**同步落盘 `ViewHeaderBar.tsx`（仅收纯 `title`/`actions`/`testId`）并修接 7 个消费方 |
| 2 | Phase 4 解散 `packages/views` | [`apps/web/src/index.css#L3-L5`](../apps/web/src/index.css#L3-L5) 有 3 条 `@import "@inkade/views/calendar-*.css"`（原计划漏提），删包立刻构建失败 | Phase 4 解散 `packages/views` 时同步把这 3 个日历 CSS 迁入 `apps/web/src/styles/` 或改指向新位置 |
| 3 | Phase 4 落地 `MasterListPane` 统一三列表 | 若把宽度持久化壳与列表行视觉焊死，Wave 4 换 Control UI `item` 视觉又要拆壳 | Phase 4 设计时即拆两层：`MasterListPane`（宽度/持久化/选中态，永久） + `MasterListRow`（纯表现行，后续平滑对接 CU `item`） |
| 4 | Phase 5 将 [`packages/ui/src/index.ts`](../packages/ui/src/index.ts) 94 行 `export *` 改为显式导出 | 若按每个导出符号展开写满数百行，Wave 2–3 替换原语时整份清单需重改一遍 | Phase 5 改写时**按模块一级显式命名导出**或先只保留活跃模块符号；同时保证全仓继续仅通过 barrel 导入 |
| 5 | Phase 5 收口 `FloatingTriggerMenu` 消除双份 `@floating-ui/dom` | 若定位契约自造位置对象，Wave 4 接入 CU `trigger-menu` 还要重改调用面 | Phase 5 抽取时直接采用 **`anchorRect: DOMRect | null`** 作为定位入参契约（与 CU `TriggerMenuProps` 同形），Wave 4 只换内部定位层 |
| 6 | Phase 5 将 `primitives/sheet.tsx` 收敛至 `drawer.tsx` | CU 同时存在 `sheet`（仅支持 `left \| right`）与 `drawer`（4 边 + `surface`/`variant`） | Phase 5 收敛时按 CU `drawer` 形状（`side`/`surface`/`variant`）对齐接口，Wave 3 无缝切换 |
| 7 | Phase 5 把 `track-changes/diff-model.ts` 手写 LCS 改为 `diffArrays`（~55L） | 若按方案三 Wave 4 启用 CU `ui/code-diff`（净减 `DiffViewer` 459L + `SuggestionHunkCard` 190L + `diff-model` 470L），Phase 5 的 LCS 改写会被整块删掉 | **推荐策略**：若按计划执行 Wave 4 `code-diff` 替换，则在 Phase 5 将 `diff-model.ts` 保留或仅做极简切换，核心投入直接留在 Wave 4B 的 `code-diff` 替换（若暂缓 UI 线则照原 Phase 5 执行） |
| 8 | Plan `:21/:316` 禁删备用原语 vs Plan `:436` 要删 `number-ticker` | 计划文本自身对 `sidebar.tsx`（740L / 0 消费）与 `number-ticker.tsx`（282L / 0 消费 / 独占 `@number-flow/react`）互相矛盾 | 执行 Wave 0 前先修订 [`ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md`](./ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md) 的 Out-of-Scope 例外条款，拍板「0 消费且带独占三方依赖的墓碑允许移除，其余 0 消费纯原语保留/标记」（具体见 §3.1） |

### 2.3 二轮核验发现的 4 处原文档偏差清单（执行前同步校准）

1. [`packages/ui/src/index.ts`](../packages/ui/src/index.ts) 实测为 **94 行 `export *`**（原 Plan 写 93 行）。
2. `packages/ui/src/editor/` 实测为 **53 个文件**（原 Plan 写 51 个文件）。
3. `packages/ui/src/patterns/` 中实际导入 `@inkade/core` 的非测试文件为 **54 / 73**，其中原 Plan `:309-312` 的业务迁出清单漏点了 `yjs-collaboration.ts`（唯一反向引用 `@inkade/sdk/sync` 的文件）、`AutonomyDial.tsx`、`AgentLedgerRow.tsx`，而 `AwaySummaryCard.tsx` 全仓 JSX 调用已为 **0**（应按 Plan `:435` 全链路删除而非迁出，同步清理 `useInkadeAwaySummary`、`WorkspaceService.getAwaySummary`、`bootstrap.ts:134` 及 3 处 `invalidateQueries(["away-summary"])`）。
4. 原 Plan Phase 6 文档刷新清单漏列了 [`AGENTS.md`](./../AGENTS.md)（规则 6 仍把 `@inkade/views` 作为外部路径）与 [`UX-DESIGN-SYSTEM.md`](./UX-DESIGN-SYSTEM.md)，以及 `packages/ui/package.json` 的 `"./pdf-viewer"` 与 `"./katex.css"` 公开导出迁移。

---

## 3. 静态分析终审总账（二轮交叉仲裁定稿）

### 3.1 `packages/ui/src/primitives` 48 个原语最终去留全景表

以下对 [`packages/ui/src/primitives/`](../packages/ui/src/primitives) 实测全部 **48 个非测试 `.tsx` 文件**完成 100% 分类覆盖（`11 + 17 + 5 + 8 + 5 + 2 = 48`），并核清全仓（`views / web / patterns / editor / clipper`）真实消费半径：

#### 分类 A：Wave 2 首批平滑替为 `@ctrl-ui/react`（11 项）

| # | 原语文件 | CU 目标模块 | 关键 API / 样式差异与门面动作 |
| :---: | :--- | :--- | :--- |
| 1 | `separator.tsx` | `ui/separator` | 与 Base UI Separator 同源，仅改 `data-slot`，最低风险直替 |
| 2 | `checkbox.tsx` | `ui/checkbox` | 样式来自 `recipes/choice.css`；`CheckboxPrimitive` 外部 0 引用；注意单测验证 `data-checked` 与 `indeterminate` |
| 3 | `switch.tsx` | `ui/switch` | 同源且新增拖拽/图标能力；保留 `data-checked`/`data-unchecked` 契约 |
| 4 | `collapsible.tsx` | `ui/collapsible` | `CollapsiblePanel` 映射为 `CollapsibleContent`，保持 `keepMounted` 语义 |
| 5 | `skeleton.tsx` | `ui/skeleton` | CU 新增 `variant="shimmer" \| "pulse" \| "none"` 与 `shape` 轴；与 Wave 4 骨架收敛衔接 |
| 6 | `textarea.tsx` | `ui/textarea` | **二轮补审重点（20 文件 21 处）**：Inkade 为两层 `span[data-slot=textarea-control]` 支持 `size`（5 处 `size="sm"`）与 `unstyled`（`AgentComposerPanel:600`）；CU 为裸 `<Input render={<textarea/>}>` 走 `recipes/field.css` 且 `className` 落内层。**必须建薄门面 `InkadeTextarea`** 承接 `size`/`unstyled` 并修 [`QuickCaptureDrawer.tsx#L474`](../apps/web/src/components/QuickCaptureDrawer.tsx#L474) 打洞 |
| 7 | `tooltip.tsx` | `ui/tooltip` | `TooltipPopup` → `TooltipContent`；CU 自动注入 `aria-describedby`；全仓仅 1 文件（`TopHeaderBar`）使用 |
| 8 | `kbd.tsx` | `ui/kbd` | `KbdGroup` 根元素由 `<kbd>` 变为 `<span>`（60 处引用，注意宿主 `[&_kbd]` 选择器，**不打破单字符 `<Kbd>`**） |
| 9 | `spinner.tsx` | `ui/spinner` | CU 默认 `label="Loading"`，必须通过 `labels.ts` 注入 `t(...)` |
| 10 | `field.tsx` | `ui/field` | 全仓仅 Clipper 5 文件（78 次）用 `Field` + `FieldLabel`；样式需 `field.css` + `field-parts.css` 闭合 |
| 11 | `toolbar.tsx` | `ui/toolbar` | 全仓仅 3 处引用；CU `Toolbar variant="floating"` 可顺势用于编辑器工具栏按钮网格 |

#### 分类 B：Wave 3 核心与高爆炸半径原语替为 `@ctrl-ui/react`（17 项）

| # | 原语文件 | CU 目标模块 | 真实热点引用（含二轮去虚高核实）与必改适配 |
| :---: | :--- | :--- | :--- |
| 12 | `button.tsx` | `ui/button` | **最高爆炸半径（143 文件 / 1500 次）**：`variant`/`size` 全异；**87 处 `loading`** 需在门面层 `InkadeButton` 承接；**`buttonVariants`** 从 cva 函数变为只读数组（必须消灭 Clipper `TemplateToolbar.tsx:73` 与原语内 3 处函数调用） |
| 13 | `select.tsx` | `ui/select` | **924 次 / 24 文件**：`SelectPopup` → `SelectContent`、`selectTriggerVariants` 同名变数组；二轮查实 `SelectButton`/`SelectLabel`/`matchTriggerWidth` 外部引用全为 **0**（Wave 0 先删）；CU `SelectContent` 照常发射 `data-open` |
| 14 | `badge.tsx` | `ui/badge` | **608 次 / 96 文件**：123 处语义 variant（`info/warning/success/error/destructive/secondary`）映射为 CU `color` 轴；消灭 `badgeVariants` cva 函数假设 |
| 15 | `dialog.tsx` | `ui/dialog` | **514 次 / 30 文件**：`DialogPopup` → `DialogContent`、`DialogPanel` → `DialogBody`；CU `DialogTitle` **仍保留** Base UI `aria-labelledby`（CC-1 证伪首轮误报），但 `DialogContent` 硬编码 `top-[12vh]` 且 `DialogBody` 无自动渐隐、无 `bottomStickOnMobile`（9 处）/ `viewportClassName`（30 处），需门面兼容并更新 E2E `[data-slot="dialog-popup"]` |
| 16 | `menu.tsx` | `ui/dropdown-menu` | **391 次 / 15 文件**：`MenuPopup` → `DropdownMenuContent`、`MenuItem variant="destructive"` → `tone="danger"`；必须保留与 `GlideHighlight` 的 `in-data-[glide-visible=true]` 协同，**禁用裸 `DropdownMenuPortal`** |
| 17 | `empty.tsx` | `ui/empty` | **20 文件**：CU 无 `density="compact"`（11 处）与 `EmptyMedia variant="icon"`（22 处），在 Wave 4 升格层 `EmptyState` 收编补齐 |
| 18 | `input.tsx` | `ui/input` + `ui/input-group` | **68 文件 / 217 次**：Inkade 独有 `startAddon`(29) / `endAddon`(9) / `unstyled`(7) / `nativeInput`(4)，在门面层组装 `InputGroup` + `InputGroupAddon` 承接 |
| 19 | `popover.tsx` | `ui/popover` | **19 文件 / 184 次**：`PopoverPopup` → `PopoverContent`；丢 `tooltipStyle`（9 处）与内建 `p-3.5` 容器（影响 30 处 `gap-*`），需门面适配与修 3 处 E2E |
| 20 | `card.tsx` | `ui/card` | **23 文件 / 179 次**：`CardPanel` → `CardContent`、`elevation`（`flat`/`raised`）映射；Wave 0 先删 0 引用 `CardFrame*`（111 行） |
| 21 | `table.tsx` | `ui/table` | **148 次**：CU 渲染裸 `<table>` 靠 `containerClassName`/`maxHeight`；Inkade 独有 `variant="card"` 样式需适配，注意保住 `LibraryPowerTable` |
| 22 | `drawer.tsx` | `ui/drawer` | **9 文件 / 119 次**：`DrawerPopup` → `DrawerContent`、`DrawerPanel` → `DrawerBody`；吸收 `sheet.tsx`；Wave 0 先删 0 引用 `DrawerMenu*`（241 行） |
| 23 | `alert-dialog.tsx` | `ui/alert-dialog` | **5 文件 / 102 次**：`AlertDialogPopup` → `AlertDialogContent`；删外围手动 Backdrop/Portal 壳 |
| 24 | `scroll-area.tsx` | `ui/scroll-area` | **21 文件 / 73 次**：CU `mask` 基于 Base UI 溢出属性比 `scrollFade` 更精准且已有 `viewportClassName`，但丢 `opticalFade`（6 处）与 `overscrollContain`（11 处，`overscroll-contain` 类兜底）；**P0 必改**：同步修改 4 处生产 JS `scroll-area-viewport` 查询与 `DocumentDetailView:303` |
| 25 | `tabs.tsx` | `ui/tabs` | **7 文件 / 63 次**：`TabsTab` 带滑动指示器（注意 `countTabs` 不认自定义包装组件）；`variant="underline"`（1 处）对齐；`Tabs` 根容器需补 `flex flex-col gap-2` 默认间距 |
| 26 | `command.tsx` | `ui/command` | **4 文件 / 47 次**：底层由 `@base-ui/react/autocomplete` 切换为 **`cmdk@^1.1.1`**（MIT，需新增安装并过许可）；同步调整 `CommandPalette.tsx` 导出与 `getResultsLabel` i18n |
| 27 | `toast.tsx` | `ui/toast` | `ToastProvider` → `Toaster`（无 `position` prop）；Wave 0 先删 0 引用 `AnchoredToast*`（~50 行）；**P0 红线：单 PR 原子切换 `toastManager`（16 处调用），严禁双引擎共存**；注入 7 个 i18n label 槽 |
| 28 | `context-menu.tsx` | `ui/context-menu` | 全仓 0 真实消费方；换实现保留能力，**禁用裸 `ContextMenuPortal`** |

#### 分类 C：降格并入 / 明确保留不换（5 项）

| # | 原语文件 | 决策归属 | 实证原因 |
| :---: | :--- | :--- | :--- |
| 29 | `sheet.tsx` | 随 Phase 5 收敛至 `drawer.tsx` | `TaskDetailDrawer` 唯一使用，对齐 CU `drawer`（CU `sheet` 仅 `left\|right`） |
| 30 | `autocomplete.tsx` | 并入/备用 | 全仓无外部消费方，仅原 `command.tsx` 内部使用；待 `command` 切 `cmdk` 后决定作为通用备用原语保留或对齐 `ui/autocomplete` |
| 31 | `preview-card.tsx` | 保留不换 | 已是 61 行无业务 Base UI `PreviewCard` 并已别名 `HoverCard`，换 CU `hover-card` 净收益 0 行且平白破坏 [`e2e/search-links-graph.spec.ts#L94`](../e2e/search-links-graph.spec.ts#L94) |
| 32 | `form.tsx` | 保留 RHF 绑定壳 | **783 次 / 21 文件**（含 Clipper 3 文件 173 次）强依赖 `react-hook-form` 五连环，CU `Form` 不接 RHF；仅将内部 `FormLabel`/`FormMessage` 视觉对齐 CU `Label`/`FieldError` |
| 33 | `segmented-control.tsx` | 列为 Inkade 永久原语 | **314 次 / 24 文件**带精确宽度滑动指示器，且 `tabs.tsx` 反向复用其 3 个 cva 常量；Control UI `ToggleGroup` 无 active 滑动指示器 |

#### 分类 D：Inkade 自研通用原语保留（8 项）

| # | 原语文件 | 保留位置与改造动作 |
| :---: | :--- | :--- |
| 34 | `resize-handle.tsx` | 内联 3 行 `clamp` 立刻脱钩 `@inkade/core`；`apps/web` 与 `packages/editor` 分屏主容器优先升级为 CU `ui/resizable`（复用仓内已装 `react-resizable-panels@4.24.2`），`ResizeHandle` 保留服务独立非 Panel 场景 |
| 35 | `glide-highlight.tsx` | **保留不换**：`data-glide-visible` 涉及 41 处 / 21 文件且支持虚拟列表纯算，CU `track-highlight` 不追踪 `[data-highlighted]` |
| 36 | `grid-disclosure.tsx` | **保留不换**：17 处（含 Clipper 5 处）用作纯受控展示叠层，无需强制改为三件套状态机 |
| 37 | `thinking-indicator.tsx` | **保留并下沉 `composites`**：CU `live-status` 无计时器/`startedAt`/shimmer，仅可复用语义状态样式 |
| 38 | `copy-button.tsx` | **保留并下沉 `composites`**：17 个宿主文件依赖去抖复位与 i18n 文案，作为 `CopyableField` 底座 |
| 39 | `hold-confirm-button.tsx` | **保留并下沉 `composites`**：9 处引用（含 Clipper 3 处），CU 无长按确认原语 |
| 40 | `stream-text.tsx` | **保留并下沉 `composites`**：CU 无尾流软模糊打字效果（`markdown` 是块级渲染器） |
| 41 | `scrub-input.tsx` | 内联 3 行 `clamp` 立刻脱钩 `@inkade/core`（解决 Plan Phase 5 自身门禁矛盾），作为通用备用原语保留 |

#### 分类 E：业务域原语随 Phase 5 迁出并划界（5 项）

| # | 原语文件 | 处置策略（严格遵守 Phase 5 零业务类型 & Clipper 白名单） |
| :---: | :--- | :--- |
| 42 | `tag-pill.tsx` | 当前导入 `@inkade/core` `DocumentKind`/`HostBadgeTone`：按 Plan:309 **迁至 `apps/web/src/features/`**，同时为 `apps/clipper`（实际消费 `TagPill`/`AdePlatformBadge`）抽出一份**零 `@inkade/core` 依赖的纯展示件**留在 `packages/ui/src/composites/`（入参仅 `label`/`tone`/`icon`） |
| 43 | `space-icon.tsx` | 依赖 `kubai-icons-react` 与域模型；同上，强业务选择器迁出 `features/`，Clipper 消费的纯图标渲染壳零 core 划界留用 |
| 44 | `tag-list.tsx` | 依赖 `TagPill` 溢出计算，随域组件归位 `features/`（保留宽度算法为通用纯工具或随视图） |
| 45 | `clip-media.tsx` | `ClipFavicon`/`ClipCoverThumbnail` 属书签剪藏域展示，按 Phase 5 迁至 `features/library` |
| 46 | `bucket-meter.tsx` | 仅 Settings 3 处使用（且 CU `meter`/`level-meter` 为单值/音频电平，非多段容量条）；按 Phase 5 迁至 `features/settings`（同步移除 `settings.test.ts:25` 从 `@inkade/ui` 导入内部算法） |

#### 分类 F：原 Plan 自相矛盾墓碑与 Wave 0 待删死代码（2 项 + 481 行）

- **47. `sidebar.tsx`（740 行 / 26 个导出 / 全仓 0 真实消费方）**与 **48. `number-ticker.tsx`（282 行 + 84 行单测 / 0 消费方 / 独占 `@number-flow/react@^0.6.2`）**：原 Plan `:21/:316` 禁删备用原语而 `:436` 又要求删除 `number-ticker`。**Wave 0 先修订 Plan 明确裁决**：建议删除 0 消费且带独占三方依赖的 `number-ticker.tsx` + 摘除 `@number-flow/react`；对 `sidebar.tsx` 标记墓碑注释并明确区分其与活跃的 `apps/web/src/components/workspace-sidebar/Sidebar*.tsx`（防止同名混淆），待 Wave 3 后统一清零。
- **Wave 0 优先删除的 481 行全仓 0 引用死导出**：`card.tsx` 中的 `CardFrame*`（111 行）、`drawer.tsx` 中的 `DrawerMenu*`（241 行）、`select.tsx` 中的 `SelectButton`/`SelectLabel`/`matchTriggerWidth`（~56 行）、`toast.tsx` 中的 `AnchoredToasts` 私有死体（~50 行，外部引用 0）、`scroll-area.tsx` 中的 `ScrollBar` 导出（~23 行）。清理后 `card`/`drawer`/`select`/`toast`/`scroll-area` 的迁移面瞬间大幅收缩。

### 3.2 运行时打洞、样式闭包、Peer 依赖与测试断点总表

#### ① 跨边界 DOM 属性与生产 JS 查询断点（换原语时必须同步修复）

| 类别 | 精确位置 | 现依赖目标 | 失效后果 | 修复策略 |
| :--- | :--- | :--- | :--- | :--- |
| **生产 JS 硬查询** | [`floating-menu-helpers.ts#L92`](../packages/ui/src/editor/menus/floating-menu-helpers.ts#L92) | `closest('[data-slot="scroll-area-viewport"]')` | 编辑器气泡菜单不跟随滚动 | 抽出统一 helper 兼容 `[data-control-ui="scroll-area"] [data-slot="viewport"]` |
| **生产 JS 硬查询** | [`reader-dom-helpers.ts#L26`](../packages/ui/src/patterns/article-reader/reader-dom-helpers.ts#L26) | `getAttribute("data-slot") === "scroll-area-viewport"` | 阅读器选区条位置漂移 | 同上复用统一 `isScrollAreaViewport(el)` |
| **生产 JS 硬查询** | [`use-list-virtualizer.ts#L151`](../packages/views/src/lib/use-list-virtualizer.ts#L151) | 同上（带 computed overflow 兜底） | 虚拟列表滚动容器识别降级 | 同上纳入统一判断 |
| **生产 JS 硬查询** | [`SettingsLayout.tsx#L66`](../apps/web/src/pages/settings/SettingsLayout.tsx#L66) | `[role="menu"][data-open], [role="listbox"][data-open]` | **高危丢数据**：菜单打开按 Esc 误关设置页 | 已验证 CU Base UI 仍保留 `data-open` 与对应 `role`，需补回归 E2E 验证 |
| **生产 CSS 打洞** | [`DocumentDetailView.tsx#L303`](../packages/views/src/views/DocumentDetailView.tsx#L303) | `[&_[data-slot=scroll-area-content]]:w-full` | 文档阅读区宽度坍塌 | 改传 CU `ScrollArea` 的 `contentClassName="w-full max-w-full"` |
| **生产 CSS 打洞** | [`QuickCaptureDrawer.tsx#L474`](../apps/web/src/components/QuickCaptureDrawer.tsx#L474) | `[&_[data-slot=textarea-control]]:border-primary` | 拖拽图片进输入框失去高亮边框 | `InkadeTextarea` 暴露态或直接作用在 `<textarea>` root className |
| **业务覆盖 slot** | [`QuickCaptureDrawer.tsx#L809`](../apps/web/src/components/QuickCaptureDrawer.tsx#L809) & [`PublicSharePage.tsx#L279`](../apps/web/src/pages/PublicSharePage.tsx#L279) | 给 `<DialogPopup>`/`<Button>` 传自定义 `data-slot` | 覆盖原语自身 `data-slot`，破坏 Control UI CSS 匹配 | 业务标识改用 `data-testid`，禁止透传覆盖 `data-slot` |
| **滑行高亮抑制** | `data-glide-visible` **41 处 / 21 文件** | `in-data-[glide-visible=true]:data-highlighted:bg-transparent` | 菜单/侧栏高亮药丸与 hover 底色双重叠加 | 新 `DropdownMenu`/`Select`/`Command` 项样式补充该抑制子句 |
| **内部悬停布局** | [`SpaceTreeView.tsx#L369,L378,L391`](../packages/views/src/views/SpaceTreeView.tsx#L369-L391) | `data-popup-open` 隐藏计数/显示按钮 | 菜单打开时操作按钮消失 | 验证 CU `DropdownMenuTrigger` 同发 Base UI `data-popup-open` |
| **样式规则同步** | [`tokens.css#L730-L775`](../packages/ui/src/theme/tokens.css#L730-L775) & [`EditorMarqueeSelection.tsx#L43-L44`](../packages/ui/src/editor/EditorMarqueeSelection.tsx#L43-L44) | 26 个旧 `data-slot` 规则（含 4 死规则：`avatar`/`radio-group-item` 等） | squircle 圆角失配；死忽略选择器 | 清理 4 条死规则与 2 条过期忽略符，剩余切换为 `[data-control-ui="..."]` + Base UI slot |

#### ② Control UI `@ctrl-ui/react@0.15.0` Peer 依赖与推荐 34 Recipe CSS 闭合清单

- **Peer 依赖净审计**：
  - 必需新增仅 **1 项**：`lucide-react@^1.87.0`（ISC 许可，`check:licenses` 通过；npm 实测最新版 `1.87.0`）；
  - 可选按需新增：**`cmdk@^1.1.1`**（MIT，仅 `ui/command` 使用；`ui/calendar` 暂不引入 `react-day-picker`）；
  - 仓内已精确对齐（0 新增、0 冲突）：`@base-ui/react@1.9.0`、`react@^19.3.1`、`react-dom@^19.3.1`、`clsx@2.1.1`、`class-variance-authority@0.7.1`、`tailwind-merge@3.7.1`、`zod@4.6.7`、`shiki@4.6.0`、`diff@9.0.0`（`code-diff` 复用，需补声明到 `packages/ui/package.json` 或 `packages/editor/package.json`）、`react-resizable-panels@4.24.2`（`resizable` 复用）、`@tanstack/react-virtual@3.14.28`（`code-diff` 静态导入，需在目标消费包声明）、`@tiptap/*@3.35.0`（**严禁跨 3.35 升级导致双实例冲突**）。
- **推荐闭合按需 CSS 集（34 Recipe + Core `theme.css` = 319,157 B ≈ 312 KB，比全量 816 KB 省 61%）**：
  - **Core（无条件首位）**：`styles/theme.css`（44,574 B）
  - **控件与表单闭包**：`button.css` + `button-states.css`（含 `button-group.css` / `swap.css`）、`badge.css`、`kbd.css`、`label.css`、`spinner.css`、`skeleton.css`、`separator.css`、`empty.css`、`card.css`、`item.css`、`table.css`、`switch.css`、`choice.css`（样式化 `checkbox` + `radio-group`）、`field.css` + `field-parts.css` + `field-select.css`（样式化 `input`/`textarea`/`select`/`field`）、`collapsible.css`
  - **浮层与列表闭包**：`popup.css`（底座，必需）+ `popup-controls.css` + `popup-lists.css` + `popup-motion.css` + `popup-drawer.css` + `popup-toast.css`（必需配套 5 件）
  - **导航、滚动与高阶特选闭包**：`scroll-area.css` + `progressive-blur.css`、`tabs.css` + `tabs-browser.css` + `tabs-motion.css`、`track-highlight.css`、`tree.css`、`timeline.css`、`resizable.css`、`toolbar.css`、`code.css` + `styles/code.css`（根变量，2,500 B）、`code-diff.css`（仅 1 个增量；全量集如局部采用 `tool-approval`/`activity` 再增补对应条目）；Clipper 仅取其中的 **~15 个基础 Recipe + `theme.css`**。

#### ③ 测试与 E2E 断点总账

- **6 个必改单元测试（Wave 2–3 同步改写为行为/DOM 契约断言）**：[`controls-hygiene.test.ts`](../packages/ui/src/primitives/controls-hygiene.test.ts)（251 行含 `readFileSync` 源码字符串断言）、`resize-handle.test.ts`、`floating-menu-helpers.test.ts`、`use-list-virtualizer.test.tsx`、`phase51-artifact-block.test.tsx`、`settings.test.ts`。同时注意 Control UI 有约 20 个模块在内部使用 `useLayoutEffect`——SSR/静态渲染测试（36 个 `renderToStaticMarkup` 文件）不会抛错但可能产生 React `console.error` warning，有 `console.error` 严格断言的单测需核查。
- **全量 15 个 Playwright E2E 文件覆盖**：Wave 3 必须修通全部 **16 处原语 `data-slot` 断言**（跨越 [`document-module-comprehensive.spec.ts#L395`](../e2e/document-module-comprehensive.spec.ts#L395)、[`search-links-graph.spec.ts`](../e2e/search-links-graph.spec.ts) [因保留 `preview-card` 已豁免]、[`v3-studio-upgrade.spec.ts#L537`](../e2e/v3-studio-upgrade.spec.ts#L537)、[`v35-agent-motion.spec.ts#L184`](../e2e/v35-agent-motion.spec.ts#L184)、[`v5-enterprise-upgrade.spec.ts#L53,L600,L623`](../e2e/v5-enterprise-upgrade.spec.ts#L53)、[`v6-enterprise-evolution.spec.ts#L431`](../e2e/v6-enterprise-evolution.spec.ts#L431) 等），守护 **116 处 `getByRole` ARIA 语义选择器**，并拿 [`e2e/embed.spec.ts#L226`](../e2e/embed.spec.ts#L226)（`.dark` 类不被 `SkinProvider` 抢回）作红线门禁。

### 3.3 组件升格与归属总表（严守 `packages/ui` 零业务类型纯度边界）

#### ① 升格沉淀进 `packages/ui/src/composites/` 的 11 组纯 UI 组合件（Wave 4A）

| # | 新建组件 | 合并来源与复用证据 | 纯度与基于 CU 的设计形态 |
| :---: | :--- | :--- | :--- |
| 1 | `TagChipsInput` | 抽离自 [`apps/clipper/src/ui/TagChipsInput.tsx`](../apps/clipper/src/ui/TagChipsInput.tsx)，统一全仓 5 处标签输入（`InspectorPropertiesTab`、`LibraryPowerTable`、`ScopeTreePicker`、`SchemaTypedFieldControl`、`QuickCaptureDrawer`） | 去掉 `TagPill` 直接导入，改由 **`renderTag?: (tag: string) => ReactNode` 注入**；0 core，Web 与 Clipper 共用 |
| 2 | `SettingRow` 族 | 收编 [`SettingRow.tsx`](../apps/web/src/pages/settings/SettingRow.tsx)（`SettingsGroup`/`SettingRow`/`DangerZone`/`SettingsSectionHeader`），12 个设置文件 43 处复用 | 0 core；基于 CU `item` + `card` + `alert` semantic tone 重构 |
| 3 | `FloatingBulkActionBar` | 消除 `TasksBulkActionBar:56` 与 `DocumentListView:145` 逐字符相同的 500 字符玻璃态 class 串 | 仅抽**无状态底栏壳**（`count`/`onClear`/`children`），遵循皮肤圆角与模糊半径；业务按钮留在 `features/` |
| 4 | `EmptyState` & `SettingsEmptyCard` | 统一主视图 20 文件 112 符号与设置页 6+2 处平行虚线空态（`AuditLogs`/`Templates`/`Tokens`/`Storage`/`ScopeRules`/`ShareLinks`/`Backup`） | 0 core；基于 CU `empty` 恢复 `compact` 密度与虚线卡双变体 |
| 5 | `ConfirmActionDialog` | 收编 4 处同构 `AlertDialog` 确认删除/操作壳（`ShareLinks`/`Templates`/`Spaces`/`ShellDialogs`） | 0 core；`open`/`title`/`description`/`pending`/`onConfirm` 闭包驱动 |
| 6 | `CopyableField` | 统一 4–5 处 `label + 只读等宽 Input + CopyButton`（`Tokens`/`ClipperPair`/`ConnectAi`/`Inspector`） | 0 core；复用保留的 `primitives/copy-button` + CU `InputGroup` |
| 7 | `MonoPreviewBlock` | 统一 5 处 4 种手写 JSON/命令预览框（`Tokens`/`Templates`/`ConnectAi`/`router`/`DispatchAde`） | 0 core；统一等宽滚动预览样式并支持内嵌 CU `code` 复制 |
| 8 | `KeyValueGrid` | 收编 `SecuritySettings`（4 块逐字重复）、`ThreadsView`、`ThreadBindingCard` 共 9 单元 `<dl>` 小数据块 | 0 core；`rows: Array<[ReactNode, ReactNode]>` |
| 9 | `InlineCallout` | 统一 `DailyWorkspaceStrips`/`SecuritySettings`/`TaskDetailDrawer`/`LibraryBoardMode`/`BriefingsPanel` 8 文件 10 处 strip 条 | 0 core；统一 Inkade 3 tone + dismiss |
| 10 | `SidebarHoverPeek` | 抽离自 `SidebarNavLink.tsx:80-140` 120ms 延迟 `inert` 边缘悬停浮层 | 0 core、0 router；与编辑器/边栏悬停浮层共享通用交互模式 |
| 11 | `KbdChordGroup` | 统一渲染组合键胶囊，配合下沉 `@inkade/core` 的 `INKADE_SHORTCUTS` 单源消除 3 份分裂快捷键表 | 0 core；组合多个 CU `<Kbd>` 与快捷键分隔符 |

#### ② 采用 Control UI 高阶组件 & 业务域内部收编清单（Wave 4B）

- **4 大真对位高 ROI 高阶替换**：
  1. `DiffViewer`(459L) + `SuggestionHunkCard`(190L) + 手写 LCS → **`@ctrl-ui/react/ui/code-diff`**（净删 ~700L；复用仓内已有 `diff@9.0.0` + `@tanstack/react-virtual@3.14.28`；14 个 i18n label 完整接入；per-hunk 接受/拒绝决策通过 `annotations`/`renderAnnotation` 挂至 hunk 首行）。
  2. `AppShell` / `DocumentDetailView` / `RightRailManager` 分屏 → **`@ctrl-ui/react/ui/resizable`**（1 recipe / 6.4 KB，复用仓内已有 `react-resizable-panels@4.24.2`）。
  3. `InspectorActivityThreadsTab` 运行时间线 → **`@ctrl-ui/react/ui/timeline`**（1 recipe / 5.2 KB，0 额外 JS 依赖，保留外部 Diff/Tab）。
  4. `WorkspaceTabStrip` + `InboxQueuePane` 手写 `role="tablist"` → **`@ctrl-ui/react/ui/tabs`**（补接 `onAuxClick` 中键关闭，保留 store 重开栈；配合 Phase 4 修复 Inbox 长中文 Tab 裁切）。
- **`packages/editor` 专属高阶替换**：`TriggerCommandMenu`/`OutlineTriggerPopover`/`AdeInlineActionMenu` 定位层 → **`@ctrl-ui/react/ui/trigger-menu`**（`anchorRect: DOMRect` 砍掉 `use-anchored-floating.ts` 49L 与 `@floating-ui/dom`，保留多态触发检测）；`ArticleFormattingToolbar` & `TableFloatingToolbar` 按钮网格 → **`ui/toolbar`**（`loopFocus` + `floating` 变体）；`ShikiCodeBlock`（83L）→ **`ui/code`**（**关键绕法**：保留 Inkade 54 种语言 `shiki-highlighter`，把高亮结果转为 `CodeTokenLines` 传入 `CodeContent({ tokens })`，同时解决 `--shiki-light/dark` 与 CU `--code-token-*` 变量二选一）。
- **局部借壳与业务域归位收编**：`ApprovalCard`（借 `tool-approval` 壳、留倒计时/滑杆/zod）、`AgentStepsLog`（借 `activity` 壳、补 `failed` 映射与自动折叠）、`ScopeTreePicker` & `SpaceTreeView` & `SidebarTagTree`（借 `tree` roving 键盘与选中态、统一抽出 `features/shell/sidebar/TreeRow` 并顺带把 `SpaceTreeView` 原生 HTML5 drag 统一到 `pragmatic-dnd`）、`QuickCaptureDrawer`（只借 `file-paste`/`dropzone-validation` 工具函数 0 CSS）；`HighlightColorSelector`（带 `HighlightColor` core 类型，3 份重复收编入 **`packages/editor`**，Clipper 消费纯色值）；以及收编 **3 份 `BoardLane`**（`features/{tasks,library}`）、**3 份 `TocList`**（`features/docs`）、**302 处 `SkeletonPresets`**（`features/shell/skeletons`）、**`PublicShell`**（`features/public`）、**`StatusBadge` SSOT**（删除 [`packages/views/src/views/library/types.ts#L86`](../packages/views/src/views/library/types.ts#L86) 重复映射）与 **`@inkade/core` `INKADE_SHORTCUTS`**。

---

## 4. 分 Wave 详细实施清单与四维验收门禁（Wave 0 – Wave 5）

```mermaid
flowchart LR
  W0["Wave 0 · 同步基线与删481L死导出"] --> W1["Wave 1 · 安装/312KB CSS/Skin/门禁"]
  W1 --> W2["Wave 2 · 11平滑原语与单一Barrel"]
  W2 --> W3A["Wave 3A · Button/Badge/Input换血"]
  W3A --> W3B["Wave 3B · 14核心浮层列表与Toast原子切"]
  W3B --> W4A["Wave 4A · 11组纯件升格composites"]
  W4A --> W4B["Wave 4B · 高ROI高阶件与重复收编"]
  W4B --> W4C["Wave 4C · 调色板与Hex盲区清零"]
  W4C --> W5["Wave 5 · 多皮肤/lucide瘦身/文档SOP"]
  W5 --> W6["Wave 6 · 真实浏览器循环验证与自循环优化"]
```

---

### Wave 0：同步重构基线、修订 Plan 冲突与清理 481 行死原语

#### ① 目标与前置条件
- **前置条件**：`@thread:thr_v5prq4vpt7` 已完成 Phase 4 与 Phase 5（或 Phase 0–6 全部收官）且四维 Gate 全绿；工作区无未提交改动。
- **核心目标**：切出 `feat/control-ui-upgrade` 分支，彻底清除已被证明 0 外部引用的原语死代码与自引用死 CSS，修补 Plan 自相矛盾项并打通包依赖脱钩，把替换面缩到真实干净的最小集合。

#### ② 精确改动清单
1. **修订 [`ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md`](./ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md) 冲突条款**：在 §1.2 Out-of-Scope 中明确补充例外——「全仓 0 消费且引入独占三方重依赖的纯墓碑允许移除」，统一 §1.2 与 §6 `:436` 口径。
2. **清理 481 行零引用导出死代码**：
   - `packages/ui/src/primitives/card.tsx`：移除 `CardFrame` / `CardFrameHeader` / `CardFrameTitle` / `CardFrameDescription` / `CardFrameAction` / `CardFrameFooter`（111 行）及 `CardAction`；
   - `packages/ui/src/primitives/drawer.tsx`：移除 9 个 `DrawerMenu*` 导出（241 行）及 0 引用 `DrawerClose`/`DrawerTrigger`；
   - `packages/ui/src/primitives/select.tsx`：移除 `SelectButton`/`SelectLabel`/`matchTriggerWidth` 死参数（~56 行）；
   - `packages/ui/src/primitives/toast.tsx`：移除未暴露的 `AnchoredToasts` 私有死体（~50 行）；
   - `packages/ui/src/primitives/scroll-area.tsx`：移除冗余 `ScrollBar` 独立导出与 0 引用 `clampContentMinWidth`（~23 行）；
   - 同步清理 `primitives/index.ts` 与 `packages/ui/src/index.ts` 中对应的 0 引用导出行。
3. **处理墓碑原语与核心函数脱钩**：
   - 按修订后的 Plan 移除 `number-ticker.tsx`（282 行）+ 测试并从 `packages/ui/package.json` 摘除 `@number-flow/react`（同步将 [`scripts/eslint-plugin-inkade-architecture.test.ts`](../scripts/eslint-plugin-inkade-architecture.test.ts#L100) 中的测试 fixture 改为现存自定义原语名）；
   - 给 `sidebar.tsx`（740 行）添加明确 `@deprecated 0-consumer tombstone, distinct from apps/web workspace-sidebar` 注释；
   - 在 `packages/ui/src/lib/utils.ts` 内联 3 行 `clamp`，移除 `scrub-input.tsx:3` 与 `resize-handle.tsx:3` 对 `@inkade/core` 的导入；
   - 若 Phase 5 后仍残留 `AwaySummary` 关联端点/缓存清理，一并确认清零。
4. **安全下线死文件 [`host-bridge.css`](../packages/ui/src/theme/host-bridge.css)**：
   - 在 [`docs/INTEGRATION-GUIDE.md#L174`](../docs/INTEGRATION-GUIDE.md#L174) 与 [`docs/UX-DESIGN-SYSTEM.md#L116`](../docs/UX-DESIGN-SYSTEM.md#L116) 标注废弃迁移说明（引导 Mode B/C 宿主改用 `applyHostCssVars`）；
   - 四处同步清理：`host-bridge.css` 文件本体、[`packages/ui/package.json#L13`](../packages/ui/package.json#L13) `"./host-bridge.css"` 导出、[`apps/clipper/scripts/build.ts#L190`](../apps/clipper/scripts/build.ts#L190) 死别名、[`apps/web/src/components/AppShell.tsx#L932`](../apps/web/src/components/AppShell.tsx#L932) `"inkade-host-bridge"` 类名。
5. **准备 `packages/ui` 与 `apps/web` `composites` 空壳目录**：确认 `packages/ui/src/theme/tokens.css` 与 `apps/web/src/index.css` 清理 4 条 `tokens.css` 死 `[data-slot="avatar*"]`/`radio-group-item` 规则（或准备在 Wave 1 对接 CU slot）。

#### ③ 显式 Out-of-Scope
- 本 Wave 尚未安装 `@ctrl-ui/react`，不改动任何活跃原语的真实实现与视觉行为。

#### ④ 四维验收标准（Wave 0 Gate）
- **静态门禁**：`rg -n "CardFrame|DrawerMenu|SelectButton|AnchoredToasts|host-bridge" packages/ apps/` 返回 **0** 命中；`rg -n "@inkade/core" packages/ui/src/primitives/scrub-input.tsx packages/ui/src/primitives/resize-handle.tsx` 返回 **0** 命中；`rg -n "number-flow" packages/ui/package.json` 返回 **0** 命中。
- **工程与许可**：`bun run check:licenses && bun run check:i18n && bun run check:motion && bun run lint && bun run typecheck` 全绿。
- **单测**：`bun test` 全量通过。
- **构建与 E2E**：`bun run build`（Web + Clipper `verify`）及 [`e2e/embed.spec.ts`](../e2e/embed.spec.ts) 通过。

---

### Wave 1：底座接入、双层 Token 修正桥接、SkinProvider 与门禁全线打通

#### ① 目标与前置条件
- **前置条件**：Wave 0 Gate 全绿。
- **核心目标**：引入 `@ctrl-ui/react@0.15.0` 与 `lucide-react@^1.87.0`，建立零冲突、零圆角膨胀、全主题共生的双层 Token 与 `SkinProvider` 桥接底座，打通 Tailwind v4 `@source` 与 Inkade 全部工程门禁。

#### ② 精确改动清单
1. **安装与声明依赖**：
   - Root / [`packages/ui/package.json`](../packages/ui/package.json)：新增 `@ctrl-ui/react@^0.15.0`、`lucide-react@^1.87.0`；补齐 `diff@^9.0.0` 与 `@tanstack/react-virtual@^3.14.28`（或给 `packages/editor` 声明 `diff`，供 Wave 4 `code-diff` 使用）；
   - 新增 export 子路径 `"./control-ui.css": "./src/control-ui/control-ui.css"`；
   - 运行 `bun install` 更新 `bun.lock`。
2. **创建 `packages/ui/src/control-ui/control-ui.css`（双层 Token 与 312 KB 按需 CSS 闭合）**：
   - 将 `@import "@ctrl-ui/react/styles/theme.css"` 置于文件首行（优先声明 `@layer` 与 8 个 `--z-*`）；
   - 显式按 27 条单提供者依赖闭包引入 Wave 1–4 所需 recipe（`button.css` + `button-states.css` + `popup.css` + 5 个 `popup-*` + `field.css`/`field-parts.css`/`field-select.css` 等，**严禁 `@import "@ctrl-ui/react/styles/index.css"`**）；
   - 在 `packages/ui/src/control-ui/control-ui.css` 内声明指向 hoist 目录的 `@source "../../node_modules/@ctrl-ui/react/dist";` 与 `@source not "../../node_modules/@ctrl-ui/react/dist/docs";`（或同步调整 `apps/web/src/index.css` 中上跳层级为 `../../../packages/ui/node_modules/@ctrl-ui/react/dist`，确保 [`tailwind-v4-compiler.ts`](../scripts/tailwind-v4-compiler.ts#L301-L309) 扫到真实候选类）；
   - 在 [`packages/ui/src/theme/tokens.css`](../packages/ui/src/theme/tokens.css#L80) 将 `@theme inline` 内的 `--shadow-overlay` 改名为 `--inkade-shadow-overlay`（同步批量替换全仓 29 文件 37 处 `[shadow:var(--shadow-overlay)]`/`shadow-[var(--shadow-overlay)]` 引用，彻底避免与 CU `theme.css` `@theme inline` 覆盖冲突）；
   - 写入双层桥接核心样式：
     ```css
     /* 1) theme.css 永远首位声明 @layer 与 --z-* 层级，随后仅按需导入闭合 recipes */
     @import "@ctrl-ui/react/styles/theme.css";
     @import "@ctrl-ui/react/styles/effects.css";
     @import "@ctrl-ui/react/styles/recipes/button.css";
     @import "@ctrl-ui/react/styles/recipes/button-states.css";
     /* ...其余 Wave 2/3/4 按需 recipe 列表... */

     /* 2) 在 :root 夺回字体栈并补齐 CUI 缺失基础变量（0,1,0 > CUI :where 0,0,0） */
     :root {
       --font-sans: "Inter", "PingFang SC", "Noto Sans SC", ui-sans-serif, system-ui, sans-serif;
       --font-mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
       --font-body: var(--font-sans);
       --font-display: var(--font-sans);
       --canvas: var(--background);
       --z-raised: 10;
       --z-sticky: 20;
       --z-nav: 30;
       --z-overlay: 70;
       --z-modal: calc(var(--z-overlay) + 1);
       --z-popup: 80;
       --z-toast: 90;
       --z-tooltip: 95;
       --scale-neutral-seed: var(--muted-foreground);
       --scale-primary-seed: var(--primary);
     }

     /* 3) Inkade Skin 子树修正：实体填充面 + 正确的 --radius 种子代数（严禁把 6px 结果值赋给 --radius） */
     [data-skin="inkade"] {
       --radius: 3px;
       --radius-control: 6px;
       --radius-field: 6px;
       --radius-panel: 10px;
       --radius-scene: 12px;
       --radius-popup-item-fit: 6px;
       --radius-composer: 12px;
       --muted: color-mix(in srgb, var(--foreground) 6%, var(--background));
       --accent: color-mix(in srgb, var(--foreground) 7%, var(--background));
       --secondary: color-mix(in srgb, var(--foreground) 8%, var(--background));
       --canvas: var(--background);
     }
     .dark [data-skin="inkade"],
     [data-skin="inkade"].dark {
       --muted: color-mix(in srgb, var(--foreground) 9%, var(--background));
       --accent: color-mix(in srgb, var(--foreground) 10%, var(--background));
       --secondary: color-mix(in srgb, var(--foreground) 11%, var(--background));
     }
     ```
3. **创建 `packages/ui/src/control-ui/skin.ts` 与 `labels.ts`**：
   - `skin.ts` 映射 Control UI 实际调用的 **52 个语义图标** 到 `@solar-icons/react/linear/*`（`CheckIcon`/`AltArrowDownIcon`/`CopyIcon`/`MagniferIcon` 等）与 `SolarCustomIcons`；导出 `<InkadeSkinBoundary skinId>` 包装 `<SkinProvider skin={{ id: skinId, sidebarLayout: "sidebar", scrollAreaScrollbarVisibility: "hover", indicators: { ... }, icons }}><div data-skin={skinId}>...</div></SkinProvider>`；**代码及 JSDoc 硬性禁止传 `colorScheme` 与 `motion`**，并在单元契约测试中断言 `inkadeSkin.colorScheme === undefined && inkadeSkin.motion === undefined`。
   - `labels.ts` 建立 `useControlUiLabels(component)` / `buildControlUiLabels(t)` 映射，接入 `packages/i18n` `zh-CN`/`en-US` 对称词条。
4. **打通 Web 与 Clipper 编译通道及更新工程门禁**：
   - [`apps/web/src/index.css`](../apps/web/src/index.css) 接入 `@import "@inkade/ui/control-ui.css";`（排在 `@import "@inkade/ui/styles.css"` 之后，同时确保 `@theme inline` 内 `--shadow-overlay` 已解耦）；[`apps/web`](../apps/web/src/App.tsx) 根外壳包入 `<InkadeSkinBoundary>`（绝不挂 `<html>`）；
   - [`apps/clipper/scripts/build.ts`](../apps/clipper/scripts/build.ts#L188-L201) 添加 `@ctrl-ui/react/styles/*` CSS 别名映射；[`apps/clipper/src/ui/styles.css`](../apps/clipper/src/ui/styles.css) 添加面向 Clipper 用到组件白名单的精确 `@source` 与仅含基础控件的 ~15 个 recipe；
   - [`eslint.config.mjs`](../eslint.config.mjs#L14-L21) 将 `packages/ui/src/control-ui/**/*.{ts,tsx}`、`packages/ui/src/composites/**/*.{ts,tsx}`、`packages/editor/src/**/*.{ts,tsx}` 加入 `UI_I18N_FILES` 并补齐 `boundaries/elements`；[`scripts/check-motion.ts#L4`](../scripts/check-motion.ts#L4) 将 `packages/editor/src`（如有新建）加入 `TARGET_DIRS`。

#### ③ 显式 Out-of-Scope
- 本 Wave 仅完成接入验证（如通过内部 Smoke/Story 或不改现有组件导出），不提前大规模替换业务页面里的旧原语。

#### ④ 四维验收标准（Wave 1 Gate）
- **静态门禁**：`rg -n "styles/index\.css" packages/ apps/` 返回 **0** 命中；`rg -n "colorScheme|motion:" packages/ui/src/control-ui/skin.ts` 返回 **0** 命中；`rg -n "shadow-\[var\(--shadow-overlay\)\]" packages/ apps/` 返回 **0** 命中（已统一为 `--inkade-shadow-overlay`）。
- **门禁脚本**：`bun run check:licenses`（验证 `lucide-react` ISC + `@ctrl-ui/react` MIT 全绿）、`bun run check:i18n`、`bun run check:motion`、`bun run lint`、`bun run typecheck` 全绿。
- **契约单测**：新增 `control-ui/skin.test.ts` 验证 `inkadeSkin` 不含 `colorScheme`/`motion`、52 项图标全非空、`--radius` 不膨胀、`data-skin` 不写上 `<html>`。
- **构建与 E2E**：`bun run build`（Web PWA + Clipper Chrome/Firefox）成功产出对应 CSS 工具类；[`e2e/embed.spec.ts`](../e2e/embed.spec.ts)（含 `:226` `.dark` 切换）与 [`e2e/clipper-extension.spec.ts`](../e2e/clipper-extension.spec.ts) 全绿。

---

### Wave 2：11 个平滑原语换血 + 单一 Barrel 收敛 + 首个单测重写

#### ① 目标与前置条件
- **前置条件**：Wave 1 Gate 全绿。
- **核心目标**：用低风险 11 项原语跑通「删除单文件 → Barrel 导出 → i18n 注入 → 跨包编译与单测修复」全流程，验证 `inkade-arch/no-reexport-shim` 与 `apps/clipper` 轻打包无碍。

#### ② 精确改动清单
1. **替换首批 6 个零风险原语**：`separator`、`checkbox`、`switch`、`collapsible`（保留 `CollapsiblePanel` 别名或一次收口消费点）、`skeleton`、`textarea`（在 `packages/ui/src/control-ui/adapters/inkade-textarea.tsx` 提供 `InkadeTextarea` 门面承接 5 处 `size="sm"` 与 1 处 `unstyled`，并移除 [`QuickCaptureDrawer.tsx#L474`](../apps/web/src/components/QuickCaptureDrawer.tsx#L474) 的 `[&_[data-slot=textarea-control]]` 打洞，改为控制 textarea 自身类名）。
2. **替换第二批 5 个平滑映射原语**：`tooltip`（`TooltipPopup` → `TooltipContent` 对接 `TopHeaderBar`）、`kbd`（检查 `[&_kbd]` 与 `KbdGroup` 布局）、`spinner`（接入 `labels.ts` 中文默认 `加载中`）、`field`（适配 Clipper 5 文件 78 次调用）、`toolbar`（适配 3 处消费）。
3. **单一 Barrel 出口收敛**：
   - 删除上述 11 个旧单文件 `.tsx`；
   - 由 [`packages/ui/src/primitives/index.ts`](../packages/ui/src/primitives/index.ts) 直接导出 Control UI 模块及 `InkadeTextarea`/`Spinner` 等门面；
   - 更新 [`packages/ui/src/index.ts`](../packages/ui/src/index.ts) 对应导出（确保 0 行 `export *`，且 `apps/clipper` 只从 `@inkade/ui/primitives` 导入轻原语）。
4. **统一 `cn()` 与重写首批受影响单测**：
   - 确认全仓仅用单份 `tailwind-merge` 实例（[`packages/ui/src/lib/utils.ts`](../packages/ui/src/lib/utils.ts) 与 CU `lib/cn` 兼容一致）；
   - 将 [`controls-hygiene.test.ts`](../packages/ui/src/primitives/controls-hygiene.test.ts)（251 行）中对 `Textarea` 内部 class 与已替换文件 `readFileSync` 的正则断言，重构为**行为与 DOM/ARIA 契约断言**；
   - 更新 [`tokens.css#L730-L775`](../packages/ui/src/theme/tokens.css#L730-L775) 中对应已替换原语的 `data-slot` 选择器为 `[data-control-ui="..."]`。

#### ③ 显式 Out-of-Scope
- 暂不碰 `Button`/`Select`/`Badge`/`Dialog`/`Toast`/`ScrollArea` 17 个高爆炸半径原语。

#### ④ 四维验收标准（Wave 2 Gate）
- **静态门禁**：`ls packages/ui/src/primitives/{separator,checkbox,switch,collapsible,skeleton,textarea,tooltip,kbd,spinner,field,toolbar}.tsx 2>/dev/null` 返回空；`rg -n "textarea-control" apps/ packages/` 返回 **0** 命中；`rg -n "^export \*" packages/ui/src/` 返回 **0** 命中。
- **门禁脚本**：`bun run check:licenses && bun run check:i18n && bun run check:motion && bun run lint && bun run typecheck` 全绿（含 `no-reexport-shim` 0 错误、`UI_I18N_FILES` 0 硬编码英文错误）。
- **单测**：`bun test`（含改写后的 `controls-hygiene.test.ts` 与全部 SSR `renderToStaticMarkup` 测试无异常）全绿。
- **构建与 E2E**：`bun run build`、Clipper `verify` 及 `e2e/clipper-extension.spec.ts`、`e2e/embed.spec.ts`、`e2e/v8-ux-craft-gates.spec.ts` 全绿。

---

### Wave 3：17 个高爆炸半径核心原语分批换血、运行时打洞同步修复与全 E2E 归绿

> 为控制单 PR 审查体积与回归面，拆为 **Wave 3A（高频原子控件）** 与 **Wave 3B（浮层、容器、滚动与 Toast）** 两个连续闸门提交。

#### Wave 3A：Button / Badge / Input 高频原子控件换血（2,325 次引用）
1. **① 目标**：替换影响面最广的 `Button`（143 文件 / 1500 次）、`Badge`（96 文件 / 608 次）、`Input`（68 文件 / 217 次），彻底消除 3 个「同名不同类型（cva 函数变只读数组）」陷阱。
2. **② 精确改动清单**：
   - **`Button`**：在 `packages/ui/src/control-ui/adapters/inkade-button.tsx` 导出 `Button`（兼容 `loading` 87 处渲染 Spinner 与 `data-loading` 防抖占位；统一承接或 Codemod 迁移 `variant` `{default/destructive/destructive-outline/ghost/link/outline/secondary} → {solid/surface/ghost/quiet/dashed/link/scrim} + tone` 与 10 档 `size → {xs,sm,md,lg} + iconOnly`）；**彻底删除外部 `buttonVariants(...)` 函数调用**（Clipper `TemplateToolbar.tsx:73` 等 4 处，改为使用 `Button` 组件 `render` prop 或封装工具）；
   - **`Badge`**：建立 `Badge` 门面并迁移 123 处语义 variant（`info/warning/success/error/destructive/secondary` → `color` 轴）；核对 96 个文件 `sm` 尺寸视觉对齐；消除 `badgeVariants()` 函数调用假设；
   - **`Input`**：通过门面适配 `startAddon`(29) / `endAddon`(9) / `unstyled`(7) / `nativeInput`(4) 至 `@ctrl-ui/react/ui/input` + `ui/input-group` 组合；保留 `InputPrimitive` 如无外部引用则一并清零；
   - 删除 `button.tsx`/`badge.tsx`/`input.tsx`，由 `primitives/index.ts` 收口导出。
3. **③ Out-of-Scope**：不改动各业务文件里的交互逻辑，仅更新 variant/size prop 或通过适配器无缝转发。
4. **④ Wave 3A Gate**：全仓 `rg -n "(buttonVariants|badgeVariants)\(" packages/ apps/` = **0**；`bun run check:i18n && bun run check:motion && bun run lint && bun run typecheck && bun test && bun run build` 全绿；重点校验 87 处 `Button loading` 单测与 Clipper 21 处 `Button` 扩展行为。

#### Wave 3B：14 个浮层/列表/容器原语 + `Toast` 原子切换 + 全量 E2E 修复
1. **① 目标**：替换剩余 14 个高爆炸半径原语（`dialog`、`alert-dialog`、`drawer`[吸收 `sheet`]、`popover`、`menu`→`dropdown-menu`、`context-menu`、`select`、`command`、`tabs`、`card`、`table`、`scroll-area`、`empty`、`toast`），同 PR 原子切换 `toastManager`，修通全部生产 DOM/JS 查询断点与全量 15 个 E2E 断言。
2. **② 精确改动清单**：
   - **浮层家族（`Dialog` / `AlertDialog` / `Drawer` / `Popover` / `DropdownMenu` / `ContextMenu`）**：
     - 完成子组件统一改名（`*Popup` → `*Content`、`*Panel` → `*Body`）；
     - 门面补全高价值缺失能力：`Dialog` 视口定位兼容性（应对 `top-[12vh]` 30 处宿主偏移）、`bottomStickOnMobile`（9 处移动端底吸）、`Popover` `tooltipStyle`（9 处）及 `p-3.5` 容器（30 处 `gap-*`）兼容、`DropdownMenu` `in-data-[glide-visible=true]` 抑制类与 `MenuLinkItem`（如有调用）改用 `render={<a/>}`；
     - 修正 [`QuickCaptureDrawer.tsx#L809`](../apps/web/src/components/QuickCaptureDrawer.tsx#L809) 与 [`PublicSharePage.tsx#L279`](../apps/web/src/pages/PublicSharePage.tsx#L279) 覆写 `data-slot` 的写法（改为 `data-testid`）；
     - 通过 `labels.ts` 统一注入 `closeLabel` 等英文默认值；确保 0 处使用裸 `DropdownMenuPortal`/`ContextMenuPortal`。
   - **数据与导航控件（`Select` / `Command` / `Tabs` / `Card` / `Table` / `ScrollArea` / `Empty`）**：
     - **`Command`**：安装 `cmdk@^1.1.1`（MIT）过许可，适配 [`CommandPalette.tsx`](../packages/ui/src/patterns/CommandPalette.tsx) 并注入 `getResultsLabel`/`No results found` i18n；
     - **`ScrollArea`**：接入 CU `mask`/`viewportClassName`/`contentClassName`，用 `overscroll-contain` 替代 11 处 `overscrollContain`；**同批修改 [`DocumentDetailView.tsx#L303`](../packages/views/src/views/DocumentDetailView.tsx#L303) 改用 `contentClassName`**，并将 [`floating-menu-helpers.ts#L92`](../packages/ui/src/editor/menus/floating-menu-helpers.ts#L92)、[`reader-dom-helpers.ts#L26`](../packages/ui/src/patterns/article-reader/reader-dom-helpers.ts#L26)、[`use-list-virtualizer.ts#L151`](../packages/views/src/lib/use-list-virtualizer.ts#L151) 统一到共享的 `isScrollAreaViewport()` 助手（识别 CU `[data-control-ui="scroll-area"] [data-slot="viewport"]`）；
     - **`Tabs`**：补齐外部 `Tabs` 根默认 `flex flex-col gap-2`、`underline` 1 处变体及避免自定义组件包裹 `<TabsTab>` 导致 `countTabs` 为 0；
     - **`Card` & `Table`**：对齐 `CardContent`/`elevation` 及 `Table` 滚槽与 `variant="card"`（重点验证 `LibraryPowerTable`）。
   - **`Toast` 原子切换**：同 PR 将 [`apps/web/src/App.tsx`](../apps/web/src/App.tsx) `ToastProvider` 改为 CU `Toaster`（注入全部 7 个 i18n label 槽），将全仓 16 处 `toastManager.add` 原子切到 CU `toastManager`（清理所有旧 `toast.tsx` 引用，杜绝双实例共存）。
   - **门面、样式、单测与 E2E 全线修通**：
     - 删除对应 14 个单文件，全部收敛到 `primitives/index.ts`；
     - 更新 `tokens.css` 剩余 `[data-slot=...]` 规则为 `[data-control-ui=...]` 并清理 [`EditorMarqueeSelection.tsx#L43-L44`](../packages/ui/src/editor/EditorMarqueeSelection.tsx#L43-L44) 2 条死忽略选择器；
     - 修复全部 6 个必红单测（`resize-handle.test.ts`、`floating-menu-helpers.test.ts`、`use-list-virtualizer.test.tsx`、`phase51-artifact-block.test.tsx`、`settings.test.ts` 等）；
     - 统一更新全量 **15 个 E2E 文件**中依赖旧原语前缀式 `data-slot` 的 **16 处断言**为 `[data-control-ui="..."]` 或 `getByRole(...)`，验证 **116 处 ARIA 选择器**与 `SettingsLayout:66` Esc 菜单护栏全部通过。
3. **③ Out-of-Scope**：严禁在本波次顺带改动业务功能流程、替换假高阶匹配（`blocks/settings`/`filter-bar`/`dockable-panel`），也暂不做组件升格重构。
4. **④ Wave 3B Gate**：
   - **静态**：`rg -n 'data-slot="(dialog-popup|popover-popup|menu-popup|select-popup|card|command-dialog-popup)"' e2e/` 返回 **0** 命中；`rg -n "scroll-area-viewport|scroll-area-content" packages/ apps/` 返回 **0** 命中；`packages/ui/src/primitives/` 中已替换的 28 项仅由 `primitives/index.ts` 导出；
   - **门禁**：全局底线门禁全绿（`typecheck`/`lint`/`check:i18n`/`check:licenses`/`check:motion`/`bun test`）；
   - **构建与全 E2E**：Web + Clipper 构建 & `verify` 全绿 + **15 个 `e2e/*.spec.ts` 全部通过**（含 `embed.spec.ts` 与 `clipper-extension.spec.ts`）。

---

### Wave 4：11 组纯件升格 + 高 ROI 高阶件替换 + 内部重复收编 + 换肤盲区清零

> 拆分为 **4A（组件库纯化升格）**、**4B（高 ROI CU 高阶替换与内部三重复收编）**、**4C（调色板与形状盲区清零）**，每步独立可测。

#### Wave 4A：将 11 组纯 UI 组合件升格进 `packages/ui/src/composites/`
1. **② 精确清单**：按 §3.3 ① 实现并迁入 `TagChipsInput`（`renderTag` 注入）、`SettingRow` 族（对接 CU `item` + `card`）、`FloatingBulkActionBar`（无状态玻璃底栏壳）、`EmptyState` & `SettingsEmptyCard`、`ConfirmActionDialog`、`CopyableField`、`MonoPreviewBlock`、`KeyValueGrid`、`InlineCallout`、`SidebarHoverPeek`、`KbdChordGroup`。
2. **③ 约束**：在 `packages/ui/package.json`（及 `eslint.config.mjs`）严控 `composites/**` **0 导入 `@inkade/core`、0 导入 `@inkade/sdk`、100% 受 `UI_I18N_FILES` 纳管**；Clipper 消费 `TagChipsInput` 与 `CopyableField` 等继续通过 `@inkade/ui/primitives`（或独立纯子路径 `"./composites"`）隔离 `packages/editor` 重依赖。

#### Wave 4B：替换 4 大真对位高阶件 + `editor` 专项 + 收编内部三重复
1. **② 精确清单**：
   - **`code-diff` 替换（最高 ROI）**：在 `apps/web/src/features/docs`（或 `packages/editor`）用 `@ctrl-ui/react/ui/code-diff` 替代 `DiffViewer`(459L) + `SuggestionHunkCard`(190L) + `diff-model.ts` LCS，接入 14 个 i18n label，通过 `renderAnnotation` 将 per-hunk 接受/拒绝决策条挂到 hunk 首行；
   - **`resizable` & `timeline` & `tabs`**：用 CU `ui/resizable` 替换 `AppShell`/`DocumentDetailView`/`RightRailManager` 分屏骨架；用 CU `ui/timeline` 替换 `InspectorActivityThreadsTab` 时间线条目；用 CU `ui/tabs` 替换 `WorkspaceTabStrip`（补 `onAuxClick` 中键关闭）与 `InboxQueuePane` 手写 `role="tablist"`；
   - **`packages/editor` 高阶对齐**：将 `OutlineTriggerPopover`、`TriggerCommandMenu`、`AdeInlineActionMenu` 定位层切至 `ui/trigger-menu` 并移除 `@floating-ui/dom` 与 `use-anchored-floating.ts`(49L)；`ArticleFormattingToolbar` 与 `TableFloatingToolbar` 按钮组切至 `ui/toolbar`；`ShikiCodeBlock` 切至 `ui/code` 并用 `tokens` prop 传入 Inkade 54 语言高亮结果（同步选定 `--shiki-light/dark` 映射到 `--code-token-*` 或保留 `.inkade-shiki-token` 并更新 [`shiki-highlighter.test.ts`](../packages/ui/src/editor/shiki-highlighter.test.ts#L87-L88)）；将 3 处重复 `HighlightColorSelector` 收编至 `packages/editor`；
   - **按需局部借壳（保留领域骨）**：`ApprovalCard` 借 `tool-approval` 壳、`AgentStepsLog` 借 `activity` 壳、`SpaceTreeView` + `SidebarTagTree` 抽出 `features/shell/sidebar/TreeRow` 借 `tree` 键盘漫游（同时将 `SpaceTreeView` 原生 HTML5 drag 统一为 `pragmatic-dnd`）、`QuickCaptureDrawer` 仅借 `file-paste`/`dropzone-validation` 纯函数；
   - **业务域内部三重复收编**：3 份 `BoardLane` → `features/{tasks,library}` 共享组件；3 份 `TocList` → `features/docs/TocList`；302 处 Skeleton → `features/shell/skeletons`；2 份公开页外壳 → `features/public/PublicShell`；删除 `library/types.ts:86` 重复映射统一 `StatusBadge`；在 `packages/core` 建立 `INKADE_SHORTCUTS` 唯一真源配合 `KbdChordGroup`。
   - 在 [`BackupSettings.tsx#L644`](../apps/web/src/pages/settings/BackupSettings.tsx#L644) 消灭全仓最后 1 处裸 `<table>`。

#### Wave 4C：全仓换肤盲区与硬编码色/圆角/玻璃态清零
1. **② 精确清单**：
   - 将 [`GraphPage.tsx`](../apps/web/src/pages/GraphPage.tsx) 66 处 hex 调色板改造为读取运行时主题 CSS 变量（`getComputedStyle` / 变量令牌）并随皮肤切换重新刷新画布底色；
   - 将 [`AppearanceSettings.tsx`](../apps/web/src/pages/settings/AppearanceSettings.tsx) 16 处预览缩略图 hex（`SurfacePreviewThumb`）改为 CSS 变量动态预览，同时在外观设置中新增「Control UI Skin」切换器；
   - 清理 `packages/views`（已并入 `features/`）55 处与 `apps/web` 59 处硬编码 Tailwind 调色板类（特别是 `MobileNavChrome.tsx:39` `bg-amber-500` → `bg-warning text-warning-foreground`、`ThreadsConflictList:59` `#D97706`、`TasksAgendaView:784` `#64748b`），以及 `ConnectAiPage`（8 处）等处写死的 `rounded-xl` / `backdrop-blur-md` / `duration-[...]` 形状硬编码，使其真实跟随 `--radius-*` 与 `Control UI` 皮肤变化。

#### ④ 四维验收标准（Wave 4 Gate）
- **静态门禁**：`rg -n "@inkade/core|@inkade/sdk" packages/ui/src/composites/` = **0**；`rg -n "<table" apps/web/src/` = **0**；`rg -n 'role="tablist"' apps/web/src/` 仅保留合法组件渲染而非手写散装；`rg -n "#[0-9a-fA-F]{3,6}" apps/web/src/features/graph/ apps/web/src/features/settings/AppearanceSettings*` 仅余明确授权的数据映射或已为 **0**。
- **门禁与单测**：全局 `check:licenses`、`check:i18n`、`check:motion`、`lint`、`typecheck`、`bun test` 全绿。
- **构建与 E2E**：Web + Clipper 全绿，`e2e/editor-plate-diff.spec.ts`、`e2e/document-module-comprehensive.spec.ts`、`e2e/v8-ux-craft-gates.spec.ts`、`e2e/embed.spec.ts` 全绿。

---

### Wave 5：多皮肤引入、Clipper `lucide` 瘦身、构建预算守卫与文档契约刷新

#### ① 目标与前置条件
- **前置条件**：Wave 4 Gate 全绿。
- **核心目标**：接入官方多套高颜值皮肤验证「Inkade 4 主题 × 4 强调色 × 多 Skin」自由组合切换能力，通过 `bun patch` 剥离无用 `lucide-react` fallback 保住浏览器扩展包体量，并完成公开文档与长期升级手册定稿。

#### ② 精确改动清单
1. **按需引入官方皮肤包到 `packages/ui/src/vendor/skins/`**：
   - 启用 npm 内置 `refined`（`@ctrl-ui/react/styles/skins/refined/`）；
   - 按用户首选皮肤集（默认纳入 `modern-apple` 与 `linear`，按需增加 `mastra`/`cuicui`）从 Control UI Registry 拉取纯 CSS 皮肤文件到 `packages/ui/src/vendor/skins/<name>/`（保持原 `[data-skin="<name>"]` 选择器，不包外层污染关系；若纳入 `modern-apple`，按需评估是否挂载 `modern-apple-glass-filter.tsx` 的 Chrome/Edge SVG 折射增强——Safari/Firefox 通过 `@supports` 自动优雅降级为模糊不报错）；
   - 更新 `SkinProvider` 的 `skin` 动态配置并持久化用户所选 Skin ID 到 `preferences-store`（仅切换子树 `<div data-skin={skinId}>` 与 `skin.id`，依旧禁设 `colorScheme` 与 `motion`）。
2. **`bun patch @ctrl-ui/react` 剥离 46 处 `lucide-react` fallback（扩展瘦身）**：
   - 使用 `bun patch @ctrl-ui/react`（生成标准补丁落在 `patches/` 随仓库提交）将 46 个文件中顶部静态 `import { ... } from "lucide-react"` 改为通过内部极薄图标适配器优先读 `SkinProvider.icons`（缺失键回落安全空 SVG 或最小兜底），消除 107 个静态 lucide 图标强制打包；
   - 在 `packages/ui/src/control-ui/skin.ts` 核实全量被调用图标已 100% 映射为 Solar 图标，**0 空白图标**。
3. **加固 Clipper 打包预算守卫**：
   - 在 [`apps/clipper/scripts/verify-bundles.ts`](../apps/clipper/scripts/verify-bundles.ts#L9) 新增预算门禁（除现有 `MAX_CONTENT_LOADER_BYTES = 15KB` 外，增加 `styles.css` 上限（控制不回退到 816 KB 全量 CSS）与 `popup.js` / `sidepanel.js` 增量警报阈值），防止后续升级不小心引入全量 `styles/index.css`。
4. **刷新全部关联文档与导出契约**（清单见 §6.2）。

#### ④ 四维验收标准（Wave 5 Gate）
- **静态门禁**：`packages/ui/src/control-ui/skin.ts` 全部实际调用 `SkinIconName` 覆盖率 = 100%；`patches/` 存在且 `bun install --frozen-lockfile` 干净应用。
- **扩展体积与许可**：`bun --filter @inkade/clipper run verify` 全部新增 CSS/JS 预算断言通过；`bun run check:licenses` 全绿。
- **全套门禁**：`bun run check:i18n && bun run check:motion && bun run lint && bun run typecheck && bun test && bun run build` + 全量 15 个 E2E 全部退出码 `0`。

---

## 5. Wave 6 — 真实浏览器实测、循环验证与自循环验收优化协议（`ew-orchestrate` 闭环）

> 本章是方案三的**最终真实质量兜底阶段**：即使 Wave 0–5 全量静态门禁、单测、构建与已有 E2E 全绿，也不代表所有皮肤组合、弹层定位、中文界面、暗色对比度、滚动联动在真实 Chromium 浏览器里无瑕。**必须在真实运行的 Inkade 前后端与浏览器扩展产物上，执行结构化的「多轮实测 → 根因聚类 → 修复并补回归测试 → 复测收敛」自循环优化，直到满足全部硬退出门槛。**

### 5.1 真实运行环境启动拓扑与 6 维覆盖矩阵

1. **真实运行时拓扑**：
   - 启动真实 [`apps/server`](../apps/server/package.json)（独立干净临时 SQLite DB + 测试种子数据，端口 `3456`）；
   - 启动真实构建后的 [`apps/web`](../apps/web/package.json)（`vite preview` 或同源生产静态服务，验证经过 Tailwind v4 编译 + 分包的真实构建产物，避免仅在 dev 模式掩盖打包缺失）；
   - 加载构建后的 [`apps/clipper`](../apps/clipper/package.json) Chrome MV3 扩展包（含 popup、sidepanel、options 及宿主页 content script Shadow DOM 注入）；
   - 启动 Mode B `?embed=1` 宿主测试容器页面，验证双向 `inkade.embed.v1` 消息与 `.dark` 同步。
2. **6 维实浏览器覆盖矩阵（核心正交组合）**：
   - **12 个必检路由与工作台表面**：① `/daily`（今日大纲、DailyFocusRail、AgentStepsLog、ApprovalCard）、② `/docs/:id`（ArticleEditor + BubbleMenu + TableFloatingToolbar + TypographySettingsPanel + Inspector 右侧栏）、③ `/docs/:id`（ArticleReader + MarginaliaOverlay + CodeBlock + Mermaid）、④ `/docs/:id`（Outline 编辑器 + `/` `@` TriggerMenu + DiffViewer 变更审阅）、⑤ `/library`（LibraryPowerTable + Grid/Board/List 模式 + BulkActionBar）、⑥ `/inbox`（MasterListPane + InboxQueuePane Tabs）、⑦ `/tasks`（TasksBoardView + TasksAgendaView FullCalendar + TaskDetailDrawer + TasksFilterBar）、⑧ `/threads`（AgentComposerPanel + ThreadBindingCard）、⑨ `/graph`（Sigma GraphPage）、⑩ `/settings/*`（AppearanceSettings + Tokens + ScopeRules + BackupSettings + ConnectAiPage）、⑪ `/share/:id`（PublicSharePage / PublicSitePage）、⑫ 全屏 `CommandPalette`（`Cmd+K`）+ `QuickCaptureDrawer`（图片拖拽）+ **Mode B `?embed=1` + Clipper Popup/Sidepanel/Content**。
   - **主题与皮肤组合**：抽样覆盖 4 套 Inkade Surface（Paper Light / Night / Slate / Sepia）× 代表性 `data-accent`（`indigo` / `terracotta`）× 4 套 Skin（`inkade` / `refined` / `modern-apple` / `linear`）。
   - **视口**：Desktop `1440×900`、Compact/Split `1024×768`、Mobile `390×844`（验证 Bottom Sheet/Drawer/Nav）。
   - **语言与动效**：`zh-CN` 与 `en-US` 双语；`prefers-reduced-motion: reduce` 与 `data-motion="reduced-pulse"` 双降级。

### 5.2 六维自动化实浏览器探针规格（每轮循环必跑）

在 Playwright 驱动的自动化巡检脚本（落盘至隔离临时目录或 `$BB_THREAD_STORAGE`，**不污染仓内源码**；确认沉淀为永久测试的用例再放入 `e2e/`）中，每轮强制采集以下 6 维实证：

| 探针维度 | 自动化校验与采集指标 | 硬红线（任一失败即生成缺陷单） |
| :--- | :--- | :--- |
| **1. 控制台与网络零错探针** | 监听全页面 `console.error`、`pageerror`、React hydration/DOM attribute warning、HTTP `>=400` 静态资源/chunk 请求 | 错误数 **= 0**；无 `Received 'true' for a non-boolean attribute`、无 404 chunk |
| **2. 几何、溢出与 z-index 层级探针** | 在 3 档视口下检查 `documentElement.scrollWidth <= window.innerWidth`；依次打开 Dialog、Popover、DropdownMenu、Select、CommandPalette、Reader TypographyPopver，检测 boundingBox 是否被视口/父容器 `overflow: hidden` 裁切，并读取计算样式 `zIndex` | 水平溢出 **= 0**；浮层 `rect` 100% 落在安全视口内；浮层 `getComputedStyle().zIndex` >= 70（Overlay/Popup 严禁为 `auto` 或低于底层遮罩） |
| **3. 皮肤联动与 `--radius` 计算样式探针** | 在同页依次切换 `inkade` / `refined` / `modern-apple` / `linear` 与 `light` / `dark`，对 Button、Card、Input、以及挂载在 `document.body` Portal 下的 DialogContent/PopoverContent/SelectContent 读取真实 `getComputedStyle`（`borderRadius`、`backgroundColor`、`boxShadow`、`backdropFilter`、`fontFamily`、`data-skin` 属性） | 切皮肤后子树与 body 下 Portal 节点的 `data-skin` 一致且计算圆角/表面确实跟随皮肤变化；控件圆角处于 `2px–14px` 合理区间（无 6 倍膨胀畸变）；`--font-sans` 保留 `"Inter"`/`"PingFang SC"`；切 `.dark` 后稳定 500ms 不被 `MutationObserver` 回滚 |
| **4. `zh-CN` 零残留英文黑洞探针** | 在 `zh-CN` 模式下依次打开 Dialog、Command（空搜索与多结果）、Pagination、Toast、CodeDiff、CodeCopy、Select、Date/Settings 等全交互浮层，提取可见文本节点与 `[aria-label]` | 不得出现未翻译的 Control UI 默认英文串（`Close`、`No results found`、`Try a different search term`、`Previous`、`Next`、`Copied`、`Loading`、`Decrease`、`Increase` 等严格 **= 0**） |
| **5. 核心交互与运行时打洞回归探针** | ① Settings 页打开下拉菜单按 `Esc` 确认**不关设置页**；② 长文章编辑器/阅读器滚动 300px 验证气泡工具栏/FloatingMenu 坐标实时跟随；③ `SpaceTree` 键盘上下漫游 + 拖拽排序；④ `WorkspaceTab` 中键点击关闭与重开；⑤ `Button loading` 防抖与宽度不跳变；⑥ `Toast` 触发显示、自动消失与关闭按钮可用；⑦ `QuickCapture` 图片拖放呈现高亮框并插入 Markdown；⑧ Clipper 划词高亮在宿主页 Shadow DOM 内样式完整且不泄露到宿主页面 | 全部 8 条实交互链路 **100% 通过** |
| **6. 高保真视觉截图审计与对比度探针** | 按「路由 × 皮肤 × 明暗 × 视口」矩阵截屏至 `$BB_THREAD_STORAGE/wave6-round-{k}/`（注意仅由独立只读视觉子代理看图汇报纯文本缺陷，防主线程上下文污染）；同时对 `--muted`、`--accent`、`--secondary`、`--muted-foreground` 与文字前景色运行 WCAG 对比度脚本校验 | 视觉审查确认 **0** 双重高亮叠加（`glide-highlight` + hover 脏底色）、**0** 错位遮挡、**0** 图标风格割裂、**0** 硬编码刺眼色块；文本对比度 >= 4.5:1、UI 控件边界对比度 >= 3:1 |

### 5.3 自循环验收优化状态机（Self-Loop Verification & Optimization Loop）

```mermaid
flowchart TD
  START["进入 Wave 6 Round k · max_rounds = 5"] --> AUDIT["Step 1: 全量门禁 + 15 E2E + 六维实浏览器探针 + 视觉截图审计"]
  AUDIT --> GATE{"全部 7 条硬退出门槛均通过?"}
  GATE -->|Yes| DONE["通过 · 导出验收战报并结束 Wave 6"]
  GATE -->|No| CLUSTER["Step 2: 缺陷分级 P0/P1/P2 + 6类根因聚类 (禁打补丁)"]
  CLUSTER --> ESC{"连续 2 轮同根因未收敛 或 触发跨协议变更?"}
  ESC -->|Yes| HUMAN["熔断暂停 · 输出根因证据链升级人工架构裁决"]
  ESC -->|No| FIX["Step 3: 根因修复 + 为每条 P0/P1 补一条永久回归单测/E2E"]
  FIX --> VERIFY["Step 4: 重跑受影响探针 + 全量门禁确认无新增回归"]
  VERIFY --> NEXT["k = k + 1"] --> AUDIT
```

1. **闭环 4 步执行规程（默认 `max_rounds = 5`）**：
   - **Step 1 · Audit & Probe**：先跑第 1.4 节全局底线门禁，再驱动真实浏览器跑通 5.2 节六维探针并落盘每轮缺陷账本（含 `Round`、`Severity P0/P1/P2`、`路由×皮肤×视口`、`真实复现步骤`、`DOM/computedStyle/截图路径`）。
   - **Step 2 · Root-Cause Clustering**：**严禁针对单个页面写覆盖补丁**。强制把缺陷归并到 6 类架构根因：
     - `RC-1 Token 桥接偏差`（例如某皮肤暗色模式下对比度或圆角系数失准 → 统一改 `control-ui.css`）；
     - `RC-2 按需 Recipe 闭包漏网`（某状态丢失样式 → 查 27 条硬依赖补齐缺失 recipe 到 `control-ui.css`）；
     - `RC-3 门面适配器缺陷`（如某 `InkadeButton`/`Dialog`/`Textarea` props 透传失真 → 修 `adapters/*` 一处收益全站）；
     - `RC-4 业务层残余裸样式/打洞`（某页面遗留写死圆角/色值/DOM 查询 → 清理对应 `features/*`）；
     - `RC-5 i18n 漏网`（某 CU 子部件新露出的英文 aria-label → 补进 `labels.ts` + 双语词库）；
     - `RC-6 测试/E2E 断言过时或过松`。
   - **Step 3 · Fix & Permanent Guard**：按根因优先级（P0 阻断 > P1 视觉/交互退化 > P2 细节打磨）批量实施修复；**硬规定**：每修复 1 条 P0/P1 缺陷，必须同步追加至少 1 条永久自动化单测或 Playwright E2E 断言（锁定复现条件，防止后续上游升级回退）。
   - **Step 4 · Re-Verify & Convergence Check**：立刻重跑受影响探针与全量基础门禁；**只有在连续验证无新增回归（0 新增 P0/P1）时方推进下一轮整包复扫或收敛收尾**。
2. **Wave 6 硬退出签收门槛（7 条必须同时 100% 满足）**：
   1. 全局底线命令（`check:licenses`、`check:i18n`、`check:motion`、`lint`、`typecheck`、`bun test`、`build`、`clipper verify`）连续无修改全绿；
   2. 全量 Playwright E2E（含重构归档后的全部测试套件、`embed.spec.ts`、`clipper-extension.spec.ts`、`v8-ux-craft-gates.spec.ts` 及 Wave 6 新增回归守护）**100% 通过（0 skipped 放水）**；
   3. 六维实浏览器探针跨全覆盖矩阵跑完且 **P0 缺陷 = 0、P1 缺陷 = 0**；
   4. P2 轻微视觉打磨项全部清空或形成明确低优先级记录（且无任何对比度/溢出/中文漏翻）；
   5. 四套 Inkade 主题 × `data-accent` × 目标官方皮肤集合实测对比度合规、Portal `data-skin` 一致、圆角与阴影无畸变；
   6. Clipper Chrome/Firefox 包 `styles.css` 与 `popup.js` 严格在预算门禁内，Content Shadow DOM 划词隔离完好；
   7. `git diff` 经代码质量复查，确认零残留临时调试开关、零泄露测试日志与零未记录工作区污染。
3. **熔断与前提挑战机制（Escalation）**：若连续 2 轮循环因同一根因无法收敛（例如 `@ctrl-ui/react@0.15.0` 上游组件存在无法通过 CSS/门面绕过的硬缺陷），或修复需要突破第 1.2 节八条硬红线，立即停止自循环，输出完整对照证据链交由用户决策（决定是否追加 `bun patch` 或局部退回 Inkade 自研实现）。

---

## 6. `ew-orchestrate` 执行编排指引、文档同步与上游升级常青 SOP

### 6.1 `ew-orchestrate` 建链模板（待 `thr_v5prq4vpt7` 收官后使用）

> **注意**：当前 worktree 的 Evolve 活跃会话 `sess_mx7n9l8o_xqux` 归属于 `@thread:thr_v5prq4vpt7`。**禁止在本计划执行前破坏或覆写该 Session**。待 `@thread:thr_v5prq4vpt7` 完成 Phase 4–6 并关闭 `sess_mx7n9l8o_xqux` 后，开启独立主题 Session 编排实施。

- **推荐目标拆分（`G0..G6`）**：
  - `G0`：同步基线、修订 Plan 冲突、删除 481L 死原语与 `host-bridge.css`（对应 Wave 0）
  - `G1`：接入 `@ctrl-ui/react`、构建 312 KB 闭合 CSS 与 `SkinProvider`/门禁底座（对应 Wave 1）
  - `G2`：完成 11 个平滑原语换血与单一 Barrel 收敛（对应 Wave 2）
  - `G3`：分 3A/3B 完成 17 个核心原语换血、`Toast` 原子切与 15 E2E 归绿（对应 Wave 3）
  - `G4`：完成 11 组纯件升格 `composites`、4 大高 ROI 高阶替换及调色板盲区清零（对应 Wave 4）
  - `G5`：拉齐多皮肤 CSS、`bun patch` 瘦身 lucide 与刷新公开文档/预算门禁（对应 Wave 5）
  - `G6`：执行 Wave 6 真实浏览器六维探针与自循环验收优化，直到 7 条硬退出门槛全部达标。
- **执行流规范**：Wave 0–5 每波按 `ew-execute → ew-verify → ew-review` 推进；Wave 6 启用 `ew-verify --visual` 配合缺陷驱动的 `ew-plan --gaps → ew-execute → ew-verify` 自循环，最终经过 `goal-audit` 决策门收官。

### 6.2 须同步刷新的公开契约与文档清单

在对应 Wave 收尾或 Wave 5 文档收官阶段，必须同步刷新以下文件以保持文档与代码 100% 一致：

| 刷新时机 | 目标文件 | 必须更新的内容 |
| :--- | :--- | :--- |
| **Wave 0 / 接入当波** | [`AGENTS.md`](../AGENTS.md) | 规则 6 与包依赖拓扑图中删去 `@inkade/views`（随 Phase 4），补入 `@inkade/editor`、`packages/ui/src/control-ui` 与 `packages/ui/src/composites` 边界约束 |
| **Wave 0 / 接入当波** | [`docs/INTEGRATION-GUIDE.md`](../docs/INTEGRATION-GUIDE.md) | 明确 Mode C 与 `host-bridge.css` 废弃迁移路径（统一 Mode B `?embed=1` + `inkade.embed.v1` + `applyHostCssVars`）；将 `@inkade/ui/katex.css` 引用更新对齐至 Phase 5 迁出后的 `@inkade/editor/katex.css` |
| **Wave 5** | [`packages/ui/package.json`](../packages/ui/package.json) | 核对删净 `"./host-bridge.css"`、`packages/editor` 迁出后悬空的 `"./pdf-viewer"` 与 `"./katex.css"`，按模块补充 `"./control-ui.css"` / `"./composites"`（如暴露） |
| **Wave 5** | [`docs/UX-DESIGN-SYSTEM.md`](../docs/UX-DESIGN-SYSTEM.md) | 更新目录分层图（`control-ui/` + `primitives/` barrel + `composites/` + `vendor/skins/`，移除 `patterns/` 与 `host-bridge.css` 误导描述）；修订 §4.2 圆角与阴影纪律为「基于 `--radius` 种子代数派生，严禁页面硬编码字面量 `rounded-*`/hex/调色板类」；写入第 6.3 节上游升级 SOP |
| **Wave 5** | [`docs/TECH-STACK.md`](../docs/TECH-STACK.md) & [`docs/CLIPPER-ARCHITECTURE.md`](../docs/CLIPPER-ARCHITECTURE.md) | 记录 `@ctrl-ui/react@0.15.0`、`cmdk`、`lucide-react`（及 `bun patch` 策略）、Clipper 按需 15 Recipe 与预算门禁口径 |

### 6.3 Control UI 上游升级常青 SOP（未来每次升级 `@ctrl-ui/react` 的 5 步标准流）

1. **查看上游变更与一键升级**：
   - 运行 `bun update @ctrl-ui/react`；
   - 若上游更新导致 `patches/` 冲突，检查这仅有的 1 份 `lucide-react` fallback 剥离补丁并 `bun patch --commit` 重新生成。
2. **三项增量对比检查（5 分钟内定位变更点）**：
   - 对比 `node_modules/@ctrl-ui/react/dist/skin.d.ts` 中 `SkinIconName` 是否新增图标键 → 补充映射至 `packages/ui/src/control-ui/skin.ts`；
   - 对比 `dist/styles/theme.css` 与新增 `dist/styles/recipes/*.css` → 检查是否引入新的 `--z-*` / 单提供者硬依赖变量或默认英文 prop（补充到 `control-ui.css` 与 `labels.ts`）；
   - 如已拉取官方皮肤到 `packages/ui/src/vendor/skins/`，检查对应新版 registry CSS 是否有 knob 变量名变更。
3. **重跑全仓静态与自动化门禁**：执行第 1.4 节全量命令，验证 `no-reexport-shim`、`UI_I18N_FILES`、`check:motion`、`check:licenses`、`typecheck`、`bun test` 与 Clipper `verify` 预算门禁。
4. **抽样跑 Wave 6 实浏览器核心探针**：在 Playwright 下跑一遍关键 E2E + 多皮肤 计算样式/中文字串/`z-index` 探针，确认无新英文漏翻与样式塌陷。
5. **独立提交并记录版本基线**：在提交信息与 [`docs/UX-DESIGN-SYSTEM.md`](../docs/UX-DESIGN-SYSTEM.md) 中更新当前锁定的 `@ctrl-ui/react` 版本号即可完成升级。
