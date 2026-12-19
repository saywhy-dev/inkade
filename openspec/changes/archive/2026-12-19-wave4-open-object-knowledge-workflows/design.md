# Design — Wave 4 · 开放对象知识流闭环（X1 / X4 / X6）

## Context

V3.2 已交付开放式 `objects` 表、`object_types`（含 `custom:*` 扩展能力）与 4-scope `entity_property_schemas`，V3.3 已交付统一的 `ObjectQueryAST -> SQLite SQL` 编译器（`packages/core/src/query/`），全仓 6-mouth fail-closed SQL Scope Pushdown 已覆盖所有查询与写入口。本设计不增任何数据库表或 DDL，直接借力现有底座落地 X1、X4、X6 三项工作流。

## Goals / Non-Goals

**Goals:**
- **X1 决定书签**：利用开放对象/属性契约沉淀项目关键决策与原文锚点，全部读写走 `CommandPipeline` 与 6-mouth Scope。
- **X4 移动采集接力**：标准化移动端采集来源字段并在桌面收件箱复用统一筛选与归档/转入流。
- **X6 保存视图复盘**：复用 `ObjectQueryAST` 与既有纯 Markdown 回链格式化（`formatDocumentWikilinkTarget`）及防重写入（`submission-dedupe.ts` + `documents.patchSection`）。

**Non-Goals:**
- 零数据库 DDL 改动，不新建专用 `decisions` / `handoffs` / `reviews` 表。
- 不单建独立 X2 会前页（已确立未来按 Briefing 预设承接）。
- 不新增 Tiptap Markdown 扩展；复盘输出保持 100% 纯 Markdown 往返兼容。

## Decisions

### D1 · X1 决定书签数据落点与 Scope 保障
- 优先通过既有 `objects` + 声明式 `entity_property_schemas`（或文档/批注受控属性与 `entity_links` 关联项目）承载决定书签字段（`decisionSummary`, `decidedAt`, `projectId`, `sourceDocumentId`, `anchorQuote`），所有查询走 `compileObjectQueryToSql`（强制 `scopeFilter`，空集 fail-closed `0 = 1`）。
- 项目详情页在既有结构内增加“决定”区块（遵循 `@inkade/ui` 原语与 i18n 规范），无权限原文档自动隐藏且不泄露标题。

### D2 · X4 移动采集来源元数据标准化
- 在 `packages/core` 复用/扩充受控来源枚举（例如 `captureSource: "mobile_quick" | "mobile_share" | "web_clipper" | "desktop"`），移动端 `apps/mobile/src/features/capture/` 写入时附带来源标识，桌面端 `apps/web/src/features/inbox/` 复用统一筛选控件（不另起第二套局部 Select）与既有 `batch-triage` / 转入项目操作。

### D3 · X6 保存视图复盘与防重落盘
- 复用 `apps/server/src/services/saved-view-service.ts` 与 `packages/core/src/query/` 统一评估当前用户授权可见的视图条目，通过纯函数 formatter 生成按分组排列的纯 Markdown 复盘摘录（复用 `formatDocumentWikilinkTarget` 与安全转义逻辑）。
- 写入目标文档复用带 `expectedVersion` 的 `documents.patchSection` 与前端 `submission-dedupe.ts` 防重锁，确保留修订快照且防连点重复插入。

## Risks / Trade-offs

- [跨端对象筛选若未走统一 `compileObjectQueryToSql` 容易漏掉 6-mouth Scope] → 在服务端补充 `permission-matrix` / scope 负例测试，证明 `spaceIds` / `tagAllowlist` / `allowedTrustTiers` / `allowedEntityTypes` 对 X1 与 X6 全部 fail-closed。
- [三个子工作流横跨多域，单次提交范围偏大] → 在 `tasks.md` 中严格按 X1 / X4 / X6 拆成独立可验证波次，支持 Spec Harness 并行隔离 worktree 实施与分波验证。
