# Design — 包 B：全站微观视觉阶梯统一与高频调度降噪

## Context

动机与范围见 [proposal.md](./proposal.md)。本设计完全基于源码红队审查（独立只读审计）的量化实测，**零服务端改动、零 DB DDL 改动、零 Sync 协议改动**，可与包 A 并行实施且不依赖主分支 V3.2。

## Goals / Non-Goals

**Goals:**
- 在 `packages/ui/src/theme/tokens.css` 落地 L1 阅读/调度双密度排版阶梯，安全清理 Web 与 `@inkade/ui` 蚂蚁字并守住 10 皮肤对比度与 `40px/44px` 几何门禁。
- 完成待办/看板同组去重、虚拟列表行高适配、排期越截止独立提示、命令面板 hybrid 竞态修复与 `1440` 断点收敛。

**Non-Goals:**
- 不在 skin CSS 中声明或覆盖任何 `--inkade-*` L1 令牌（严守 `scripts/check-css-tokens.ts:409-418`）。
- 不重做原生端密度阶梯（红队实证 `packages/core/src/theme/appearance-tokens.ts:468-501` 与 `apps/mobile/src/theme/token-palettes.ts:25-28` 已有无蚂蚁字的三档密度，caption ≥ 13px）。
- 不重做命令面板命令/内容分组或 `Daily` `excerpt`（红队实证均已存在）。
- 不修改 `agenda-schedule-patch.ts` 的 patch 字段形状（避免破坏 `tasks-board-reorder.test.ts:78` 与 `useAgendaDragDrop.test.tsx:184,220`）。

## Decisions

### D1 · L1 密度令牌与蚂蚁字分批清理
- **红队实证**：全仓 `text-[10px]` 共 97 处在 `apps/web/src` + 2 处在 `packages/ui/src`（`KbdChordGroup.tsx:73`、`adapters/inkade-button.tsx:60`），`apps/mobile/src` 为 0；另有 3 处 `text-[9px]`（`AgendaMiniMonth.tsx:166` 日历格、`MobileNavChrome.tsx:54` 徽标、`LocalGraphCanvas.tsx:142` SVG 文本）。
- **决策**：
  1. 在 `packages/ui/src/theme/tokens.css:11-25` 旁增设阅读态与调度态 L1 字号/行高语义变量（新导出符号必须有真实消费者，严守 `check:knip` `deadExports = 0`）。
  2. 先处理 `packages/ui` 2 处并立刻跑 10-skin `e2e/a11y-contrast-gates.spec.ts`；再按模块分批清理 Web 侧 `text-[10px]`（`agenda` → `inbox` → `docs/inspector` → 其余高频列表），将常规业务文字提升至 11–12px 以上；3 处 `9px` 属于极小空间徽标/SVG/迷你日历格，逐一评估能抬至 `10px/11px` 则抬、确实受微容器空间制约的显式注释豁免。

### D2 · `1440` 共享断点收敛与 ESLint 守卫
- **红队实证**：全仓仅 `apps/web/src/components/shell/WorkspaceLayout.tsx:195` 一处硬编码 `useMediaQuery("(min-width: 1440px)")`，且 `scripts/eslint-plugins/architecture/rules-layout.ts` 尚无断点白名单校验。
- **决策**：在 `packages/ui/src/lib/breakpoints.ts` 增加 `1440` 键及 `min1440` / `max1439` 媒体查询，替换 `WorkspaceLayout.tsx:195`，并在 `rules-layout.ts` 增加轻量静态规则禁止业务文件裸写 `min-width: 1440px` / `max-width: 1439px` 等未登记媒体查询。

### D3 · 待办/看板去重 + 虚拟列表 `estimateSize` + 排期越期提醒
- **去重与行高**：在 `tasks-list-rows.ts`、`TaskMetaBadges.tsx:111-183`、`TasksBoardColumn.tsx:329,347` 增加上下文显隐参数 `hideRepeatedDate` / `hideRepeatedStatus`（不删底层字段，仅同组隐藏、跨日/搜索自动恢复）；同步按色点预算收敛 `TaskMetaBadges.tsx:37-52,166` 与 `TasksVirtualList.tsx:34-41` 语义色；调整长标题两行展示时**必须同步更新 `TasksVirtualList.tsx:363-367` 的 `estimateSize` 或启用动态测量**，防止行重叠。
- **越期提醒**：`agenda-schedule-patch.ts:64,72-76` 与 `schedule-presets.ts:69-102` 保持原样只写排期字段；在 `useAgendaDragDrop.ts:107` 及快捷排期提交成功路径中对比 `nextScheduledDate > task.dueDate`，复用 `resolveScheduleUpdateToastMessage` 风格弹出独立越期轻提醒 Toast。

### D4 · 命令面板 hybrid 搜索取消与过期守卫
- **红队实证**：keyword 模式已通过 React Query 传 `signal`，真实竞态在 `apps/web/src/components/command-palette/command-filters.ts:121-189` 的 `runCommandPaletteSearch` 未接收 `signal` 且在 `queryFn` 内部（`:140,154,172,178`）直接触发 `onSemanticFallback` 调 `setSemanticFallbackError` + `inkadeNotifier.error`。
- **决策**：为 `runCommandPaletteSearch` 传入 `AbortSignal` 并透传至下游搜索请求；移除 `queryFn` 内部副作用回调，改为在返回结果对象中携带降级状态，由 `useCommandPaletteSearch.ts:158-170` 结合当前 active query 身份（stale guard）后再决定是否展示错误态或 Toast。

## Risks / Trade-offs

- [放大字号或两行标题可能撑破 40px 栏头或虚拟列表估算高度] → 严守 `e2e/layout-craft-gates.spec.ts`（顶栏 ≤48px、PaneHeader 40px、drift ≤0.5、wrapped=0），改动后必跑 `layout-craft-gates` 与 `a11y-contrast-gates`。
- [新增 L1 令牌若未被引用会被 `check:knip` 判为死导出] → 每个新令牌同批在组件中消费，不留悬空常量。
- [新增 ESLint 规则误伤测试或合法响应式代码] → 在 `scripts/eslint-plugin-inkade-architecture.test.ts` 补正反例单测，只约束业务源码中的裸 `useMediaQuery` 像素阈值。

## Migration Plan

1. 零 DB 与后端迁移；按 `B1（1440 断点与 ESLint）→ B2（L1 密度令牌与色点预算）→ B3（分模块蚂蚁字清理）→ B4（待办去重、行高与越期提示）→ B5（命令面板 hybrid 竞态）→ B6（全门禁）` 顺序推进。
