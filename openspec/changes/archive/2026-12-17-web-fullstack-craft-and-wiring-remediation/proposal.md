# Proposal: Inkade Web 全链路闭环、安全与基础交互基建系统性治理（Wave 1–4）

## Why
通过真实浏览器走查（24 项具体 UI/交互/崩溃问题）与覆盖全仓 10 个模块（M1–M10）的只读源码深度审计，发现 Inkade 当前存在 **12 类系统性底层根因（D1–D12）**，集中表现为：
1. **严重阻断与安全越权**：Vite dev 下 `wa-sqlite.wasm` 请求命中 SPA fallback 返回 `index.html` 导致全部本地写入崩溃（#13）；Connect AI 默认预设空选择回退 `spaceIds:"*"` 静默签发全工作区写 Token；`PATCH /thread-bindings/:id` 以 `append` 权限绕过审批状态机；简报取消全选空间被改写为 `"*"`；偏好缓存 `inkade:preferences:v1` 登出不清理致跨账号污染。
2. **核心数据模型与写入断链**：`documents.version` 与 `document_revisions` 版本空间混用同时破坏 M5 历史 Diff（#10）和 M2 正文自动保存（改标签/属性触发假冲突）；批注派发丢弃 `bridgeSessionId` 且回复带 `@agent` 覆写父批注正文；全站存在 35+ 处前端入口与后端路由/Service/离线 Outbox 断链或参数丢弃（如大纲主提交建成文章、非管理员删自己提醒 403、ICS 订阅 401、线程重试无 wake、Daily/Project 建待办漏时区、SavedView 丢筛选与列宽、移动端设置无法进工作区设置等）。
3. **高杠杆 UI/Portal 基建缺口与组件碎片化**：所有 Control UI 浮层缺少 `data-inkade-ui-overlay`/`data-fixed-light`/`sepia` 且无 `<InkadePortal>`/`isInsideInkadeOverlay()`，导致日历浮层裸奔（#15）、拖拽变白（#14）、点击下拉销毁输入（#18）、编辑器 4 处 Portal 皮肤失配；`BoardLane` 缺子项 `shrink-0` 致 Tasks/Library 双看板多卡片集体压扁（#22）；`--nest-radius` 全仓零定义导致普遍框套框；全站标签输入与空间/项目选择器碎片化严重（3 套标签输入、25+ 处手写下拉）。

## What Changes
分 4 波（10 个原子 DAG Wave）系统性根治：
- **Wave 1（W1A–W1D）**：P0 安全越权、WASM 资产管线与降级、身份/工作区状态隔离、外观「仅本设备」单一声明、假成功 Toast、`documents.version` vs `revisions` 口径与历史 Diff 修复。
- **Wave 2（W2A–W2C）**：升级 `@inkade/ui` 6 根高杠杆基建柱子（`<InkadePortal>`/`isInsideInkadeOverlay`、`--nest-radius` + `surface` 契约、`PaneHeader`/`BoardLane`/`MenuCheckboxItem`/`TagPill`/`TagChipsInput`/`notifier`），统一编辑器 `<EditorPortal>` 与批注交互，封装统一 `SpacePicker`/`ProjectPicker`/`MemberPicker`/`DocumentPicker`，落定任务列表「+ 添加待办」复用带预填上下文的 `QuickCapture` 弹窗并重构任务详情属性区。
- **Wave 3（W3A–W3C）**：3 个互不重叠并行切片批量清零 M1–M9 前后端全链路断链、缓存失效缺口、离线双轨分裂、左栏标签渐进披露与冗余边框。
- **Wave 4（W4）**：沉淀 Playwright 视觉/状态不变量 E2E 门禁，同步移动端编辑器产物，跑通全仓静态/lint/typecheck/单测与隔离 perf 套件。

## Impact
- 影响包与目录：`packages/core`、`packages/db`、`packages/sync-engine`、`packages/sdk`、`packages/ui`、`packages/i18n`、`packages/editor`、`packages/editor-host`、`apps/server`、`apps/web`、`e2e/`。
- 严格遵守 `AGENTS.md` 零兼容、单事实源、服务端 6-mouth Scope、全双语 i18n 对称、棘轮只收紧等非协商约束。