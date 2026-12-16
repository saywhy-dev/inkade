# Tasks — 第 1 批：信任与连续性轻量修复

对照 [design.md](./design.md) 与 `specs/` 下 4 份增量规格执行。每组改动均同批更新 `packages/i18n` 双语文案与自身测试；零数据库 DDL 改动、零 Sync 协议改动。

## 1. 收件箱归档安全与复用留句（A1、A2、X7）

- [x] 1.1 在 `packages/core` 新增 14 天未更新筛选规则与 `batchTriageDocumentsInputSchema` / 响应契约，并在 `packages/core/src/projections/projections.test.ts` 验证原地归档、严格 336 小时边界、排除已归档/稍后/其他空间与单次批量上限。
- [x] 1.2 在 `apps/server/src/routes/v1/documents.ts` 与 `apps/server/src/services/document/` 新增走 `CommandPipeline` 与 6-mouth Scope Pushdown 的单事务 `POST /api/v1/documents/batch-triage` 端点，注册到 `apps/server/src/mcp/coverage-routes.ts` 并在 `packages/sdk` 暴露类型化方法；补充服务端权限矩阵与原子回滚测试并运行目标 `bun test` 通过。
- [x] 1.3 移除 Web（`useInboxTriageMutations.ts`、`useArchiveClipsMutation.ts`）与 Mobile（`useMobileInboxActions.ts`）归档时的隐式 `researchSpaceId` 迁移与隐式清除未读，独立显式“移至…并归档”动作并拒绝失效/无权目标；更新对应单元与组件测试验证重读空间与未读态不变、单条撤销恢复原态。
- [x] 1.4 在 `apps/web/src/features/inbox/InboxView.tsx` 与 `inbox-filter-rules.ts` 将“14 天未更新”转为可撤销筛选条件，为批量归档与清理已读提供限定当前筛选与已加载页的预览确认（展示真实文档类型、数量、原位置与分页提示，条件变更即作废旧预览）并接入 `batch-triage` 接口；在 `inbox-remediation.test.tsx` 与 `e2e/inbox-clipper-scope.spec.ts` 验证无越界写入。
- [x] 1.5 复用现役 `DocumentTriageState.noteMarkdown` 与 `InboxTriageQuickNoteSection.tsx`，在归档回执中增加可选非阻断的“留一句备忘”入口，并在文档非公开回看面展示可编辑/可清除的保留理由；在 `InboxTriageQuickNoteSection.test.tsx` 验证直接归档不增步、保存失败不重复归档且正文不被污染。

## 2. 今日与高亮直达任务详情及返回恢复（B1、B2）

- [x] 2.1 扩展 `apps/web/src/router.tsx` 的 `tasksSearchSchema` 与 `apps/web/src/features/shell/navigation.ts` 支持 `openTasks({ taskId, commentId })`，迁移今日 3 处入口（`DailyTodayFocusStrip.tsx`、`DailyFocusTasksList.tsx`、`DailyFocusTasksSection.tsx`）及 `LibraryHighlightsMode.tsx` 按稳定 ID 传参，同时保持完成勾选、排期与项目名职责分离；运行 `daily-controls.test.tsx` 验证一次点击命中目标 ID。
- [x] 2.2 调整 `apps/web/src/features/tasks/hooks/useTasksBatchAndKeyboard.ts` 与 `TaskDetailDrawer.tsx`，允许对不在 `visibleOrderedTasks` 中的显式 `selectedTaskId` 执行授权单项加载而不清空筛选，目标失效时提示不可用并返回来源；补充重名任务、筛选外任务、迟到响应与无权目标的组件测试通过。
- [x] 2.3 在 Web 与 Mobile（对齐 `apps/mobile/app/(tabs)/daily.tsx` → `app/tasks.tsx`）保留来源历史状态、日期、滚动锚点、键盘焦点与未提交大纲草稿，处理完成后原行消失时焦点顺延至同组下一行或组标题；在 `e2e/outline-daily-tasks.spec.ts` 验证从历史日编辑草稿进出任务详情零丢失。
- [x] 2.4 在 Web 移动端窄屏今日页补充常驻“全部待办”入口（在当日 0 任务、`DailyTodayFocusStrip` 隐藏时依然可见可达，与原生 `daily.tsx` 对等，不改动 `MobileNavChrome.tsx` 四格底栏）；补充 390px 窄屏零任务日进入待办与返回的组件及 E2E 测试通过。

## 3. 快记动词化与统一回执（C1、C2）

- [x] 3.1 将 `apps/web/src/components/quick-capture/composer-controls.tsx` 及移动端对应入口的 4 种模式更新为结果动词（写文档 / 建待办 / 追加到目标日 / 存剪藏），在输入区附近展示实际目标与可撤销的解析字段，切换模式时保留共同正文并对不可继承附件给出确认；更新 `QuickCaptureDrawer` 单元测试与双语 i18n 键并验证 `bun run check:i18n` 通过。
- [x] 3.2 扩展 `apps/web/src/features/capture/quick-capture-receipt.ts` 与 `use-quick-capture-commit.ts` 覆盖全部 4 种模式，统一可读目标名与直达打开操作；正文已存而部分附件失败时固定目标 ID 仅重试失败附件，连续创建仅在确认保存无异常后清稿；补充在线/断网及附件部分失败单点重试测试并通过。

## 4. 线程空态、移动端提示与三处口径校准（D1、D2、M0）

- [x] 4.1 修正 `apps/web/src/features/threads/thread-projections.ts` 中 `hasActiveFilters` 逻辑（不再将 `askView !== "all"` 计为筛选）并更新 `ThreadsEmptyState.tsx` 区分加载中/失败、首次无线程、无待答清零（可跳运行中）与额外条件筛空（仅清搜索/类型）；补充 `threads-wave3.test.tsx` 等单测通过。
- [x] 4.2 更新 `apps/web/src/features/inbox/InboxQueuePane.tsx` 与双语文案，在移动端/窄屏触控视口移除“按 C 键 / 侧栏加号”桌面指引，仅显示纯触控一致的底部状态；运行对应组件测试与 `bun run check:i18n` 通过。
- [x] 4.3 用固定时钟与可控夹具实查当前构建的 3 处数字口径：① 日程周标题起止日与可见列（`AgendaCalendarKernel.tsx`，含周首日与跨年周）；② 空间页 `SpaceHubHeader.tsx` 的 `documentCount` 与下方列表条数（直属 3 + 子空间 4 + 无关 1）；③ 文档页边批注与右侧检查器的讨论数 vs 消息数（2 讨论各 1 回复）。若是计算缺陷当场修复，若是统计单位不同则显式标注单位并补齐回归测试。

## 5. 集成门禁与交付核验

- [x] 5.1 运行与本批变更相关的 Playwright E2E（含 `inbox-clipper-scope.spec.ts`、`outline-daily-tasks.spec.ts` 及受影响的线程/日程用例），核查中英文与窄屏/桌面核心交互无退化。
- [x] 5.2 在本分支运行 `bun run check:static`、`bun run lint`、`bun run typecheck` 与受影响包测试，确认零死导出、零 i18n 缺键、零类型错误，并运行 `openspec validate fix-workspace-trust-and-continuity --strict` 通过。

## Workflow follow-up

- 实施完成后运行 `openspec verify` 与 `openspec archive`，再在真实日常工作流中使用 1–2 周决定是否推进第 2 批轻甜点（E/F/G1）。
