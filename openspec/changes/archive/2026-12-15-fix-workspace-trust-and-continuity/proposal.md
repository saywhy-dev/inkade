# Proposal

## Why

用户在 Inkade 日常工作流中正频繁遭遇四类可复现的信任与连续性断链：收件箱“归档”会隐式将文档移去 `Research` 空间且“14 天陈旧清理”无视当前筛选；“今日”页与高亮列表点击任务标题会跳往项目页而非打开目标任务；快记模式混用对象/时间/动作且回执不完整；线程“等我处理”清零被错判为筛选失败，手机端仍提示桌面快捷键。本变更仅修复这些高置信度、零数据库 DDL 改动的体验硬伤，避免与正在推进的 Foundation V3（V3.2–V3.5）底座施工冲突。

## What Changes

- **BREAKING（收件箱归档与批量范围语义收紧）**：
  - Web 与 Mobile 的“归档”仅变更 `triage.archived = true`，保留文档原空间、正文与独立未读态，不再隐式迁移至 `Research` 空间；归类迁移必须走显式“移至…并归档”。同步更新相关调用方、文案、快捷键反馈与测试，不保留旧语义开关。
  - “14 天未更新”由独立批量写按钮改为可撤销的筛选条件；批量归档与清理已读仅作用于“当前筛选 ∩ 已加载 ∩ 预览确认”的明确集合，新增服务端单事务批量 triage 命令（沿 `CommandPipeline`），消除前端 `for` 循环逐条提交导致的半途状态失真。
  - 直接复用现役 `DocumentTriageState.noteMarkdown` 与 `InboxTriageQuickNoteSection`，在归档回执中提供可选“留一句备忘”入口并在文档回看处展示（零 schema 改动）。
- **今日与高亮按稳定 ID 直达任务详情、手机端常驻全部待办入口并返回原位**：
  - 修复今日页 3 处任务标题入口（`DailyTodayFocusStrip`、`DailyFocusTasksList`、`DailyFocusTasksSection`）与 `LibraryHighlightsMode` 传参，携带 `taskId`（及可选 `commentId`）直接打开 `TaskDetailDrawer`；完成勾选、排期、项目名分别只执行自身动作。
  - 在 Web 移动端窄屏今日页（包括当日 0 任务状态）补充常驻的“全部待办”入口，与原生 `daily.tsx` 保持对等，不改动现有 4 格底部主导航。
  - 目标不在当前列表筛选内时按授权 ID 加载详情，不清空现有筛选；关闭详情或系统返回保留原日期、滚动锚点、焦点及未提交的大纲草稿。
- **快记动词化与统一回执**：
  - 将 4 种快记模式标签统一为明确的结果动作（写文档 / 建待办 / 追加到目标日 / 存剪藏），在输入区附近明示落点；切换模式保留共有文本并确认不可继承内容。
  - 将 `quick-capture-receipt.ts` 的结果与恢复契约扩展至 4 种模式；正文已保存而部分附件失败时，仅重试失败附件，不重复新建正文。
- **状态诚实性与 3 处数字口径校准**：
  - 修复 `thread-projections.ts` 将 `askView !== "all"` 视为 `hasActiveFilters` 的缺陷，严格区分加载中/失败、无待答清零、额外筛选无匹配与首次接入。
  - 移除手机端收件箱队尾的“按 C 键 / 侧栏加号”桌面文案。
  - 在当前构建上实查周历标题终点、空间页 `documentCount` 与列表条数、长文批注讨论数与消息数 3 处口径：若是缺陷当场修复，若是统计单位不同则显式标注单位。

## Capabilities

### New Capabilities

- `inbox-triage-safety`: 收件箱原地归档、显式移动并归档、可预览限定集合的单事务批量分拣，以及复用 `triage.noteMarkdown` 的可选归档留句。
- `task-direct-navigation`: 从今日与高亮按稳定任务/讨论 ID 直达 `TaskDetailDrawer`，支持筛选外目标查看、移动端今日页常驻全部待办入口，并在返回时保留来源视图与未提交草稿。
- `quick-capture-clarity`: 面向结果的四种快记入口、模式切换草稿保护，以及覆盖全部模式且支持附件单点重试的统一回执契约。
- `workspace-status-clarity`: 线程清零/筛空/异常空态分离、移动端去桌面快捷键文案，以及日程/空间/批注三处统计口径的一致与可读性。

### Modified Capabilities

<!-- None: 本变更不修改现有主规格契约（pane-seam-geometry、unified-task-composer、anchored-drag-and-drop、enterprise-agenda-calendar、server-command-pipeline 等均原样沿用）。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/core`：收件箱 14 天筛选与批量 triage 请求/响应 schema（复用现役 `DocumentTriageState`，无新增实体或表）。
  - `apps/server`：在 `routes/v1/documents.ts` 与 `services/document/` 新增受 `CommandPipeline` 与 6-mouth Scope Pushdown 保护的批量 triage 命令（`POST /api/v1/documents/batch-triage`）。
  - `packages/sdk`：为批量 triage 端点补充类型化客户端方法。
  - `apps/web` & `apps/mobile`：收件箱归档/批量预览/回执留句、今日与高亮任务路由直达、`TaskDetailDrawer` 筛选外单项加载与返回恢复、快记控件与回执、线程空态与三处计数展示。
  - `packages/i18n`：`zh-CN` / `en-US` 100% 对称更新文案（无硬编码中英文）。
- **Explicit Non-Goals（零撞车边界）**：
  - **不改动数据库 DDL（`0000_enterprise_kernel.sql`）或 Sync 协议版本**；复杂离线 5 态批量 Saga 留待 V3.3 + V3.4a。
  - 不做 M3 全站 12 屏视觉大翻新、不做 E/F/G/X1–X6（已拆分至 [`docs/archive/WORKSPACE-TRUST-CONTINUITY-ROADMAP.md`](../../../../docs/archive/WORKSPACE-TRUST-CONTINUITY-ROADMAP.md) 后续批次或决策账本）、不引入新第三方依赖。
