# Design — Inkade 前端历史版本主链路与全仓 UI/UX 工艺全量修复

## Context

本变更源自对 11 张一线界面截图的源码级根因定位，以及对 Web、UI 原语包、编辑器包、移动端编辑器宿主包和 Clipper 扩展的只读全仓扩散审计。系统遵循 Inkade 零兼容策略：一次性迁移所有调用方与断言测试，不保留 deprecated fallback 或双轨 shim；严守 `@inkade/i18n` 双语 100% key 对称、零循环依赖、零死导出（`check:knip`）、不放松任何棘轮基线（`check:ratchet-lock`），且修改 `packages/editor-host` 后必须同步产物（`bun run prepare:mobile-editor && bun run verify:mobile-editor`）。

## Goals / Non-Goals

**Goals:**
- 彻底打通版本历史审查主链路：消除冷加载竞态（H-01）、支持 `v1` 首版快照、为 Daily / Inbox / 非分栏 Library 接入审查消费者（H-02）、为 Daily 文档透传 `focusNodeId` / `focusCommentId` / `focusHeading`（H-03）、修复 Inspector 焦点泄漏与死分支（H-04 / H-05 / L-06）、移除路由绕行与残余 `MutationObserver`（M-01 / M-02）。
- 按已确认产品规范整理 Inspector `动态`：默认聚焦人类可读的版本变更与绑定线程，将带 `nod_...` / `doc_...` 原始 ID 的底层日志收归 `审计` 筛选标签（Q2）。
- 从共享原语层根治 11 张截图暴露的布局/圆角/遮罩/占宽/裁切/滚动缺陷，并将全仓 6 大类 39 处同类扩散点位一并清零。

**Non-Goals:**
- 不做服务端 DB DDL 变更、不修改 Sync V3 协议或 MCP 工具定义。
- 不改动 `HEALTH_RATCHET_CEILINGS`、`DEFAULT_COVERAGE_THRESHOLDS`、`DEFAULT_MUTATION_TARGETS` 或 `MAX_MCP_TOOL_COUNT`。
- 不修改 L1 `--inkade-*` skin 隔离边界与断点常量。

## Decisions

### D1 · 历史版本审查消费链与冷加载状态机（Wave 1）
- `apps/web/src/features/docs/history/useHistoryReviewState.ts`：消费 `request` 的 effect 必须等待 `!revisionsQuery.isPending` 且 `revisions.length > 0`（或已确认目标版本存在）后再应用 `initializeSelection` 并调用 `clearRequest()`；对目标为 `v1` 或仅单版文档场景，在 `HistoryReviewCanvasBody` / `OutlineSnapshotBody` 渲染可读首版快照而非空白“无变更”。
- 跨宿主消费 `requestDocumentReview`：`DocumentDetailView.tsx` 在 Daily 分支（`:410`）前或其内部统一承接 `documentReviewRequest`（Daily 文档也可在原位打开 `DocumentHistoryReviewView` 查看大纲只读快照并恢复），同时在 `DailyOutlineView.tsx`（独立 `/daily` 路由）、`InboxView.tsx` / `InboxDocumentDetail.tsx` 与非 split 的 `DocumentListView.tsx` 接入审查入口或在导航离开时清理孤立请求，杜绝“点击后只关右轨、画面仍停原文”与跨文档脏弹出。
- Daily 深链透传：`DocumentDetailView.tsx:410` 透传 `focusNodeId`、`focusCommentId`、`focusHeading` 至 `DailyOutlineView`，使来自反链、块深链、Inbox 评论回复与宿主锚点的跳转均可定位滚动与高亮。
- Inspector 焦点一次消费与路由卫生：`workspace-shell-store.ts` 增加 `clearInspectorFocusSubTarget`（或 `consumeInspectorFocus`），`useInspectorTabAndFocusState.ts` 消费完 `focusSeq` 即置空；`embed-host-bridge.ts` 无宿主适配器时先导航至绑定所属文档并聚焦线程区；清理 `route-meta.ts` / `document-detail-view-props.ts` 中未消费的死 `properties` 映射；`OnboardingGuideCard.tsx` 改走 Router（`openDaily`）；`GlobalCommandPalette.tsx` 在导航未达 `/daily` 时及时重置 `pendingSerendipity` 与 `MutationObserver`。
- Inspector `动态` 信息架构（Q2）：`InspectorActivityTimelineSection.tsx` 默认展示可读版本历史与线程活动（或在 `全部` 中折叠/过滤机器审计噪声，将原始 `审计` 项收纳至 `审计` Tab，并美化/聚合大纲修订摘要）。

### D2 · 核心原语与 11 张截图视觉根治（Wave 2）
- **`PaneHeader`（图 3 / 图 5 / 图 8）**：`packages/ui/src/composites/PaneHeader.tsx:41-48` 左侧内容容器补 `flex-1`；仅在 `actions || overflow` 存在时渲染右侧容器，避免空右侧槽挤压搜索框与 Tab 条。
- **输入框内嵌微缩圆钮（图 4 + 同类 4）**：在 `WorkspaceSearchInput.tsx` 与通用内嵌清除/提交/显隐按钮位置（`SettingsLayout`、`TagsTemplatesSettings`、`SidePanelRelatedTab`、`OptionsAiSection`、`OptionsConnectionSection`）使用圆形紧凑内嵌钮（如 `rounded-full size-5`，配合合适图标尺寸与 `pe` 留白），不再把 `24×24px`、仅 `4px` `--nest-radius` 的 `icon-xs` 方块顶格塞进 `24px` 高胶囊框。
- **条件化横向渐隐（图 5 + 同类 3）**：替换静态 `.inkade-scroll-fade-x` 无条件右遮罩（`InspectorShellHeader`、`LibraryStudioContentPane` Table 视口、`mobile-editor-canvas.css` 的 `pre`/table 遮罩）为按实际溢出状态（`scrollWidth > clientWidth` 且未滚至最右）或带清晰滚动边界的方式生效，并同步更新 `document-ui-craft.test.tsx` 中对应源码断言。
- **QuickCapture 菜单（图 1）与菜单缩进统一（同类 1）**：`composer-controls.tsx:166` 将单个 `MenuCheckboxItem` 改为普通 `MenuItem`（以图标高亮/尾部状态标示启用态），彻底消除左侧 `--cui-popup-item-inset` 空白槽；`DocumentHeaderMenu.tsx` 与 `WorkspaceSwitcher.tsx` 中混排的普通项统一补 `inset` 或拆分独立 `MenuGroup`。
- **分段控件（图 2 + 同类 2）**：`InboxQueuePane.tsx:94-121` 消除 `w-full justify-center` + `shrink-0` 造成的中聚与两端留白（改为均分 `flex-1` 或按内容宽度收紧，窄屏横向滚动）；同步修复 `AgendaViewOptionsPopover`、`QuickCaptureModeTabs`、`SettingsMobileHeader`、`SpaceEntitySchemaDialog`、`OptionsSitesSection` 窄屏溢出或截断。
- **零占位悬浮动作（图 7 + 同类 5）**：`LibraryListRowItem.tsx:199` 改为绝对定位 hover 浮层（参考 `TaskItemRowActions`），同步清理 `InboxQueueRowItem`、`LibraryGridCard`、`row-cells.tsx`、`SidebarTagTree` Saved Views、`SidebarNavLink` `Kbd` 及 `DailyFocusTasksSection` / `DocumentPropertiesGrid` / `BacklinksPanel` / `InspectorOutboundRelationsSection` 的 `opacity-0` 常态占宽。
- **Hero 防裁切（图 9）、Agenda 独立滚动与间距（图 10 / H-06）、SidebarFooter 左对齐放大（图 11 / Q3）**：
  - `DocumentHeroIdentityControls.tsx` + `DocumentCanvasFrame.tsx` 在 `compactTop` 下保证顶部空态控件不被滚动容器裁切（更新 `document-ui-craft.test.tsx`）；
  - `AgendaPlanningSidebar.tsx:193` 补齐 `flex flex-col` 恢复 `AgendaBacklogSection` 独立滚动，补足容量条上边距（`pt-2`）、增强进度条可见度与列表顶部留白；
  - `WorkspaceSidebar.tsx:110-157` 按用户确认移除空左占位 `div`，将 `[设置 / 回收站 / 快捷键]` 移至**左侧**并将尺寸提升至 `icon-sm`（桌面 `28px` / 移动 `32px`，有同步告警时紧随或独立显示不挤偏按钮），同步更新 `SidebarZeroClsAndFooter.test.tsx`。

### D3 · 剩余扩散清零与跨端产物一致性（Wave 3）
- 修复 `SpaceHubHeader`、`WorkflowStatesPanel`、`ProjectsToolbar`、`InlineDocumentMetaStrip`、`CommandSearchHeader` 的窄屏挤压/无提示滚动。
- 修复 `PdfPageCanvas` 批注删除按钮 `-top-5 size-4` 裁切与 hover-only 问题、`PdfStudyViewer` 选区色板视口防溢出 clamp、`ComposerSelectionToolbar` `-top-9` 弹窗顶部裁切、`DailyInlineWeekStrip` 今日点 `-right-2` 贴边。
- 提升高频工具栏（`DocumentFindBar`、`OutlineToolbarHeader`、`PdfStudyViewer`、`SectionChangeMinibar`、`GraphNodeDrawer`、`MarginaliaHighlightCard`、`SettingsLayout` 关闭按钮）的尺寸或触控扩展热区。
- 若改动 `packages/editor-host`（含 `mobile-editor-canvas.css`），必须执行 `bun run prepare:mobile-editor && bun run verify:mobile-editor` 确保 `apps/mobile/assets/web-dist` 与 `packages/editor-host/dist` 100% SHA-256 parity。

## Risks / Trade-offs

- [部分工艺测试（如 `document-ui-craft.test.tsx`、`SidebarZeroClsAndFooter.test.tsx`、`AgendaPlanningSidebar.test.tsx`）通过类名或 DOM 结构做断言] → 变更必须同步更新相关测试以反映新契约，严禁删测试或加 `.skip`。
- [`packages/editor-host` 样式调整若忘记重建同步，会触发 `verify:mobile-editor` 门禁失败] → 将 `bun run prepare:mobile-editor && bun run verify:mobile-editor` 作为 Wave 3 必跑校验步骤。
- [同时修改 `packages/ui` 与 `apps/web` / `apps/clipper` 易出现未使用导出或 i18n 不对称] → 每波均运行 `bun run check:static`、`bun run lint:changed`、`bun run typecheck`，终验跑全量 `lint` / `test`。
