# Spec Delta

## MODIFIED Requirements

### Requirement: FH-2 检查器动态信息分层与一次性焦点消费
检查器「动态」面板默认视图 SHALL 聚焦可读的版本历史与活跃外部会话胶囊（复用统一纠偏输入条支持步骤展开、追问、审批与停止），不得将底层审计流水与版本卡片混排（审计收敛于「审计」标签）；`inspectorFocusSubTarget` MUST 首次消费后清空；`openBindingInHostOrTab` 无宿主适配器时 MUST 导航至目标实体或 `/inbox`。

#### Scenario: 打开分享目标后关闭并重新打开检查器
- **WHEN** 用户通过分享入口触发 `openInspectorTab("share")`，随后关闭检查器并用快捷键重新打开
- **THEN** 检查器正常以常规态打开，不会再次自动弹出分享区或强制切回旧筛选

#### Scenario: 在文档检查器胶囊内追问或停止外部会话
- **WHEN** 文档存在关联的外部会话且用户展开检查器「动态」中的会话胶囊发送追问或点击停止
- **THEN** 会话胶囊通过统一 `ThreadSteeringBar` 发出纠偏或在操作后更新状态，无需跳转已拆除的 `/threads`

## ADDED Requirements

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
