# workspace-status-clarity Specification

## Purpose

让线程空态、移动端提示以及日程、空间与批注统计口径诚实反映当前真实状态，避免将无待办误报为筛选失败或让用户困惑于不一致的计数。

## Requirements

### Requirement: D1 区分线程清零、额外筛空与异常
线程工作区 SHALL 严格区分加载中/加载失败、首次无线程、无待答清零与额外搜索或类型筛选无匹配四种空态，不得把“等我处理”视图本身计为额外筛选条件。

#### Scenario: 等我处理清零但存在运行中线程
- **WHEN** 工作区存在运行中的线程且当前没有需要用户回复的线程，用户切换到“等我处理”视图
- **THEN** 界面展示暂无待回复状态并提供查看运行中线程的快捷入口，不提示“筛选无结果”或要求重置视图

#### Scenario: 额外条件筛空与加载失败
- **WHEN** 用户在“等我处理”视图叠加了搜索词或类型过滤导致无结果，或列表请求失败
- **THEN** 筛空时重置动作仅清除搜索词或类型过滤并留在“等我处理”视图；加载中或加载失败时不得宣称已清零，须保留重试入口

### Requirement: D2 移动端移除桌面快捷键提示
窄屏移动端的收件箱队列尾部 SHALL 仅展示与触控设备一致的底部状态文案，不得出现键盘快捷键或桌面侧栏入口指引。

#### Scenario: 手机端收件箱拉到底部
- **WHEN** 用户在移动端或窄屏触控视口浏览收件箱且已加载全部条目
- **THEN** 队列尾部仅提示已到达底部，不出现“按 C 键”或“点击侧栏加号”等桌面端文案

### Requirement: M0 统计口径与可见范围一致
日程周视图标题、空间主页文档计数以及文档批注计数 SHALL 与其对应的可见列表或明确标注的统计单位保持一致。

#### Scenario: 日程可见列与空间计数一致
- **WHEN** 用户查看周视图（含周首日切换与跨年周）或进入包含子空间文档的空间主页
- **THEN** 日程周标题起止日与实际渲染的首末可见日期列一致；空间主页标签计数与下方列表口径一致，若分别表示直属与含子空间则显式标明两者单位

#### Scenario: 文档批注区分讨论数与消息数
- **WHEN** 一篇文档包含两条讨论且每条各有一条回复，用户在页边批注与右侧检查器之间切换
- **THEN** 两处显示的讨论数一致；若同时展示总消息数，必须以不同单位明确标注（如讨论数与消息数），不以同一标签展示两个互相冲突的数字

### Requirement: Reorganized Agent Settings IA and Unified Error-Gated Admin Panels
Settings SHALL organize into External Agents & Connections (wizard, 3-tier guardrails, connected kill switch, collapsible active session diagnostics, and `ContextPackPreviewPanel`), Capture & Ingest (Clipper/RSS/Webhook/Voice/Briefing), and Semantic Search & Built-in Intelligence, while all 12 admin panels enforce shared pending, retryable `isError`, honest empty, and `useSessionCapabilities` permission states with localized rule labels and mobile search clear affordance.

#### Scenario: Admin panel fails with 403 or network error or renders scope match rules
- **WHEN** a settings management panel (`WorkspaceMembersCard`, `WorkspaceInvitationsCard`, `TokensAndScopeSettings`, `SpacesSettings`, `ShareLinksSettings`, `PublicSitesSection`, `AuditLogsSettings`, `WorkflowStatesPanel`, `TemplatesSettings`, `RssPanel`, `WebhookPanel`, `StorageAndDataSettings`) fails to load or renders `ScopeRuleRowList`/`MatchTester`
- **THEN** the panel displays a retryable error state (never masking failure as an empty list), gates write controls by `useSessionCapabilities`, translates `matchTypeLabels`, and renders a clear button in `SettingsMobileHeader`

### Requirement: Humanized Error Messaging and Outcome-Oriented Sync Status
`resolveUserFacingError` SHALL translate plain string errors and sync dead-letter codes so all 20+ UI/editor error surfaces display plain localized guidance with collapsible technical details, while `SyncStatusPill` drops healthy `opacity-40` styling and presents outcome-oriented action prompts above collapsible queue diagnostics.

#### Scenario: Sync timeout, attachment failure, or editor query error occurs
- **WHEN** sync encounters `signal timed out`, a dead letter exists, or an attachment/capture/clipper/embedding/daily/editor error occurs
- **THEN** primary UI renders plain localized guidance without raw English error messages or kernel queue jargon (`Outbox`/`DeadLetter`/`Blob`), exposing raw diagnostics inside a collapsible details section alongside aligned banner margins
