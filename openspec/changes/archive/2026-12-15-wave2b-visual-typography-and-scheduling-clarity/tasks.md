# Tasks — 包 B：全站微观视觉阶梯统一与高频调度降噪

对照 [design.md](./design.md) 与 `specs/` 下 3 份规格执行。严守红队红线：L1 令牌只写 `tokens.css`（禁入 skin）、不改排期 patch 形状、改两行标题必调 `estimateSize`、零死导出（`check:knip`）。

## 1. 共享 `1440` 断点收敛与静态守卫（B2）

- [x] 1.1 在 `packages/ui/src/lib/breakpoints.ts` 补齐 `1440` 断点与 `min1440` / `max1439` 媒体查询，将全仓唯一硬编码点 `apps/web/src/components/shell/WorkspaceLayout.tsx:195` 迁移至共享常量。
- [x] 1.2 在 `scripts/eslint-plugins/architecture/rules-layout.ts` 新增媒体查询断点白名单校验规则并在 `scripts/eslint-plugin-inkade-architecture.test.ts` 补充正反例测试；运行 `bun run lint`、`bun run typecheck`、`bun run check:knip` 通过。

## 2. L1 微观密度令牌、色点预算与蚂蚁字治理（B1）

- [x] 2.1 在 `packages/ui/src/theme/tokens.css` 新增阅读态与调度态 L1 字号/行高语义变量（严禁写入 `packages/ui/src/control-ui/skins/*`），并更新 `packages/ui` 内 2 处 `text-[10px]`（`KbdChordGroup.tsx:73`、`adapters/inkade-button.tsx:60`）；运行 `bun run check:css-tokens`、`bun run check:motion` 与 `e2e/a11y-contrast-gates.spec.ts`（10 皮肤 × 双主题）通过。
- [x] 2.2 按模块分批清理 `apps/web/src` 高频区 `text-[10px]`（依次覆盖 `features/tasks/agenda`、`features/inbox`、`features/docs/inspector` 及其余工作列表），对 3 处 `text-[9px]`（`AgendaMiniMonth.tsx:166`、`MobileNavChrome.tsx:54`、`LocalGraphCanvas.tsx:142`）逐一审定提升或显式注释微容器豁免；运行 `e2e/layout-craft-gates.spec.ts` 与 `e2e/a11y-contrast-gates.spec.ts` 确认 40px 栏头零折行、对比度全过。

## 3. 待办清单/看板降噪与排期越期提醒（B3、B4）

- [x] 3.1 在 `apps/web/src/features/tasks/tasks-list-rows.ts`、`components/TaskMetaBadges.tsx` 与 `components/TasksBoardColumn.tsx` 增加组内去重逻辑（`hideRepeatedDate` / `hideRepeatedStatus`）并按色点预算收敛非异常标签色彩，跨日或混排视图自动恢复；为两行长标题同步调整 `TasksVirtualList.tsx:363-367` 的 `estimateSize` / 行高策略；运行 `tasks-components-interactions.test.tsx`、`tasks-board-and-agenda.test.tsx` 与 `tasks-board-column-dnd.test.tsx` 通过。
- [x] 3.2 保持 `agenda-schedule-patch.ts` 与 `schedule-presets.ts` 的 patch 形状不变，在 `apps/web/src/features/tasks/useAgendaDragDrop.ts` 与快捷排期成功回调中检测 `nextScheduledDate > task.dueDate` 并弹出双语越期轻提醒 Toast；运行 `useAgendaDragDrop.test.tsx`、`tasks-board-reorder.test.ts` 与 `e2e/enterprise-agenda.spec.ts` 通过。

## 4. 命令面板 hybrid 竞态修复（B5）

- [x] 4.1 修改 `apps/web/src/components/command-palette/command-filters.ts` 的 `runCommandPaletteSearch` 支持并透传 `AbortSignal`，将 `onSemanticSuccess` / `onSemanticFallback` 等副作用移出 `queryFn` 改为随结果返回；在 `useCommandPaletteSearch.ts` 增加 active query stale guard，确保陈旧语义请求晚失败不覆盖状态或弹 Toast；运行 `command-filters.test.ts` 与 `CommandPaletteSurfaces.test.tsx` 通过。

## 5. 全门禁与收口验证

- [x] 5.1 运行 `bun run check:static`、`bun run lint`、`bun run typecheck`、受影响 Playwright E2E（`layout-craft-gates.spec.ts`、`a11y-contrast-gates.spec.ts`、`enterprise-agenda.spec.ts`、`control-ui-acceptance.spec.ts`）与 `openspec validate wave2b-visual-typography-and-scheduling-clarity --strict`，确认零死导出、零棘轮回退、零视觉门禁退化。

## Workflow follow-up

- 验收通过并更新受影响的 `docs/ui-baseline/` 截图后，经人工确认执行 `openspec verify` 与 `openspec archive`。
