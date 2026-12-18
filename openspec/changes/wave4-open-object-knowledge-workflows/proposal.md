# Wave 4 · 开放对象知识流闭环：决定书签 / 移动接力 / 视图复盘（X1 / X4 / X6）

> **承接与分流状态（2026-12-18）**：本草案已由外部 OpenSpec 计划 `post-v3-high-value-backlog` 吸收分流：
> - **`X4`（`mobile-capture-source-handoff` · 手机采集来源接力）**：已被外部计划 `post-v3-high-value-backlog`（新功能 A / Tasks `4.1–4.2`）正式吸收，按 post-`b58ee334` `@inkade/core/contracts` + `@inkade/core/validators` Contract SSOT 实施；
> - **`X1`（`project-decision-bookmarks` · 项目决定书签）**：在外部计划 Cut List 中正式暂缓，避免与既有划词批注/标签/双链重叠；
> - **`X6`（`saved-view-review-digest` · 保存视图复盘）**：保持可选项并从当前交付波次延后（Deferred）。

## Why

Foundation V3.2（开放式 `objects` 根表 + `object_types` + 4-scope `entity_property_schemas`）与 V3.3（统一查询编译器 `ObjectQueryAST -> SQLite SQL`）均已落地 `main`。此前因缺乏通用对象属性与统一查询编译而被延后的三项高价值知识流闭环现已具备**零 DB DDL、零影子表**挂载条件：项目内沉淀关键决策结论（X1 决定书签）、手机随时随地采集后无缝接力到桌面深加工（X4 手机采集来源接力），以及把任意保存视图转化为定期复盘摘录（X6 保存视图复盘）。

## What Changes

- **X1 · 项目决定书签**：基于开放对象与 4-scope 属性 schema，在项目与文档阅读/批注现场支持将关键结论标为“决定书签”（记录结论摘要、关联项目、决策日期与原文锚点回链），并在项目详情页提供按时间倒序的决定列表与一键回跳原句。
- **X4 · 手机采集来源接力**：增强移动端快记/分享入库携带结构化来源上下文（来源应用/URL/设备标识/采集时间），在桌面端收件箱提供清晰的“移动采集待接力”筛选与一键归入项目/展开成文章或大纲节点的接力动作。
- **X6 · 保存视图复盘**：利用 `ObjectQueryAST` 与既有 `SavedView`，支持对任意授权范围内的保存视图一键生成结构化复盘摘录（按空间/状态/标签分组汇总并带原文档回链），可直接复制或经 `CommandPipeline` 写入指定复盘文档或今日大纲。

## Capabilities

### New Capabilities

- `project-decision-bookmarks`: 零 DDL 挂载在项目与文档上下文中的决定书签记录、检索与原文回跳能力，严格遵循 6-mouth SQL Scope Pushdown。
- `mobile-capture-source-handoff`: 原生移动端采集来源元数据记录与桌面端收件箱一键承接整理工作流。
- `saved-view-review-digest`: 基于 `ObjectQueryAST` 对保存视图匹配结果生成受 Scope 隔离的结构化复盘摘要并写入作品或今日大纲。

### Modified Capabilities

<!-- None: 全部借力既有 V3.2 Open Objects、V3.3 ObjectQueryAST 与 CommandPipeline，零 DB DDL。 -->

## Impact

- **Affected Packages & Apps**：
  - `packages/core`：`src/{entity-registry.ts,query/ast.ts,query/compiler.ts}`（复用既有开放对象属性与 `ObjectQueryAST`，严守单一事实源）
  - `apps/server`：`src/services/object/{object-service.ts,object-type-service.ts,commands.ts}`、`src/services/saved-view-service.ts`、`src/routes/v1/objects.ts`（全部经 `CommandPipeline` 与 6-mouth fail-closed SQL Scope Pushdown）
  - `packages/sdk`：`src/resources/` & `src/react/`（复盘生成与来源筛选透传）
  - `apps/web`：`src/features/{projects,inbox,library}/`、`src/components/SavedViewCreateDialog.tsx`
  - `apps/mobile`：`src/features/{capture,inbox}/`（严守 `apps/mobile/app/** <= 220L`）
  - `packages/i18n`：`locales/{zh-CN,en-US}/{workspace,mobile}.ts`
- **零 DB DDL 迁移 / 零新第三方依赖 / 不单建独立 X2 会前页**。
