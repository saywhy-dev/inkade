# Tasks — Wave 4 · 开放对象知识流闭环（X1 / X4 / X6）

> **承接状态**：Section 2（`X4` 手机采集来源接力）已由外部 OpenSpec 计划 `post-v3-high-value-backlog`（Tasks `4.1–4.2`）吸收实施；Section 1（`X1`）已在 Cut List 暂缓；Section 3（`X6`）从当前交付周期延后。后续任务追踪以外部计划为准。

对照 [design.md](./design.md) 与 `specs/` 下 3 份规格执行。严守零 DB DDL、6-mouth fail-closed SQL Scope Pushdown、全量 `@inkade/ui` 原语与 `@inkade/i18n` 双语对称。

## 1. X1 · 项目决定书签

- [ ] 1.1 在 `packages/core` 与 `apps/server/src/services/object/` 基于既有开放对象/属性契约与 `CommandPipeline` 实现项目决定书签的创建、查询与原文锚点关联，确保严格走 `compileObjectQueryToSql` 6-mouth Scope Pushdown 并补齐服务端 scope 负例测试。
- [ ] 1.2 在 Web 文档/批注现场增加“标记为项目决定”入口，并在 `apps/web/src/features/projects/` 项目详情页新增决定列表与一键回跳原句交互；补齐双语文案与单测。

## 2. X4 · 手机采集来源接力

- [ ] 2.1 在 `packages/core` 定义受控移动采集来源元数据并在 `apps/mobile/src/features/capture/` 入库链路透传来源上下文（严守 `apps/mobile/app/** <= 220L`）；补齐移动端单测。
- [ ] 2.2 在桌面端 `apps/web/src/features/inbox/` 接入统一的“移动采集”筛选与一键接力（归入项目/展开成文章或大纲）交互，复用既有 `batch-triage` 幂等与撤销契约并补齐单测。

## 3. X6 · 保存视图复盘摘要

- [ ] 3.1 新增受 Scope 约束的保存视图复盘纯 Markdown 格式化模块（复用 `ObjectQueryAST` 查询结果与安全 wikilink 转义，零新增 Tiptap 扩展，通过 `article-markdown-roundtrip.test.ts` 验证）。
- [ ] 3.2 在 Web 保存视图工具栏增加“生成复盘摘录”操作（支持复制、写入指定文章 via `documents.patchSection` + `expectedVersion` + `submission-dedupe.ts` 防重锁，或追加今日大纲）；补齐双语文案、scope 负例与前端单测。

## 4. 全门禁与验证

- [ ] 4.1 执行 `bun run check:static`（14/14 PASS）、uncached `bun run lint`、`bun run typecheck`、受影响包单测与相关 Playwright E2E、`openspec validate wave4-open-object-knowledge-workflows --strict`，确认零死导出、零棘轮回退与 100% i18n 对称。
