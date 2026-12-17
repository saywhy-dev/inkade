# inbox-triage-safety Specification

## Purpose

让用户在收件箱中明确预见归档和批量清理的影响范围与去向，不因默认动作意外移动文档，并能零打断地留下可选的保留备忘。

## Requirements

### Requirement: A1 原地归档与显式移动分离
所有端的收件箱归档动作 SHALL 仅更新文档的分拣归档状态并使其退出待处理队列，保留原空间归属、正文内容与独立未读标记；跨空间归类 MUST 通过显式的“移至目标空间并归档”动作完成。

#### Scenario: 单条归档留在原空间
- **WHEN** 用户在 Web 或移动端对收件箱中的任意文档触发按钮、手势或快捷键归档
- **THEN** 该文档退出收件箱待处理队列，重新读取时其所属空间与未读标记保持不变，不受工作区是否存在 Research 空间影响
- **AND** 用户执行撤销后恢复其归档前的分拣状态

#### Scenario: 显式移动并归档目标失效
- **WHEN** 用户选择目标空间执行“移至并归档”，但提交时目标空间不可写、已归档或权限已变更
- **THEN** 系统拒绝本次操作，原文档既不移动也不归档，并提示用户重新选择目标空间

### Requirement: A2 可预览的限定集合与单批提交
“14 天未更新” SHALL 作为可撤销的筛选条件而非独立写入口；批量归档与清理已读 MUST 仅作用于当前筛选条件内、已加载且经用户确认的文档集合，并由服务端以单次授权批处理提交。

#### Scenario: 叠加 14 天筛选与已加载集合边界
- **WHEN** 队列存在两页混合类型文档，用户仅加载第一页并筛选空间 A、未读及“14 天未更新”
- **THEN** 预览清单仅包含第一页中严格超过 14×24 小时未更新的合格条目，排除未加载页、其他空间、已归档与稍后处理条目，并按真实文档类型与原空间展示数量
- **AND** 若交集为空，不允许提交批量操作

#### Scenario: 条件变化使预览失效与单批结果反馈
- **WHEN** 用户在确认批量预览前修改了筛选条件或选择集合，或提交在线批量归档时其中某项无权写入
- **THEN** 筛选变化立即作废旧预览；服务端对整批目标统一执行权限校验与事务提交，无权或非法目标拒绝写入并明确回报，不产生未告知的静默越界改动

### Requirement: X7 零打断归档留句
收件箱 SHALL 允许用户在归档完成后从回执入口可选地补记保留理由，并在文档后续回看时展示、编辑或清空该备注，且不增加直接归档的必经步骤。

#### Scenario: 归档后补记与回看
- **WHEN** 用户完成一条收件箱归档后，通过回执中的可选入口输入保留理由并保存，随后在知识库或收件箱已归档视图重新打开该文档
- **THEN** 直接归档本身保持单步完成；已保存的保留理由在回看时可见并可修改或清除，不会改写文档正文内容或自动暴露至公开分享正文

### Requirement: Complete Inbox Filter Reset and Dedicated Domain Skeletons
Clearing filters from an empty Inbox queue SHALL reset `filterText`, `filterRules`, `unreadOnly`, and active bucket state simultaneously, while Inbox queue and detail panes SHALL render dedicated domain skeletons and properly aligned header slots instead of borrowing Library or TrackChanges skeletons.

#### Scenario: Clearing active filter rules and unread toggle from empty Inbox state
- **WHEN** an Inbox queue displays empty because `filterRules` or `unreadOnly` is active and the user clicks "Clear filters"
- **THEN** `filterRules`, `unreadOnly`, `filterText`, and tab constraints reset cleanly so unfiltered Inbox items reappear immediately rather than remaining locked empty

#### Scenario: Loading Inbox queue, detail pane, clip actions, and briefing cards
- **WHEN** Inbox queue/detail panes load or a Briefing failure card renders an error
- **THEN** Inbox displays structured queue/detail skeletons without double `p-2` padding, `InboxClipDetailView` separates left metadata from right actions, and Briefing errors show humanized localized explanations

### Requirement: Unified Inbox Conflict Triage and Digest Batch Rollback
Inbox `exceptions` (`待处理`) SHALL handle concurrent session conflicts inline (including "Stop one" and opening document Diff directly) alongside Mobile approval options and adjustments, while Inbox `digest` (`动态与简报`) SHALL surface `batchId` one-click rollback and "View Diff" actions directly on digest cards.

#### Scenario: Resolving an agent conflict or rolling back a quiet digest batch in Inbox
- **WHEN** a conflict or agent rewrite digest appears in `/inbox` and the user inspects it on Web or Mobile
- **THEN** conflicts offer "Stop one" and direct Diff navigation (`reviewDiff: true`), and digests offer direct "View Diff" plus one-click `batchId` rollback (respecting `isOperatorReadOnly` fail-closed gating)
