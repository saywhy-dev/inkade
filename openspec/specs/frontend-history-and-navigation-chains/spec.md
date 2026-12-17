# frontend-history-and-navigation-chains Specification

## Purpose

保障用户在文档详情、每日笔记、收件箱与知识库中点击历史版本审查、深链跳转、线程定位与快捷命令时具备确定性、无竞态、无跨页残留污染的完整交互链路，并让检查器「动态」面板默认呈现人类可读的版本变更。

## Requirements

### Requirement: FH-1 历史版本审查无竞态且支持全宿主与首版快照
系统 SHALL 在 `revisions` 查询就绪后才消费并清除 `documentReviewRequest`，不得在列表为空时提前丢弃请求；当选中 `v1` 或仅存在单一版本时，系统 MUST 渲染该版本的可读快照而非空白无变更占位；Daily 文档（含 `/daily` 路由与 `/library` 分栏中的 Daily 文档）、Inbox 文档详情与非分栏 Library 宿主均 MUST 能够响应版本历史审查请求，并在切换文档或离开宿主时清理未消费请求。

#### Scenario: 在知识库分栏或每日笔记中点击 Daily 文档的 v9 版本历史
- **WHEN** 用户在 Daily 文档右轨检查器的「动态」列表中点击 `v9` 的「打开版本历史审查」
- **THEN** 主画布立即切换至历史版本审查视图并展示 `v8` 至 `v9` 的大纲变更快照与恢复入口，不再静默停留在原文

#### Scenario: 冷加载状态下直接请求打开特定历史版本或 v1
- **WHEN** `revisionsQuery` 仍在加载中时收到指向 `v7` 的 `documentReviewRequest`（或用户点击 `v1`）
- **THEN** 系统等待版本列表就绪后精确定位 `v7`（或展示 `v1` 首版快照）再清除请求，不会被默认最新对比覆写

### Requirement: FH-2 检查器动态信息分层与一次性焦点消费
检查器「动态」面板默认视图 SHALL 聚焦可读的版本历史与活跃外部会话胶囊（复用统一纠偏输入条支持步骤展开、追问、审批与停止），不得将底层审计流水与版本卡片混排（审计收敛于「审计」标签）；`inspectorFocusSubTarget` MUST 首次消费后清空；`openBindingInHostOrTab` 无宿主适配器时 MUST 导航至目标实体或 `/inbox`。

#### Scenario: 打开分享目标后关闭并重新打开检查器
- **WHEN** 用户通过分享入口触发 `openInspectorTab("share")`，随后关闭检查器并用快捷键重新打开
- **THEN** 检查器正常以常规态打开，不会再次自动弹出分享区或强制切回旧筛选

#### Scenario: 在文档检查器胶囊内追问或停止外部会话
- **WHEN** 文档存在关联的外部会话且用户展开检查器「动态」中的会话胶囊发送追问或点击停止
- **THEN** 会话胶囊通过统一 `ThreadSteeringBar` 发出纠偏或在操作后更新状态，无需跳转已拆除的 `/threads`

### Requirement: FH-3 Daily 深链透传与路由状态卫生
`DocumentDetailView` 渲染 Daily 大纲分支时 MUST 透传 `focusNodeId`、`focusCommentId` 与 `focusHeading`，保证反链、块深链、收件箱评论回复与宿主锚点能够定位高亮目标块；`OnboardingGuideCard` 跳转今日页 MUST 通过应用路由而非 `window.history.pushState`；`GlobalCommandPalette` 的每日随机回顾在导航被拦截或取消时 MUST 清理待执行状态与 DOM 观察器。

#### Scenario: 从反向链接或收件箱评论回复跳转至 Daily 文档节点
- **WHEN** 用户点击指向某篇 Daily 文档特定 `nodeId` 或 `commentId` 的深链
- **THEN** Daily 大纲视图接收并高亮滚动至目标节点，不再静默忽略查询参数

### Requirement: History Review Header Takeover, Responsive Collapse, and Direct Diff Route
Entering History Review SHALL suppress the main document edit header, collapse sidebars below `1024px`, render the diff center column inside a stabilized `ScrollArea`, localize revision apply summaries, expose `openDocument(id, { reviewDiff: true })`, and render loading/error states cleanly on the Inspector `all` activity filter.

#### Scenario: Opening document diff directly from Inbox or Revision Review at narrow or split widths
- **WHEN** a user triggers `openDocument(id, { reviewDiff: true })` from Inbox or opens History Review inside a `<1024px` / split viewport
- **THEN** the document opens directly in History Review mode with main edit controls collapsed, sidebars folded below `1024px`, scrollable diff panes, and localized apply summaries

#### Scenario: Inspector all filter while revisions are loading or failing
- **WHEN** Inspector `activityFilter` is `"all"` and the revisions query is pending or fails with an error
- **THEN** the timeline displays explicit loading skeleton or retryable error callout instead of showing a misleading empty state

### Requirement: Honest Space Collaboration Count and Live Source Parity
`SpaceHubHeader` collaboration tab badge count and `SpaceCollaborationTab` rendered content SHALL read from the same data source (either converging both exclusively on `openCommentCount` or injecting live workspace session cards into `SpaceCollaborationTab` without hardcoded `bindings: []` and removing `/threads` navigation).

#### Scenario: Viewing Space Hub collaboration badge and opening the Collaboration tab
- **WHEN** a Space displays a non-zero collaboration count in `SpaceHubHeader` and the user switches to `SpaceCollaborationTab`
- **THEN** the items rendered inside `SpaceCollaborationTab` match the badge count truth with zero hardcoded empty `bindings: []` mismatch and zero broken `/threads` jump buttons
