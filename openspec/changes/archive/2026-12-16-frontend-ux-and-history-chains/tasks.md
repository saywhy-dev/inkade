# Tasks — Inkade 前端历史版本主链路与全仓 UI/UX 工艺全量修复（Wave 1→3）

对照 [design.md](./design.md) 与 `specs/` 执行。严守 `AGENTS.md` 零兼容策略、`zh-CN`/`en-US` i18n 100% 对称、零死导出、不放宽棘轮；修改 `packages/editor-host` 后必须同步产物并验证 parity。

## Wave 1 · 功能断链与版本审查主链路

- [ ] 1.1 修复 `apps/web/src/features/docs/history/{useHistoryReviewState.ts,HistoryReviewCanvasBody.tsx,DocumentHistoryReviewView.tsx}` 冷加载竞态（等待 `revisionsQuery` 就绪再消费并 `clearRequest()`）并支持 `v1`/单版本首版快照查看；补齐单测覆盖（`document-history-review.test.tsx`）。
- [ ] 1.2 打通全宿主 `requestDocumentReview` 消费链与 Daily 深链透传：在 `apps/web/src/features/docs/DocumentDetailView.tsx`、`apps/web/src/features/daily/DailyOutlineView.tsx`、`apps/web/src/features/inbox/{InboxView.tsx,InboxDocumentDetail.tsx}` 与 `apps/web/src/features/library/DocumentListView.tsx` 支持 Daily/Inbox/非 split Library 历史审查入口并清理切换后残留请求；在 `DocumentDetailView.tsx:410` 向 `DailyOutlineView` 透传 `focusNodeId`/`focusCommentId`/`focusHeading`。
- [ ] 1.3 修复 Inspector 焦点泄漏、死分支、路由绕行与动态信息分层：`workspace-shell-store.ts` 与 `useInspectorTabAndFocusState.ts` 实现 `inspectorFocusSubTarget` 一次性消费清空；`embed-host-bridge.ts` fallback 先导航至绑定所属文档并补齐/清理 `threads` 与死 `properties` 映射（`route-meta.ts`、`document-detail-view-props.ts`）；`InspectorActivityTimelineSection.tsx` 默认聚焦可读版本历史并将底层审计流水归入 `审计` Tab；修复 `OnboardingGuideCard.tsx`（走 Router）与 `GlobalCommandPalette.tsx`（取消导航时清理 `pendingSerendipity` 与 `MutationObserver`）；补齐对应回归测试。

## Wave 2 · 共享原语基座与 11 张截图直观缺陷

- [ ] 2.1 修复核心共享原语：`packages/ui/src/composites/PaneHeader.tsx` 主容器补 `flex-1` 且无 `actions`/`overflow` 时不渲染空右容器；`apps/web/src/features/shell/WorkspaceSearchInput.tsx` 清除 `×` 按钮改用协调紧凑圆钮替代 `24×24px` 小圆角方块；实现条件化横向溢出渐隐并在 `apps/web/src/features/docs/inspector/InspectorShellHeader.tsx` 与 `packages/ui/src/theme/tokens-base.css` 落地（同步更新 `document-ui-craft.test.tsx`）。
- [ ] 2.2 修复图 1 / 图 2 / 图 7 / 图 9 缺陷：`apps/web/src/components/quick-capture/composer-controls.tsx` 单项「派发 ADE」改普通 `MenuItem` 去空白左槽；`apps/web/src/features/inbox/InboxQueuePane.tsx` 消除 `SegmentedControl` 两端留白；`apps/web/src/features/library/components/LibraryListRowItem.tsx` 速览按钮改为绝对定位悬浮不占宽；`apps/web/src/features/docs/DocumentHeroIdentityControls.tsx` 与 `packages/editor/src/core/DocumentCanvasFrame.tsx` 解决 `compactTop` 下空态按钮顶部裁切。
- [ ] 2.3 修复图 10 / 图 11 缺陷：`apps/web/src/features/tasks/agenda/{AgendaPlanningSidebar.tsx,AgendaBacklogSection.tsx}` 补齐外层 `flex flex-col` 恢复任务列表独立滚动并调优容量条上边距/对比度/列表顶距（更新 `AgendaPlanningSidebar.test.tsx`）；`apps/web/src/components/WorkspaceSidebar.tsx` 底栏 `[设置/回收站/快捷键]` 移至左侧并升至 `icon-sm`（更新 `SidebarZeroClsAndFooter.test.tsx`）。

## Wave 3 · 全仓 6 类 39 处同类扩散治理与全门禁回归

- [ ] 3.1 菜单对齐与分段控件窄屏兼容：`DocumentHeaderMenu.tsx`、`EntityContextMenu.tsx`、`WorkspaceSwitcher.tsx` 统一左缘对齐；修复 `AgendaViewOptionsPopover.tsx`、`QuickCaptureModeTabs`（`composer-controls.tsx`）、`SettingsMobileHeader.tsx`、`SpaceEntitySchemaDialog.tsx`、`OptionsSitesSection.tsx` 的窄屏溢出/截断/缺滚动提示。
- [ ] 3.2 Header/Toolbar 挤压、无条件遮罩与 `Input endAddon` 方钮扩散：修复 `SpaceHubHeader.tsx`、`WorkflowStatesPanel.tsx`、`ProjectsToolbar.tsx`、`InlineDocumentMetaStrip.tsx`、`CommandSearchHeader.tsx`、`LibraryStudioContentPane.tsx` Table 条件渐隐、`packages/editor-host/src/mobile-editor-canvas.css` 条件渐隐；统一替换 `SettingsLayout.tsx`、`TagsTemplatesSettings.tsx`、`SidePanelRelatedTab.tsx`、`OptionsAiSection.tsx`、`OptionsConnectionSection.tsx` 的内嵌方钮。
- [ ] 3.3 清除剩余 `opacity-0` 占宽与浮层裁切/小热区：迁移 `InboxQueueRowItem.tsx`、`LibraryGridCard.tsx`、`row-cells.tsx`、`SidebarTagTree.tsx`、`SidebarNavLink.tsx`（`Kbd`）、`DailyFocusTasksSection.tsx`、`DocumentPropertiesGrid.tsx`、`BacklinksPanel.tsx`、`InspectorOutboundRelationsSection.tsx` 的常态隐形占位；修复 `PdfPageCanvas.tsx` 删除钮裁切、`PdfStudyViewer.tsx` 色板视口 clamp、`RichMarkdownComposer.tsx`/`ComposerSelectionToolbar.tsx` 顶部防裁切、`DailyInlineWeekStrip.tsx` 今日点越界；提升 `DocumentFindBar.tsx`、`OutlineToolbarHeader.tsx`、`PdfStudyViewer.tsx`、`SectionChangeMinibar.tsx`、`GraphNodeDrawer.tsx`、`MarginaliaHighlightCard.tsx`、`SettingsLayout.tsx` 高频操作尺寸或触控扩展热区。
- [ ] 3.4 跨端产物同步与全门禁验证：执行 `bun run prepare:mobile-editor && bun run verify:mobile-editor`、`bun run check:static`、uncached `bun run lint`、`bun run typecheck`、受影响测试套件与 `bun run test`，确保全部 0 失败、0 死导出、0 i18n 不对称。