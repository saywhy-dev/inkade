# Inkade 架构重构详细执行计划与防偏移验收标准

> **关联审计报告**：[`ARCHITECTURE-ZERO-LEGACY-AUDIT.md`](./ARCHITECTURE-ZERO-LEGACY-AUDIT.md)  
> **代码基线**：`main@9c5ded2`（已含 V8.1-P5、编辑器浮动菜单修复 `23437a5` 与 V8.2 P1–P5 全部落地改动）  
> **执行前提**：当前项目 **0 线上客户、0 历史向后兼容义务**；聚焦理顺 **6 条主干架构链路**、接通高价值断链、修复 **8 个实锤 Bug**，并强化对外给 ADE 宿主插件消费的三条开放契约。

---

## 1. 目标定位与防偏移总宪章（Anti-Drift Constitution）

### 1.1 最终架构目标
以「今天从 0 设计 Inkade 最终最佳架构」的第一性原理，构建 **高内聚内部实现 + 清晰三口开放生态** 的单体核心体系：

1. **内部实现收拢提纯**：消除跨包假边界（`@inkade/views` 并入 `apps/web`）、消除组件层业务倒灌（`packages/ui` 回归无状态底座 + 编辑器聚拢成独立域）、消除 REST vs `/mcp` 双轨分叉（统一 UseCase Dispatcher）、消除持久化控制面混装与"10 Port 教条"、消除 Clipper "端重于核"倒置与检索多轨双写。
2. **三口开放生态只强不弱（不可削弱的外部 ADE 插件消费契约）**：
   - **出口 1 · AI 读写总线**：Streamable HTTP `POST /mcp` + SSE `GET /api/v1/events` + 服务端硬执行 Scoped 权限；
   - **出口 2 · 宿主 UI 嵌入层（Mode B）**：`apps/web` `?embed=1` + `embedTicket` + `X-Forwarded-Prefix` + `inkade.embed.v1` + `@inkade/sdk/embed`；
   - **出口 3 · 宿主插件逻辑层**：`@inkade/ade-kit`（`scope-rules` / `prompts` / `dispatch` / `thread-sync`），强制主仓 `apps/web` 反向 dogfood 复用核心纯函数，防止协议脱节漂移。

### 1.2 显式 Out-of-Scope（严禁执行中范围蔓延）
1. **保留 `packages/ui/src/primitives/` 通用备用原语（含例外裁决）**：保留零额外依赖的通用备用原语（如 `context-menu`、`toolbar`、`scrub-input`），将 [`packages/ui/src/primitives/segmented-control.tsx`](../packages/ui/src/primitives/segmented-control.tsx) 明确为 Inkade 永久原语、为 `sidebar.tsx`（740L / 全仓 0 消费，与 `apps/web/src/components/workspace-sidebar/` 同名不同物）加注墓碑注释暂留实现，并收口 [`packages/ui/src/index.ts`](../packages/ui/src/index.ts) 的 **94 行** `export *`；**统一与 §6 墓碑清单的口径**：全仓 0 消费且带独占三方依赖的纯墓碑（如 §6 `#L439` 所列 `number-ticker.tsx` + 2 测试 + `@number-flow/react`）允许直接移除，其余零额外依赖通用备用原语保留实现。
2. **不把"第 1 类历史墓碑"当作主干阻断项**：纯静态不运行的旧文案/旧文件（如 `bb.*` 134 key、废弃 `mobile.*` 215 key、`AwaySummary`、`AskInkadeDrawer` 等）统一放入文末第 6 章 Optional Backlog TODO，按需顺手清理。
3. **本轮不擅自砍除 Phase 43–54 产品能力模块**：暂不擅自删除 Briefings、Digital Garden、Graph、PDF 工作区、ICS 日历、Ask/RAG 或 Artifact 沙箱等既有产品模块（产品边界裁剪待核心链路理顺后另行单独拍板）。
4. **严禁留下双轨兼容垫片**：0 客户阶段迁移调用方后必须在同一 Phase 内删掉旧通道，并受 `inkade-arch/no-reexport-shim` ESLint 规则硬守卫。

### 1.3 防偏移执行铁律（5 项机制）
1. **单 Phase 单分支/单提交、逐闸放行**：未 100% 通过当前 Phase 的四维验收标准（静态门禁、边界 ESLint、单测/契约测试、构建与 E2E），严禁开启下一 Phase。
2. **规则即代码（ESLint 固化）**：每次包边界与分层调整，必须在同一 Phase 更新 [`eslint.config.mjs`](../eslint.config.mjs) 的 `boundaries/dependencies`，不依赖口头自律。
3. **每 Phase 必跑「三口开放契约回归」**：每个 Phase 收尾必须额外确认 `/mcp` 权限与实时测试、[`e2e/embed.spec.ts`](../e2e/embed.spec.ts)、以及 [`packages/ade-kit/src/ade-kit.test.ts`](../packages/ade-kit/src/ade-kit.test.ts) 全绿。
4. **前置工作区保护**：V8.1/V8.2 改动已合入 `main`（`9c5ded2`），工作区源码干净，执行前只需基于 `main` 切出独立重构分支，避免与后续分支 diff 混杂。
5. **防造轮子 3 步决策纪律（Adopt > Reuse > Build）**：凡重构或新增底层通用能力，严格按以下优先级决策，禁止在业务文件内顺手复制第 2 份轮子：
   - **① 原生优先**：优先用 Web / Node / Bun 标准 API（`Intl.*`、`node:util` `parseArgs`、`Buffer`、`URL`、`crypto`）；
   - **② 复用已装库**：严禁“装了不用”，优先使用仓内已装的 155 个三方库（如 `date-fns`、`diff`、`fflate`、`usehooks-ts`、`hono/cors`、`github-slugger`、`dompurify`）；
   - **③ 引入成熟宽松协议库**：安全边界（CIDR/PSL）与复杂格式（XML/OOXML）必须引入成熟 MIT/Apache-2.0/BSD/ISC 开源库并过 `bun run check:licenses` 门禁；
   - **④ 唯一自研收口**：仅在以上均不适用或属 Inkade 专属领域语法（如 `super-command-parser`、`outline-diff-ops`、`markdown-tasks`）时自研，且必须置于唯一公共模块。

### 1.4 通用全局底线门禁（每个 Phase 结束必跑全绿）
```bash
bun run typecheck && bun run lint && bun run check:i18n && bun run check:licenses && bun test
```

---

## 2. 全局实施顺序与依赖关系图

```mermaid
flowchart LR
  P0["Phase 0 (1-2d)<br/>Bug止血 / 撤Yjs假绿灯<br/>统一端口3456 / DB单基线"]
  P1["Phase 1 (2-3d)<br/>Clipper适配器下沉<br/>ade-kit回接Web / ScopeRule匹配API"]
  P2["Phase 2 (3-4d)<br/>DB一等控制列 & 拆纯DAO Port<br/>单轨向量 / core领域纯化"]
  P3["Phase 3 (3-4d)<br/>UseCase Dispatcher (REST=MCP)<br/>原子批回滚 / 拆环与去无效缓存"]
  P4["Phase 4 (4-5d)<br/>消融views伪边界回apps/web<br/>拆Portal回流网 / 三层单源状态"]
  P5["Phase 5 (3-4d)<br/>ui纯化(保备用原语收口导出)<br/>抽离内聚 packages/editor"]
  P6["Phase 6 (2-3d)<br/>SDK收口 / Desktop与Mobile闭环<br/>域测试重组 / 文档与治理对齐"]

  P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6
```

**顺序约束原因**：
- `P0` 先扫清隐含数据损坏 Bug、统一端口与 clean DB 基线，避免后续测试与重建误踩脏状态；
- `P1` 先做对外/多端高价值闭环（Clipper + `ade-kit` + `ScopeRule` API），立刻产出实际能力增益；
- `P2 → P3` 先夯实 Schema、DAO Port 与领域边界，再在上层建统一 `UseCaseDispatcher` 与原子回滚；
- `P4 → P5` 先消除 `@inkade/views` 假边界并落地单源状态，再对 `packages/ui` 剥离业务并独立 `packages/editor`（避免在跨包转移期间双倍搬迁文件）；
- `P6` 最后统一收拢 SDK 冗余、端壳断链、测试域归档与文档口径。

---

## 3. 分 Phase 详细改造方案与四维验收标准

---

### Phase 0：高危缺陷止血 + 撤除 Yjs 假绿灯 + 端口统一 `3456` + DB 单基线归零

#### ① 改造目标与前置条件
- **前置条件**：V8.1/V8.2 改动已合入 `main`（`9c5ded2`），工作区源码干净，执行前只需基于 `main` 切出独立重构分支。
- **核心目标**：修复 5 个直接危害数据正确性与权限的实锤 Bug；撤掉前端“伪协同绿灯”并修复服务端 Yjs 房间销毁竞态；全仓默认端口统一为 `3456`；`drizzle/` 归零为单份无漂移基线。

#### ② 精确改动清单
1. **修复 5 个实锤 Bug**：
   - [`packages/core/src/json.ts#L41-L68`](../packages/core/src/json.ts#L41-L68)：`rawOutlineSnapshotNodeSchema` 补齐 `scheduledStartMin`，将 `recurrenceRule` 放宽为与 [`packages/core/src/types/outline.ts#L53-L56`](../packages/core/src/types/outline.ts#L53-L56) 一致的合法 RRULE / 预设规则校验，保证自定义 `FREQ=...` 不再让整篇快照解析返回 `null`。
   - [`packages/db/src/repositories/sqlite/workspace.repo.ts#L94`](../packages/db/src/repositories/sqlite/workspace.repo.ts#L94)：将 `"usr_default"` 修正为与 [`seed.ts#L54`](../packages/db/src/seed.ts#L54) 一致的 `"usr_local_owner"`（提取共享常量 `DEFAULT_LOCAL_OWNER_ID`）。
   - [`apps/server/src/services/calendar-service.ts#L168-L190`](../apps/server/src/services/calendar-service.ts#L168-L190)：修复 `assertSubscriptionPermission`，禁止对 `read` 直接 `return` 放行；全局订阅（`spaceId: null`）写入严格要求工作区 Admin / 全空间写权，按空间过滤可读订阅。
   - [`packages/db/src/repositories/sqlite/outline.repo.ts#L579-L580`](../packages/db/src/repositories/sqlite/outline.repo.ts#L579-L580)：`searchOutlineNodes` 补全 `isSystemInternal` / `_system` 过滤与 `tagAllowlist` 校验。
   - [`packages/views/src/views/library/LibraryPowerTable.tsx#L301,L351`](../packages/views/src/views/library/LibraryPowerTable.tsx#L301)：移除模块级可变 `let useInkadeViewsT`，改在 `SchemaInlineCellEditor` 内直接调用 `useInkadeTranslation()`。
2. **撤除 Yjs 假绿灯误导 + 修竞态**：
   - [`packages/views/src/views/DocumentDetailView.tsx#L900-L915`](../packages/views/src/views/DocumentDetailView.tsx#L900-L915) 与 [`apps/web/src/pages/settings/OfflineSyncSettings.tsx`](../apps/web/src/pages/settings/OfflineSyncSettings.tsx)：移除靠 `yjsOfflineEnabled` 伪造“在线/离线协同绿点”的状态胶囊与无效切换开关（在未解决 Yjs ↔ MCP Markdown 双向同步前不提供误导性开关）。
   - [`apps/server/src/realtime/yjs-sync.ts#L564-L583`](../apps/server/src/realtime/yjs-sync.ts#L564-L583)：`handlePeerClose` 与 `close()` 改为先 `await this.flushRoom(room)` 落盘后再 `destroyRoom()`（或标记冻结状态），杜绝同步销毁 `ydoc` 引发的数据丢失竞态；同文件 [`#L129-L133`](../apps/server/src/realtime/yjs-sync.ts#L129-L133) 手写 `bytesToBase64`/`base64ToBytes` 替换为原生 `Buffer.from` / `Uint8Array`。
3. **统一全仓默认服务端口 `3456`**：
   - 在 [`packages/core/src/index.ts`](../packages/core/src/index.ts)（或 `hosts.ts`）新增导出 `DEFAULT_SERVER_PORT = 3456` 与 `DEFAULT_SERVER_URL = "http://127.0.0.1:3456"`；
   - 替换 [`apps/clipper/src/shared/storage.ts#L191`](../apps/clipper/src/shared/storage.ts#L191)、[`apps/clipper/src/core/sync.ts#L58-L60`](../apps/clipper/src/core/sync.ts#L58-L60)、[`apps/web/src/pages/ClipperPairPage.tsx#L114`](../apps/web/src/pages/ClipperPairPage.tsx#L114)、[`apps/desktop/src/QuickCaptureMiniApp.tsx#L73,L96`](../apps/desktop/src/QuickCaptureMiniApp.tsx#L73)、[`packages/i18n/src/locales/zh-CN.ts`](../packages/i18n/src/locales/zh-CN.ts) / [`en-US.ts`](../packages/i18n/src/locales/en-US.ts) 及测试中的 `4100` 硬编码。
4. **DB 基线归零与幽灵依赖移除**：
   - 清空 [`packages/db/drizzle/`](../packages/db/drizzle) 内 12 份历史迁移与 9 份旧 snapshot，通过 `drizzle-kit generate` 生成单份 `0000_init.sql` + `0000_snapshot.json`（匹配当前全部 41 张表）+ 保留 `0001_fts5.sql`；
   - 精简 [`scripts/db-reset-or-migrate.ts`](../scripts/db-reset-or-migrate.ts) 与测试，删除遗漏 16 表的 `--mode=migrate-data` 与旧列交集拷贝逻辑，并将 [`#L344`](../scripts/db-reset-or-migrate.ts#L344) 手写 `parseCliArgs` 改为原生 `node:util` `parseArgs`，仅留 clean `db:reset`；
   - 从 [`apps/server/package.json`](../apps/server/package.json) 移除 0 导入依赖 `@hono/mcp` 与 `drizzle-orm`。

#### ③ 显式 Out-of-Scope
- 禁止在本 Phase 硬接 `useInkadeYjsSync` 到 TipTap / Outliner；
- 禁止提前拆改 `AppShell` 或合并 `@inkade/views`。

#### ④ 四维验收标准（Phase 0 Gate）
- **静态门禁**：
  - `rg -n "usr_default" packages/ apps/` 返回 **0** 命中；
  - `rg -n "4100" apps/ packages/` 仅允许在本地端口探测兼容列表说明中存在（默认常量/默认值/占位符必须 **0** 命中）；
  - `ls packages/db/drizzle/*.sql | wc -l` = **2**（`0000_init.sql` + `0001_fts5.sql`），`ls packages/db/drizzle/meta/*_snapshot.json | wc -l` = **1**；
  - `rg -n "useInkadeViewsT|bytesToBase64|base64ToBytes" packages/views/src/ apps/server/src/realtime/` 返回 **0** 命中；`scripts/db-reset-or-migrate.ts` 不再保留手写 `parseCliArgs`。
- **自动化单测与契约测试**：
  - 新增单测证明：含 `scheduledStartMin` 与自定义 `FREQ=WEEKLY;BYDAY=MO,WE` 的大纲快照序列化/反序列化无字段丢失；
  - 新增单测证明：`CalendarService` 受限 Token 对非授权空间日历读写均抛权限错误；`searchOutlineNodes` 不泄漏 `isSystemInternal` 且遵守 `tagAllowlist`；`claimWorkspaceOwnerIfUnset` 可认领 seeded 默认工作区；
  - `bun run db:reset` 成功建立干净库并通过 `bun test`。
- **构建与 E2E**：全局底线门禁全绿 + `bun run build:web` + `bun run build:plugins` + 三口开放契约回归全绿。

---

### Phase 1：打通高价值断链——Clipper 8 站点 Adapter 下沉 + `ade-kit` 反向回接 + `ProjectScopeRule` 匹配端点闭环

#### ① 改造目标与前置条件
- **前置条件**：Phase 0 四维 Gate 全绿。
- **核心目标**：把滞留在浏览器扩展的 8 个站点解析器和滞留在端侧的 AI/图片处理能力打通到公共核心；让主仓 `apps/web` 真正消费 `@inkade/ade-kit`；补齐外部 ADE 插件所需的 `ProjectScopeRule` 服务端匹配 API。

#### ② 精确改动清单
1. **Clipper 8 站点 Adapter 下沉 `@inkade/clipper-core`**：
   - 将 [`apps/clipper/src/core/adapters/`](../apps/clipper/src/core/adapters)（`wechat` / `zhihu` / `xiaohongshu` / `jike` / `douban` / `v2ex` / `xiaoyuzhou` / `video-transcript` 等 11 文件，已核实零 `chrome.*`/`window.*` 强耦合）整体迁入 `packages/clipper-core/src/adapters/`，通过 `@inkade/clipper-core/adapters` 暴露。
   - 修改 [`packages/clipper-core/src/extractor.ts#L103-L107`](../packages/clipper-core/src/extractor.ts#L103-L107)：**删除全局可变单例 `registeredSiteAdapterRunner` 与 `registerSiteAdapterRunner()`**，改为在 `extractArticleFromDocument(doc, pageUrl, options)` 显式接收 `siteAdapters` 参数（默认注入内置 8 站点适配器列表）。
   - 修改 [`apps/server/src/services/clipper-service.ts#L235-L254`](../apps/server/src/services/clipper-service.ts#L235-L254)（`parseClipHtml`）：接通站点适配器结果（支持 `tier0-site-adapter`）与异步提取链路，使 `POST /api/v1/clips/ingest-url`（Web/Mobile/MCP Agent 共用）直接支持微信/知乎/小红书等站点。
   - **解除 `template-service` 对 `clipper-core` 的重耦合**：将 [`apps/server/src/services/template-service.ts#L1`](../apps/server/src/services/template-service.ts#L1) 所需的轻量日期/变量占位符替换 `renderTemplateVariables`（~20 行零第三方依赖函数）抽到 `@inkade/core`，使服务端模板不再连带引入 `liquidjs`；`liquidjs` 富模板保留给 Clipper/前端剪藏转换。
   - 删除扩展根目录下完全未参与构建的过时 [`apps/clipper/manifest.json`](../apps/clipper/manifest.json)；收敛 [`apps/clipper/src/core/interpreter.ts`](../apps/clipper/src/core/interpreter.ts) 端侧三家直连 AI 网关，在已登录 Inkade Server 模式下统一委托 `/api/v1/ai`（保留无服务端直连仅作为显式降级或移除多余密钥副本）；抽取公共图片文件名与扩展名推断到 `@inkade/clipper-core`。
2. **让 `apps/web` 与 `views` 反向消费 `@inkade/ade-kit`（消灭重复、防止 kit 腐烂）**：
   - 更新 [`eslint.config.mjs#L231-L260`](../eslint.config.mjs#L231-L260) 与 `web` 规则：显式允许 `web` 导入 `@inkade/ade-kit`；
   - 修改 [`apps/web/src/pages/settings/types.ts#L395-L429`](../apps/web/src/pages/settings/types.ts#L395-L429)：删除重复编写的 `evaluateScopeRuleMatch` / `matchScopeRules`，改用 `@inkade/ade-kit` 的 `matchProjectScopeRules` / `evaluateProjectScopeRule`（对齐 `normalizeGitRemote` SSH/HTTPS/SCP 完整归一化）；
   - 修改 [`packages/views/src/lib/mcp-snippet.ts#L36-L54`](../packages/views/src/lib/mcp-snippet.ts#L36-L54)：删掉重复实现的 `buildAdeDispatchPrompt`，统一改调 `@inkade/ade-kit` 的 `buildDispatchPrompt`（保留 `buildMcpConfigSnippet`）；
   - 删除无外部生产消费且与原生 HTTP `/mcp` 重叠的 [`packages/sdk/src/tool-catalog.ts`](../packages/sdk/src/tool-catalog.ts)（`./tools` 子路径）及 `packages/sdk/package.json` 对 `zod` 的运行时依赖（同步更新 `INTEGRATION-GUIDE.md` 中的工具目录引导为 `@inkade/core` `INKADE_TOOL_DEFINITIONS`）。
3. **`ProjectScopeRule` 服务端匹配端点闭环**：
   - 修复 [`apps/server/src/services/scope-rule-service.ts#L23-L25`](../apps/server/src/services/scope-rule-service.ts#L23-L25)：`listRules` 校验 Workspace 成员/Token 读权限；
   - 在 [`apps/server/src/routes/v1/admin.ts`](../apps/server/src/routes/v1/admin.ts)（或独立路由）新增 `POST /api/v1/scope-rules/match`（输入 `{ repoName?, gitRemote?, localPath? }`），调用共享匹配逻辑按优先级返回匹配的 `ProjectScopeRule`、可写/只读 Space 及 `extraInstructions`，并在 `@inkade/sdk` 补充客户端方法，形成外部 ADE 插件与 Web 设置页测试器共用的单一闭环。

#### ③ 显式 Out-of-Scope
- 禁止在此 Phase 拆合并 `@inkade/views` 到 `apps/web`；
- 禁止在此 Phase 删除或重写 `packages/cli/` 与 `packaging/ade-plugins/`（保留并在后续对齐）。

#### ④ 四维验收标准（Phase 1 Gate）
- **静态门禁**：
  - `rg -n "registerSiteAdapterRunner" packages/ apps/` 返回 **0** 命中；
  - `ls apps/clipper/src/core/adapters 2>/dev/null` 返回空/不存在；`ls apps/clipper/manifest.json 2>/dev/null` 不存在；
  - `rg -n "evaluateScopeRuleMatch|buildAdeDispatchPrompt" apps/web/ packages/views/` 返回 **0** 命中；
  - `rg -n "@inkade/ade-kit" apps/web/ packages/views/` 命中数 **>= 2**（主仓真正消费 `ade-kit`）；
  - `rg -n '"zod"' packages/sdk/package.json` 返回 **0** 命中，且 `ls packages/sdk/src/tool-catalog.ts 2>/dev/null` 不存在。
- **自动化单测与契约测试**：
  - `apps/server` 新增测试验证 `POST /api/v1/clips/ingest-url` 可解析微信/知乎/小红书等静态 HTML 样本；
  - `apps/server` 新增测试验证 `POST /api/v1/scope-rules/match` 对 SSH/HTTPS/glob 规则按优先级正确命中，且非授权主体验证被拒绝；
  - `packages/ade-kit/src/ade-kit.test.ts` 与 `packages/clipper-core/src/clipper-core.test.ts` 100% 通过。
- **构建与 E2E**：`bun run build`（含 `apps/clipper` Chrome & Firefox 双构建 + `verify-bundles`）全绿 + `e2e/clipper-extension.spec.ts` 与三口开放契约回归全绿。

---

### Phase 2：数据模型控制面隔离、打破“10 Port 教条”、单轨向量检索与 `core` 纯化

#### ① 改造目标与前置条件
- **前置条件**：Phase 1 四维 Gate 全绿。
- **核心目标**：终结 `documents.propertiesJson` 垃圾桶与 4 处脆弱 `json_extract`；拆出真实领域 DAO Port 消灭 `*Direct` 旁路；下线双写旧向量表 `document_embeddings` 与 `limit: null` 全文拉库；把非核心 IO/DOM/文档重编解码移出 `packages/core`。

#### ② 精确改动清单
1. **`documents` 控制面升一等列 & Task 投影止血**：
   - 在 [`packages/db/src/schema/sqlite.ts`](../packages/db/src/schema/sqlite.ts) 为 `documents` 增加一等索引列 `visibility`（`'user' | 'system_hidden' | 'tasks_inbox'`，默认 `'user'`）与 `trustTier`（`'owner' | 'agent' | 'clip' | 'ingest' | 'collaborator'`），Inbox 归档/延后状态拆出独立 `document_triage` 字段/子表；由服务端 Service 在写入/摄入时强制赋值，禁止通过 Frontmatter 或通用 `propertiesJson` 篡改控制面。
   - 删除 4 处手写不一致的 `json_extract` 过滤，统一改用索引列 `visibility = 'user'` SQL 下推。
   - 规范化 `document_tasks` 同步：在 [`packages/db/src/repositories/sqlite/task-sync-helpers.ts`](../packages/db/src/repositories/sqlite/task-sync-helpers.ts) 取消单节点修改触发 `DELETE FROM document_tasks WHERE doc_id = ?` 全表重插，改为仅针对变更节点/文档增量 diff 更新；`outline` 任务事实保持以 `outline_nodes.id` 为稳定主键。
2. **打破“10 Port 教条”与消灭 `*Direct` 分裂脑**：
   - 废除 [`packages/db/src/repositories/ports/index.ts`](../packages/db/src/repositories/ports/index.ts) 强凑 10 个文件的约束，将混装 9 域的 [`search-config.repo.ts`](../packages/db/src/repositories/sqlite/search-config.repo.ts)（1,550L）按领域拆分为独立纯 DAO Port：`SearchFtsRepo`、`RagIndexRepo`、`CalendarRepo`、`IngestRepo`、`ContextPackRepo`、`AiConfigRepo`、`PreferencesRepo`；从 `ThreadBindingRepo` 拆出 `BriefingRepo`、`WakeRepo`；从 `SpaceRepo` 拆出 `ShareRepo`、`PublicSiteRepo`、`PropertySchemaRepo`；从 `AuditRepo` 剥离 `getStorageBuckets` 统计查询。
   - 将 `DocumentRepo` / `OutlineRepo` 内部暗含的修订快照、FTS5 同步、Wikilink 提取与 Task 投影等业务逻辑上移至 Service Unit-of-Work（或显式投影管道），消除 `updateDocumentContentDirect`、`insertOutlineNodeDirect` 等 10 个 `*Direct` 旁路方法与 Repo/Service 双重事务重算。
   - 删除死方法 `tryLoadSqliteVec`（[`client.ts#L37-L52`](../packages/db/src/client.ts#L37-L52)）、死列 `documents.contentJson` 及 13 个零调用 Port 方法。
3. **单轨向量检索与消灭全量拉库**：
   - 将 [`apps/server/src/services/workspace-service.ts#L996`](../apps/server/src/services/workspace-service.ts#L996) 相关文档相似度查询从旧表 `document_embeddings` 迁移至分块向量 `chunk_embeddings`（聚合作文最大/均值相似度）；
   - 彻底删除 `document_embeddings` 表、[`semantic-search-service.ts#L695-L741`](../apps/server/src/services/semantic-search-service.ts#L695-L741) 兼容双写路径及对应 4 个 Repo 方法；
   - 在 [`apps/server/src/services/scope-guard.ts`](../apps/server/src/services/scope-guard.ts) 提供唯一授权查询入口 `listAuthorizedSummaries(principal, query)` 与按 URL 精确索引查询 `findDocumentBySourceUrl()`，消除 10+ 处 `listDocuments(..., { limit: null })` 全文拉库。
4. **`packages/core` 领域纯化与基础工具唯一收口**：
   - 将 [`packages/core/src/docx.ts`](../packages/core/src/docx.ts)（1,964L 手写 XML Tokenizer/Parser/DOM + OOXML 编解码）、[`sandbox-origin.ts`](../packages/core/src/sandbox-origin.ts)（625L）、[`wikilink-ast.ts`](../packages/core/src/wikilink-ast.ts)（217L）、[`rag.ts`](../packages/core/src/rag.ts)（198L）、[`trust.ts`](../packages/core/src/trust.ts)（260L）从 `packages/core` 移出至 `apps/server/src/lib/`（`core` 仅保留共享 DTO 类型与轻量常量如 `DOCX_MIME_TYPE`）；其中 **`docx.ts` 在服务端/导出模块替换为纯 MIT/BSD 成熟库组合 `fast-xml-parser` (MIT) + `mammoth` (BSD-2) + `docx` (MIT)**，摆脱手写 XML 解析与 OOXML 命名空间维护黑洞（通过 `bun run check:licenses` 校验）。
   - **建立全仓唯一公共基础工具收口（`@inkade/core/src/utils/`，可选用轻量树摇 MIT 库 `es-toolkit`）**：合并全仓 **4 份 `escapeHtml`/`escapeHtmlText`**、**4 份 `isPlainRecord`/`isRecord`**、**5 份 `clamp*`**、**2 份 `tryParseOrigin`**、**2 份 `collectSubtreeIds`**，并将 `slugify*` 统一收敛至仓内已安装的 **`github-slugger`**（消除 `context-packs.ts` 等多套手写 slug 规则）。
   - 将 `TokensSettings.tsx`、`ScopeRulesSettings.tsx`、`AutonomyDial.tsx` 迁移至统一的 `ExecutionMode` 后彻底删除 `AutonomyLevel`（`autonomyLevelToScopePatch` / `deriveAutonomyPolicy`）；删除 `normalizeLegacyInboxTab`；修正 [`types/artifact.ts#L71`](../packages/core/src/types/artifact.ts#L71) `artifactCapabilitiesArraySchema` 变量名；从 [`events.ts#L265-L269`](../packages/core/src/events.ts#L265-L269) 移走 `SyncAdapter`；合并两套 Wikilink 解析；刷新单份 [`packages/db/drizzle/`](../packages/db/drizzle) 基线 `0000_init.sql` + `0000_snapshot.json`。

#### ③ 显式 Out-of-Scope
- 禁止在此 Phase 调整 REST/MCP Handler 结构（留给 Phase 3）或前端状态框架（留给 Phase 4）。

#### ④ 四维验收标准（Phase 2 Gate）
- **静态门禁**：
  - `rg -n "json_extract.*systemRole|isSystemInternal" packages/db/src/` 返回 **0** 命中；
  - `rg -n "document_embeddings|DocumentEmbedding|contentJson|tryLoadSqliteVec" packages/ apps/` 返回 **0** 命中；
  - `rg -n "Direct\(" packages/db/ apps/server/src/`（针对 `*Direct` 旁路方法）返回 **0** 命中；
  - `rg -n "listDocuments\([^)]*limit:\s*null" apps/server/src/` 返回 **0** 命中；
  - `wc -l packages/db/src/repositories/sqlite/*.ts` 单个实现文件均 **<= 700 行**；
  - `ls packages/core/src/{docx,sandbox-origin,wikilink-ast,rag,trust}.ts 2>/dev/null` 均不存在；
  - `rg -n "autonomyLevelToScopePatch|deriveAutonomyPolicy|AutonomyLevel" packages/ apps/` 返回 **0** 命中；
  - 全仓非测试生产文件中 `function escapeHtml` / `function isPlainRecord` / `function collectSubtreeIds` / `function tryParseOrigin` 各自定义数均 **<= 1**，且 `apps/server` 不再手写 XML Tokenizer（`parseXml`）。
- **自动化单测与契约测试**：
  - `drizzle-kit check`（或重新生成的 snapshot diff）无漂移；
  - 新增单测证明：Frontmatter 传入 `systemRole`/`visibility` 无法篡改 `documents.visibility` 与 `trust_tier`；大纲单节点编辑不再触发全篇 `document_tasks` 删除重插；`WorkspaceService.getWorkspaceGraph` 基于 `chunk_embeddings` 正常产出语义相关边。
- **构建与 E2E**：全局底线门禁 + `bun run db:reset` + 三口开放契约回归全绿。

---

### Phase 3：服务端统一 UseCase Dispatcher、事务化原子回滚与解除服务环/无效缓存

#### ① 改造目标与前置条件
- **前置条件**：Phase 2 四维 Gate 全绿。
- **核心目标**：终结 REST 与 `/mcp` 行为漂移和 `AsyncLocalStorage` 魔法；实现真正的单事务结构化原子回滚；拆解 `Outline↔Template` 循环、`clipper-service` 越界依赖、`WorkspaceService` N+1 查询与单机无效缓存。

#### ② 精确改动清单
1. **引入统一 `UseCaseDispatcher`（收口 REST 与 `/mcp`）**：
   - 新建 `apps/server/src/application/dispatcher.ts`（`UseCaseDispatcher`）：接收 `{ principal, transport, batchId?, executionMode?, op, input }`，在唯一入口完成 Scope 鉴权、显式 `ExecutionContext` 传递与结构化 `Audit` 记账（**废弃 `AsyncLocalStorage`、`runSuppressed` 以及 `briefing-service` / `import-service` 伪造 `transport: "rest"` 的 hack**）、统一 `trustTier` 与 `SchemaValidationHints` 拼装、冲突快照与 `_inkadeWakeMessages` 附带。
   - 对齐并消除以下 REST vs `/mcp` 分叉：
     - `get_document`、`search_documents` / `semantic_search`、`update_outline_node`、`reschedule_task`、`update_document_artifact` 在同等权限与参数下的响应契约与乐观锁规则完全一致（`transport` 仅用于审计记录与唤醒顺风车）；
     - 删除历史过渡别名路由：[`v1/tasks.ts#L80-L100`](../apps/server/src/routes/v1/tasks.ts#L80-L100) `/outline-nodes/tasks*`、[`v1/ingest-pdf.ts#L213-L217`](../apps/server/src/routes/v1/ingest-pdf.ts#L213-L217) `/imports/*`、[`v1/documents.ts#L357-L369`](../apps/server/src/routes/v1/documents.ts#L357-L369) `/documents/:id/export.md` 及 [`bootstrap.ts#L97`](../apps/server/src/routes/v1/bootstrap.ts#L97) 重复挂载的 RSS；统一所有 route 参数走 `zValidate`（删除手写 `parseTagsCsvOrJson` / `Number.parseInt` 重复）。
     - 将 `/embed/command` 统一并入常规 `principalMiddleware` 鉴权链，移除手写 Bearer 解析。
2. **事务化原子回滚（修复 `AuditRollbackService`）**：
   - 为 `AuditRollbackService` 注入 `TransactionRunner`；引入独立批量表 `mutation_batches` 与专用的结构化 `undoPayloadJson` 列（彻底禁止复用 UI `diffPreview.oldSnippet` 存放 schema 回滚 JSON）；在单次 `tx.runInTx()` 内执行整批逆操作，任一步失败整体回滚。
   - 统一文档硬删除清理链：确保 [`DocumentService.hardDeleteDocument`](../apps/server/src/services/document-service.ts#L829) 与回滚删除共用同一内部清理原语，覆盖附件、分块与 [`pdf-service.ts#L130`](../apps/server/src/services/pdf-service.ts#L130) 写入的 `pdf:${asset.id}:p*` FTS5 条目。
3. **拆循环、清上帝类、废除单机无效缓存**：
   - 将 [`template-service.ts#L53-L98`](../apps/server/src/services/template-service.ts#L53-L98) 的 `parseMarkdownListToOutlineOps` 与星期格式化移入 `@inkade/core`，切断 `OutlineService ↔ TemplateService` 循环依赖；
   - 抽离 `apps/server/src/lib/ssrf-fetch.ts`（`assertSafeExternalUrl` / `readBytesWithLimit`），切断 9 个服务对 [`clipper-service.ts`](../apps/server/src/services/clipper-service.ts) 的反向依赖；**引入零依赖 MIT 库 `ipaddr.js` 替换 [`clipper-service.ts#L44-L101`](../apps/server/src/services/clipper-service.ts#L44-L101) 手写 IPv4/IPv6 CIDR 私有网段枚举**；
   - **安全/CORS/Token 底层换装成熟库**：迁入服务端的 `sandbox-origin.ts` 引入 MIT 库 **`tldts`**（官方 Mozilla PSL）+ **`ipaddr.js`** 替换 [`sandbox-origin.ts#L45-L120`](../packages/core/src/sandbox-origin.ts#L45-L120) 仅 18 条硬编码公共后缀与手写 IP 解析；将 [`apps/server/src/app.ts`](../apps/server/src/app.ts) ~175 行手写通配符 CORS 替换为 Hono 官方内置 **`hono/cors`**；合并 [`embed-ticket.ts#L30`](../apps/server/src/auth/embed-ticket.ts#L30) 与 [`artifact-service.ts#L142`](../apps/server/src/services/artifact-service.ts#L142) 两份 `randomBase64Url` 至 `apps/server/src/lib/crypto-tokens.ts`；
   - 抽离 `apps/server/src/lib/forwarded-origin.ts` 统一 `x-forwarded-host/proto/prefix` 解析（取代 `app.ts` / `sandbox-host.ts` / `artifacts.ts` / `context-packs.ts` 四处重复解析）；
   - 将 [`outline-service.ts#L837-L985`](../apps/server/src/services/outline-service.ts#L837-L985) 残留 Task 方法与 [`outline-task-helpers.ts`](../apps/server/src/services/outline-task-helpers.ts) 并入单一 [`TaskService`](../apps/server/src/services/task-service.ts)（批量改写按 `docId` 分组单次提交，经 `DocumentService` 建 Tasks Inbox）；
   - 拆分 [`workspace-service.ts`](../apps/server/src/services/workspace-service.ts)（1,165L）为 `WorkspaceStatsService`（用单条 SQL 聚合替换 90 天 N+1 `listOutlineNodes` 循环）与 `GraphService`；
   - 删除 [`cache/token-scope-cache.ts`](../apps/server/src/cache/token-scope-cache.ts) 与 [`cache/workspace-spaces-cache.ts`](../apps/server/src/cache/workspace-spaces-cache.ts)（直查毫秒级 `bun:sqlite` + 单次请求内 memoization），去掉 35+ 个 Service 构造函数 `spacesCache` 透传，解耦 `SseHub` 缓存失效逻辑；合并 4 套孤立内存票据 Map 为统一 `EphemeralTicketStore`（或无状态 HMAC 签名短效票据）。
   - 在 `eslint.config.mjs` 新增规则：禁止 `services/` 内出现环形依赖与 `clipper-service` 被非路由/非文档摄入模块引用。

#### ③ 显式 Out-of-Scope
- 禁止在此 Phase 大改 `apps/web` 与 `packages/views`（仅同步更新旧别名路由调用如有）。

#### ④ 四维验收标准（Phase 3 Gate）
- **静态门禁**：
  - `rg -n "AsyncLocalStorage|runSuppressed" apps/server/src/` 返回 **0** 命中；
  - `rg -n "spacesCache|TokenScopeCache|WorkspaceSpacesCache" apps/server/src/` 返回 **0** 命中；
  - `rg -n "/outline-nodes/tasks|/imports/|export\.md" apps/ packages/ e2e/` 返回 **0** 命中；
  - `rg -n "from \"\./clipper-service" apps/server/src/services/` 仅允许 `index.ts`（其余服务 0 引用）；
  - `rg -n "from \"\./template-service" apps/server/src/services/outline-service.ts` 返回 **0** 命中；
  - `rg -n "THREE_LABEL_PUBLIC_SUFFIXES|isPrivateOrReservedIp|function randomBase64Url" apps/server/src/` 显示仅剩 `ipaddr.js`/`tldts` 适配器及 `crypto-tokens.ts` 单点实现；`apps/server/src/app.ts` 使用 `hono/cors`；
  - `eslint.config.mjs` 边界检查 0 error（无 `import/no-cycle` 或服务层循环）。
- **自动化单测与契约测试**：
  - 新增 **REST vs MCP 等价性契约测试**：同一操作走 REST 与 `/mcp` 产生完全一致的 `audit_logs`、权限拦截与关键 DTO 字段；
  - 新增 **批次回滚故障注入测试**：模拟第 2 步写入抛错，断言第 1 步已回滚恢复、库无半回滚脏态；
  - 新增测试验证 `ipaddr.js` 对 NAT64/mapped IPv6/CGNAT 拦截及 `tldts` 对 `.github.io`/`.pages.dev` 跨站隔离判定正确；
  - 新增测试断言 `WorkspaceStatsService.getSummary` 对 90 天日报的 SQL 查询次数 <= 3 次（无 N+1）；
  - 硬删除含 PDF 附件的文档后，FTS5 查询 `pdf:${asset.id}:*` 命中 **0** 条。
- **构建与 E2E**：全局底线门禁 + `bun run verify:e2e` + `bun run test:e2e` + 三口开放契约回归全绿。

---

### Phase 4：前端架构正本清源——消融 `@inkade/views` 伪边界、拆除 Portal 回流网与三层单源状态

#### ① 改造目标与前置条件
- **前置条件**：Phase 3 四维 Gate 全绿。
- **核心目标**：终结 Mode C 伪边界引发的双包跳转、Portal 反向注入与 V8.2 路径泄漏补丁；落地严格的三层单源状态；拆解 `AppShell` / `useDocumentDetailState` / `InspectorPropertiesTab` / `DocumentInspectorPanel` / `BackupSettings` / `ConnectAiPage` 等巨型上帝文件；抽离通用主从列表组件统一三处列表布局契约并修复 Inbox/Library/Threads 截断与错位；**100% 保持 Mode B iframe (`?embed=1` + `inkade.embed.v1`) 完好**。

#### ② 精确改动清单
1. **将 `packages/views` 收编回 `apps/web/src/features/`（取消假边界）**：
   - 将 `packages/views/src/views/*`、`components/*`、`lib/*` 按垂直业务切片合并至 `apps/web/src/features/{daily,docs,library,inbox,tasks,threads,graph,ask,connect,settings,public,shell}/`（同步把 `packages/core/src/{route-search,inbox,serendipity}.ts` 迁入对应 feature/lib）；
   - 删除 [`packages/views/src/context.tsx`](../packages/views/src/context.tsx) 中的 `InkadeViewsProvider`、`InkadeNavigationAdapter`、`InkadeHostActions`（23 回调）、`InkadeViewsEnvironment`（13 槽位）及 V8.2 新增的跨包 Inspector 桥接类型（`InspectorPrimaryTab` / `InspectorFocusSubTarget` / `InspectorOpenTarget`），全部改为直接使用 TanStack Router、App Store 与特征 Hooks；同步删除 62 行纯转发薄壳 [`apps/web/src/components/InspectorPanel.tsx`](../apps/web/src/components/InspectorPanel.tsx)，并移除 [`DocumentDetailView.tsx#L990-L1027`](../packages/views/src/views/DocumentDetailView.tsx#L990-L1027) 为假想 Mode C 保留的 `!hasHostInspector` 独立 Drawer 兜底及 4 个 `standaloneInspector*` 状态（`standaloneInspectorOpen` / `standaloneInspectorTab` / `standaloneInspectorSubTarget` / `standaloneInspectorSeq`）；
   - 更新 [`eslint.config.mjs`](../eslint.config.mjs) 与根/各包 `package.json`，移除 `packages/views` workspace 与 `views` boundary element，禁止跨 feature 循环引用；并在解散 `packages/views` 的**同一 PR 内**，将 `@fullcalendar/react` 迁入 `apps/web/package.json`，把 [`apps/web/src/index.css#L3-L5`](../apps/web/src/index.css#L3-L5) 的 3 条 `@import "@inkade/views/calendar-*.css"` 直接改为 `@import "@fullcalendar/react/skeleton.css"`、`@import "@fullcalendar/react/themes/classic/palette.css"`、`@import "@fullcalendar/react/themes/classic/theme.css"`（复用 `@fullcalendar/react@7.1.5` 原生 `exports` 子路径，不复制三方 CSS 文件），同时删除 [`apps/web/src/index.css#L8`](../apps/web/src/index.css#L8) 的 `@source "../../../packages/views/src";`。
2. **拆除 Portal 挖洞槽位与命令式推送，路由元数据单源化**：
   - 删除 [`PageHeaderSlot`](../packages/views/src/components/PageHeaderSlot.tsx) 与 `WorkspaceRightRailSlot` 反向 `createPortal` 机制，删除 `hostActions.registerDocSidebarPanel` 与 `syncInspectorTarget` 命令式推状态（彻底根除 [`AppShell.tsx#L1014`](../apps/web/src/components/AppShell.tsx#L1014) 新增的 `pathname.startsWith("/docs/")` 兜底补丁与 [`DocumentDetailView.tsx#L207-L245`](../packages/views/src/views/DocumentDetailView.tsx#L207-L245) 这类路由泄漏补丁），改由声明式 `<WorkspaceLayout header={...} rightRail={...}>` 与局部派生状态驱动；并在删除 `PageHeaderSlot.tsx` 的**同一 PR 内**落地纯展示三槽页头壳 `apps/web/src/features/shell/ViewHeaderBar.tsx`（仅收 `title` / `actions` / `testId`），同步修接全部 **7 个消费方**（`ThreadsView`、`DocumentListView`、`DailyOutlineView`、`DailyHeaderBar`、`DocumentHeaderBar`、`InboxView`、`TasksHeaderBar`）；
   - 用 TanStack Router `staticData` 单源声明每个路由的顶栏模式、右轨能力与 Embed 裁剪行为，彻底删除三份失步路由白名单（`isPaneManagedRoute` / `isPageSlotRoute` / `classifyRouteTab`）；
   - 清除 8 个内部 `window.dispatchEvent("inkade:*")` 全局事件（改为 Store action 或 Router 导航），**严格保留**跨窗口外部桥接协议 `inkade.embed.v1`（[`embed-bridge.ts`](../apps/web/src/lib/embed-bridge.ts)）与 Mobile WebView 协议（[`mobile-shell.ts`](../apps/web/src/lib/mobile-shell.ts)）；
   - 删除死枚举 `"comments"` rail、[`inkade:threads:initial-mode`](../apps/web/src/components/AppShell.tsx#L719) 双通道 `sessionStorage`、[`hideFab`](../apps/web/src/components/AppShell.tsx#L525) 与 `normalizeLegacyInboxTab`、`inkade:pane:sidebar` 旧 key；收敛 3 套并存分屏（`WorkspaceSplitPane` / `DocumentSplitPane` / `DocumentListView` studio split）为单一壳层 Split 状态。
3. **落地三层单源状态 + 拆解巨型组件 + 清除脆弱 CSS**：
   - **三层单源状态纪律**：① 服务端数据 100% 归 TanStack Query；② 视图瞬态筛选/搜索/排序/选中项 100% 由 URL Search Params 单向受控读出（彻底删除 `useLibraryWorkspace` / `useTasksWorkspace` / `useInboxTriage` / `useDailyWorkspace` 中的 `prevUrl*Ref + useEffect` 双向同步及切筛选顺手 PATCH 服务端 Preferences）；③ 外观与布局宽度统一归入单一 `preferences-store.ts`，消除 10+ 散落 `localStorage` key。
   - **前端工具函数收口与成熟库复用**：将分散的 **4 份 `formatRelativeTime`/`formatRelativeDate`**（`AdeThreadChip` / `inbox/types` / `library/types` / `mobile/lib/dates`）与 **4 份 `todayIso`/`getTodayDailyDate`** 统一收口到仓内已装的 **`date-fns`** / `Intl.RelativeTimeFormat` 与 `@inkade/core/dates`；合并 **2 份 `freezeTransitionsForThemeSwap`**（`preferences-store` vs `web/lib/theme`；注：V8.2 已删除 `DocumentPropertiesPanel.tsx`，`SchemaTypedFieldControl` 已仅余单一实现）；将前端 15 处手写 `window.addEventListener(resize/keydown/storage)` 与 4 处 `window.matchMedia` 收口至仓内已装的 **`usehooks-ts`**。
   - **拆解上帝文件**：`AppShell.tsx`（1,239L → `< 450L`）、`useDocumentDetailState.ts`（1,289L → 拆分为编辑器草稿、PDF 伴读、TOC 滚动、Mirror 块链接 4 个 `< 400L` 子 Hook）、`InspectorPropertiesTab.tsx`（812L → 按基础属性/Schema 表单/附件分享拆为 `< 400L` 子面板）、`DocumentInspectorPanel.tsx`（700L → 拆薄外壳路由与 Tab 容器）、`BackupSettings.tsx`（1,129L → 拆为导出/导入/摄入 3 子 Tab 组件）、`ConnectAiPage.tsx`（1,259L → 拆出 Token 预设、ContextPack、Bridge 诊断子模块）。
   - 移除 [`apps/web/src/index.css#L65-L115`](../apps/web/src/index.css#L65-L115) 中绑定 FullCalendar 构建期哈希类名的脆弱覆写（`.fc-R7` 位于 `#L92`、`.fc-classic-JIC.fc-classic-k3f` 位于 `#L108`），改用官方 `[data-*]` / 自定义渲染回调或稳定选择器。
4. **抽离通用主从列表组件 `MasterListPane` / `MasterListRow` + 修复三处列表体验缺陷（收口 `@thread:thr_3y9372zx7v` 实测问题）**：
   - **统一三处主从列表壳（强制拆为「永久壳 + 纯表现行」两层）**：新建 `apps/web/src/features/shell/MasterListPane.tsx` 并**明确分离两层导出**——`MasterListPane`（宽度拖拽、`preferences-store.ts` 持久化与零抖动选中态管理的永久壳）与 `MasterListRow`（零业务状态依赖的纯表现行，后续 Control UI 接入换肤时仅替换 `MasterListRow` 表现层而无需拆壳），统一收编 `Inbox`（原 `360px` 可拖 / `0px` 通栏 / 直角选中）、`Library 列表`（原 `288px` 可拖 / `p-2` / 圆角卡片）与 `Threads`（原写死 `340px` 不可拖 / `0px` 通栏 + 选中态临时 `mx-1.5 my-0.5 w-[calc(100%-0.75rem)] px-2`）；统一支持拖拽宽度与 `preferences-store.ts` 持久化、统一 `px-2.5` 栏头节奏、统一 `p-2` 对称列表外边距与零抖动圆角选中态（选中前后严禁修改 `margin`/`padding`，彻底根除 [`packages/views/src/views/ThreadsView.tsx#L343-L365`](../packages/views/src/views/ThreadsView.tsx#L343-L365) 顶部 `2px` 贴分组线、左右留白不对称及 `px-3 → px-2` 文字横跳）。
   - **恢复 `Library` 列表视图块状 `SegmentedControl` 类型切换**：修正 [`packages/views/src/views/DocumentListView.tsx#L624-L670`](../packages/views/src/views/DocumentListView.tsx#L624-L670) 将 `全部 / 文章 / 剪藏 / 大纲` 收进匿名 `ListFilterIcon` 下拉图标导致高频一级视角隐身的问题；顶部保留 `40px` 单行（搜索 + 排序图标）维持与右侧栏头第一条线对齐，紧贴其下在 `MasterListPane` 次级筛选槽恢复**块状 `SegmentedControl` 分段块（Tab 块风格，明确不采用纯文字下划线风格）**，保证与卡片墙/属性表/看板心智一致、1 次点击切换且当前类型常显。
   - **修复 `Inbox` 队列栏头 4-Tab 裁切与详情顶栏 `打开全文` 溢出**：修复 [`packages/views/src/views/inbox/InboxQueuePane.tsx#L126-L156`](../packages/views/src/views/inbox/InboxQueuePane.tsx#L126-L156) 在默认宽度下将 4 个长中文 Tab 塞入隐藏滚动条容器导致 `已暂缓` 被硬切的问题（精简标签或改紧凑排布 + hover 完整说明，保持 `@inkade/i18n` 双语对称）；收紧 [`packages/views/src/views/inbox/InboxDocumentDetail.tsx#L172-L216`](../packages/views/src/views/inbox/InboxDocumentDetail.tsx#L172-L216) 与 [`#L333-L435`](../packages/views/src/views/inbox/InboxDocumentDetail.tsx#L333-L435) 顶栏按钮区布局，消除标准宽屏下右侧 `打开全文` 被挤出裁切。

#### ③ 显式 Out-of-Scope
- 禁止削弱或删除 `?embed=1`、`chrome=`/`hide=`、`embedTicket` 换票、`X-Forwarded-Prefix` 与 `inkade.embed.v1` postMessage 协议；
- 禁止在此 Phase 修改 `packages/ui/src/primitives/` 或抽离 `packages/editor`（留给 Phase 5）。

#### ④ 四维验收标准（Phase 4 Gate）
- **静态门禁**：
  - `ls packages/views 2>/dev/null` 不存在，全仓 `rg -n "@inkade/views" apps/ packages/` 返回 **0** 命中；
  - `rg -n "@inkade/views/calendar-|packages/views/src" apps/web/src/index.css` 返回 **0** 命中，且 3 条日历 CSS 已直接指向 `@fullcalendar/react/*`；
  - `rg -n "InkadeViewsProvider|PageHeaderSlot|WorkspaceRightRailSlot|registerDocSidebarPanel|syncInspectorTarget|hasHostInspector|standaloneInspectorOpen" apps/web/src/` 返回 **0** 命中；
  - `apps/web/src/features/shell/ViewHeaderBar.tsx` 存在且被 7 个页头消费方（`ThreadsView`、`DocumentListView`、`DailyOutlineView`、`DailyHeaderBar`、`DocumentHeaderBar`、`InboxView`、`TasksHeaderBar`）共同复用；
  - `rg -n "isPaneManagedRoute|isPageSlotRoute|classifyRouteTab" apps/web/src/` 返回 **0** 命中；
  - `rg -n "prevUrl.*Ref|THREADS_CONFLICT_SESSION_KEY|fc-classic-JIC|fc-R7" apps/web/src/` 返回 **0** 命中；
  - `rg -n "function formatRelativeTime|function freezeTransitionsForThemeSwap" apps/web/ packages/ui/` 各自仅剩 **<= 1** 份唯一实现；
  - `apps/web/src/features/shell/MasterListPane.tsx` 存在且明确分层导出 `MasterListPane`（永久壳）与 `MasterListRow`（纯表现行），被 `Inbox`、`Library`、`Threads` 三处列表共同复用；`rg -n 'w-\[calc\(100%-0\.75rem\)\]' apps/web/src/` 返回 **0** 命中；`DocumentListView` 列表模式不再用 `ListFilterIcon` 隐藏文档类型切换；
  - `wc -l apps/web/src/components/AppShell.tsx` **<= 450**，单 Hook 与拆后单子文件均 **<= 450 行**。
- **自动化单测与契约测试**：
  - 为拆分后的核心特征 Hooks 与 Router `staticData` 补齐单测，验证嵌入态、分屏态切换及切路由不泄漏大纲/TOC 面板。
- **构建与 E2E**：
  - 全局底线门禁 + `bun run build:web` 全绿；
  - **`e2e/embed.spec.ts`、`e2e/document-module-comprehensive.spec.ts` 与 `e2e/v8-ux-craft-gates.spec.ts`（显式锁定 V8.2 新增的 3–4 列自适应布局、对齐列头、统一 3-Tab Inspector、`1440×900` / `1280×800` / `390×844` / Embed 模式与零横向溢出检查，以及补充几何回归断言：① `Inbox` 4 个队列 Tab 与 `打开全文` 零截断无溢出裁切、② `Library` 列表模式块状 `SegmentedControl` 一级可见可点、③ `Threads` 列表选中前后左右对称留白且文字横坐标零跳动）100% 全绿**；
  - 三口开放契约回归全绿。

---

### Phase 5：基础 UI 纯化（保留备用原语 + 收口导出）+ 抽离内聚 `packages/editor`

#### ① 改造目标与前置条件
- **前置条件**：Phase 4 四维 Gate 全绿。
- **核心目标**：让 `packages/ui` 回归纯粹的无状态原语底座（保留零额外依赖通用备用原语、收口 94 行 `export *`、零业务类型、零 `@inkade/sdk` 反向依赖）；抽离内聚的 `packages/editor` 统一 4 套 Markdown 管线、5 套选区浮动条、3 套触发菜单与 2 套 Mermaid 缩放壳。

#### ② 精确改动清单
1. **新建内聚的双引擎编辑域包 `packages/editor`**：
   - 将原撕裂在 [`packages/ui/src/editor/`](../packages/ui/src/editor)（53f）与 [`packages/ui/src/patterns/`](../packages/ui/src/patterns) 中的 `article-editor/`、`outline-editor/`、`article-reader/`、`ade-thread-chip-extension.tsx`、`MarginaliaOverlay.tsx`、`ReaderHeader.tsx`、`document-export.ts` 等迁移整合至 `packages/editor/`，通过清晰 subpath 导出：`./core`、`./article`、`./outline`、`./reader`；
   - **收口 4 套 Markdown 管线**：`ArticleEditor`、`ArticleReader`（3 处 `react-markdown` 实例）、`document-export.ts` 与 `Outliner` 共享统一 Remark/AST 插件链与自定义语法定义（wikilink / callout / highlight / math）；
   - **收口重复编辑器 UI 与算法替换**：直接承接并基于提交 `23437a5` 已抽出的 [`packages/ui/src/editor/menus/floating-menu-helpers.ts`](../packages/ui/src/editor/menus/floating-menu-helpers.ts)（149L + 247L 单测）做浮动菜单收口（不重复造层）；抽离唯一 `MermaidZoomView`（消除 `CodeBlockNodeView` 484L 与 `MermaidBlock` 268L 双份拖拽缩放实现）；抽离唯一 `FloatingTriggerMenu`（消除 `TriggerCommandMenu` 与 `OutlineTriggerPopover` 双份 `@floating-ui/dom` 列表导航，并**明确锁定定位入参契约为 `anchorRect: DOMRect | null`** 以对齐后续 Control UI `ui/trigger-menu`）；**删除 [`packages/ui/src/patterns/article-reader/ReaderHeader.tsx#L223-L268`](../packages/ui/src/patterns/article-reader/ReaderHeader.tsx#L223-L268) 重复手写的旧版 `w-72` 单行「阅读偏好」浮层（其 4 项 `whitespace-nowrap` 版心宽度顶破 `288px` 胶囊边框），统一复用 [`packages/ui/src/editor/TypographyPopover.tsx#L30-L189`](../packages/ui/src/editor/TypographyPopover.tsx#L30-L189) 共享 `TypographySettingsPanel`（`grid-cols-2` 两行两列，零溢出）**；精简并协调 `EditorBubbleMenu` / `ArticleFormattingToolbar` / `ReaderSelectionToolbar`；**[`track-changes/diff-model.ts#L27-L81`](../packages/ui/src/patterns/track-changes/diff-model.ts#L27-L81) 的 `computeSequenceDiff` LCS → `diffArrays` 改写调整为暂缓/保留原样**（该整块 `DiffViewer` 459L + `SuggestionHunkCard` 190L + `diff-model.ts` 470L 合计约 1,119 行将由 [`CONTROL-UI-UPGRADE-EXECUTION-PLAN.md`](./CONTROL-UI-UPGRADE-EXECUTION-PLAN.md) Wave 4B 直接以 `@ctrl-ui/react/ui/code-diff` 整块替换，避免双倍返工）。
2. **纯化 `packages/ui`（保留备用原语、剥离业务倒灌）**：
   - **保留** `packages/ui/src/primitives/` 下零额外依赖的通用备用原语（含 `context-menu` / `toolbar` / `scrub-input`，并将 `segmented-control` 明确为永久原语、`sidebar.tsx` 加墓碑注记；0 消费且带独占三方依赖的 `number-ticker.tsx` + `@number-flow/react` 允许按 §1.2 / §6 移除），**但必须做到**：
     1) 将 [`packages/ui/src/index.ts`](../packages/ui/src/index.ts) 的 **94 行** `export *` 全部改写为显式命名导出；迁出 `patterns/*` 与 `editor/*` 后，对剩余原语与工具**按模块一级分组显式导出**（保持 `packages/ui/src/primitives/index.ts` 为 `@inkade/ui/primitives` 单一 barrel，严禁新建逐文件透传 shim 或公开深子路径导出，避免后续 Control UI 换血整表重写并过 `no-reexport-shim`）；
     2) 把混入 `primitives/` 与 `patterns/` 的强业务组件（`tag-pill` / `space-icon` / `clip-media` / `bucket-meter` / `Kanban` / `Agent` 卡片群 / `ScopeTreePicker` / `BacklinksPanel` / `LocalGraphPanel` / `MiniCalendarHeatmap` / `DailyReviewCard` / `PdfStudyViewer` / `PresentationModal` / `InkadeArtifactBlock` / `InkadeViewBlock` / `CommandPalette` / **`yjs-collaboration.ts` [唯一 `@inkade/sdk/sync` 反向依赖]** / `AutonomyDial` / `AgentLedgerRow`；注：`BacklinksPanel` 与 `LocalGraphPanel` 的消费方已随 V8.2 迁入 `InspectorRelationsTab.tsx`，在 Phase 4 并回 `apps/web` 后于本 Phase 随业务组件一并迁出 `packages/ui`；`AwaySummaryCard.tsx` 为 0 JSX 消费墓碑按 §6 `#L438` 全链路删除而非迁出）归位至 `apps/web/src/features/`；同时在 `packages/ui/src/lib/utils.ts` 内联 3 行 `clamp` 使 `scrub-input.tsx` 与 `resize-handle.tsx` 脱钩 `@inkade/core`，其中 `apps/clipper` 实际消费的 `TagPill` / `SpaceIcon` / `AdePlatformBadge` 须同步剥离为**零 `@inkade/core` 依赖**的纯展示层（`GlideHighlight` / `HoldConfirmButton` 留 `@inkade/ui`）；
     3) 将 `TaskDetailDrawer` 使用的 `primitives/sheet.tsx` 收敛至 `drawer.tsx` 时，**直接按 Control UI `ui/drawer` 形状（`side` / `surface` / `variant`）对齐接口**，并让微小单字段弹窗脱离 `react-hook-form + zod` 重包裹；
     4) 移除 `packages/ui` 对 `@inkade/sdk` 的反向依赖，清理空目录 `packages/ui/src/hooks/` 与幽灵依赖 `@tiptap/extension-bubble-menu`；清理 `theme/tokens.css` 的重复表面定义与不存在的 `avatar`/`radio-group` slot 规则（**明确保留 `tokens.css:769` 的无 `corner-shape` 降级分支与 `:785-L862` reduced-motion 双覆盖**）。
3. **固化新包拓扑到 `eslint.config.mjs`**：
   - 新增 `editor` element 规则，更新 `ui` 规则：**`ui` 允许依赖集合永久移除 `@inkade/sdk` 与 `@inkade/sdk/*`**（并逐步解耦 `@inkade/core` 强业务模型）。

#### ③ 显式 Out-of-Scope
- 禁止在本 Phase 删掉 `packages/ui/src/primitives/` 中零额外依赖的通用备用原语实现（0 消费且带独占三方依赖的 `number-ticker.tsx` + `@number-flow/react` 除外，见 §1.2）；
- 禁止修改服务端代码。

#### ④ 四维验收标准（Phase 5 Gate）
- **静态门禁**：
  - `rg -n "^export \*" packages/ui/src/index.ts` 返回 **0** 命中；
  - `rg -n "@inkade/sdk" packages/ui/src/` 返回 **0** 命中；`ls packages/ui/src/patterns/yjs-collaboration.ts 2>/dev/null` 不存在；
  - `rg -n "@inkade/core" packages/ui/src/primitives/scrub-input.tsx packages/ui/src/primitives/resize-handle.tsx` 返回 **0** 命中；
  - `ls packages/ui/src/hooks 2>/dev/null` 不存在；
  - `rg -n "ExtensionBubbleMenu|extension-bubble-menu" packages/ui/package.json` 返回 **0** 命中；
  - `eslint.config.mjs` 中 `ui` 依赖白名单不含 `@inkade/sdk` 且 `bun run lint` 0 error；
  - `packages/editor/src/` 存在且 `react-markdown` / `unified` 插件配置收敛为统一共享构建器；`FloatingTriggerMenu` 定位入参含 `anchorRect: DOMRect | null`；`drawer.tsx` 接口对齐 `side` / `surface` / `variant`；`ReaderHeader` 直接复用 `TypographySettingsPanel`，不再包含手写 `reader.measureLabel` 单行 `SegmentedControl`；`track-changes/diff-model.ts` 保留原样（暂缓至 Control UI Wave 4B 由 `code-diff` 整块替换）。
- **自动化单测与契约测试**：编辑器与 Markdown 往返单测全绿，`packages/ui` 全部原语单测全绿。
- **构建与 E2E**：`bun run build`（Web + Clipper）全绿 + `e2e/editor-plate-diff.spec.ts` 与 `e2e/document-module-comprehensive.spec.ts` 全绿（含阅读器 E2E 断言打开「阅读偏好」浮层时版心宽度 4 个选项严格位于 `PopoverPopup` 边框内、零水平溢出）+ 三口开放契约回归全绿。

---

### Phase 6：SDK 规范收敛、Desktop/Mobile 断链闭环与工程治理文档收官

#### ① 改造目标与前置条件
- **前置条件**：Phase 5 四维 Gate 全绿。
- **核心目标**：消除 SDK 内部重复与事件风暴；让留存的端壳不存在构建 404 或断链；将工程门禁聚焦长期架构红线、测试按业务域归整、核心文档与实测 100% 对齐。

#### ② 精确改动清单
1. **SDK 与 SSE 事件收敛**：
   - 删除 [`packages/sdk/src/resources/documents.ts#L365-L414`](../packages/sdk/src/resources/documents.ts#L365-L414) 与 `highlights.*` 重复的 6 个高亮评论方法，删除 12 个 0 调用方法与已撤除的 `./embed`（若评估外部宿主继续使用 `createInkadeEmbedHost` 则 **保留 `./embed` 并在 `e2e/embed.spec.ts` 真正消费它以消除 0 测试引用**——优先方案：**保留 `./embed` 并接入 `e2e/embed.spec.ts` 形成真实守护**）；
   - 收敛 `packages/sdk/src/react/`：统一前端对 mutation 的调用口径（要么全走 `sdk/react`，要么仅留 `queryKeys` + `queries` + `realtime`，消除 23 个无人调用的半吊子 mutation wrapper）；
   - 将 [`packages/core/src/events.ts`](../packages/core/src/events.ts) 56 变体事件收敛为泛型 `entity.changed` + 核心实时事件（`agent.tool.*` / `wake.*`），大幅瘦身 `packages/sdk/src/react/realtime.ts`（56 个 `case` → ~12 个）。
2. **Desktop & Mobile 端壳去断链（二选一明确收口，拒绝灰色半成品）**：
   - **`apps/desktop`**：若继续保留交付，把 `QuickCaptureMiniApp` 改为 `apps/web` `/quick-capture?chromeless=1` 路由（消除 `quick-capture.html` 打包 404 断链），在 `apps/web` 接入 [`apps/desktop/src/bridge.ts`](../apps/desktop/src/bridge.ts)（托盘待办角标 + `inkade://` 导航），将 `apps/desktop/src` 纳入 `eslint.config.mjs` 的 `UI_I18N_FILES` 与 `check-motion.ts`，并明确排期 `apps/server` Sidecar（或若近期不交 Sidecar，则在 README/Package 显式标注实验冻结）；
   - **`apps/mobile`**：清理 [`apps/mobile/package.json`](../apps/mobile/package.json) 7 个 0 引用原生依赖（`@shopify/flash-list`、`react-native-reanimated`、`react-native-worklets`、`react-native-svg` 等）；对 [`sqlite-offline-backend.ts`](../apps/mobile/src/storage/sqlite-offline-backend.ts) 的 `cached_documents` 表二选一落地——要么真实接通断网阅读兜底，要么移除空表仅留 `offline_mutations` 队列。
3. **工程门禁、测试债与核心文档齐步收官**：
   - [`scripts/eslint-plugin-inkade-architecture.mjs`](../scripts/eslint-plugin-inkade-architecture.mjs)：**永久保留 `no-reexport-shim`**，移除针对单次 V8 改版的两条脆性正则规则 `no-priority-left-stripe` 与 `no-toolbar-odometer`；
   - [`scripts/build-ade-plugins.mjs#L205-L307`](../scripts/build-ade-plugins.mjs#L205-L307)：删除 103 行手写 CRC32/PKZIP 拼接，改用仓库已引入的 MIT `fflate.zipSync`；[`packages/cli/src/index.ts#L22`](../packages/cli/src/index.ts#L22) 手写 `parseCliArgs` 改为原生 `node:util` `parseArgs`；
   - **测试按域归位**：提取 `apps/server/src/test/harness.ts` 消除 25 份测试重复的 `startPhase*Server()`，将 `phase*.test.ts` 与 `e2e/v*.spec.ts` 按业务域重命名与合并（`daily-tasks`、`editor-reader`、`library-views`、`inbox-threads`、`embed-auth`、`clipper` 等），清理对已移除旧 DOM 的负向考古断言，**同时在合并重组时完整保留 `e2e/v8-ux-craft-gates.spec.ts` 与 `e2e/document-module-comprehensive.spec.ts` 中新增的 V8.2 布局与 Inspector 回归用例**；
   - **刷新核心文档**：重写 [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md)（真实表数、包拓扑、三口开放契约、端口 `3456`）、[`docs/CLIPPER-ARCHITECTURE.md`](./CLIPPER-ARCHITECTURE.md)、[`docs/TECH-STACK.md`](./TECH-STACK.md)、[`docs/INTEGRATION-GUIDE.md`](./INTEGRATION-GUIDE.md)（对齐 `ade-kit` + HTTP `/mcp` + Mode B + `sdk/embed`）、[`docs/MOTION-CRAFT-SPEC.md`](./MOTION-CRAFT-SPEC.md)。

#### ③ 显式 Out-of-Scope
- 禁止在本 Phase 破坏 Mode A HTTP `/mcp`、Mode B `embed.spec.ts` 或 `@inkade/ade-kit` 公开契约。

#### ④ 四维验收标准（Phase 6 Gate）
- **静态门禁**：
  - `rg -n "no-priority-left-stripe|no-toolbar-odometer" scripts/ eslint.config.mjs` 返回 **0** 命中，`no-reexport-shim` 保持生效；
  - `rg -n "listHighlightComments|sendHighlightToAgent" packages/sdk/src/resources/documents.ts` 返回 **0** 命中；
  - `ls apps/server/src/phase*.test.ts e2e/v[0-9]*.spec.ts 2>/dev/null` 返回 **0** 个编年史命名遗留文件；
  - `docs/ARCHITECTURE.md` 内记载的业务表数量、`drizzle/` 迁移文件名、包列表、默认端口均与源码实测 100% 一致。
- **自动化单测与契约测试**：`bun test` 全仓全绿（包含重命名归档后的领域测试与 `e2e/embed.spec.ts` 通过 `@inkade/sdk/embed` 驱动的真实双向桥接测试）。
- **构建与 E2E**：
  `bun run check:licenses && bun run check:i18n && bun run check:motion && bun run lint && bun run typecheck && bun run build && bun run build:plugins && bun test && bun run test:e2e` 全部 **exit code 0**。

---

## 4. 横切专项：工具函数去重与成熟开源库替代（Adopt vs Build）

经对全仓生产代码、155 个三方依赖及 47 个 `lib/utils/helpers` 文件做函数级与语义聚类扫描，工具与底层轮子整治已拆解挂载到 `Phase 0–6` 执行，避免遗漏底层重复建设：

### 4.1 仓内已装成熟库 / 运行时原生内置，却仍在手写轮子（7 处零依赖增量替换）

| 场景 | 仓内已装 / 原生内置方案 | 却另行手写的轮子位置 | 挂载阶段与收益 |
| :--- | :--- | :--- | :--- |
| **文本行/词 Diff** | `diff`（jsdiff, BSD，已装于 `core`）/ CU `code-diff` | [`track-changes/diff-model.ts#L27-L81`](../packages/ui/src/patterns/track-changes/diff-model.ts#L27-L81) 手写 $O(NM)$ LCS（`>25万` 格退化全删全插） | **Phase 5 暂缓**：保留原样，由 [`CONTROL-UI-UPGRADE-EXECUTION-PLAN.md`](./CONTROL-UI-UPGRADE-EXECUTION-PLAN.md) Wave 4B 直接以 `@ctrl-ui/react/ui/code-diff` 整块替换（~1,119L），避免双倍返工 |
| **日期与相对时间** | `date-fns`（MIT，已装仅 1 文件用）+ `Intl.RelativeTimeFormat` | 4 份 `formatRelativeTime/Date` + 4 份 `todayIso` + 3 份日期解析 | **Phase 4**：消灭多端时区、文案与边界漂移 |
| **ZIP 二进制打包** | `fflate`（MIT，已装于 `server` 且 5 处已用） | [`scripts/build-ade-plugins.mjs#L217-L307`](../scripts/build-ade-plugins.mjs#L217-L307) 手写 103 行 CRC32+PKZIP | **Phase 6**：立删 100+ 行二进制手拼 |
| **HTTP CORS 中间件** | `hono/cors`（Hono 原生内置） | [`apps/server/src/app.ts`](../apps/server/src/app.ts) ~175 行手写通配符 CORS 与 Header | **Phase 3**：消除边界兼容风险，大幅瘦身 `app.ts` |
| **CLI 参数解析** | `node:util` `parseArgs`（Node/Bun 原生） | [`packages/cli/src/index.ts#L22`](../packages/cli/src/index.ts#L22) & [`db-reset-or-migrate.ts#L344`](../scripts/db-reset-or-migrate.ts#L344) 2 套 | **Phase 0 / 6**：原生零依赖替换 2 套手写解析 |
| **浏览器事件/媒体查询 Hook** | `usehooks-ts`（MIT，已装 4 包且 31 处已用） | 15 处手写 `window.addEventListener(resize/keydown/storage)` + 4 处 `matchMedia` | **Phase 4**：统一监听清理与 SSR 安全 |
| **Base64 编解码** | `Buffer.from` / Web 标准 API | [`apps/server/src/realtime/yjs-sync.ts#L129-L133`](../apps/server/src/realtime/yjs-sync.ts#L129-L133) 手写字节转码 | **Phase 0**：原生一行替换 |

### 4.2 高危安全 / 复杂解析手写轮子替换为成熟宽松协议库（5 处清单）

| 手写轮子位置 | 现状体量与隐患 | 推荐成熟开源库（均须过 `check:licenses`） | 挂载阶段 |
| :--- | :--- | :--- | :---: |
| [`packages/core/src/docx.ts`](../packages/core/src/docx.ts) | 1,964L 手写 XML Tokenizer/Parser/DOM + OOXML 编解码（极易踩实体/CDATA/命名空间坑） | **`fast-xml-parser` (MIT)** + **`mammoth` (BSD-2)** + **`docx` (MIT)** | **Phase 2** |
| [`clipper-service.ts#L44-L101`](../apps/server/src/services/clipper-service.ts#L44-L101) | 被 9 个服务依赖的手写 IPv4/IPv6 CIDR 私有网段枚举（易漏 NAT64 等特殊段） | **`ipaddr.js` (MIT，零依赖)** | **Phase 3** |
| [`sandbox-origin.ts#L45-L120`](../packages/core/src/sandbox-origin.ts#L45-L120) | 仅硬编码 18 条公共后缀 + 手写 IP 解析（漏 `.github.io`/`.pages.dev` 会算错跨站隔离） | **`tldts` (MIT，官方 Mozilla PSL)** + **`ipaddr.js` (MIT)** | **Phase 3** |
| 跨包通用微工具散落手写 | `escapeHtml` / `isPlainRecord` / `clamp` / `deepMerge` 等分散写 4-5 遍 | **`es-toolkit` (MIT，轻量树摇)** 或 `@inkade/core/src/utils/` 唯一收口 | **Phase 2** |
| 各处局部正则清洗 HTML/URL | 局部 regex 拼接清洗与转义口径不统一 | 复用已装 **`dompurify`** + 标准 `URL` API 唯一收口 | **Phase 2/5** |

### 4.3 跨包重复工具函数与共享 UI 簇收口清单（12 簇）

| 重复工具 / 组件簇 | 实测份数 | 重复位置 | 收口归位处（对应 Phase） |
| :--- | :---: | :--- | :--- |
| `escapeHtml` / `escapeHtmlText` | **4 份** | `document-export.ts` · `mcp-apps.ts` · `sandbox-host.ts` · `garden-export.ts` | `@inkade/core/utils`（Phase 2） |
| `formatRelativeTime` / `Date` | **4 份** | `AdeThreadChip.tsx` · `inbox/types.ts` · `library/types.ts` · `mobile/lib/dates.ts` | `date-fns` / `Intl.RelativeTimeFormat` 单一工具（Phase 4） |
| `todayIso` / `getTodayDailyDate` | **4 份** | `core/dates.ts` · `views/lib/dates.ts` · `ClipperPairPage.tsx` · `seed-showcase.ts` | `@inkade/core/dates` 唯一真源（Phase 4） |
| `isPlainRecord` / `isRecord` | **4 份** | `core/preferences.ts` · `core/frontmatter.ts` · `core/trust.ts` · `mcp-apps.ts` | `@inkade/core/utils` / `es-toolkit`（Phase 2） |
| `clamp*` 数值夹逼 | **5 份** | `InkadeArtifactBlock` · `resize-handle` · `scrub-input` · `markdown` · `workspace-tabs-store` | 单一 `clamp(v, min, max)`（Phase 2） |
| `slugify*` 标题锚点 | **2+ 份** | `core/markdown.ts`（已装 `github-slugger`）· `core/context-packs.ts` | 统一基于 `github-slugger`（Phase 2） |
| `randomBase64Url` | **2 份** | `server/auth/embed-ticket.ts` · `server/services/artifact-service.ts` | `server/lib/crypto-tokens.ts`（Phase 3） |
| `tryParseOrigin` | **2 份** | `cli/doctor.ts` · `server/services/artifact-service.ts` | `@inkade/core/url`（Phase 2） |
| `collectSubtreeIds` | **2 份** | `ui/patterns/outline-helpers.ts` · `server/services/outline-tx-workflows.ts` | `@inkade/core/outline`（Phase 2） |
| `freezeTransitionsForThemeSwap` | **2 份** | `preferences-store` vs `web/lib/theme`（注：`SchemaTypedFieldControl` 已随 V8.2 删除 `DocumentPropertiesPanel.tsx` 完成去重，仅余单一实现） | 单一内部实现（Phase 4） |
| `MasterListPane`（主从列表栏壳与行选中态） | **3 份** | `InboxQueuePane` · `DocumentListView/LibraryListMode` · `ThreadsView` | `apps/web/src/features/shell/MasterListPane.tsx`（Phase 4） |
| `TypographySettingsPanel`（阅读偏好浮层） | **2 份** | `editor/TypographyPopover.tsx` · `article-reader/ReaderHeader.tsx` | `packages/editor` 唯一 `TypographySettingsPanel`（Phase 5） |

### 4.4 明确保留不替换项（已用对成熟库 + 核心专属领域逻辑）
- **已正确选型并保留**：`fractional-indexing`（大纲排序）、`Intl.Segmenter`（CJK FTS5 分词）、`eventsource-parser`（SSE）、`picomatch`（Glob）、`github-slugger`、`yaml`、`rrule-temporal`、`ts-ics`、`croner`、`papaparse`、`defuddle`、`turndown`、`linkedom`、`nanoid`；
- **专属领域逻辑保留自研（严禁盲目替换）**：`super-command-parser.ts`、`outline-diff-ops.ts`、`markdown-tasks.ts`、`ade-kit/scope-rules.ts`、`clipper-core/adapters/` 等 Inkade 差异化核心协议。

---

## 5. 全阶段验收总检查单（Acceptance Scorecard）

| Phase | 重点解决的主干链路 | 核心硬指标 / 门禁 | 开放契约守护 |
| :---: | :--- | :--- | :--- |
| **Phase 0** | 5 个隐含 Bug + Yjs 假绿灯 + 端口 `3456` + DB 基线 + 原生替换 | `drizzle/` 缩至 2 SQL + 1 snapshot；`usr_default` / `4100` 默认值 / 手写 base64 = 0 | `/mcp` + `embed` + `ade-kit` 回归全绿 |
| **Phase 1** | Clipper 适配器下沉 + `ade-kit` 回接 + `ScopeRule` API | 全局单例 `registerSiteAdapterRunner` = 0；`apps/web` 消费 `ade-kit` | `POST /api/v1/scope-rules/match` 打通外部插件启动匹配 |
| **Phase 2** | DB 一等控制列 + 拆纯 DAO Port + 单轨向量 + `core` 纯化 + 换库 | `document_embeddings` / `*Direct` / `limit: null` / `docx` 手写 XML = 0；10 簇重复工具归 1 | SQL 下推与 `/mcp` 信任/Scope 测试全绿 |
| **Phase 3** | 统一 `UseCaseDispatcher` + 原子批回滚 + 拆环/废缓存 + 安全库 | `AsyncLocalStorage` / 进程缓存 / 别名路由 / 服务环 = 0；切换 `ipaddr.js`/`tldts`/`hono/cors` | REST vs MCP 契约等价测试全绿 |
| **Phase 4** | 消融 `@inkade/views` + 拆 Portal + 三层单源状态 + 收口 Hook/日期 + `MasterListPane` 三列表统一 & Library 块状类型切换 & Inbox 零截断 | `@inkade/views` 移除；`PageHeaderSlot` / `prevUrl*Ref` = 0；统一 `date-fns`/`usehooks-ts`；`AppShell <= 450L`；`MasterListPane` 复用三列表 | `e2e/embed.spec.ts` + `v8-ux-craft-gates.spec.ts` 全绿 |
| **Phase 5** | `packages/ui` 纯化（保备用原语收口 94 行导出）+ `packages/editor` + `FloatingTriggerMenu`(`anchorRect`) & `drawer` 对齐 + `ReaderHeader` 复用 `TypographySettingsPanel` | `ui/index.ts` `export *` = 0；`ui -> @inkade/sdk` = 0；`yjs-collaboration.ts` 迁出；`diff-model.ts` 暂缓待 Control UI Wave 4B 整换；4 管线收口 | `apps/clipper` & `apps/web` 构建与编辑器 E2E 全绿 |
| **Phase 6** | SDK 收敛 + Desktop/Mobile 闭环 + 测试域重组 + 文档与 CLI 规范 | 编年史测试文件 = 0；`node:util parseArgs` + `fflate`；文档与实测对齐；全 CI 门禁全绿 | `e2e/embed.spec.ts` 直接覆盖 `@inkade/sdk/embed` |

---

## 6. 低优可选清淤清单（Optional Backlog TODO · 第 1 类历史墓碑）

> 以下条目属于 **不影响主干链路运行的纯历史墓碑**，**不阻塞 Phase 0–6 主线推进**；可在对应模块顺手修改时一并清理，或最后单独开一个清理 PR 统一删除：

- [ ] **过期 i18n 墓碑 key**：清理 [`packages/i18n/src/locales/`](../packages/i18n/src/locales) 中 `bb.*`（134 个 key，100% 死）与废弃 `mobile.*` 9 个子命名空间（215 个 key），以及 `agentControl.away*`、`reviewCenter.*`、`trash.*` 未使用旧文案（约 380–544 key）。
- [ ] **`AwaySummary` 全链路幽灵**：清理 [`AwaySummaryCard.tsx`](../packages/ui/src/patterns/AwaySummaryCard.tsx)（+ 测试）、`useInkadeAwaySummary`、`WorkspaceService.getAwaySummary` 与多处 `invalidateQueries(["away-summary"])`。
- [ ] **确认已废弃的 UI/CSS 墓碑文件**：[`AskInkadeDrawer.tsx`](../apps/web/src/components/AskInkadeDrawer.tsx)（62L）、[`number-ticker.tsx`](../packages/ui/src/primitives/number-ticker.tsx) + 2 测试（417L）+ `@number-flow/react`、[`host-bridge.css`](../packages/ui/src/theme/host-bridge.css)（60L）、`inkade:dispatch-ade` 悬空发射。
- [ ] **前身项目命名与过期文档**：[`cli/src/nudge.ts`](../packages/cli/src/nudge.ts) 与 `doctor.ts` 里的 `OPEN_ARTIFACT_CODEX_BIN`；已完成的 `docs/INKADE-V8-UX-CRAFT-REBUILD-PLAN.md`、`docs/INKADE-V8.1-KANBAN-REBUILD-PLAN.md` 与已在 `9c5ded2` 完成归档的 `docs/INKADE-V8.2-DOCUMENT-INSPECTOR-AND-COLUMN-HEADERS-PLAN.md`。
