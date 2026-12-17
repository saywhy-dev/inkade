# Proposal

## Why

Inkade 本体不托管外部 Agent 运行时，当前在 Web 与 Mobile 独立设立 `/threads` 工作台造成“收件箱 vs 线程页”双头割裂、跨端审批与纠偏能力不对等、工程术语（`AdeThreadBinding`/`租约`/`ADE`/`Deep Link`）裸露、点击「查看修订 Diff」无法直达 Diff 对比态、Spaces 协作角标与硬编码 `bindings: []` 脱节（`M4 P0-7`），以及全仓存在 4 套分裂的 `@agent` 体验。基于 Linear + Obsidian/Craft 范式与零兼容原则，必须先迁出共享轻组件再彻底拆除 `/threads` 与冗余 `ConnectAiPage.tsx`，把异步决策收口至 `/inbox`，把过程协作原位寄生至文档 Diff、Inspector 活胶囊、任务评论与今日大纲。

## What Changes

- **先迁后删物理拆除 `/threads` 与 `ConnectAiPage.tsx`（B3 顺序铁律 + B4）**：
  - **Mobile 先迁后删**：先将 `apps/mobile/src/features/threads/{ThreadDiffPreview.tsx,thread-diff-helpers.ts,threads-helpers.ts,useThreadBindingLifecycleActions.ts}` 迁至 `apps/mobile/src/features/inbox/` 或 `apps/mobile/src/components/threads/`（供 `DocumentRevisionDiffView.tsx`、`DocumentAiAdeSheet.tsx`、`InboxPendingRow.tsx`、`inbox-helpers.ts`、`useMobileInboxActions.ts` 消费），再物理删除 `apps/mobile/app/threads.tsx`、`<Stack.Screen name="threads" />` 与 `apps/mobile/src/features/threads/` 剩余文件，并删除 `DocumentAiAdeSheet.tsx` 硬编码旧宿主列表的假 `ade` Tab；
  - **Web 先迁后删**：复用已支持 `variant="stacked"|"inline"` 与 IME 防护的 `apps/web/src/features/agents/ThreadSteeringBar.tsx`（直接废弃随 `features/threads` 删除的重复 `ThreadBindingSteeringPanel`），迁出极轻会话投影工具后物理删除 `apps/web/src/features/threads/**`、`/threads` 路由、`PRIMARY_NAV_ITEM_IDS` / `badgedPrimaryNav` 中的 `"threads"`、`G T` 快捷键、独立 `apps/web/src/pages/ConnectAiPage.tsx`（**仅删入口页，保留**被 `IntegrationsSettings.tsx:18` 复用的 `apps/web/src/pages/connect-ai/*` 至 Phase 4 处理）、`/connect` 重定向路由及 `workspace-commands.ts` 中的 `"connect"`/`G C`；
  - **全仓深链、壳层与 Desktop 归位**：更新 `packages/core/src/deep-link.ts` & `deep-link-format.ts`、`apps/mobile/src/shell/deep-link-mapper.ts`、`apps/desktop/src/desktop.test.ts` 与核验 `apps/desktop/src/bridge.ts:167`（托盘/通知唤醒）、`apps/server/src/verify-e2e.ts:221`，`MobileViewSwitcherDrawer` 跳 `/inbox?tab=digest`，`use-waiting-threads-group` 补齐 `?taskId=` 并以 `/inbox` 兜底，移除 Inbox 7 文件（`InboxDetailPane`/`InboxConflictView`/`InboxBindingOutcomeView`/`InboxBlockingQuestionView`/`InboxBriefingFailedView`/`InboxQueueSection`/`InboxThreadDetail`）的 `onOpenThreads`，同步更新 `EntityContextMenus.tsx`、`route-meta-resolver.ts`、`SidebarNavLink.tsx`、`rules-layout.ts`、`scripts/eslint-plugin-inkade-architecture.test.ts` 及 6 个命中 E2E 用例；
  - **术语全清零**：清扫 `packages/i18n/src/locales/{zh-CN,en-US}/*`，废除 `AdeThreadBinding`/`ADE`/`租约`/`解除绑定`/`Deep Link`，将 4 个结束动作互斥收敛为 **`停止`**（活跃态）与 **`移除记录`**（结束态）。
- **收件箱 `/inbox` 唯一异步决策中心闭环（`M4 P0-8`、`M4-P1-8/10`、`M4-P2-11`、`Agent IA F7`）**：
  - 修复 `InboxView.tsx:465` / `InboxQueueRowItem.tsx:181` 空态「清除筛选」漏清 `filterRules` / `unreadOnly`（`M4 P0-8`）；
  - 补建 Inbox 列表与详情专属结构化骨架（消除双重 `p-2` 错借 `LibraryListSkeleton` 与 `InboxDetailPane` 错借 `TrackChangesSkeleton`）、修正 `InboxClipDetailView` 顶栏左右槽位、收口 3 处 Briefing 卡片裸露英文 `errorMessage`；
  - `/inbox` 待处理桶承接冲突处置（「停止其中一个」+ 直达 Diff）与 Mobile 审批 `options[]` + `adjusted`；动态桶前置 `batchId` 一键整批撤回与 `查看 Diff`；Mobile `TabsStatusBanners.tsx:228` 与 `(tabs)/inbox.tsx:44,52` 全部收口 `/inbox`。
- **文档 Diff + `@agent` 4 合 1 + Inspector 活胶囊 + Spaces 协作真计数 + 今日徽章降噪（`M3 P0-4/5/6`、`M4 P0-7`、`M3-P1-7`、盲区 #1/#2）**：
  - 修复 `DocumentHistoryReviewView`（`M3 P0-4`）：`historyReviewOpen` 接管顶栏收拢正文编辑钮、`<1024px` 折叠左右侧栏、中栏改 `ScrollArea`、修订摘要走 i18n；同步为 `openDocument` 补齐 `reviewDiff: true` 参数（解决 `Agent IA F3`）；
  - 修复 `InspectorActivityTimelineSection.tsx:45-106` 默认 `all` Tab 遗漏 `revisionsPending`/`revisionsError`（`M3 P0-5`）；将文档 Inspector 会话卡片升级为可看步骤、接入复用 `ThreadSteeringBar` 追问、审批与停止的活胶囊；
  - 以 `packages/editor/src/core/agent-mention.ts` 统一 4 套 `@agent` 体验（批注、任务评论、文档讨论、划词笔记），无活跃会话/在线 Bridge 时切为不含 Agent/ADE 的中性占位文案，并清理 `TaskDetailCommentsSection` 失效 `mentionBindingId` 残留；
  - **显式闭环 `M4 P0-7`（B4）**：同步统一 `SpaceHubHeader` `resolveSpaceCollaborationTotal` 与 `SpaceCollaborationTab` 数据源（收敛为真实 `openCommentCount` 或真实渲染活跃外部会话卡片，不再硬编码 `bindings: []` 且移除跳 `/threads` 按钮）；
  - **今日大纲 `Agent` 徽章降噪**：`OutlineMetaPortals.tsx:67-76` 父节点为 `authorType === "agent"` 时子节点默认继承溯源，取消逐行刷屏亮蓝药丸。

### Wave Dependencies & Boundaries

- **前置依赖**：依赖 Phase 0（统一 UI 底盘、稳定 `ScrollArea`、`Button` 区分）与 Phase 1（服务端委派/认领状态机、离线 `bindingId` 降级、`useSessionCapabilities`、`isOperatorReadOnly` 解耦与 3 处 UI `PENDING_THREAD_PREFIX` 清理）。
- **下游阻塞**：Phase 3（任务双轨复用 `ThreadSteeringBar` 与统一 `@agent`）与 Phase 4（设置页将保留下来的 `pages/connect-ai/*` 与排障面板重组为「外部 Agent 与连接」）。
- **禁止越界范围（Non-Goals）**：不删改 `apps/web/src/pages/connect-ai/*` 复用组件（留待 Phase 4），不修改 FullCalendar / SDK 任务乐观更新（Phase 3），不改动后端 MCP 40 工具或 6 口 SQL Scope 护城河，不包含 Phase 5 延后的 `G1/G2/G3` 原生能力。

## Capabilities

### New Capabilities

- （无）

### Modified Capabilities

- `mobile-native-navigation`: 撤销 Web/Mobile `/threads` 入口、导航注册、深链与冗余 `ConnectAiPage.tsx`（先迁出共享组件再删目录），全量清零工程术语并将结束动作互斥收敛为「停止」与「移除记录」。
- `inbox-triage-safety`: 修复收件箱「清除筛选」漏清 `filterRules`/`unreadOnly`，补齐 Inbox 专属列表/详情骨架与顶栏槽位，人话化 Briefing 错误，并承接冲突「停止其中一个」、直达 Diff 与 `batchId` 一键整批撤回。
- `mobile-core-flow-parity`: 移除独立 `threads` 列表页与 `DocumentAiAdeSheet` 假 `ade` Tab，并将 Mobile 审批 `options[]` + `adjusted`、重试、停止与 Diff 回滚统一收口至 `/inbox`。
- `frontend-history-and-navigation-chains`: 修复 `DocumentHistoryReviewView` 顶栏接管、窄屏折叠、中栏滚动、`reviewDiff: true` 路由透传、`Inspector` `all` Tab 加载/错态与活会话胶囊，并同步闭环 Spaces 协作真计数（`M4 P0-7`）。
- `reading-marginalia-continuity`: 以 `agent-mention.ts` 统一 4 套 `@agent` 触发与中性无会话占位文案、清理任务评论失效 `mentionBindingId` 残留，并实现今日大纲父子 `Agent` 徽章继承降噪。
- `streamlined-quality-gates`: 核验删除 `features/threads/` 后 `scripts/check-coverage-ratchet.ts`（`apps/mobile/app/`、`apps/mobile/src/`、`apps/web/src/features/` 与 `requireInstrumentedFiles`）、`scripts/run-mutation-tests.ts`、`check:knip` (`deadExports: 0`) 与 6 个命中 E2E 用例全绿。

## Impact

- **受影响代码**：`packages/core/src/{preferences,deep-link,deep-link-format}.ts`、`packages/i18n/src/locales/{zh-CN,en-US}/*`、`packages/editor/src/{core/agent-mention,outline/outline-editor/OutlineMetaPortals}.ts*`、`apps/desktop/src/{bridge,desktop.test}.ts`、`apps/server/src/verify-e2e.ts`、`apps/web/src/{features/threads/**,pages/ConnectAiPage.tsx,router/*,components/shell/*,components/top-header/*,components/command-palette/*,features/inbox/*,features/docs/*,features/spaces/*,features/tasks/components/TaskDetailCommentsSection.tsx}`、`apps/mobile/{app/threads.tsx,app/_layout.tsx,app/(tabs)/inbox.tsx,src/features/threads/**,src/features/inbox/*,src/editor/*,src/shell/deep-link-mapper.ts}`。
- **受影响门禁**：`scripts/check-coverage-ratchet.ts`、`scripts/run-mutation-tests.ts`、`scripts/eslint-plugins/architecture/rules-layout.ts`、`check:static`、`check:knip`、`check:i18n`、`check:ratchet-lock`、`check:artifacts`、`lint`、`typecheck`、`test` 及 6 个 Playwright E2E specs。
