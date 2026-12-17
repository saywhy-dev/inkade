# Proposal

## Why

完成 Phase 0–3 的底层原语、Agent 状态机与 IA 大减法、任务/日程直接操作后，全仓仍遗留四类系统性体验债务：① 设置页将外部 Agent 接入与浏览器剪藏/RSS/Webhook 混置且 12 处管理面板缺少 `isError`/能力门控（`M5 P0-11`）；② 20+ 处原始英文技术错误直接裸露给用户且 `SyncStatusPill` 暴露内部队列术语（图 14、`M5-P1-1`、盲区 #6）；③ 多处 `onKeyDown(Enter)` 缺 CJK IME 防护、Web 浏览器劫持 `Cmd+W` 且关内部 Tab 不冲刷脏草稿、单 Tab 双层标签栏白占正文画布（盲区 #4/#7）；④ 全站骨架屏硬套、5 处绝对定位悬停按钮压字、触屏节点菜单失联，以及双链预览卡 5 套尺寸/表单 `sm`/`xs` 混档等 P1/P2 工艺细节未收口。本波作为最终收官波，一次性清零上述债务并完成全仓终验与 UI 基线截图刷新。

## What Changes

- **设置页重组 + 12 处共享 `pending/isError/能力门控` 壳（`M5 P0-11`、`M5-P1-5`、`M5-P2-3/4`）**：
  - 将设置页重组为 **「外部 Agent 与连接」**（一站式接入向导 + 三档护栏 + 已连接 Agent/一键熔断 + 折叠「活跃会话排障」+ 保留复用的 `ContextPackPreviewPanel`）、**「采集与导入」**（Clipper/RSS/Webhook/语音/定时简报）、**「语义检索与内置智能」**（明确标为工作区内置能力）；
  - 基于 Phase 1 产出的 `useSessionCapabilities` Hook，为 12 处设置面板（`WorkspaceMembersCard`、`WorkspaceInvitationsCard`、`TokensAndScopeSettings`、`SpacesSettings`、`ShareLinksSettings`、`PublicSitesSection`、`AuditLogsSettings`、`WorkflowStatesPanel`、`TemplatesSettings`、`RssPanel`、`WebhookPanel`、`StorageAndDataSettings`）统一套上 `pending / isError + 重试 / 真实空态` 壳与权限门控；
  - 抽离 `matchTypeLabels` 修复 `ScopeRuleRowList`/`MatchTester` 裸英文枚举（`M5-P1-5`）；补齐 `SettingsMobileHeader` 清空按钮（`M5-P2-4`）。
- **全仓 20+ 处原始英文报错人话化 + `SyncStatusPill` 去术语化（图 14、`M3-P1-8`、`M4-P1-10`、`M5-P1-1`、`M5-P2-1/2`、盲区 #6）**：
  - 升级 `@inkade/ui` `resolveUserFacingError` 覆盖纯字符串错误与同步死信/协议错误码；将同步设置/死信、全局横幅、独立快捕与附件、剪藏配对、本地镜像、命令面板降级、AI 嵌入测试、Embed 登录票据、`DailyOutlineView`、编辑器 7 处错误块、`ViewLoadErrorCard` 全部改为中文人话主文案 + `<details>` 折叠技术详情；
  - 重构 `SyncStatusPill`：去掉健康态 `opacity-40`，主视图将「待推 Outbox / 死信 / 待传 Blob」改为面向结果的行动引导，内部计数折叠进诊断详情；对齐 `quick-capture-surface.tsx`（`mx-3.5` → `mx-4`）与 `CommandSearchHeader.tsx` 边距（`M5-P2-1`）。
- **CJK IME 防护 + Web Tab 脏草稿安全与单 Tab 画布减负（盲区 #4/#7）**：
  - 清扫全仓 `onKeyDown(Enter)`（`QuickCaptureFormFields.tsx:92`、`TaskDetailCommentsSection.tsx:154`、`AgendaTaskQuickEditor.tsx:99`、`ScopeTreeSections.tsx:228` 等）补齐 `isImeReactKeyEvent`；
  - `workspace-tabs-store.ts` `closeTab` 关闭前触发 `flushActiveSaveHandlers()` / 脏草稿确认；`ShellShortcutsBridge.tsx` 区分 Web 浏览器与 Tauri Desktop 不劫持 `Cmd+W`；单 Tab（`tabs.length <= 1`）在 Web 端默认折叠内部 `WorkspaceTabStrip` 释放纵向正文画布。
- **全站视图骨架对齐 + Hover 零压字 + 触控可达性（图 12、盲区 #5）**：
  - 补齐/对齐 Tasks 三视图、`TaskDetailDrawer` 三段骨架、日程 `overviewLoading` 轻进度条、`DocumentDetailSkeleton`（透传 `compact` + 顶栏槽）、`AuthLoadingSkeleton` 路由变体、`PublicSitePage` 双栏、`SpaceHubView` 任务 Tab、`DailyOutlineView` 任务模式、`ProjectDetailView`、`GraphCanvas` 骨架；
  - 消除 5 处绝对定位 hover 按钮压字（`TaskItemRowActions`、`LibraryGridCard`、`LibraryListRowItem`、`InspectorOutboundRelationsSection`、`BacklinksPanel`）并确保触屏零遮挡；修复 `OutlineItemNodeView.ts:273` 触屏独立节点菜单入口及 `InkadeTaskBlock`/`CalloutNodeView` 触屏触发可见性。
- **双链预览 SSOT、双引擎一致性与全站尺寸/排版细节抛光（图 2）**：
  - 统一 `DocumentHoverPreviewCard` / `DocumentHoverPreviewPopup` 为唯一事实源（收口 5 套尺寸与 Read/Edit 双标、实现 `compact`、修复图 2 底部留白）；
  - 共享 `BubbleHighlightPanel` 拉齐 Reader/Editor 划词笔记并删 `BubbleMenuDrawers` 死 `"note"` 分支；拉齐 4 套任务复选框视觉与阅读态策略；
  - 全站同行表单对齐 `size="sm"`（28px）基准；抽屉折叠统一 `GridDisclosure`；清理 `TypographyPopover` 冗余 `pr-8`、`PopoverPopup` 单通道密度、`OutlineTickScrubber` 碰撞、`Outline` 文档流左裁切、`ProjectMilestonesSection` 标题居中漂浮、`GraphNodeDrawer` `pendingTargetId` 粒度、`DailyFocusTasksList` `aria-label` 与顶栏/块菜单图标去重；刷新 `docs/ui-baseline/` 截图与 `INDEX.md`。

### Wave Dependencies & Boundaries

- **前置依赖**：依赖 Phase 0（基础原语与三档高度基准）、Phase 1（`useSessionCapabilities` 统一能力判定）、Phase 2（保留复用的 `pages/connect-ai/*` 与清理 `/threads` 后设置导航）、Phase 3（Task/Agenda/Editor P0 稳定）。
- **显式延后边界（Phase 5 · Post-IA，M4）**：`docs/PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md` 中的 3 项新增通用原生能力 **G1（批量划词批注导出/派发）、G2（多文档闭卷综合）、G3（语音骨架融合）** 明确延后至 Phase 0–4 全部落地后独立规划，本波绝不夹带。

## Capabilities

### New Capabilities

- （无）

### Modified Capabilities

- `workspace-status-clarity`: 设置页 IA 重组为「外部 Agent 与连接 / 采集与导入 / 语义检索与内置智能」、12 处管理面板补齐 `pending/isError/能力门控` 壳、`matchTypeLabels` 与移动端清空按钮、全仓 20+ 错误人话化与 `SyncStatusPill` 去术语化重构。
- `entity-draft-and-autosave-lifecycle`: 全仓 `Enter` 表单接入 `isImeReactKeyEvent` 防护，以及 `closeTab` 关闭前脏草稿冲刷/确认保护。
- `unified-shortcuts-and-overlay-registry`: Web 浏览器不劫持原生 `Cmd+W`，且单 Tab（`tabs.length <= 1`）Web 场景默认折叠内部 `WorkspaceTabStrip` 释放正文画布。
- `ui-feedback-selector-and-surface-consolidation`: 全站域对齐结构化骨架屏、消除 5 处绝对定位悬停按钮压字与 7 处触屏交互黑洞。
- `frontend-ui-craft-and-diffusion`: 双链预览卡 SSOT、Reader/Editor 划词笔记与 4 套任务复选框一致性、同行表单 `size="sm"` 对齐、`GridDisclosure`、排版/图谱/里程碑/图标细节抛光与 UI 基线刷新。

## Impact

- **受影响代码**：`packages/ui/src/composites/notifier.ts`（`resolveUserFacingError`）、`packages/ui/src/control-ui/adapters/inkade-popover.tsx`、`packages/editor/src/{render/DocumentHoverPreviewCard.tsx,article/menus/*,reader/article-reader/*,core/*,task-embed/InkadeTaskBlock.tsx,outline/*}`、`apps/web/src/{pages/settings/**,pages/connect-ai/*,pages/PublicSitePage.tsx,pages/public/PublicSiteViews.tsx,pages/trash/*,pages/graph/*,pages/QuickCapturePageContent.tsx,features/sync/SyncStatusPill.tsx,features/shell/*,features/tasks/*,features/docs/*,features/daily/*,features/library/*,features/spaces/*,features/projects/*,components/*}`、`packages/i18n/src/locales/{zh-CN,en-US}/*`、`docs/ui-baseline/`。
- **终验门禁**：`check:static`、`lint`、`typecheck`、`test`、`test:coverage`、`test:mutation`、`test:e2e`（含 `layout-craft-gates.spec.ts` 与 `a11y-contrast-gates.spec.ts`）、`prepare:mobile-editor` + `verify:mobile-editor`、独占 `bun test apps/server/src/perf-1000-docs.test.ts` 与 `verify-inkade`。
