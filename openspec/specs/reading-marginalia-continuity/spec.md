# reading-marginalia-continuity Specification

## Purpose

统一文档页边批注与右侧检查器的编辑互斥、草稿持久化与筛选视图口径，避免用户在同一文档中同时打开多个冲突编辑框或在切换视图时丢失未发送内容。

## Requirements

### Requirement: C1 页边与检查器单一编辑面及草稿保留
文档阅读与编辑视图中的页边批注与右侧检查器 SHALL 共享当前选中锚点、编辑目标与未发送草稿；同一时间仅允许展开一个完整讨论编辑面，在两者间切换或切离批注标签页时 MUST 保留未发草稿与原文定位。

#### Scenario: 页边输入草稿后切入右侧检查器
- **WHEN** 用户在页边批注卡片中输入尚未发送的回复或修改草稿，随后打开右侧检查器的批注标签页继续查看同一条讨论
- **THEN** 页边编辑框自动收敛，检查器完整承接未发送草稿与对应原文高亮锚点，且切到检查器其他标签页再切回时草稿不丢失

#### Scenario: 统一筛选集合与计数一致
- **WHEN** 用户在检查器将批注筛选切换为仅看未解决项
- **THEN** 页边批注轨与检查器基于同一筛选结果展示对应条目与一致的讨论数/消息数，新增回复到达不将正文滚动偏离当前阅读位置

### Requirement: Unified Agent Mention Primitive with Honest Idle Placeholders
Annotations, task comments, document discussions, and selection notes SHALL unify `@agent` autocomplete and wake dispatch through the shared `agent-mention` core primitive, clearing stale `mentionBindingId` selections automatically when a session becomes inactive and displaying neutral Agent-free placeholders whenever no active session or online Bridge exists.

#### Scenario: Task comment or document discussion when no active session or online Bridge exists
- **WHEN** a user opens Task Comments, Document Discussion (`InspectorAnnotationsTab`), `MarginaliaReplyComposer`, or `SuggestionHunkCard` with zero active sessions and no online Bridge
- **THEN** input placeholders present neutral non-Agent text without misleading `@agent` / ADE prompts, and any previously selected `mentionBindingId` that becomes released/inactive clears before submit

#### Scenario: Triggering `@agent` across unified comment and discussion surfaces with active sessions
- **WHEN** an active session exists and a user types `@` in any annotation, task comment, or document discussion composer
- **THEN** the shared `@agent` mention selector attaches the target binding cleanly and forwards mention wake on submit

### Requirement: Inherited Agent Provenance Noise Reduction in Daily Outline
When a parent outline node has `authorType === "agent"`, descendant child nodes in Daily Outline SHALL inherit agent provenance by default without rendering bright blue `Agent` pills under every row, reserving provenance indicators for mixed human/agent boundaries or on-demand inspection.

#### Scenario: Viewing a multi-item agent-authored Morning Briefing tree in Daily Outline
- **WHEN** an agent-authored parent outline node contains 10+ agent-authored child briefing items
- **THEN** child rows omit repetitive per-row bright blue `Agent` pill badges while preserving provenance lookup on the parent/boundary node
