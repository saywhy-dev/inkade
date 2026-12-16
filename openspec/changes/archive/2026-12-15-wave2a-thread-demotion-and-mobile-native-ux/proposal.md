# Proposal

## Why

Inkade 当前将“线程与事前过程审批”抬升为跨端一级主导航，既在缺少对话现场上下文时诱发审批疲劳，又在原生移动端（`apps/mobile`）挤占了高频“待办”入口；与此同时，用户真正依赖的“事后文档 Diff 审阅 + 一键回滚”在 Web 端会因打开文档自动静默清零而丢失入口，在原生移动端更是完全缺位。本变更落地端分层战略（原生 App 为移动主力、Web 窄屏仅作兜底），将线程降格为静默溯源与异常兜底能力，并重塑原生移动端的导航与底部面板操作手感。

## What Changes

- **BREAKING（原生移动端底部主导航重排）**：
  - 将原生移动端底部 4 个一级 Tab 从 `今日 / 收件箱 / 知识库 / 线程` 升级为 **`今日 / 待办 / 收件箱 / 知识库`**（保留中间悬浮 `+ 快记` 并显式在 `tasks` 页显示）；`threads` 移出底部 Tab 退为次级入口，同时保留旧深链兼容重定向。
  - 在移出底部 `threadsBadge` 前，先把原生“等待输入 + **失败**”绑定提醒接入原生收件箱角标与顶部状态横幅，确保异常任务零漏报。
- **原生移动端任务操作全面 Bottom Sheet 化**：
  - 复用原生底部面板体系，在原生待办列表与日程中支持轻点操作/长按直接弹出底部快捷面板一键改状态、改排期（不暗改截止）及按现有排序键上移，替代手机端跨列拖拽；**不新增任务 `pinned` 字段**（零数据库 DDL 改动）。
- **事后文档 Diff 审阅闭环强化（Web + Mobile）**：
  - 取消 Web 打开文档后经延迟自动静默清除 `unreadAgentUpdate` 的行为，改为用户显式查看 Diff 或确认“标为已阅”后清除。
  - 在原生移动端文档菜单中补齐文档修订 Diff 对比与一键回滚/确认已阅能力（复用现役原生 Diff 渲染与 SDK 回滚接口，零后端改动）。
- **线程降格与 G1 只读说人话瘦身**：
  - 保留 `/threads` 路由作次级运行记录页（不破坏既有 E2E 与导航命令契约），将线程详情首屏收敛为“来源标题、当前进展或结论、跳回原宿主”，把线程 ID、工作目录、原始时间戳等技术字段折叠进“运行详情”，行内统一通过 `AdeThreadChip` 胶囊呈现溯源状态。

## Capabilities

### New Capabilities

- `mobile-native-navigation`: 原生移动端四格一级主导航（今日、待办、收件箱、知识库）、待办页悬浮快记保活、旧深链兼容，以及等待与失败 Agent 任务的提醒承接。
- `mobile-task-quick-sheet`: 原生移动端通过底部弹出面板单手完成任务状态切换、排期调整与手势冲突隔离，无需跨列拖拽且不新增数据库字段。
- `post-hoc-agent-review`: 强化“事前权限护栏 + 事后文档上下文内 Diff 审阅与回滚”闭环，取消 Web 自动清零未读审阅标记，补齐原生文档 Diff/回滚，并按 G1 精简次级线程详情首屏。

### Modified Capabilities

<!-- None: 零数据库 DDL 改动、零服务端改动、零 Sync 协议改动，不修改既有主规格契约。 -->

## Impact

- **Affected Packages & Apps**：
  - `apps/mobile`：`app/(tabs)/_layout.tsx`、`app/(tabs)/tasks.tsx`（去 detail 壳，守 `<= 220L` 路由壳墙）、`app/tasks.tsx`（深链重定向壳）、`src/shell/{FloatingCapsuleTabBar,floating-tab-bar-motion,tab-fab-visibility,deep-link-mapper}.ts`、`src/features/inbox/{TabsStatusBanners,inbox-helpers}.ts`、`src/features/tasks/{TaskListRowItem,TaskDetailMetaSection,agenda/MobileAgendaQuickSheet}.tsx`、移动端文档详情修订 Diff 与回滚入口（复用 `ThreadDiffPreview`）。
  - `apps/web`：`features/docs/useDocumentUiAndShortcuts.ts`（取消自动静默清除 `unreadAgentUpdate`）、`features/threads/{ThreadBindingCardParts,ThreadBindingProperties}.tsx`（G1 折叠技术属性）、侧栏默认 badge-gated 呈现。
  - `packages/i18n`：`zh-CN` / `en-US` 双语补齐 `mobile.tabs.tasks`、失败提醒与文档回滚文案。
- **V3 隔离与零后端依赖**：**零服务端代码改动、零 DB DDL 改动、零 Sync 协议改动**，不依赖主分支 V3.2 合入即可启动；不触碰 `apps/web/src/features/mobile-editor/**`（避免与 V3.5 冲突）。
