# Proposal: Inkade 前端历史版本主链路与全仓 UI/UX 工艺全量修复（Wave 1→3）

## Why

一轮面向真实使用场景的 11 张截图审查叠加全仓只读扩散审计，暴露出两类系统性缺陷：
1. **高优功能与路由断链（7 项）**：用户在 Daily / Inbox / 非分栏知识库点选 Inspector 历史版本「打开版本历史审查」时，主画布停留在原文无反应；普通文档冷加载存在 `revisions` 竞态提前清空请求，且 `v1` 无法查看快照；Daily 文档深链丢弃 `nodeId`/`comment`/`heading`；Inspector `threads` 子目标为空分支且 `inspectorFocusSubTarget` 重开重复触发；另有 Onboarding `history.pushState` 路由绕行与 CmdK 每日随机回顾 `pendingSerendipity` 残留。
2. **共因型 UI/UX 工艺缺陷（11 张截图 + 全仓 6 类 39 处扩散）**：`PaneHeader` 主容器缺 `flex-1` 且渲染空右槽截断搜索框与 Tab 条；`Input` `endAddon` 嵌套 `icon-xs` 在 `--nest-radius` 规则下呈现贴边灰方块；无条件 `.inkade-scroll-fade-x` 与移动端 `pre`/table 遮罩在未溢出时淡化末尾文字；单 `MenuCheckboxItem` / 混排菜单产生空白左缩进槽；`SegmentedControl` 居中留白或窄屏溢出；多处 `opacity-0` 按钮常驻占宽挤压标题；`AgendaPlanningSidebar` 外层漏 `flex-col` 使内部任务列表无法独立滚动；PDF/Hero/Composer 浮层裁切及多处高频 `icon-xs`（24px）热区偏小；侧栏底栏按钮偏右且偏小（已确认左对齐并放大至 `icon-sm`）。

## What Changes

- **Wave 1 · 功能断链与版本审查主链路**：修复 `useHistoryReviewState` 冷加载竞态与 `v1` 快照；全宿主（Daily / Inbox / 非分栏 Library）打通 `requestDocumentReview`；向 `DailyOutlineView` 透传深链参数；实现 Inspector 焦点一次消费并修复 `threads`/`properties` 映射；`InspectorActivityTimelineSection` 默认聚焦可读版本历史、底层审计日志归入 `审计` Tab；修复 `OnboardingGuideCard` 与 `GlobalCommandPalette` 路由/状态漏洞。
- **Wave 2 · 核心原语与 11 张截图直接缺陷**：修复 `PaneHeader`、`WorkspaceSearchInput` 内嵌圆钮、条件化横向 scroll-fade、QuickCapture 菜单、收件箱分段条、知识库列表行悬浮速览、Hero `compactTop` 防裁切、Agenda `flex-col` 与容量条排版、侧栏底栏三按钮左对齐并放大为 `icon-sm`。
- **Wave 3 · 全仓 6 类 39 处同类扩散与跨端回归**：清理菜单混排、窄栏 `SegmentedControl`、Header/Badge 挤压、`Input endAddon`（含 Clipper）、剩余 `opacity-0` 占宽、PDF/Composer 浮层裁切、移动端编辑器条件遮罩与高频工具栏热区，同步刷新 `prepare:mobile-editor` 与相关单测。

## Capabilities

### New Capabilities

- `frontend-history-and-navigation-chains`: 覆盖全宿主文档历史版本审查消费链路、冷加载竞态防护、Daily 深链透传、Inspector 焦点一次性消费与清洁版本时间线能力。
- `frontend-ui-craft-and-diffusion`: 覆盖共享原语（`PaneHeader`、输入框内嵌微缩钮、条件化横滚渐隐）、11 处核心界面工艺修复及全仓同类 UI/UX 扩散治理。

### Modified Capabilities

<!-- None -->

## Impact

- **Affected Packages & Apps**：
  - `packages/ui`：`composites/PaneHeader.tsx`、`primitives/segmented-control.tsx`、`control-ui/adapters/`、`theme/tokens-base.css`
  - `packages/editor`：`src/composer/`、`src/core/{DocumentCanvasFrame.tsx,DocumentFindBar.tsx,MarginaliaHighlightCard.tsx}`、`src/outline/outline-editor/OutlineToolbarHeader.tsx`
  - `packages/editor-host`：`src/mobile-editor-canvas.css`（及 `apps/mobile/assets/web-dist` parity 同步）
  - `apps/web`：`features/{docs,daily,inbox,library,tasks,spaces,projects,shell,threads}/`、`components/{WorkspaceSidebar.tsx,WorkspaceSwitcher.tsx,OnboardingGuideCard.tsx,GlobalCommandPalette.tsx,quick-capture/,workspace-sidebar/,command-palette/}`、`pages/{settings/,graph/}`
  - `apps/clipper`：`src/ui/{sidepanel/SidePanelRelatedTab.tsx,options/{OptionsAiSection.tsx,OptionsConnectionSection.tsx,OptionsSitesSection.tsx}}`
  - `packages/i18n`：如新增或微调文案，保证 `zh-CN` / `en-US` 100% 对称。
- **零 DB DDL、零新第三方依赖、零协议破坏、零棘轮放宽**。