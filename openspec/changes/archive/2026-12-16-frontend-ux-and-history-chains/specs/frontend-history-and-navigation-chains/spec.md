# Spec Delta — frontend-history-and-navigation-chains

## Purpose

保障用户在文档详情、每日笔记、收件箱与知识库中点击历史版本审查、深链跳转、线程定位与快捷命令时具备确定性、无竞态、无跨页残留污染的完整交互链路，并让检查器「动态」面板默认呈现人类可读的版本变更。

## ADDED Requirements

### Requirement: FH-1 历史版本审查无竞态且支持全宿主与首版快照
系统 SHALL 在 `revisions` 查询就绪后才消费并清除 `documentReviewRequest`，不得在列表为空时提前丢弃请求；当选中 `v1` 或仅存在单一版本时，系统 MUST 渲染该版本的可读快照而非空白无变更占位；Daily 文档（含 `/daily` 路由与 `/library` 分栏中的 Daily 文档）、Inbox 文档详情与非分栏 Library 宿主均 MUST 能够响应版本历史审查请求，并在切换文档或离开宿主时清理未消费请求。

#### Scenario: 在知识库分栏或每日笔记中点击 Daily 文档的 v9 版本历史
- **WHEN** 用户在 Daily 文档右轨检查器的「动态」列表中点击 `v9` 的「打开版本历史审查」
- **THEN** 主画布立即切换至历史版本审查视图并展示 `v8` 至 `v9` 的大纲变更快照与恢复入口，不再静默停留在原文

#### Scenario: 冷加载状态下直接请求打开特定历史版本或 v1
- **WHEN** `revisionsQuery` 仍在加载中时收到指向 `v7` 的 `documentReviewRequest`（或用户点击 `v1`）
- **THEN** 系统等待版本列表就绪后精确定位 `v7`（或展示 `v1` 首版快照）再清除请求，不会被默认最新对比覆写

### Requirement: FH-2 检查器动态信息分层与一次性焦点消费
检查器「动态」面板默认视图 SHALL 聚焦可读的版本历史与线程活动，不得将带原始机器 ID（如 `nod_...`、`doc_...`）的底层审计记录与版本卡片成对刷屏混排；底层审计流水 MUST 收纳在「审计」筛选标签内。`inspectorFocusSubTarget` MUST 在首次消费后立即清空，防止关闭重开检查器时重复弹出分享或强切筛选；`openBindingInHostOrTab` 在无宿主适配器时 MUST 导航至绑定所属文档并定位对应线程，不得静默落入空分支。

#### Scenario: 打开分享目标后关闭并重新打开检查器
- **WHEN** 用户通过分享入口触发 `openInspectorTab("share")`，随后关闭检查器并用快捷键重新打开
- **THEN** 检查器正常以常规态打开，不会再次自动弹出分享区或强制切回旧筛选

### Requirement: FH-3 Daily 深链透传与路由状态卫生
`DocumentDetailView` 渲染 Daily 大纲分支时 MUST 透传 `focusNodeId`、`focusCommentId` 与 `focusHeading`，保证反链、块深链、收件箱评论回复与宿主锚点能够定位高亮目标块；`OnboardingGuideCard` 跳转今日页 MUST 通过应用路由而非 `window.history.pushState`；`GlobalCommandPalette` 的每日随机回顾在导航被拦截或取消时 MUST 清理待执行状态与 DOM 观察器。

#### Scenario: 从反向链接或收件箱评论回复跳转至 Daily 文档节点
- **WHEN** 用户点击指向某篇 Daily 文档特定 `nodeId` 或 `commentId` 的深链
- **THEN** Daily 大纲视图接收并高亮滚动至目标节点，不再静默忽略查询参数
