# Inkade Web/Mobile UI/UX 与 Agent 信息架构统一执行总计划（v2 · 评审修订版）

> **状态**：**v2（已吸收独立对抗式 Review `@thread:thr_h586hjjin3` 全部 5 Blocker / 4 Major / 3 Minor 修订，零阻塞、可分波次落地）**  
> **编制日期**：2026-12-17  
> **合并来源（SSOT 基线）**：
> - 横向全仓 UI/UX 审计（95 项：15 实机截图 + 5 模块 73 项扩散 + 7 项高阶盲区 + 8 处拖拽线盘点）：[`docs/UI-UX-AUDIT-2026-12-17.md`](./UI-UX-AUDIT-2026-12-17.md)
> - 纵向 Agent / 线程大减法战略（8 项结构性缺陷，Linear + Obsidian/Craft 范式）：[`docs/AGENT-AND-THREADS-IA-STRATEGY-BASELINE.md`](./AGENT-AND-THREADS-IA-STRATEGY-BASELINE.md)
> - 对抗式 Review 记录：`@thread:thr_h586hjjin3`（`antigravity-pro · gemini-4-hydrogen · xhigh`）
> - **前置工作树清洁要求**：当前工作树已有 2 组已完成验证但未提交的独立修复（错误边界一键激活待更新 SW、Token 模式 403 静音）及基线文档，另有原始存在的 `openspec/changes/mobile-v2-3-full-redesign/*` 删除项。**Phase 0 开工前须先将既有 2 组独立修复单独 commit（绝不触碰无关 `openspec/` 删除项）**。

---

## 一、合流原则与范围裁剪（含评审纠偏）

### 1.1 五条不可妥协的统一红线

1. **零兼容、一次性迁移（`AGENTS.md` 硬约束）**：拆除 `/threads`、`ConnectAiPage.tsx`、`/connect` 重定向、私有 `BoardDropIndicatorLine` 等时不留兼容桥或旧路由；先迁出被跨模块复用的共享文件，再删除原目录，并同步刷新所有调用方、深链、门禁与 E2E。
2. **协议契约真值优先于前端减法**：区分“UI 私造无 Wake 占位”与“后端 `PENDING_THREAD_PREFIX` CAS 原子协议”；保留后端 40 个 MCP 工具、6 口 SQL Scope、Wake V2 与 `batchId` 回滚，不破坏既有后端并发契约。
3. **不击穿 `@ctrl-ui/react` 与 10 套皮肤底盘**：保留 `Button` `data-variant="surface"` 皮肤钩子与 `controls-hygiene.test.ts` 契约、`ScrollArea` 分级防横向死白、`Solar` 图标去 `24px` 回退而不注入内联 `style` 反杀 Tailwind。
4. **宿主边界、零 AI 净化与诚实闭环**：不托管外部 Agent 运行时，撤掉独立 `/threads`；无在线宿主/活跃会话时不出现误导性的 Agent/ADE 提示；移除拿人类 `whoami` 伪造的外部 Agent 权限盾牌（同时独立保留操作者只读门控 `isOperatorReadOnly`）。
5. **波次小切面、逐波验收合入**：每波单一风险模型，每波独立通过对应静态/单测/变异/E2E/双端构建门禁后合入 `main`。

### 1.2 范围裁剪：免返工 6 项 + 显式延后项（已按 B4 / M4 修订）

采纳大减法后，以下 **6 项原审计内容直接随物理拆除或重组归零**（禁止提前打补丁）：

| # | 原来源 | 原待修内容 | 修订后处置 |
| :-: | :--- | :--- | :--- |
| 1 | `M4 P0-9`（Threads 半边） | `ThreadsView.tsx:197-205` `max-w-[960px]` 包在滚动层外 | 随 `/threads` 物理拆除归零（仅在 Phase 3 修 Library 全宽列表） |
| 2 | `M4 P1-5` | `ThreadsView` 顶栏计数与 `askView` 重置不同步 | 随 `/threads` 物理拆除归零 |
| 3 | `M4 P1-8`（Threads 半边） | `ThreadsConflictList` 假空态与桌面详情用 `<Empty>` 替代骨架 | 随 `/threads` 删除；冲突迁入 `/inbox` 时一次按规范骨架与错态实现 |
| 4 | `M4 P1-7 / P2-11`（Threads） | `ThreadsMasterPane` 滚条与工具栏尺寸差 | 随 `/threads` 物理拆除归零 |
| 5 | `M5 P2-3`（ConnectAi 入口） | 独立 `ConnectAiPage.tsx` 滚条修补 | **仅删除 `apps/web/src/pages/ConnectAiPage.tsx`**；**保留**被 `IntegrationsSettings.tsx:18` 复用的 `pages/connect-ai/*`（含 `ContextPackPreviewPanel.tsx`）待 Phase 4 设置重组一并处理 |
| 6 | `Agent IA F6` | 收件箱跳转 `/threads` 丢失 `selectedId` | 审批与冲突留在 `/inbox` 闭环，该跳转本身移除 |

> **评审纠偏（B4）**：原 `M4 P0-7`（Spaces 协作角标 `activeThreadCount + openCommentCount` 与 `SpaceCollaborationTab` 硬编码 `bindings: []` 脱节）**移出免返工清单，保留在 Phase 2 显式闭环**——必须二选一真正修齐：① 将 `SpaceHubHeader` 协作 Tab 角标同步收敛为仅计 `openCommentCount`（`SpaceOverviewDrawer` 保留统计）；或 ② 在 `SpaceCollaborationTab` 原位注入真实 `bindings` 活跃外部会话卡片（不再硬编码 `bindings: []`）。  
> **显式延后至 Phase 5（Post-IA，不纳入本次 Phase 0–4，M4）**：[`PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md`](./PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md) 中的 3 项新增通用原生能力 **G1（批量划词批注导出/派发）、G2（多文档闭卷综合）、G3（语音骨架融合）** 延后至本总计划 Phase 0–4 全部落地后独立规划。

### 1.3 四条跨文档合流交汇线（联合设计准则）

| 交汇线 | 横向 UI/UX + 纵向 IA 合并落点 | 归属波次 |
| :--- | :--- | :-: |
| **A. 后端契约与会话能力真值** | `delegation` ↔ `claim`/`updateBinding`/`Sync V3` 原子状态机闭环 + 分层清理 UI 3 处 `thr_pending_*` 假派发 + 修 `suggestionMode` 丢失 + `created_by_token_id`（进 `PROTECTED_SYNC_FIELDS`）+ 统一会话能力 Hook（解耦 `isOperatorReadOnly` 与假权限盾牌） | **Phase 1** |
| **B. `/threads` 大减法 + `/inbox` 唯一决策中心** | 先迁出 Mobile/Web 共享组件，再零兼容删除 `/threads` 与全仓深链/入口；`/inbox` 修清筛选 P0 + 专属骨架 + Briefing 错态，同步承接冲突处置、`batchId` 一键撤回与 Mobile 审批 `options[]`/`adjusted` | **Phase 2** |
| **C. 文档 Diff + `@agent` 4 合 1 + Inspector 活胶囊** | 修 `DocumentHistoryReviewView`（P0 顶栏接管 + 窄屏折叠 + 中文修订摘要）并打通 `openDocument(id, { reviewDiff: true })`；以 `agent-mention.ts` 统一 4 套 `@agent`（含离线/失效 `bindingId` 降级防 409 死信）；Inspector 升级活胶囊 + 修 `all` Tab 错态；今日大纲父子继承降噪 `Agent` 徽章 | **Phase 2** |
| **D. 设置页重组 + 权限/错态壳 + 错误人话化** | 重组「外部 Agent 与连接 / 采集与导入 / 语义检索与内置智能」；全量套上共享 `pending / isError / 能力门控` 壳（修 12 处假空态）；20+ 处原始英文报错统一走 `resolveUserFacingError` 并把 `SyncStatusPill` 去队列术语化 | **Phase 4** |

---

## 二、5 波次统一实施路线图（Phase 0 → Phase 4，逐波可独立合入）

> **调优理由**：原 Phase 1 混合了 DB/状态机契约、跨端路由大拆除、收件箱/Diff 重构与 FullCalendar/Tasks 复杂交互四类不同风险模型。现按独立风险边界拆为 **5 个独立可合入波次**，每波 1.5–3 天、单一验收目标。

---

### Phase 0 — 前置清理 + `@inkade/ui` 底盘拉齐 + 全仓「两头尖尖」拖拽原语
> **预计工作量**：1.5–2 天 | **风险等级**：低 | **目标**：与 Agent IA 0% 冲突，一次解除全仓 ~40% 跨模块症状

1. **前置独立 Commit**：提交当前工作树已验证的 SW 错误边界一键激活与 Token 403 静音修复（不动无关 `openspec/`）。
2. **浮层与 Portal 契约修复**（图 3、`M1-P1-1/2`、`M1-P2-2`、`M3-P1-10`）：
   - `inkade-menu.tsx`：`MenuSubPopup` 默认 `side="inline-end"`、`align="start"`（同步修复文档菜单与 `DragHandleActionMenu`）；`MenuPopup` 默认对齐统一为 `align="start"`、`sideOffset=6`（与 `collisionPadding=12` 配套防右探）。
   - `preview-card.tsx`、`autocomplete.tsx`：补齐 `side`/`collisionPadding`/`collisionBoundary`/`collisionAvoidance` 透传。
   - `overlay-scope.tsx` + 5 类浮层适配器：统一下发 `DEFAULT_COLLISION_PADDING = 12`；`inkade-tooltip.tsx:124` 改用标准 `portalProps`；受控无 Trigger 弹窗补显式 `anchor` 或外层 `InkadePaperScopeProvider`。
3. **按钮、空态、输入框与标签视觉契约修复（已按 B2 修订）**（图 6 根因、`M1-P1-8`、`M1-P2-1/3/4`）：
   - **`Button` 保全 `data-variant="surface"` 底盘协议**：不改动 `VARIANT_MAP` 输出的 `data-variant="surface"`（保护 `controls-hygiene.test.ts:46` 与全部 10 套皮肤），在 `inkade-button.tsx` 增加 `data-inkade-variant="outline" | "secondary"` 差分视觉 token：`outline` 为透明底 + `border-border` 清晰描边、`secondary` 为实填充底 + 弱描边，同步核验 10 套皮肤（含 `linear`）的 `aria-pressed`/选中对比。
   - `inkade-empty.tsx` & `EmptyState.tsx`：重写互斥变体映射，`surface="dashed"` 不覆盖 `density="compact"` 的 `py-6`。
   - `tag-pill.tsx:140-153`：修复 `neutral + active + clickable` 叠加 `hover:bg-muted` 反白，改为加深三元态。
   - `inkade-dialog.tsx` / `inkade-card.tsx` / `inkade-input.tsx` / `scrub-input.tsx` / `WorkspacePaginationFooter.tsx`：清理 `DialogPopup` 冗余 `top-[12vh]`/重复 `overflow-y-auto`/失效 `bare` 契约；收紧 `Card(surface="embedded")` padding；清零 `InputGroup` 内层重复 `padding-inline`；`ScrubInput` 保留 `data-inkade-field="surface"`；分页底栏补 `py-2`。
4. **滚动条安全槽位分级开启（已按 B2 修订）**（图 1、`M1-P1-3/4`、`M2-P2-16`、`M3-P2-3`、`M4-P1-7`、`M5-P2-3`）：
   - 为避免 `@ctrl-ui/react` `ScrollArea` 未传 `lockAxis="x"` 时底部出现 8px 横向死白，及避免 Clipper/窄 Select 过度挤占：
     - `inkade-scroll-area.tsx` 仅在纯垂直场景（`lockAxis="x"` 或显式开启）启用 `scrollbarGutter="stable"`，并批量为全仓纯垂直滚动容器（`DailyMainCanvas`、`WorkspaceLayout`、`WorkspaceSidebar`、`RightRailManager`、`MasterListPane`、`InboxQueuePane`、`LibraryListMode`、`DocumentInspectorPanel`、`SelectPopoverList`、`TasksSavedViewsControl`、`SettingsLayout`、`TrashPage`、`PublicSiteViews` 等）补齐 `lockAxis="x"` + `scrollbarGutter="stable"`；
     - 对 `inkade-select.tsx` 短下拉弹窗、`apps/clipper/src/ui/popup.tsx` 及与外层 `WorkspaceLayout` 嵌套的内层滚动区显式声明 `scrollbarGutter="auto"`，防止双层/不对称留白；
     - 替换或加固绕过 `ScrollArea` 的裸滚动容器：`inkade-calendar.tsx:399`（`TimePicker`）、`BoardLane.tsx:107`、`TagChipsInput.tsx:472`、`AgendaBacklogSection.tsx:254`。
5. **Spinner 居中 + Solar 图标去 `24px` 回退 + `DatePicker` 三档齐平（已按 B2 / M2 修订）**（图 10/15 根因、`M1-P1-5/6/7`、`M5-P1-2`）：
   - `inkade-spinner.tsx`：默认加 `items-center justify-center shrink-0 [&>[data-slot=indicator]]:size-full`，同步修正 `SyncStatusPill`、`UniversalDropzoneProvider`、`composer-attachment-tray`、`AppShell` 的尺寸传参。
   - **Solar 图标修复（避免内联 `style` 反杀 Tailwind）**：移除 `SolarCustomIcons.tsx:39` 的 `mergedStyle.fontSize = "var(--solar-size, 24px)"`，仅保留 HTML 属性 `width="1em" height="1em"`（当 `size === undefined` 时）；对 `@solar-icons/react` 原生组件实测并确保未传 `size` 时不输出内联 `width/height` 样式，令 `className="size-*"` 与 `--cui-button-icon` 保持最高样式优先级；保留 `linear/windows-98/xp` 皮肤自身 `--cui-button-icon` 比例，清理 `inkade-skin.css` 与 `control-ui-base.css` 冲突并限定 `SVG_CLASSES` `-mx-0.5` 仅作用于直接子图标。
   - **`DatePicker` 全三档高度齐平（`inkade-calendar.tsx:70-74`）**：`xs: "h-7 sm:h-6"`、`sm: "h-8 sm:h-7"`、`default: "h-9 sm:h-8"`，同步检查 `TaskDualTrackSection.tsx:136` 手写 `h-7`（注意尊重 `optional-select.test.tsx:123-147` 断言）。
6. **落地 `@inkade/ui` 双层「两头尖尖线条」拖拽原语并全仓替换 8 处**（`M1-P1-9`）：
   - `packages/ui/src/theme/tokens-base.css` 定义 `.inkade-drop-indicator[data-orientation="horizontal"|"vertical"]`（`2px` 主色细线 + `::before`/`::after` 锐角菱形/锥形尖端 `<——>`），删除 `prose.css:667-672` 孤儿 `.inkade-block-drop-indicator`。
   - `@inkade/ui` 导出 `<DropIndicator orientation placement insetStart insetEnd />`。
   - 全仓 8 处替换：`TasksBoardColumn`、`LibraryBoardColumn`（下线 `board-drop-indicator.tsx`）、`space-tree-row.tsx`、`OutlineItemNodeView.ts`（`dropTop`/`dropBottom` 复用 `.inkade-drop-indicator`、`dropChild` 统一主色）、`prose.css` 覆写 TipTap `.prosemirror-dropcursor-block`、`SchemaFieldRow.tsx` 接入 Pragmatic `closestEdge` 补齐前/后插入线。
- **Phase 0 门禁**：`check:static`（含 `check:css-tokens`、`check:icons`、`check:knip`、`check:deps`）、`controls-hygiene.test.ts`、`optional-select.test.tsx`、`lint`、`typecheck`、`prepare:mobile-editor` + `verify:mobile-editor`、Clipper 注入包体积预算核验。

---

### Phase 1 — 后端委派/认领状态机修真 + 统一会话能力 Hook + 假权盾牌与 UI 假占位清理
> **预计工作量**：1.5–2 天 | **风险等级**：高逻辑、小切面 | **目标**：在任何大规模 UI 拆除前，把最核心的 DB/Service/Sync/Auth 真值用单测 + 变异测试锁死（已按 B1 / B5 / M3 全面修订）

1. **严格分层清理 UI 3 处 `thr_pending_*` 假占位 + 修 `suggestionMode` 丢失（B1）**：
   - 仅移除 UI 端私造无 Wake 占位绑定的逻辑：[`dispatch-ade-helpers.ts:138`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/features/shell/dispatch-ade/dispatch-ade-helpers.ts#L138)、[`quick-capture-commit-receipt.ts:86`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/web/src/components/quick-capture/quick-capture-commit-receipt.ts#L86)、[`DocumentAiAdeSheet.tsx:289`](file:///Users/euanguo/Documents/projects/personal/inkade/apps/mobile/src/editor/DocumentAiAdeSheet.tsx#L289)。
   - 修复 `dispatch-ade-helpers.ts` 丢失 `payload.suggestionMode` Bug，将其真正写入 `fullPrompt`；独立态诚实分流为「Embed/在线 Bridge 直连派发」与「复制结构化上下文给外部 AI」。
   - **完整保留后端 `PENDING_THREAD_PREFIX`（`ids-pure.ts:121`）与 `claimThreadBinding` CAS 原子协议**，确保 MCP 40 工具零破坏。
2. **补全「委派 → 认领/运行 → 任务 `started` + `cancelRevertStatusId`」服务端闭环（B1）**：
   - `apps/server/src/services/task/delegation.ts`：新建无 `externalThreadId` 的 queued 绑定时使用 `thr_pending_*`（或扩展 `claimThreadBinding` 允许 CAS 认领 `status='queued'` 保持兼容）；仅当传入已运行中的 `bindingId`（`existing.status === "running"`）时当场推进任务为 `started`。
   - 抽取共享事务 helper（计算 `shouldMoveToStartedState` 并原子写入 `tasks.status_id` 与 `cancelRevertStatusId`），接入 `claimBinding`（当 `status === "running"`）、`updateBinding`（状态首次从 `queued` 迁入 `running`）与 Sync V3 `thread_binding` 处理器（`sync-push-entity-kernel.ts:367-413`）的同一事务中，保证 `cancel_delegate` 与 `sweep.ts:59-64` 超时回退完整生效。
3. **统一会话能力 Hook + 移除 `whoami` 假权限盾牌 + `created_by_token_id` 保护字段（B5 / M3 / `M5 P0-10` 前置）**：
   - 新增共享会话能力 Hook（严格区分 `principalKind === "user"` 的 `workspaceRole` 与 API Token 的 `scope.permission`），统一替代 `WorkspaceSettings.tsx:193-196`、`useConnectAiWorkspaceState.ts:40`、`useInboxSources.ts:108-109` 与 Mobile `ThreadDetailSheet.tsx:257-275` 四套各自判定；立刻修复 `WorkspaceSettings` Token admin 误判 `"owner"`（`M5 P0-10`）。
   - **分离两套判定**：保留「当前操作者是否只读（`isOperatorReadOnly`）」门控移动端/Web 审批按钮禁用态，**仅移除**拿人类 `whoami` 冒充外部 Agent 作用域的假权限盾牌（`Agent IA F2`）。
   - 如需展示外部 Agent 真实绑定权限：在 `ade_thread_bindings` 新增 `created_by_token_id` 与脱敏权限摘要投影（走 `bun run db:reset` 刷新单一 Drizzle 基线），**必须将 `created_by_token_id` 加入 Sync V3 `PROTECTED_SYNC_FIELDS` 禁止客户端覆盖**，且仅针对 `principal.kind === "token"` 自动写入。
4. **打通离线/失效 `bindingId` 评论降级与 `bridgeSessionId` 传参（B5）**：
   - `apps/server/src/services/entity-comment-service.ts:183-206,362-435`：评论携带的 `mentionBindingId` 若在离线同步回放时已释放/失效，降级保留评论正文并清除失效唤醒目标（不抛 409 卡成 Sync 死信）；补通 `createComment` L433 透传 `bridgeSessionId`。
- **Phase 1 门禁**：服务端单测（`tasks-calendar-workflows.test.ts`、`wake-routing.test.ts`、`permission-matrix.test.ts`、`thread-binding-wake-ownership.test.ts`）、`test:mutation`（定点跑 `delegation.ts`、`entity-comment-service.ts`、`routes/v1/threads.ts`）、`check:mcp-ssot`、`check:orphans`、`check:static`。

---

### Phase 2 — OpenSpec 正式执行 Agent/线程 IA 大减法 + 收件箱/Diff/`@agent`/Spaces 闭环
> **预计工作量**：2–3 天 | **风险等级**：高广度（路由/双端/深链/E2E） | **目标**：推荐以单个正式 OpenSpec 变更驱动，干净完成大减法物理拆除与全部异步协同收口（已按 B3 / B4 / M3 / M4 全面补全清单）

1. **先迁出跨模块共享代码，再物理拆除 `/threads` 与 `ConnectAiPage.tsx`（B3 顺序铁律）**：
   - **Mobile 先迁后删**：先将 `apps/mobile/src/features/threads/{ThreadDiffPreview.tsx,thread-diff-helpers.ts,threads-helpers.ts,useThreadBindingLifecycleActions.ts}` 迁出至 `apps/mobile/src/features/inbox/` 或 `apps/mobile/src/components/threads/`（供 `DocumentRevisionDiffView.tsx:7-8`、`DocumentAiAdeSheet.tsx:22`、`InboxPendingRow.tsx:17-18`、`inbox-helpers.ts:27`、`useMobileInboxActions.ts:21` 消费），再删 `apps/mobile/app/threads.tsx`、`<Stack.Screen name="threads" />`（`app/_layout.tsx:158`）与 `apps/mobile/src/features/threads/` 剩余页面，并删除 `DocumentAiAdeSheet.tsx` 硬编码旧宿主列表的假 `ade` Tab。
   - **Web 先迁后删**：复用已支持 `variant="stacked"|"inline"` 与 IME 防护的 `apps/web/src/features/agents/ThreadSteeringBar.tsx:31`（直接废弃随 `features/threads` 删除的重复 `ThreadBindingSteeringPanel`）；迁出仍需供设置排障/Inspector 复用的极轻投影逻辑后，物理删除 `apps/web/src/features/threads/**`、`/threads` 路由、`PRIMARY_NAV_ITEM_IDS`/`badgedPrimaryNav` 中的 `"threads"`、`G T` 快捷键、独立 `apps/web/src/pages/ConnectAiPage.tsx`、`/connect` 旧重定向路由（`settings-and-mobile-routes.tsx:29-34`）与 `workspace-commands.ts` 中的 `"connect"`/`G C`（同步更新 `settings-wave2b.test.tsx`）。
   - **全仓深链、壳层与 Desktop 一次性归位（B3 / M4）**：
     - `packages/core/src/deep-link.ts:228-252` & `deep-link-format.ts:70`、`apps/mobile/src/shell/deep-link-mapper.ts:85-95,295-310`、`apps/desktop/src/desktop.test.ts`、`apps/desktop/src/bridge.ts:167`（托盘/通知唤醒）与 `apps/server/src/verify-e2e.ts:221`：将 `threads`/`thread` 深链统一重定位至 `/inbox` 或对应实体原位；
     - Web 壳层清理：`MobileViewSwitcherDrawer.tsx:73` 改跳 `/inbox?tab=digest`；`use-waiting-threads-group.tsx:59,75,86` 补齐 `?taskId=` 并以 `/inbox` 兜底；移除 Inbox 7 文件（`InboxDetailPane`/`InboxConflictView`/`InboxBindingOutcomeView`/`InboxBlockingQuestionView`/`InboxBriefingFailedView`/`InboxQueueSection`/`InboxThreadDetail`）中的 `onOpenThreads`；清理 `EntityContextMenus.tsx:403`、`navigation.ts`、`route-meta-resolver.ts`、`SidebarNavLink.tsx`、`scripts/eslint-plugins/architecture/rules-layout.ts:10`、`scripts/eslint-plugin-inkade-architecture.test.ts:67-88`。
   - **全站术语词典清零（`packages/i18n/src/locales/{zh-CN,en-US}/*`）**：废除 `AdeThreadBinding`、`ADE`、`租约`、`解除绑定`、`Deep Link`，将 4 个结束动作按状态互斥收敛为 **`停止`**（活跃态）与 **`移除记录`**（结束态）。
2. **收件箱 `/inbox` 唯一异步决策中心闭环（`M4 P0-8`、`M4-P1-8/10`、`M4-P2-11`、`Agent IA F7`）**：
   - 修复 `InboxView.tsx:465` / `InboxQueueRowItem.tsx:181` 空态「清除筛选」漏清 `filterRules` / `unreadOnly`（`M4 P0-8`）。
   - 补建 Inbox 列表与详情专属结构化骨架（去掉双重 `p-2` 错借 `LibraryListSkeleton` 及 `InboxDetailPane` 错借 `TrackChangesSkeleton`）；修正 `InboxClipDetailView` 顶栏左右槽位；收口 3 处 Briefing 卡片裸露英文 `errorMessage`。
   - `/inbox` 待处理桶完整承接冲突处置（「停止其中一个」+ 直达 Diff）与 Mobile 审批 `options[]` + `adjusted`；动态桶前置 `batchId` 一键整批撤回与 `查看 Diff`；Mobile `TabsStatusBanners.tsx:228` 与 `(tabs)/inbox.tsx:44,52` 全部收口 `/inbox`。
3. **文档 Diff + `@agent` 4 合 1 + Inspector 活胶囊 + Spaces 协作真计数 + 今日 Agent 徽章降噪（`M3 P0-4/5/6`、`M4 P0-7`、`M3-P1-7`、盲区 #1/#2）**：
   - 修复 `DocumentHistoryReviewView`（`M3 P0-4`）：`historyReviewOpen` 接管顶栏收拢正文编辑钮、`<1024px` 折叠左右侧栏、中栏改 `ScrollArea`、修订摘要走 i18n；同步给 `openDocument` 补齐 `reviewDiff: true` 参数（解决 `Agent IA F3`）。
   - 修复 `InspectorActivityTimelineSection.tsx:45-106` 默认 `all` Tab 遗漏 `revisionsPending`/`revisionsError`（`M3 P0-5`）；将文档 Inspector 会话卡片升级为可看步骤/追问（接入 `ThreadSteeringBar`）/审批/停止的活胶囊。
   - 全仓统一 `@agent` 体验（`M3 P0-6`、`M3-P1-7`、`M2-P1-12`、盲区 #1）：复用 `packages/editor/src/core/agent-mention.ts` 覆盖批注、任务评论、文档讨论与划词笔记；**无活跃会话/在线 Bridge 时全部切为不含 Agent/ADE 的中性占位文案**；清理 `TaskDetailCommentsSection` 失效 `mentionBindingId` 残留。
   - **修复 `SpaceCollaborationTab` 假计数（B4 保留 `M4 P0-7`）**：同步统一 `SpaceHubHeader` `resolveSpaceCollaborationTotal` 与 `SpaceCollaborationTab` 数据源（收敛为真实 `openCommentCount` 或真实渲染活跃外部会话卡片，并移除跳 `/threads` 按钮）。
   - **今日大纲 `Agent` 徽章降噪（盲区 #2）**：`OutlineMetaPortals.tsx:67-76` 父节点为 `authorType === "agent"` 时子节点默认继承溯源，取消逐行换行渲染亮蓝药丸。
- **Phase 2 门禁（已按 B3 修正）**：
  - 核查 `scripts/check-coverage-ratchet.ts` 中 **`apps/mobile/app/`（85/70/80）、`apps/mobile/src/`（70/65/94）、`apps/web/src/features/`（59/54/92）** 聚合桶覆盖率与 `requireInstrumentedFiles`；
  - `check:static`、`check:knip`（`deadExports: 0`）、`check:i18n`、`check:ratchet-lock`、`check:artifacts`、`lint`、`typecheck`、`test`；
  - 同步更新实测命中的 **6 个 E2E `.spec.ts`**（`a11y-contrast-gates`、`agent-control-plane`、`calendar-ai-preferences`、`control-ui-acceptance`、`first-principles-workflow`、`layout-craft-gates`）并跑通 `bun run test:e2e`。

---

### Phase 3 — 任务/日程直接操作 + `@inkade/sdk` 乐观更新前置 + 非 Agent P0 止血
> **预计工作量**：2–2.5 天 | **风险等级**：中 | **目标**：一次性打透任务/日程/文档核心互动体感，并入评审前置的 SDK 唯一乐观更新层（已按 M1 / Minor 修订）

1. **FullCalendar v7 对比度、Resize、投影死块与暗色微字号一次修透（图 4/5/6/8/13、`M2 P0-1/2`、`M2-P1-8/9/10`、`M2-P2-17`）**：
   - `fullcalendar.css`：修 `--fc-classic-event-contrast` / `--fc-event-contrast-color` 为 `var(--primary-foreground)`；`useAgendaDragDrop` `Draggable.eventData` 补 `className`/`color`；`AgendaEventCard` 区分 `isMirror`/`isSelectMirror` 不渲染 Checkbox；移除定时块对 `bottom: -4px` Resize 热区的 `overflow: hidden` 裁切，绘制居中微横线抓手 + `ns-resize` 光标并开启 `eventResizableFromStart`；修复 `.inkade-fc-untimed-event` 后序覆盖 `:hover`、提高暗色混色比例（14%/32%）并收敛 `9px`/`10px` 微字号至 10–11px（`M2-P2-17`）；月视图多日拖选透传 `scheduledEndDate`。
   - 修复跨分页投影死块（`M2 P0-2`）：`AgendaCalendarKernel.tsx:194-196` 为 `task === null` 增加 `task_summary` 点击分支打开详情。
   - 日程 IA 与控件重构：`AgendaCalendarLayers`（8 色点收入 Popover）迁至工具栏右上角独立 Popover；`AgendaTaskQuickEditor` 时长/优先级改 `SegmentedControl` + 色点、动作分层；`AgendaMiniMonth` 修正周内 hover 反白（`hover:bg-primary/18`）并为「今日」加 `ring-1 ring-primary/60`（`M2-P2-16`）；统一 `AgendaToolbar` 数量与耗时同口径。
2. **`@inkade/sdk` 唯一层任务乐观更新 + `withUndo` 安全网（M1 修正并前置，盲区 #3）**：
   - **严禁在 UI 列表手写第二套乐观补丁**，全部收口至 `@inkade/sdk`：
     - 为 `useLocalFirstTaskMutations`（覆盖 `!syncCtx?.engine` 分支与同步 `onMutate` 前置）及 `packages/sdk/src/react/mutations/tasks.ts` 补齐 `onMutate` 乐观缓存 + `onError` 回滚；
     - 将 `local-first-tasks.ts:243-249,479-490` 重复任务的 `await syncNow()` 改为后台非阻塞触发，前置 `markRecentlyCompleted`；
     - 扩展 `replica-cache-sync.ts:103` `syncTaskCachesFromReplica` 同步联动更新 `calendarEvents` 缓存；清理 `useAgendaTaskCompletion.ts:15` 过时注释，仅保留 `latestByIdRef` 防弹出框脱靶；
     - 为 `useTaskLifecycleMutations.ts:68,173` 任务删除、批量更新与未完成列表勾选补齐 `inkadeNotifier.withUndo`。
3. **任务域 5 类假联动与抽屉体验修复（图 4/7、`M2-P1-3/4/5/6/7/9/11/13`）**：
   - `TasksHeaderBar` 日程隐藏无效 `groupFilter`；`ViewDisplayPopover` 按视图/分组白名单展示 `showCardDetails`/`showCompletedInAll`；有顶栏 `status` 规则时禁用日程「显示已完成」并修正 `is_not completed` 映射；
   - `TasksBoardColumn` 补传 `onClickTag`；统一 4 种 `boardGroupBy` 状态源并收口重复入口；补全单条 `space`/`tag` 客户端过滤透传；离场 `list` 自动清空 `selectedBatchIds`；解耦 KPI 计数；
   - `TaskDetailDrawer` 合并两处「更多属性」、子任务区补区段头与顶分割线 + 改 hover/更多菜单 + 修 `Esc` 退出重命名拦截 `onBlur` + 头部补父任务面包屑；任务委派展示在线 `BridgeSession` 绿点并嵌入 `ThreadSteeringBar`。
4. **文档/编辑器与知识库非 Agent P0 修复（图 9/11、`M3 P0-3`、`M4 P0-9` Library 半边、`M4-P1-4/6`）**：
   - 修复 `/task` 无回调插报错卡与死按钮（`M3 P0-3`）；
   - 修复 `DocumentListView.tsx:171-185` 将全宽 `<ScrollArea>` 提至 `resolveWidthContainerClass` 外层（`M4 P0-9`）；
   - 修复基线图 9 `MarginaliaHighlightCard`（右上角绝对浮层 + 合并重复「转为待办」）与基线图 11 `DocumentTasksPopover`（标准 `rounded-md` 输入框 + 专属占位文案）；
   - 修复 `DailyNodeContextMenu.tsx:32` `"document"` 模式右键误入任务菜单（`M4-P1-6`）及 `LibraryToolbarHeader` Highlights/Board/Table 假联动（`M4-P1-4`）。
- **Phase 3 门禁**：`tasks-local-first-mutations.test.tsx`、日程/任务/文档单测、`check:static`、`lint`、`typecheck`、`prepare:mobile-editor` + `verify:mobile-editor`、Playwright 拖拽/Resize 回归。

---

### Phase 4 — 设置页重组 + 错误人话化 + CJK IME/Tab 安全 + 全站骨架/触屏/双链 SSOT 抛光
> **预计工作量**：3 天 | **风险等级**：低耦合 | **目标**：把剩余设置重组、20+ 英文报错人话化、高频输入安全与全部 P1/P2 视觉工艺一次清零

1. **设置页重组 + 12 处共享 `pending/isError/能力门控` 壳（`M5 P0-11`、`M5-P1-5`、`M5-P2-3/4`）**：
   - 重组为 **「外部 Agent 与连接」**（一站式接入向导 + 三档护栏 + 已连接 Agent/一键熔断 + 折叠「活跃会话排障」+ 保留复用的 `ContextPackPreviewPanel`）、**「采集与导入」**（Clipper/RSS/Webhook/语音/简报）、**「语义检索与内置智能」**；
   - 基于 Phase 1 的统一会话能力 Hook，为 12 处设置面板（`WorkspaceMembersCard`、`WorkspaceInvitationsCard`、`TokensAndScopeSettings`、`SpacesSettings`、`ShareLinksSettings`、`PublicSitesSection`、`AuditLogsSettings`、`WorkflowStatesPanel`、`TemplatesSettings`、`RssPanel`、`WebhookPanel`、`StorageAndDataSettings`）统一套上 `pending / isError + 重试 / 真实空态` 壳与权限门控；
   - 抽离 `matchTypeLabels` 修复 `ScopeRuleRowList`/`MatchTester` 裸英文枚举（`M5-P1-5`）；补齐 `SettingsMobileHeader` 清空按钮（`M5-P2-4`）。
2. **全仓 20+ 处原始英文报错人话化 + `SyncStatusPill` 去术语化（图 14、`M3-P1-8`、`M4-P1-10`、`M5-P1-1`、`M5-P2-1/2`、盲区 #6）**：
   - 升级 `@inkade/ui` `resolveUserFacingError` 覆盖纯字符串错误与同步死信/协议错误码；将同步设置/死信、横幅、独立快捕与附件、剪藏配对、本地镜像、命令面板降级、AI 嵌入测试、Embed 登录票据、`DailyOutlineView`、编辑器 7 处错误块、`ViewLoadErrorCard` 全部改为中文人话主文案 + `<details>` 折叠技术详情；
   - 重构 `SyncStatusPill`：去掉健康态 `opacity-40`，主视图将「待推 Outbox / 死信 / 待传 Blob」改为面向结果的行动引导，内部计数折叠进诊断详情；同步对齐 `quick-capture-surface.tsx:282,323`（`mx-3.5` → `mx-4`）与 `CommandSearchHeader.tsx:213-225` 边距（`M5-P2-1`）。
3. **CJK IME 防护 + Web Tab 脏草稿安全与单 Tab 画布减负（盲区 #4、#7）**：
   - 清扫全仓 `onKeyDown(Enter)`（`QuickCaptureFormFields.tsx:92`、`TaskDetailCommentsSection.tsx:154`、`AgendaTaskQuickEditor.tsx:99`、`ScopeTreeSections.tsx:228` 等）补齐 `isImeReactKeyEvent`；
   - `workspace-tabs-store.ts` `closeTab` 关闭前触发 `flushActiveSaveHandlers()` / 脏草稿确认；Web 浏览器区分 Desktop 不劫持 `Cmd+W`，且单 Tab（`tabs.length <= 1`）默认折叠内部 `WorkspaceTabBar` 释放正文画布。
4. **全站视图骨架屏对齐 + Hover 零压字 + 触控可达性（图 12、`M2-P1-14/15`、`M3-P1-1/2/9`、`M3-P2-2`、`M4-P1-8/9`、`M5-P1-4`、盲区 #5）**：
   - 补齐/对齐骨架：Tasks 三视图、`TaskDetailDrawer` 三段骨架、日程 `overviewLoading` 轻进度条、`DocumentDetailSkeleton`（透传 `compact` + 顶栏槽）、`AuthLoadingSkeleton` 路由变体、`PublicSitePage` 双栏、`SpaceHubView` 任务 Tab、`DailyOutlineView` 任务模式、`ProjectDetailView`、`GraphCanvas`；
   - 消除 5 处绝对定位 hover 按钮压字（`TaskItemRowActions`、`LibraryGridCard`、`LibraryListRowItem`、`InspectorOutboundRelationsSection`、`BacklinksPanel`）并保证触屏零遮挡；
   - 修复触屏黑洞：`OutlineItemNodeView.ts:273` 独立暴露触屏节点菜单入口，`InkadeTaskBlock` 与 `CalloutNodeView` 触屏可见。
5. **双链预览 SSOT、双引擎一致性与全站尺寸/排版细节抛光（图 2、`M2-P1-11/P2-18`、`M3-P1-3/4/5/6/9/11`、`M3-P2-1`、`M4-P2-11/12`、`M5-P1-3/P2-5`）**：
   - 统一 `DocumentHoverPreviewCard` / `DocumentHoverPreviewPopup` 为唯一事实源（收口 5 套尺寸与 Read/Edit 双标、实现 `compact`、修复图 2 底部留白）；
   - 共享 `BubbleHighlightPanel` 拉齐 Reader/Editor 划词笔记并删 `BubbleMenuDrawers` 死 `"note"` 分支；拉齐 4 套任务复选框视觉与阅读态策略；
   - 全站同行表单对齐 `size="sm"`（28px）基准（含 `TaskDetailDrawer`、`TrashListViews`、`WorkspaceMembersCard`/`InvitationsCard`、`DocumentShareAndTocDrawers`、`SchemaTypedFieldControl`、`DigitalGardenFormFields`、`QuickCapturePageContent` 改 `SegmentedControl`+`loading`、`PublicSiteViews` 复用 `Input startAddon`）；抽屉折叠统一 `GridDisclosure`（`M2-P2-18`）；清理 `TypographySettingsPanel` 冗余 `pr-8`、`PopoverPopup` 单通道密度、`OutlineTickScrubber` 碰撞、`Outline` 文档流左裁切、`ProjectMilestonesSection` 标题居中漂浮（`M4-P2-12`）、`GraphNodeDrawer` `pendingTargetId` 粒度与 `DailyFocusTasksList` `aria-label`（`M4-P2-11`）、顶栏/块菜单图标去重（`M3-P2-1`）。
- **Phase 4 终验门禁**：全套 `check:static`、`lint`、`typecheck`、`test`、`test:mutation`、`test:e2e`（含 `layout-craft-gates.spec.ts` 与 a11y）、`prepare:mobile-editor` + `verify:mobile-editor`、独占 `perf-1000-docs.test.ts`、更新 `docs/ui-baseline/` 截图与 `INDEX.md`。

---

## 三、对抗式 Review（`@thread:thr_h586hjjin3`）修订追踪表

| 编号 | 级别 | 原计划隐患 | v2 修订落地位置 |
| :--- | :-: | :--- | :--- |
| **B1** | Blocker | `delegation.ts` 用 `task-thread-*` 而 `claimThreadBinding` 硬断言 `thr_pending_*`（409），且 `claimBinding`/`updateBinding` 不写 `tasks` 表；漏 `quick-capture-commit-receipt.ts:86` | Phase 1 第 1–2 条：严格区分 UI 3 处假占位与后端 CAS 协议；抽共享 helper 原子写 `statusId` + `cancelRevertStatusId` 接入 `claim`/`updateBinding`/`Sync V3` |
| **B2** | Blocker | `ScrollArea` 未设 `lockAxis="x"` 时默认 `stable` 致底部 8px 死白；`Button` 改 `data-variant` 打爆 `controls-hygiene.test.ts` 与 10 套皮肤；`SolarCustomIcons` 传 `size="1em"` 写内联 `style` 反杀 Tailwind | Phase 0 第 3–5 条：`ScrollArea` 按 `lockAxis="x"` 分级开启并豁免窄 Popup/Clipper；`Button` 保留 `data-variant="surface"` 用 `data-inkade-variant` 差分；`Solar` 移除 `fontSize: 24px` 保持属性态 |
| **B3** | Blocker | 直接删 Mobile `features/threads/` 导致 5 跨模块断链；漏列 Core/Desktop/Mobile 深链与 Web 15+ 耦合点；误写 `REQUIRED_INSTRUMENTED_FILES` 与 10 个 E2E | Phase 2 第 1 条及门禁：先迁出共享文件再删目录；完整列齐深链/Desktop/Mobile/Inbox 7 文件/`/connect`；更正为 `requireInstrumentedFiles`、Mobile 85/70/80 桶与实测 6 个 E2E |
| **B4** | Blocker | `M4 P0-7` 在免返工名义下漏改 `SpaceHubHeader` 角标；`ConnectAiPage` 误伤被设置页复用的 `ContextPackPreviewPanel` | 1.2 节 + Phase 2 第 3 条：`M4 P0-7` 移出免返工并显式闭环；仅删 `ConnectAiPage.tsx`、保留 `pages/connect-ai/*` |
| **B5** | Blocker | 移除 `whoami` 假盾牌牵连 Mobile 只读审批门控；新增 `created_by_token_id` 需防客户端伪造；离线 `@agent` 评论遇已释放绑定抛 409 死信 | Phase 1 第 3–4 条：解耦 `isOperatorReadOnly` 与假盾牌；`created_by_token_id` 进 `PROTECTED_SYNC_FIELDS`；`entity-comment-service` 失效绑定降级存正文 + 透传 `bridgeSessionId` |
| **M1** | Major | 任务乐观更新分层误诊（已有 `local-first-tasks.ts`，真实根因在 `!engine`、重复任务 `await syncNow()`、`calendarEvents` 未联动刷新） | Phase 3 第 2 条：下沉并锁定至 `@inkade/sdk` 唯一处，前置与任务/日程同期改透 |
| **M2** | Major | `DatePicker` 三档均缺桌面压缩高度，只修 `xs` 会令 Phase 4 对齐 `size="sm"` 仍差 4px | Phase 0 第 5 条：`DatePicker` `xs/sm/default` 三档齐平并校验 `optional-select.test.tsx` |
| **M3** | Major | 权限判定在 Phase 1/2 拆分不对称；`ThreadSteeringBar` 已可复用无需重合 | Phase 1 第 3 条前置统一会话能力 Hook；Phase 2 第 1 条直接复用 `ThreadSteeringBar` |
| **M4** | Major | 未交代 `G1/G2/G3` 新原生能力去向与 Desktop 托盘 `bridge.ts:167` | 1.2 节显式声明 `G1/G2/G3` 延后至 Phase 5；Phase 2 第 1 条补 `bridge.ts:167` 核验 |
| **Minor 1–3** | Minor | 补齐 `M2-P2-17`、`M5-P2-1`、`check:artifacts` 与 `run-mutation-tests.ts` 精确映射 | 已全部补齐到 Phase 1/2/3/4 正文与门禁条目 |
