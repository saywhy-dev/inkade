# Tasks — 包 A：线程降格与原生移动端升维

对照 [design.md](./design.md) 与 `specs/` 下 3 份规格执行。严守红队约束：零服务端改动、零 DB DDL 改动、不为任务新增 `pinned`、`apps/mobile/app/**` 路由壳 `<= 220` 行、不删 `/threads` 路由。

## 1. 原生底栏扶正 `tasks` 与异常提醒承接（A1、A2）

- [x] 1.1 在 `apps/mobile/src/features/inbox/inbox-helpers.ts` 与 `TabsStatusBanners.tsx` 扩展统计 `failed`、等待输入与待决绑定，接入原生收件箱角标与顶部状态横幅（支持直达次级线程或异常项）；补充单测验证失败绑定不再零提醒。
- [x] 1.2 更新 `apps/mobile/src/shell/{tab-fab-visibility,floating-tab-bar-motion,FloatingCapsuleTabBar,deep-link-mapper}` 与双语 i18n（`zh-CN`/`en-US` `mobile.tabs.tasks` + `i18n-keys.ts`），将原生 4 格主导航升级为 `daily / tasks / inbox / library`，显式在 `tasks` 放行悬浮 `+ 快记`，新增 `app/(tabs)/tasks.tsx`（去“返回资料库”壳，严守 `<= 220L`）、将 `app/tasks.tsx` 收敛为深链重定向壳、`threads` 迁至次级路由 `app/threads.tsx`。
- [x] 1.3 更新受影响的原生导航与深链测试（`native-intent.test.ts`、`mobile-core.test.ts`、`tabs-screens.test.tsx`、`tabs-capture-fab.test.tsx`、`e2e/mobile/android-smoke.ts`），并运行目标 `bun test`、`bun run check:i18n` 与 `bun run check:health:strict` 通过。

## 2. 原生任务快捷操作 Bottom Sheet 化（A3）

- [x] 2.1 从 `apps/mobile/src/features/tasks/TaskDetailMetaSection.tsx` 抽离可复用的状态 chip 组，结合 `MobileAgendaQuickSheet.tsx` 与既有 `useMobileTaskActions.ts` 构建单层底部快捷面板（一键改状态、改常用排期且不动 `dueDate`、带撤销提示；不新增 `pinned`、不嵌套双层 `MobileBottomSheet`）。
- [x] 2.2 在 `TaskListRowItem.tsx` 接入显式入口与长按唤起底部面板，验证手势仲裁不与 `MobileRow` 左右滑或 `MobileAgendaTimeline` 横向翻日冲突；运行 `mobile-task-detail.test.tsx`、`MobileAgendaView.test.tsx`、`MobileAgendaScreen.test.tsx` 与 `task-polish.test.ts` 通过。

## 3. 事后文档 Diff 闭环强化（A4）

- [x] 3.1 修改 `apps/web/src/features/docs/useDocumentUiAndShortcuts.ts`，取消打开文档后 `silentAckDelayMs` 自动清除 `unreadAgentUpdate` 的定时器，确保审阅条直至用户显式查看 Diff、标为已阅或一键回滚才消退；更新相关文档审阅单测与 `e2e/agent-control-plane.spec.ts` 并验证通过。
- [x] 3.2 在原生移动端文档修订入口（既有 `doc-more-revisions-btn` 路径）复用 `ThreadDiffPreview.tsx` 与 `thread-diff-helpers.ts`（`computeRevisionDiff`）补齐行内 Diff 对比、显式标已阅与一键回滚（调用 SDK 现役 `restoreRevision` / `rollbackBatch`），更新双语文案并运行 `apps/mobile/app/__tests__/modal-and-detail-screens.test.tsx` 与 `apps/mobile/src/features/threads/` 测试通过。

## 4. 线程详情 G1 只读瘦身与全门禁收口（G1）

- [x] 4.1 重排 `apps/web/src/features/threads/{ThreadBindingCardParts,ThreadBindingProperties}.tsx` 与对应移动端线程详情首屏层级：优先显示来源对象标题、进展/结果摘要与原宿主跳回入口，将外部线程 ID、节点 ID、工作目录与原始时间戳默认折叠进“运行详情”，保留 `/threads` 路由及 Web 侧栏既有 badge-gated 规则；运行 `ThreadBindingCard.test.tsx`、`threads-wave3.test.tsx` 与 `workspace-commands.test.ts` 通过。
- [x] 4.2 运行全量门禁：`bun run check:static`、`bun run lint`、`bun run typecheck`、`bun run verify:mobile-editor`、受影响 Playwright E2E（含 `e2e/layout-craft-gates.spec.ts`、`e2e/agent-control-plane.spec.ts`）与 `openspec validate wave2a-thread-demotion-and-mobile-native-ux --strict`，确认零死导出、零 220L 越界、零棘轮回退。

## Workflow follow-up

- 验收通过并经人工确认后再执行 `openspec verify` 与 `openspec archive`。
