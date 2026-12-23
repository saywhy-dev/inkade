# Design — 包 A：线程降格与原生移动端升维

## Context

背景与端分层定调见 [proposal.md](./proposal.md) 与 [路线图 v2](../../../../docs/archive/WORKSPACE-TRUST-CONTINUITY-ROADMAP.md)。本设计完全基于源码红队审计（独立只读审计）核实的现役代码现状，**零服务端改动、零 DB DDL 改动、零 Sync 协议改动**，不依赖主分支 V3.2 合入。

## Goals / Non-Goals

**Goals:**
- 确立原生移动端 4 格主导航（`daily / tasks / inbox / library`）与悬浮 `+ 快记` 保活，且不丢失失败/阻塞 Agent 任务提醒。
- 复用现役原生 Bottom Sheet 与状态/动作 hook，实现单手改状态/排期而无手势冲突。
- 打通“事后文档 Diff + 一键回滚”的 Web 显式确认与 Mobile 补齐，完成线程页 G1 首屏减噪。

**Non-Goals:**
- **不为任务新增 `pinned` 字段**（`TaskRecord` 无 `pinned`，红队 C4 实证）；不做原计划 T4 的“指定插到某列第 N 张卡之前”二级排序菜单。
- **不删除 `/threads` 路由本身**（保留作次级运行记录页，避免破坏 6 套既有 E2E 与 `workspace-commands.test.ts:21-24`）。
- 不修改 `apps/web/src/features/mobile-editor/**`（留给 V3.5 拆包后在第 3 轮精修），不对 Web 手机窄屏额外做原生级微交互投入。

## Decisions

### D1 · 原生底栏 `threads -> tasks` 与异常提醒承接
- **红队实证雷区（C2/C3）**：
  1. `apps/mobile/src/features/inbox/inbox-helpers.ts:49-55`（Inbox 角标）与 `:63-74`（`countWaitingThreads`）目前均**未统计 `failed` 绑定**；
  2. `apps/mobile/src/shell/tab-fab-visibility.ts:15-31,96-121` 无 `tasks` 枚举且仅对 `inbox`/`library` 返回 FAB 可见；
  3. `apps/mobile/app/tasks.tsx:36-58` 是 detail 壳（带返回资料库按钮），且 `AGENTS.md` 硬约束 `apps/mobile/app/**` 路由壳 `<= 220` 行。
- **决策**：
  1. 将 `MobileTabKey` 调整为 `"daily" | "tasks" | "inbox" | "library"`，同步更新 `TAB_ROUTES`（`app/(tabs)/_layout.tsx:27-35`）、`FloatingCapsuleTabBar.tsx:46-72,228-235`、`floating-tab-bar-motion.ts:9-21`、`tab-fab-visibility.ts`（显式让 `tasks` 显示悬浮 `+ 快记`）与双语 i18n（`packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts` + `apps/mobile/src/components/native/i18n-keys.ts`）。
  2. 新增 `app/(tabs)/tasks.tsx` 承载无返回按钮的主标签视图（逻辑抽入 `src/features/tasks/`，确保路由壳远低于 `<= 220L` 墙）；原 `app/tasks.tsx` 保留为轻量深链兼容重定向壳，原 `app/(tabs)/threads.tsx` 迁至次级路由 `app/threads.tsx` 并更新 `deep-link-mapper.ts:69-75,106-108,160-181`。
  3. 在 `inbox-helpers.ts` 扩展统计 `failed` 与 `waiting_input` / `pendingApproval` 绑定，经 `TabsStatusBanners.tsx` 顶部状态条与收件箱角标联合承接（点击直达 `/threads` 或收件箱异常项），彻底杜绝删除 `threadsBadge` 后的漏报。

### D2 · 原生任务快捷 Bottom Sheet 复用策略（避错 `TaskDetailStateSheet`）
- **红队实证（C5/C6）**：`TaskDetailStateSheet.tsx:82-121` 是 loading/offline/forbidden/not_found/error 终态页，不是状态切换页；真正可复用的是 `MobileAgendaQuickSheet.tsx:136-252`（half detent）与 `TaskDetailMetaSection.tsx:60-76` 的状态 chip 组，以及 `useMobileTaskActions.ts:36-283` 现成的 `updateTaskStatus` / `rescheduleTask` + Undo Toast。
- **决策**：
  1. 从 `TaskDetailMetaSection.tsx` 抽离独立的 `TaskStatusChipsRow` 供详情页与快捷面板共用；扩展 `MobileAgendaQuickSheet`（或在其旁构建共享的 `MobileTaskQuickActionSheet`）支持一键切换状态与排期（今天/明天/下周/移回待排，不动 `dueDate`）。
  2. 入口优先挂在 `TaskListRowItem.tsx` 的显式轻触操作位与 `onLongPress`；严格遵循单层 `MobileBottomSheet`（禁止嵌套双层 `Modal` / `GestureHandlerRootView`），并通过手势测试确认不与 `MobileRow` 左右滑或 `MobileAgendaTimeline` 横向翻日 `PanResponder` 冲突。

### D3 · 事后文档 Diff 闭环（Web 去自动已读 + Mobile 复用 `ThreadDiffPreview`）
- **红队实证（C7）**：Web 侧 `DocumentReviewPanels.tsx:119-193`、`DocumentHistoryReviewView.tsx` 与服务端 `audit-rollback`、`packages/sdk/src/resources/documents.ts` 均已完备，但 `apps/web/src/features/docs/useDocumentUiAndShortcuts.ts:136-145` 的 `silentAckDelayMs` 会在打开文档后静默清掉 `unreadAgentUpdate`。移动端文档页已有 `doc-more-revisions-btn` 锚点但缺失 Diff 预览与回滚动作，而 `apps/mobile/src/features/threads/ThreadDiffPreview.tsx:75-189` 与 `thread-diff-helpers.ts:164-198`（`computeRevisionDiff` / `buildInlineReviewModel`）已经现成。
- **决策**：
  1. 移除或停用 `useDocumentUiAndShortcuts.ts:136-145` 在打开文档后自动清除 `unreadAgentUpdate` 的定时器，确保未读审阅条直到用户显式点击查看 Diff、标为已阅或一键回滚才消失。
  2. 在原生移动端文档修订视图复用 `computeRevisionDiff` / `ThreadDiffPreview` 渲染行内 Diff，接入 SDK 既有 `restoreRevision` / `rollbackBatch` 与 `markAgentUpdateRead`（零服务端改动）。

### D4 · 线程降格与 G1 首屏瘦身
- 保留 `/threads` 路由与 Web 侧栏既有 badge-gated 默认隐藏行为（`SidebarPrimaryNavSection.tsx`，兼容 `e2e/layout-craft-gates.spec.ts:998-1047` 与 `workspace-commands.test.ts:21-24`），同时确保正文/大纲继续通过 `packages/editor/src/core/AdeThreadChip.tsx` 提供静默行内溯源。
- 改造 `ThreadBindingCardParts.tsx:106-110,360-365` 与 `ThreadBindingProperties.tsx:91-102`：首屏优先渲染来源标题、状态摘要与原宿主深链，将外部线程 ID、节点标识、工作目录与原始时间戳折叠进可展开的“运行详情”。

## Risks / Trade-offs

- [原生换 Tab 牵动既有深链测试与 Android 冒烟脚本 `e2e/mobile/android-smoke.ts:207`] → 同批同步更新 `native-intent.test.ts`、`mobile-core.test.ts`、`tabs-screens.test.tsx` 与 `android-smoke.ts`，并保留 `app/tasks.tsx` 重定向兜底。
- [取消 Web `silentAckDelayMs` 自动清未读可能影响依赖旧行为的 `agent-control-plane.spec.ts`] → 同批核查并更新相关测试断言为“显式点击标为已阅或回滚后清除”。
- [原生 `app/(tabs)/` 路由文件接近 220L 上限] → 保持路由壳仅做参数解析与组合，业务逻辑一律放 `apps/mobile/src/features/`，以 `bun run check:health:strict` 硬校验。

## Migration Plan

1. 零 DB 迁移、零后端发布依赖，可在第 1 批合入后立即在独立分支启动。
2. 建议按 `A1（原生底栏与提醒承接）→ A2（原生快捷 Bottom Sheet）→ A3（Web 去自动已读 + 原生 Diff/回滚）→ A4（线程 G1 瘦身）→ A5（全门禁）` 顺序推进，每步自包含测试。
