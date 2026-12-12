# Inkade 全站页面资料与视觉基线总图鉴（INDEX）

> **最新实测 · main@5519c29b**：[97 张审查截图及证据](./review-5519c29b/MANIFEST.md) · [29 项发现](./review-5519c29b/Inkade-Review.md) · [五批整改计划](./review-5519c29b/REMEDIATION-PLAN.md)
> 下列新增现场链接用于复现和对照，不替代原有 Showcase 基准，也不代表缺陷已修复。

> **Showcase 基线快照**：`d1d86fe4`（Wave 0–4B 后的基线，采集源：隔离 Showcase 实例，含 7 Space / 文档 / 任务 / 收件箱 / AI 线程 / 批注）<br>
> **机器清单**：[manifest.json](./manifest.json)（60 张精选代表图：56 张实机页面态 + 4 张 Linear 2026 标杆参考）  
> **更新规范**：见 [README.md](./README.md) · **历史视觉专项账本**：[../VISUAL-AND-UX-DEFECT-AUDIT-RECORD.md](../VISUAL-AND-UX-DEFECT-AUDIT-RECORD.md) · **历史视觉专项计划**：[../UIUX-CRAFT-REMEDIATION-PLAN.md](../UIUX-CRAFT-REMEDIATION-PLAN.md)

---

## 1. 今日大纲（`/daily`）
- **最新现场**：[移动端 390](./review-5519c29b/daily390.png) · [离线刷新](./review-5519c29b/offReload.png) · [联网恢复](./review-5519c29b/offAfter.png) · [退出前](./review-5519c29b/lost1.png) · [重连后](./review-5519c29b/lost3.png)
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
- **筛选与详情**：[直接筛选](./review-5519c29b/p1empty.png) · [加载后再筛](./review-5519c29b/p1present.png) · [抽屉 768](./review-5519c29b/dt768.png) · [负责人命中 390](./review-5519c29b/dt390.png) · [备注叠字 320](./review-5519c29b/wrap320.png) · [项目统计](./review-5519c29b/projectCount.png) · [Android 搜索跳转](./review-5519c29b/native207later.png)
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
- **文档与跨端**：[保存冲突](./review-5519c29b/articleConflict.png) · [Web 编辑](./review-5519c29b/webB.png) · [Android 重连后](./review-5519c29b/webAfterNative.png) · [原生大纲](./review-5519c29b/nativeEdit.png)
- **核心源码**：`apps/web/src/features/docs/{DocumentDetailView.tsx,DocumentHeaderBar.tsx,DocumentHeaderMenu.tsx,InlineDocumentMetaStrip.tsx,DocumentPropertiesGrid.tsx,OutlineTickScrubber.tsx}`、`packages/editor/src/core/{DocumentCanvasFrame.tsx,MarginaliaOverlay.tsx,MarginaliaHighlightCard.tsx,marginalia-surfaces.tsx}`
- **已归档截图**：
  - [长文+批注轨 1440 Inkade 浅色](./captures/document/article-1440-inkade-light.png) · [长文 1440 Linear 暗色](./captures/document/article-1440-linear-dark.png) · [表格 1024 窄桌面](./captures/document/article-table-1024-light.png) · [Inspector 打开态](./captures/document/inspector-open-1440.png) · [Inspector 批注 Tab](./captures/document/inspector-annotations-1440.png) · [行内属性表展开态](./captures/document/properties-grid-1440.png) · [顶栏 ··· 菜单](./captures/document/header-more-menu-1440.png) · [移动端 390](./captures/document/mobile-390-light.png)
- **缺失待补状态**：`⬜ Side Peek 轻侧预览抽屉` · `⬜ Split Pane 双栏对照` · `⬜ Clip 网页剪藏只读/解锁态` · `⬜ PDF 精读视图` · `⬜ Slash / 与 [[ 双链触发菜单及 Wikilink HoverCard` · `⬜ 加载骨架 DocumentDetailSkeleton`

## 7. AI 线程、知识图谱与废纸篓（`/threads`、`/graph`、`/trash`）
- **核心源码**：`apps/web/src/features/threads/ThreadsView.tsx`、`apps/web/src/pages/graph/{GraphCanvas.tsx,GraphToolbar.tsx}`、`apps/web/src/pages/TrashPage.tsx`
- **已归档截图**：
  - [AI 线程主态 1440](./captures/threads/desktop-1440-light.png) · [等待我处理矛盾空态](./captures/threads/waiting-empty-1440.png) · [定时简报弹窗](./captures/threads/briefings-1440.png) · [知识图谱 1440](./captures/graph/desktop-1440-light.png) · [废纸篓空态 1440](./captures/trash/empty-1440-light.png)
- **缺失待补状态**：`⬜ Threads 冲突审阅态` · `⬜ Graph 节点选中抽屉与暗色态` · `⬜ Trash 含已删文档恢复/彻底删除态`

## 8. 全站设置体系（`/settings/*` 10 页 + 个人偏好弹窗 4 Tab）
- **存储与镜像**：[镜像执行](./review-5519c29b/actualMirror.png) · [导出回执](./review-5519c29b/zipSuccess.png) · [孤儿预览](./review-5519c29b/wrong-orphans.png) · [清理结果](./review-5519c29b/cleaned.png)
- **核心源码**：`apps/web/src/pages/settings/{SettingsLayout.tsx,registry.ts,WorkspaceSettings.tsx,AppearanceSettings.tsx,TokensAndScopeSettings.tsx,SyncAndMirrorSettings.tsx,SecurityAndAuditSettings.tsx}`、`apps/web/src/components/SettingsModal.tsx`
- **已归档截图**：
  - [工作区与成员 1440](./captures/settings/workspace-1440-light.png) · [外观设置 1440](./captures/settings/appearance-1440-light.png) · [令牌与作用域 Linear 皮肤](./captures/settings/tokens-1440-linear-light.png) · [离线同步与镜像 1280](./captures/settings/sync-1280-light.png) · [安全与审计 1280](./captures/settings/security-1280-light.png) · [设置移动端 390](./captures/settings/mobile-390-light.png)
- **缺失待补状态**：`⬜ 空间管理 / 标签与模板 / 公开站点 / AI 检索 / AI 接入 / 存储迁移 其余 6 页 1440 截图` · `⬜ 暗色设置全页` · `⬜ 表单校验报错态`

## 9. 全局浮层与导航 chrome
- **快记与剪藏**：[390 快记](./review-5519c29b/quick.png) · [待提交附件](./review-5519c29b/inFlight.png) · [扩展离线队列](./review-5519c29b/clipqueue.png)
- **核心源码**：`apps/web/src/components/{QuickCaptureDrawer.tsx,CommandPalette.tsx,SettingsModal.tsx}`、`apps/web/src/components/workspace-sidebar/SidebarWorkspaceMenu.tsx`
- **已归档截图**：
  - [命令面板 ⌘K](./captures/overlays/command-palette-1440.png) · [工作区下拉菜单](./captures/overlays/workspace-menu-1440.png) · [个人偏好弹窗](./captures/overlays/preferences-modal-1440.png) · [QuickCapture 新建弹窗](./captures/overlays/quick-capture-1440.png) · [QuickCapture 原地扩大态](./captures/overlays/quick-capture-expanded-1440.png)
- **缺失待补状态**：`⬜ 附件绑定成功态` · `⬜ 401 单通道状态横幅与原地重登弹窗` · `⬜ 移动端底部抽屉新建态`

## 10. 错误态基准（404 / 500）
- **错误现场**：[窄屏冲突遮挡](./review-5519c29b/resolve375.png) · [桌面冲突](./review-5519c29b/resolveDesktop.png) · [另存失败](./review-5519c29b/copyFailed.png) · [刷新后](./review-5519c29b/copyReload.png) · [附件死信](./review-5519c29b/deadReload.png)
- **核心源码**：`apps/web/src/components/shell/ViewErrorBoundary.tsx`、`apps/web/src/features/docs/DocumentDetailView.tsx`、`apps/web/src/features/tasks/components/TasksWorkspaceContent.tsx`
- **已归档截图**：
  - [文档 404](./captures/error-states/doc-404-1440.png) · [不存在空间 404](./captures/error-states/space-404-1440.png) · [待办页 500 错报文档](./captures/error-states/tasks-500-1440.png)
- **缺失待补状态**：`⬜ 401 会话过期单横幅态` · `⬜ 离线只读降级态` · `⬜ 同步冲突解决弹窗修复态`

## 11. 10 套皮肤对照抽样 + 竞品标杆参考
- **皮肤抽样**：[Sketch 令牌页](./captures/skins/sketch-tokens-1440.png) · [XP 待办页](./captures/skins/xp-tasks-1440.png) · [Windows 98 令牌页](./captures/skins/windows98-tokens-1440.png)（`⬜ 待补：cuicui / mastra / rig / modern-apple 抽样图`）
- **Linear 2026 实机参考（`ego-browser` 直连采集）**：
  - [工作区 6 项菜单](./captures/references/linear-2026/workspace-menu.png) · [Create Modal 默认态](./captures/references/linear-2026/create-modal-default.png) · [Create Modal 原地 Expand 态](./captures/references/linear-2026/create-modal-expanded.png) · [文档页与单边框批注卡](./captures/references/linear-2026/document-and-comment.png)
