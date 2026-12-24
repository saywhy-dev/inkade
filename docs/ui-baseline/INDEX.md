# Inkade 全站页面资料与视觉基线总图鉴（INDEX）

> **Showcase 基线快照**：`d1d86fe4`（Wave 0–4B 后的基线，采集源：隔离 Showcase 实例，含 7 Space / 文档 / 任务 / 收件箱 / AI 线程 / 批注）<br>
> **Wave 1–4 收口复拍**：`db5a1032`（2026-12-13，隔离实例 `127.0.0.1:43210` + 一次性数据目录，复拍 `daily/{desktop-1440-light,desktop-1440-dark}`、`inbox/desktop-1440-light`、`tasks/{board-1440-light,agenda-1440-light,desktop-1440-dark}` 共 6 帧，其余帧沿用 `d1d86fe4`）<br>
> **Workspace Trust & Continuity + Wave 3A–3D 复拍**：`ff6753de`（v4，2026-12-15，复拍 `daily/mobile-390-light`、`overlays/quick-capture-1440` 共 2 帧）+ `4f69d91a`（v5，2026-12-15，复拍 `graph/desktop-1440-light`、`tasks/agenda-1440-light`、`threads/desktop-1440-light` 共 3 帧）+ `6acc8c4b`（v6，2026-12-15，Tag 高对比柔彩精修后复拍 `library/{table,board,list}-1440-light`、`tasks/{board-1440-light,desktop-1440-dark}`、`inbox/desktop-1440-light`、`daily/desktop-1440-light` 共 7 帧）<br>
> **原生 Android 15 实机基线**：`6600fee5`+P2（2026-12-17，Android 15 `g1scan` 模拟器 · Expo SDK 58 Release APK 14/14 经典主流程 + 6/6 扩展 V2.3 屏全绿、0 fatal、22/22 视觉复检通过，更新 `mobile-android/` 共 22 张代表帧：连接、Daily、Inbox、Library、Tasks 列表/Agenda 含定时块/未排期池、Space Hub、Project 详情、Threads、Search、Capture 常规/多态切换、文档阅读/编辑/修订、设置 Hub/外观浅暗/阅读排版/同步健康/工作区）<br>
> **Phase 0–4 全站 UI/UX 与 Agent IA 合并收口复拍**：`phase4-ux-ia`（2026-12-17，隔离 Showcase 实例，复拍受影响的 16 帧代表图：`daily/{desktop-1440-light,desktop-1440-dark}`、`inbox/desktop-1440-light`、`tasks/{list,board,agenda,desktop}-1440-*`、`library/{list,grid}-1440-light`、`document/{article-1440-inkade-light,header-more-menu-1440,inspector-open-1440}`、`settings/{workspace-1440-light,sync-1280-light,integrations-1440-light,capture-1440-light}`；原 `/threads` 路由已于 Phase 2 物理退役，旧帧保留作历史对照）<br>
> **机器清单**：[manifest.json](./manifest.json)（81 张精选代表图：77 张实机页面态 + 4 张 Linear 2026 标杆参考，含 22 张原生 Android 15 V2.3 基线帧；已于 D1/W6-03 清除 3 张已退役皮肤截图 `sketch`/`windows98`/`xp`）  
> **更新规范**：见 [README.md](./README.md) · **历史视觉专项账本**：[../archive/VISUAL-AND-UX-DEFECT-AUDIT-RECORD.md](../archive/VISUAL-AND-UX-DEFECT-AUDIT-RECORD.md) · **历史视觉专项计划**：[../archive/UIUX-CRAFT-REMEDIATION-PLAN.md](../archive/UIUX-CRAFT-REMEDIATION-PLAN.md)

---

## 1. 今日大纲（`/daily`）
- **核心源码**：`apps/web/src/features/daily/{DailyOutlineView.tsx,DailyHeaderBar.tsx,DailyFocusTasksSection.tsx}`、`packages/editor/src/outline/ProseMirrorOutlineEditor.tsx`
- **已归档截图**：
  - [桌面浅色 1440](./captures/daily/desktop-1440-light.png) · [桌面暗色 1440](./captures/daily/desktop-1440-dark.png) · [看板模式 1440](./captures/daily/board-1440-light.png) · [移动端 390](./captures/daily/mobile-390-light.png)
- **缺失待补状态**：`⬜ 空白今日页冷启态` · `⬜ 日期导航弹层展开态` · `⬜ Outline 节点折叠/拖拽态` · `⬜ Slow-4G 骨架态`

## 2. 收件箱（`/inbox`）
- **核心源码**：`apps/web/src/features/inbox/{InboxView.tsx,InboxQueuePane.tsx,InboxDetailPane.tsx,InboxThreadDetail.tsx,InboxCustomSnoozeDialog.tsx}`
- **已归档截图**：
  - [桌面分拣主态 1440](./captures/inbox/desktop-1440-light.png) · [稍后处理 Snooze 弹层](./captures/inbox/snooze-popover-1440.png) · [移动端 390](./captures/inbox/mobile-390-light.png)
- **缺失待补状态**：`⬜ 暗色模式 1440` · `⬜ Inbox Zero 空态` · `⬜ 批注回复 / 冲突 / 剪藏三种详情态` · `⬜ 筛选条激活态`

## 3. 待办中心（`/tasks`）
- **核心源码**：`apps/web/src/features/tasks/{TasksView.tsx,TasksHeaderBar.tsx,TasksVirtualList.tsx,TasksBoardView.tsx,TasksAgendaView.tsx,TaskSchedulePopover.tsx,TaskDetailDrawer.tsx}`
- **已归档截图**：
  - [清单 1440 浅色](./captures/tasks/list-1440-light.png) · [看板 1440 浅色](./captures/tasks/board-1440-light.png) · [日程 Agenda 1440 浅色](./captures/tasks/agenda-1440-light.png) · [排期 When 弹层](./captures/tasks/when-popover-1440.png) · [桌面 1440 暗色](./captures/tasks/desktop-1440-dark.png) · [平板 768](./captures/tasks/tablet-768-light.png) · [移动端 390](./captures/tasks/mobile-390-light.png)
- **缺失待补状态**：`⬜ 右侧 TaskDetailDrawer 无遮挡验收态` · `⬜ 批量勾选底部悬浮条态` · `⬜ 0 待办空态`

## 4. 知识库（`/library`）
- **核心源码**：`apps/web/src/features/library/{DocumentListView.tsx,LibraryListMode.tsx,LibraryGridMode.tsx,LibraryPowerTable.tsx,LibraryBoardMode.tsx,LibraryHighlightsMode.tsx}`
- **已归档截图**：
  - [列表 1440](./captures/library/list-1440-light.png) · [网格 1440](./captures/library/grid-1440-light.png) · [表格 1440](./captures/library/table-1440-light.png) · [看板 1440](./captures/library/board-1440-light.png) · [高亮/划线面 1440](./captures/library/highlights-1440-light.png) · [桌面 1440 暗色](./captures/library/desktop-1440-dark.png) · [移动端 390](./captures/library/mobile-390-light.png)
- **缺失待补状态**：`⬜ List 开启右侧预览（Split Master-Detail）态` · `⬜ 批量勾选与上下文包浮条态` · `⬜ Library Health Audit 抽屉` · `⬜ 0 文档空态`

## 5. Space Hub 空间聚合页（`/spaces/$spaceId`）
- **核心源码**：`apps/web/src/features/spaces/{SpaceHubView.tsx,SpaceHubHeader.tsx,SpaceOverviewDrawer.tsx,SpaceCollaborationTab.tsx}`
- **已归档截图**：
  - [文档 Tab 1440](./captures/space-hub/docs-1440-light.png) · [空间概览抽屉](./captures/space-hub/overview-drawer-1440.png) · [待办 Tab 1440](./captures/space-hub/tasks-tab-1440.png) · [协同 Tab 1440](./captures/space-hub/collab-tab-1440.png) · [移动端 390](./captures/space-hub/mobile-390-light.png)
- **缺失待补状态**：`⬜ 暗色模式 1440` · `⬜ 字段 Schema 编辑器弹窗` · `⬜ 待办 Tab 含非空任务态`

## 6. 文档阅读、写作与批注（`/docs/$docId`）
- **核心源码**：`apps/web/src/features/docs/{DocumentDetailView.tsx,DocumentHeaderBar.tsx,DocumentHeaderMenu.tsx,InlineDocumentMetaStrip.tsx,DocumentPropertiesGrid.tsx,OutlineTickScrubber.tsx}`、`packages/editor/src/core/{DocumentCanvasFrame.tsx,MarginaliaOverlay.tsx,MarginaliaHighlightCard.tsx,marginalia-surfaces.tsx}`
- **已归档截图**：
  - [长文+批注轨 1440 Inkade 浅色](./captures/document/article-1440-inkade-light.png) · [长文 1440 Linear 暗色](./captures/document/article-1440-linear-dark.png) · [表格 1024 窄桌面](./captures/document/article-table-1024-light.png) · [Inspector 打开态](./captures/document/inspector-open-1440.png) · [Inspector 批注 Tab](./captures/document/inspector-annotations-1440.png) · [行内属性表展开态](./captures/document/properties-grid-1440.png) · [顶栏 ··· 菜单](./captures/document/header-more-menu-1440.png) · [移动端 390](./captures/document/mobile-390-light.png)
- **缺失待补状态**：`⬜ Side Peek 轻侧预览抽屉` · `⬜ Split Pane 双栏对照` · `⬜ Clip 网页剪藏只读/解锁态` · `⬜ PDF 精读视图` · `⬜ Slash / 与 [[ 双链触发菜单及 Wikilink HoverCard` · `⬜ 加载骨架 DocumentDetailSkeleton`

## 7. 知识图谱与废纸篓（`/graph`、`/trash`；原 `/threads` 已于 Phase 2 退役并收口至 `/inbox`）
- **核心源码**：`apps/web/src/pages/graph/{GraphCanvas.tsx,GraphToolbar.tsx}`、`apps/web/src/pages/TrashPage.tsx`（原 `apps/web/src/features/threads/` 已物理删除）
- **已归档截图**：
  - [知识图谱 1440](./captures/graph/desktop-1440-light.png) · [废纸篓空态 1440](./captures/trash/empty-1440-light.png) · *历史归档对照（已退役 `/threads`）*：[AI 线程主态 1440](./captures/threads/desktop-1440-light.png) · [等待我处理矛盾空态](./captures/threads/waiting-empty-1440.png) · [定时简报弹窗](./captures/threads/briefings-1440.png)
- **缺失待补状态**：`⬜ Graph 节点选中抽屉与暗色态` · `⬜ Trash 含已删文档恢复/彻底删除态`

## 8. 全站设置体系（`/settings/*` 11 页 + 个人偏好弹窗 4 Tab）
- **核心源码**：`apps/web/src/pages/settings/{SettingsLayout.tsx,registry.ts,WorkspaceSettings.tsx,AppearanceSettings.tsx,TokensAndScopeSettings.tsx,IntegrationsSettings.tsx,CaptureSettings.tsx,SyncAndMirrorSettings.tsx,SecurityAndAuditSettings.tsx}`、`apps/web/src/components/SettingsModal.tsx`
- **已归档截图**：
  - [工作区与成员 1440](./captures/settings/workspace-1440-light.png) · [外观设置 1440](./captures/settings/appearance-1440-light.png) · [令牌与作用域 Linear 皮肤](./captures/settings/tokens-1440-linear-light.png) · [外部 Agent 与连接 1440](./captures/settings/integrations-1440-light.png) · [采集与导入 1440](./captures/settings/capture-1440-light.png) · [离线同步与镜像 1280](./captures/settings/sync-1280-light.png) · [安全与审计 1280](./captures/settings/security-1280-light.png) · [设置移动端 390](./captures/settings/mobile-390-light.png)
- **缺失待补状态**：`⬜ 空间管理 / 标签与模板 / 公开站点 / AI 检索 / 存储迁移 其余 5 页 1440 截图` · `⬜ 暗色设置全页` · `⬜ 表单校验报错态`

## 9. 全局浮层与导航 chrome
- **核心源码**：`apps/web/src/components/{QuickCaptureDrawer.tsx,CommandPalette.tsx,SettingsModal.tsx}`、`apps/web/src/components/workspace-sidebar/SidebarWorkspaceMenu.tsx`
- **已归档截图**：
  - [命令面板 ⌘K](./captures/overlays/command-palette-1440.png) · [工作区下拉菜单](./captures/overlays/workspace-menu-1440.png) · [个人偏好弹窗](./captures/overlays/preferences-modal-1440.png) · [QuickCapture 新建弹窗](./captures/overlays/quick-capture-1440.png) · [QuickCapture 原地扩大态](./captures/overlays/quick-capture-expanded-1440.png)
- **缺失待补状态**：`⬜ 附件绑定成功态` · `⬜ 401 单通道状态横幅与原地重登弹窗` · `⬜ 移动端底部抽屉新建态`

## 10. 错误态基准（404 / 500）
- **核心源码**：`apps/web/src/components/shell/ViewErrorBoundary.tsx`、`apps/web/src/features/docs/DocumentDetailView.tsx`、`apps/web/src/features/tasks/components/TasksWorkspaceContent.tsx`
- **已归档截图**：
  - [文档 404](./captures/error-states/doc-404-1440.png) · [不存在空间 404](./captures/error-states/space-404-1440.png) · [待办页 500 错报文档](./captures/error-states/tasks-500-1440.png)
- **缺失待补状态**：`⬜ 401 会话过期单横幅态` · `⬜ 离线只读降级态` · `⬜ 同步冲突解决弹窗修复态`

## 11. 3 套精简皮肤对照抽样 + 竞品标杆参考
- **现行 3 套皮肤（D1 基线）**：`inkade`（默认暖纸） · `minimal`（极简） · `linear`（冷灰 + 暖纸适配，参考 [令牌与作用域 Linear 皮肤](./captures/settings/tokens-1440-linear-light.png) 与 [文档 Linear 暗色](./captures/document/article-1440-linear-dark.png)）；历史 7 套实验性皮肤与 `pixel` 图标包已按 D1 决策退役，对应 `captures/skins/` 过时截图已于 W6-03 清理归零。
- **Linear 2026 实机参考（`ego-browser` 直连采集）**：
  - [工作区 6 项菜单](./captures/references/linear-2026/workspace-menu.png) · [Create Modal 默认态](./captures/references/linear-2026/create-modal-default.png) · [Create Modal 原地 Expand 态](./captures/references/linear-2026/create-modal-expanded.png) · [文档页与单边框批注卡](./captures/references/linear-2026/document-and-comment.png)

## 12. 原生移动端 Android 15 实机基线（`apps/mobile` · V2.3）

> 采集版本：`6600fee5`+P2 · `2026-12-17T07:14:17.000Z` · Android 15 `g1scan` 模拟器 · Expo SDK 58 Release APK 14/14 主流程 + 6/6 扩展屏全绿（0 fatal，22/22 视觉复检通过）。

| 截图 | Route | 文件 | 核心源码 |
| :--- | :--- | :--- | :--- |
| 连接页（浅色） | `/connect` | [connect-light.png](./captures/mobile-android/connect-light.png) | `apps/mobile/app/connect.tsx`、`apps/mobile/src/features/connect/ConnectFormFields.tsx`、`apps/mobile/src/features/connect/ConnectHeroHeader.tsx` |
| 今日大纲 Daily（浅色） | `/daily` | [daily-light.png](./captures/mobile-android/daily-light.png) | `apps/mobile/app/(tabs)/daily.tsx`、`apps/mobile/src/features/daily/DailyOutlineStream.tsx`、`apps/mobile/src/features/daily/DailyFocusTasksCard.tsx`、`apps/mobile/src/features/daily/DailySevenDayStrip.tsx` |
| 收件箱 Inbox（浅色） | `/inbox` | [inbox-light.png](./captures/mobile-android/inbox-light.png) | `apps/mobile/app/(tabs)/inbox.tsx`、`apps/mobile/src/features/inbox/InboxTriageList.tsx`、`apps/mobile/src/features/inbox/InboxFilterBar.tsx` |
| 知识库 Library（浅色） | `/library` | [library-light.png](./captures/mobile-android/library-light.png) | `apps/mobile/app/(tabs)/library.tsx`、`apps/mobile/src/features/library/LibraryDocumentsList.tsx`、`apps/mobile/src/features/library/LibraryFilterBar.tsx` |
| 空间聚合 Space Hub（浅色） | `/space/$spaceId` | [space-hub-light.png](./captures/mobile-android/space-hub-light.png) | `apps/mobile/app/space/[spaceId].tsx`、`apps/mobile/src/features/spaces/MobileSpaceHubScreen.tsx`、`apps/mobile/src/features/spaces/SpaceHubTabs.tsx` |
| 项目详情 Project（浅色） | `/project/$projectId` | [project-detail-light.png](./captures/mobile-android/project-detail-light.png) | `apps/mobile/app/project/[projectId].tsx`、`apps/mobile/src/features/projects/MobileProjectDetailScreen.tsx`、`apps/mobile/src/features/projects/ProjectOverviewTab.tsx` |
| 待办列表 Tasks（浅色） | `/tasks` | [tasks-light.png](./captures/mobile-android/tasks-light.png) | `apps/mobile/app/(tabs)/tasks.tsx`、`apps/mobile/src/features/tasks/MobileTasksTabScreen.tsx`、`apps/mobile/src/features/tasks/NativeTasksList.tsx` |
| 待办日程 Agenda（浅色） | `/tasks` | [tasks-agenda-light.png](./captures/mobile-android/tasks-agenda-light.png) | `apps/mobile/app/(tabs)/tasks.tsx`、`apps/mobile/src/features/tasks/MobileTasksTabScreen.tsx`、`apps/mobile/src/features/tasks/agenda/MobileAgendaView.tsx` |
| 待办未排期池（浅色） | `/tasks` | [tasks-unscheduled-light.png](./captures/mobile-android/tasks-unscheduled-light.png) | `apps/mobile/app/(tabs)/tasks.tsx`、`apps/mobile/src/features/tasks/MobileTasksTabScreen.tsx`、`apps/mobile/src/features/tasks/agenda/MobileAgendaUnscheduledSheet.tsx` |
| AI 线程 Threads（浅色） | `/threads` | [threads-light.png](./captures/mobile-android/threads-light.png) | `apps/mobile/app/threads.tsx`、`apps/mobile/src/features/threads/ThreadBindingCard.tsx`、`apps/mobile/src/features/threads/ThreadsFilterBar.tsx` |
| 搜索 Search（浅色） | `/search?q=Architecture` | [search-light.png](./captures/mobile-android/search-light.png) | `apps/mobile/app/search.tsx`、`apps/mobile/src/features/search/SearchBarHeader.tsx`、`apps/mobile/src/features/search/SearchResultsBody.tsx` |
| 快记 Capture（浅色） | `/capture?target=inbox&text=Android+E2E+Capture` | [capture-light.png](./captures/mobile-android/capture-light.png) | `apps/mobile/app/capture.tsx`、`apps/mobile/src/features/capture/CaptureComposerBody.tsx`、`apps/mobile/src/features/capture/CaptureAccessoryToolbar.tsx` |
| 快记多态切换与模板（浅色） | `/capture` | [capture-morph-light.png](./captures/mobile-android/capture-morph-light.png) | `apps/mobile/app/capture.tsx`、`apps/mobile/src/features/capture/CaptureComposerBody.tsx`、`apps/mobile/src/features/capture/CaptureAccessoryToolbar.tsx` |
| 文档阅读（浅色） | `/doc/$docId` | [doc-read-light.png](./captures/mobile-android/doc-read-light.png) | `apps/mobile/app/doc/[docId].tsx`、`apps/mobile/src/editor/DocumentCanvasSurface.tsx`、`apps/mobile/src/editor/DocumentDetailChromeOverlay.tsx` |
| 文档编辑（浅色） | `/doc/$docId` | [doc-edit-light.png](./captures/mobile-android/doc-edit-light.png) | `apps/mobile/app/doc/[docId].tsx`、`apps/mobile/src/editor/DocumentEditChrome.tsx`、`apps/mobile/src/editor/DocumentCanvasSurface.tsx` |
| 版本历史抽屉（浅色） | `/doc/$docId` | [doc-revisions-light.png](./captures/mobile-android/doc-revisions-light.png) | `apps/mobile/app/doc/[docId].tsx`、`apps/mobile/src/editor/DocumentRevisionsSheet.tsx`、`apps/mobile/src/editor/DocumentSheetsHost.tsx` |
| 设置 Hub（浅色） | `/settings` | [settings-hub-light.png](./captures/mobile-android/settings-hub-light.png) | `apps/mobile/app/settings.tsx`、`apps/mobile/src/features/settings/SettingsHubContent.tsx`、`apps/mobile/src/features/settings/SettingsSubScreenShell.tsx` |
| 外观设置（浅色） | `/settings/appearance` | [settings-appearance-light.png](./captures/mobile-android/settings-appearance-light.png) | `apps/mobile/app/settings/appearance.tsx`、`apps/mobile/src/features/settings/AppearanceSettingsContent.tsx`、`apps/mobile/src/features/settings/SettingsSubScreenShell.tsx` |
| 外观设置（暗色） | `/settings/appearance` | [settings-appearance-dark.png](./captures/mobile-android/settings-appearance-dark.png) | `apps/mobile/app/settings/appearance.tsx`、`apps/mobile/src/features/settings/AppearanceSettingsContent.tsx`、`apps/mobile/src/features/settings/SettingsSubScreenShell.tsx` |
| 阅读与排版设置（浅色） | `/settings/reading` | [settings-reading-light.png](./captures/mobile-android/settings-reading-light.png) | `apps/mobile/app/settings/reading.tsx`、`apps/mobile/src/features/settings/ReadingTypographySettingsContent.tsx`、`apps/mobile/src/features/settings/SettingsSubScreenShell.tsx` |
| 同步健康（浅色） | `/settings/sync` | [settings-sync-health-light.png](./captures/mobile-android/settings-sync-health-light.png) | `apps/mobile/app/settings/sync.tsx`、`apps/mobile/src/features/settings/SyncHealthContent.tsx`、`apps/mobile/src/features/settings/SettingsTelemetryList.tsx` |
| 工作区切换（浅色） | `/settings/workspace` | [settings-workspace-light.png](./captures/mobile-android/settings-workspace-light.png) | `apps/mobile/app/settings/workspace.tsx`、`apps/mobile/src/features/settings/WorkspaceSwitcherContent.tsx`、`apps/mobile/src/features/settings/SettingsSubScreenShell.tsx` |
