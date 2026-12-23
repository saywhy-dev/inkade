# Design — 第 1 批：信任与连续性轻量修复

## Context

动机和完整分期策略见 [proposal.md](./proposal.md) 与 [工作区信任与连续性改造路线图](../../../../docs/archive/WORKSPACE-TRUST-CONTINUITY-ROADMAP.md)。本设计基点为 `main@bd4772ac`。

仓库正在并行推进 Foundation V3（`V3.2` Open Objects & Blob Decoupling、`V3.3` Sync V3 + `ObjectQueryAST`、`V3.4a` Headless SDK、`V3.4b` Web SQLite、`V3.5` `@inkade/editor-host`）。因此本批次严格限定在**“零数据库 DDL 改动、零 Sync 协议升级、零移动端编辑器抽包区域改动”**的轻量边界内，专注交付 6 个现已核实的 S3/S2 体验硬伤修复。

## Goals / Non-Goals

**Goals:**
- 用最小侵入方式根除收件箱隐式搬运、无视筛选批量清理、任务点击断链、快记语义混乱、线程空态误报与三处统计口径歧义。
- 复用现役基础设施（`CommandPipeline`、6-mouth Scope Pushdown、`DocumentTriageState.noteMarkdown`、`InboxTriageQuickNoteSection`、`TaskDetailDrawer`、`quick-capture-receipt.ts`），不新增任何表、字段或平行组件。
- 保持单批次可在独立干净分支内完成、通过自动化门禁并直接归档。

**Non-Goals:**
- 不改 `packages/db/drizzle/0000_enterprise_kernel.sql` 与 Sync V2 线协议；离线 5 态批量 Saga 留待 V3.3 + V3.4a。
- 不修改 `apps/web/src/features/mobile-editor/**`（避免与 V3.5 搬家冲突）。
- 不做 M3 全站 12 屏视觉重构，不做 E/F/G/X1–X6，不把真人盲测招募绑进 OpenSpec 阻塞任务。

## Decisions

### D1 · 收件箱原地归档 + 服务端单事务批量 Triage（替代客户端 5 态 Saga）
- **现状核实**：`packages/core/src/projections/inbox-rules.ts:48` 已原生通过 `doc.triage?.archived === true` 判断退出队列，但 Web 侧 `apps/web/src/features/inbox/useArchiveClipsMutation.ts:25` 与 `useInboxTriageMutations.ts:102,254` 仍强制把 `doc.spaceId === inboxSpaceId` 改写为 `researchSpaceId`，Mobile 侧 `apps/mobile/src/features/inbox/useMobileInboxActions.ts:79` 则在归档时顺带清空 `markedUnread: false`。同时 `InboxView.tsx:292` 从全量 `unifiedItems` 计算 14 天陈旧项并用 `for` 循环逐条发请求。
- **决策**：
  1. 去掉所有端归档时的隐式 `researchSpaceId` 改写与隐式 `markedUnread: false`，归档只提交 `triage: { archived: true }`；保留显式“移至…并归档”动作，在服务端同一次更新内验证目标空间可写性。
  2. 将“14 天未更新”移入 `inbox-filter-rules.ts` 作为可开关筛选条件（基于当前时刻严格 `< nowMs - 14 * 24 * 3600 * 1000`）。
  3. 在 `apps/server/src/routes/v1/documents.ts` 与 `apps/server/src/services/document/` 新增 `POST /api/v1/documents/batch-triage`（走 `CommandPipeline`，`prepare` 阶段批量执行 6-mouth Scope Pushdown 与目标空间可写性鉴权，`commit` 阶段在单个短事务中完成整批更新，`PostCommitQueue` 统一失效缓存与推送通知），替代前端 `for` 循环。离线模式下若处于排队态则显式提示“已排队等待同步”，不在本批次手搓客户端 5 态对账 Saga。
- **备选方案及放弃原因**：在 Dexie + Sync V2 上自研客户端 5 态持久化操作清单与断点恢复（原 A3），实现复杂且很快会被 V3.3/V3.4a/V3.4b 覆盖重写。

### D2 · 零改表复用 `triage.noteMarkdown` 实现“给未来留一句”（X7）
- **现状核实**：`packages/core/src/types/document.ts:46` 的 `DocumentTriageState` 已包含 `noteMarkdown?: string | null`，且 `apps/web/src/features/inbox/InboxTriageQuickNoteSection.tsx` 与 `useInboxReviewMutations.ts:83` 已完整跑通读写与同步。
- **决策**：不在 `core` 或 DB 新建 `retentionReason` 字段，直接复用 `triage.noteMarkdown`。归档成功后，在回执/Toast 中提供一个非阻断的“留一句备忘”轻量弹层或展开入口，直接调用现有 `saveTriageNoteMutation`；在文档详情/知识库回看区（仅非公开分享面）展示已有 `triage.noteMarkdown` 并支持编辑或清空。

### D3 · 任务按稳定 `taskId` 直达与筛选外单项兜底加载
- **现状核实**：`DailyTodayFocusStrip.tsx:67`、`DailyFocusTasksList.tsx:198`、`DailyFocusTasksSection.tsx:77` 和 `LibraryHighlightsMode.tsx:249` 均未传 `taskId`；`apps/web/src/features/shell/navigation.ts:72` 的 `openTasks()` 不接受参数；且 `apps/web/src/features/tasks/hooks/useTasksBatchAndKeyboard.ts:193` 会将不在 `visibleOrderedTasks` 中的 `selectedTaskId` 强行置空为 `null`。
- **决策**：
  1. 在 `tasksSearchSchema`（`router.tsx`）和 `navigation.ts` 扩展 `openTasks(options?: { taskId?: TaskId; commentId?: EntityCommentId })`，原生端对齐 `apps/mobile/app/(tabs)/daily.tsx` → `app/tasks.tsx` 的已有 `taskId` 传参。
  2. 解除 `useTasksBatchAndKeyboard.ts:193` 对显式直达 `selectedTaskId` 的误清空：当 `selectedTaskId` 不在当前 `visibleOrderedTasks` 时，保持 `selectedTaskId` 并允许 `TaskDetailDrawer` 通过按 ID 的单条授权查询加载详情，不清空列表筛选；若服务端返回 404/403 则展示明确的不可用提示并提供返回操作。
  3. 从今日页打开任务时优先在桌面侧原地打开共用 `TaskDetailDrawer`（或通过路由历史状态保存 `date`、`collapsedNodeIds`、滚动锚点与未提交大纲草稿引用），避免整页卸载导致草稿丢失。
  4. 在 Web 移动端窄屏今日页头部或动作区补充常驻“全部待办”入口（调用 `navigation.openTasks()`），解决当日零任务时 `DailyTodayFocusStrip` 返回 `null` 导致窄屏缺少快捷入口的问题，与原生 `apps/mobile/app/(tabs)/daily.tsx:129` 保持对等，同时维持 `MobileNavChrome.tsx` 底部 4 格主导航不变。

### D4 · 快记动词化与回执契约扩展
- **现状核实**：`apps/web/src/components/quick-capture/composer-controls.tsx:50` 混用名词/时间/动词；`apps/web/src/features/capture/quick-capture-receipt.ts:34` 已封装文档的离线、部分附件失败与打开链接回执，但尚未覆盖 task / daily / clip 全部模式。
- **决策**：保持 4 种底层提交语义不变（`inbox` 仍写 `kind: clip`），将 UI 标签与主按钮改为结果动词并就近显式展示落点；扩展 `QuickCaptureReceiptInput` 支持 `document | task | daily_outline | clip` 四种目标类型，在正文已持久化但部分附件失败时固定目标 ID 与失败附件列表，使重试仅上传失败项，不重走新建正文分支。

### D5 · 线程空态分层与三处数字口径核实策略
- **决策**：
  1. 修改 `apps/web/src/features/threads/thread-projections.ts:182`，将 `hasActiveFilters` 收紧为 `kindFilter !== "all" || searchText.trim().length > 0`，不再把 `askView !== "all"` 算作筛选条件；在 `ThreadsEmptyState.tsx` 显式区分 `loading / error / no_threads_yet / queue_clear / filtered_empty` 五种视图态。
  2. `apps/web/src/features/inbox/InboxQueuePane.tsx:258` 按设备/断点拆开桌面快捷键提示与移动端纯“已到底”提示，更新 `packages/i18n` 双语键。
  3. 针对日程周标题（`AgendaCalendarKernel.tsx` / `agenda-projection`）、空间主页文档数（`SpaceHubHeader.tsx:114`）与长文批注数（页边 vs Inspector），先通过单测/组件测试在当前 `bd4772ac` 构建上核实实际行为，再决定是修正计算 Bug 还是统一标注单位（如“直属 X · 含子空间 Y”、“N 个讨论 · M 条消息”）。

## Risks / Trade-offs

- [收件箱归档不再自动移入 Research，既有单测或习惯改变] → 按项目零兼容原则一次性迁移调用方、i18n 提示文案与对应测试，不保留旧行为开关；在显式“移至并归档”菜单中将常用空间置前方便归类。
- [单事务批量 `batch-triage` 遇到单条权限或版本失败] → 在 `prepare` 阶段完成整批鉴权与合法性检查，明确返回失败条目标识与原因，避免前端出现半成功脏状态；超过批量上限（如单次最多 100 条）在 schema 层拒绝。
- [筛选外任务直达打开 `TaskDetailDrawer` 可能导致键盘上下键游标困惑] → 键盘游标继续基于 `visibleOrderedTasks`，仅抽屉展示绑定显式 `selectedTaskId`；关闭抽屉后平滑恢复来源焦点。

## Migration Plan

1. 零数据库迁移，无需重建 `0000_enterprise_kernel.sql`。
2. 服务端新增 `POST /api/v1/documents/batch-triage` 路由需同步注册至 `apps/server/src/mcp/coverage-routes.ts`（确保路由覆盖率门禁通过），并补齐权限矩阵测试。
3. 所有文案改动同步更新 `packages/i18n/src/locales/{zh-CN,en-US}/`，运行 `bun run check:i18n`、`bun run check:static`、`bun run lint`、`bun run typecheck` 及受影响的单元与 Playwright E2E 测试。
