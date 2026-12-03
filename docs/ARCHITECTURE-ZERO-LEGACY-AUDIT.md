# Inkade 零包袱全量架构审计与重构蓝图

> **审计基线与约束**：100% 只读全量代码考古与架构体检；前提为 **0 线上客户、0 历史数据与外部生态向后兼容义务**。所有结论均经源码实测、全仓引用扫描及跨包交叉验证，面向「如果今天从 0 设计 Inkade 最终最佳架构」的第一性原理给出减法清退清单、隐含 Bug 预警、双视角终态对比与分波次重构路线图。
>
> **可执行落地计划**：经与产品定位对齐后的分阶段改造方案与四维防偏移验收标准，见 [`ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md`](./ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md)。

---

## 1. 执行摘要与全景量化画像

### 1.1 现状体量与演变断层

Inkade 经历了初始开源前 `v1–v7` 多轮重度演进（已压缩于初始开源提交 `9e8b8ac`），开源后又连续执行 `V8`、`V8.1`、`V8.2` 前端工艺改造与服务端 `Phase 40–54` 特性叠加。全仓业务与工程治理资产规模实测如下：

- **9 个 `packages/*` + 5 个 `apps/*` 源码（含各端测试/配置）**：约 **27.8 万行**；叠加 `scripts/`、`e2e/`、`packaging/` 与 `docs/` 后，全仓总规模约 **30.3 万行**。
- **数据库模型实际已膨胀至 42 张表**：[`packages/db/src/schema/sqlite.ts`](../packages/db/src/schema/sqlite.ts) 实测包含 **37 张业务表** + [`auth-sqlite.ts`](../packages/db/src/schema/auth-sqlite.ts) **4 张 Better Auth 表** + **`search_fts` FTS5 虚表**（而 [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md) 仍声称“15 张业务表”）。
- **“0 用户”却背负重度历史债务**：没有线上用户与外部付费宿主，却在持久化迁移、双轨能力、前端门面、多端外壳与测试套件中沉淀了大量过渡态与超前抽象。

### 1.2 四大结构性根因总结

1. **0 线上用户却沉淀巨量历史包袱、未收口导出与跨包断链**  
   [`packages/db/drizzle/`](../packages/db/drizzle) 囤积 12 份增量迁移与 9 份 snapshot（33,682 行，97.66% 为快照 JSON，且最后 3 份手工 SQL 已导致 4 张表出现 Schema Drift）；Yjs 协同横跨 DB / Server / SDK / UI / Views 形成“假绿灯断链”；[`packages/ade-kit/`](../packages/ade-kit) 因主仓未复用而出现规则/Prompt 各自重写；`AwaySummary` 全链路已无前端消费却仍在触发多处缓存失效；此外 `packages/core`（37.9%）与 `packages/ui`（72.7%）存在大量包外 0 引用导出——其中绝大部分是 `export *` 与中间类型造成的**公开出口过宽**（包内活跃运行，只需收口出口），真正文件级彻底死代码在 `packages/ui` 中为 11 个文件 / 2,271 行；`@inkade/sdk/react`（30.7% 导出）与 `packages/i18n`（13.8% 文案 key）亦存留显著历史僵尸。
2. **开放生态与内部实现的边界错配（强拆假边界 vs 漏接真契约）**  
   面向外部 ADE 插件生态，真正有长期价值的是 **「Streamable HTTP `/mcp` + SSE」、「Mode B (`iframe` + `embedTicket` + `@inkade/sdk/embed`)」与「`@inkade/ade-kit`（生命周期与路由工具包）」** 三条开放契约；而 [`packages/views/`](../packages/views)（35.2kL）号称支持 Mode C 外部 React 宿主集成，实际全仓唯一消费方只有 [`apps/web/`](../apps/web)，被迫引入 `InkadeViewsProvider`（23 个回调 + 13 个环境槽）、DOM ref `createPortal` 反向回插与 8 个全局 `CustomEvent`，反而导致当前未提交的 V8.2 补丁仍需兜底跨路由面板泄漏。同时 `@inkade/sdk/tools` 在原生 HTTP `/mcp` 普及后已成为冗余包装。
3. **严重分层倒灌与形式主义约束**  
   [`packages/ui/src/patterns/`](../packages/ui/src/patterns)（28.8kL）体量反超业务视图 [`packages/views/src/views/`](../packages/views/src/views)（23.8kL），且反向引入 `@inkade/core` 与 `@inkade/sdk/sync`；[`packages/core/`](../packages/core) 这层“零 IO 领域核心”被塞入 1,964 行 `docx.ts`、625 行 `sandbox-origin.ts`、前端 ViewModel 与路由搜索参数；[`packages/db/`](../packages/db) 为形式上守住“10 个窄 Port”指标，将 9 个不相干域强行塞进 1,550 行的 [`search-config.repo.ts`](../packages/db/src/repositories/sqlite/search-config.repo.ts)，并滋生 Repo 与 Service 之间 10 个 `*Direct` 旁路方法的“分裂脑”；[`apps/clipper/`](../apps/clipper) 则出现“端重于核”倒置，8 个高价值中文/视频站点 Adapter 滞留扩展端内而无法被服务端复用。
4. **Phase 43–54 特性蔓延 + 多端矩阵 ROI 失衡**  
   服务端 43 个 Service 中，外围独立子系统（Briefings 定时简报、Artifact 沙箱宿主、Import Hub & DOCX、Ingest 多源摄入、Digital Garden 静态站、PDF 工作区、ICS 日历、Orama RAG & Ask）已占 **35.9%（7,850 行）**；前端同时保留 Web/PWA、MV3 浏览器扩展、Tauri 桌面壳（打包断链且无 Server Sidecar）与 Expo 移动端（WebView 套壳却带 7 个空置重型原生依赖），严重稀释核心体验打磨精力。

### 1.3 全仓 Workspace 量化盘点总表

| 层级 / 工作区 | 文件数 | 总行数 | 核心内部构成与体量特征 | 主要架构症结 |
| :--- | ---: | ---: | :--- | :--- |
| [`packages/core`](../packages/core) | 82 | 21,286 | `src/` 80f / 21,243L（Prod 17.1kL, Test 4.1kL），含 `types/` 18f | 37.9% 导出无生产引用；`docx.ts` / `sandbox-origin.ts` / UI ViewModel 职责越界 |
| [`packages/db`](../packages/db) | 67 | 46,830 | `drizzle/` 22f / 33,682L；`src/` 42f / 13,116L（42 表） | 迁移快照膨胀 97.66% 且已漂移；10 Port 伪约束；`documents.propertiesJson` 垃圾桶 |
| [`apps/server`](../apps/server) | 109 | 42,372 | `services/` 43f / 21.9kL；`routes/` 21f / 4.0kL；`mcp/` 1.7kL；28 测试 11.3kL | REST/MCP 分叉漂移；Service 环状/网状耦合；35.9% 外围子系统膨胀 |
| [`packages/sdk`](../packages/sdk) | 44 | 9,652 | 6 个子路径导出 + 17 `resources/*.ts`（3.0kL）+ `react/`（3.5kL） | 手写三重胶水；`./embed` `./tools` `./sync` 空转；`react/mutations` 43.4% 僵尸 |
| [`packages/ade-kit`](../packages/ade-kit) | 8 | 1,925 | `dispatch` / `prompts` / `scope-rules` / `thread-sync` + test | 全包 35 导出 **100% 外部零引用**；核心逻辑已被 `views`/`web` 重复重写 |
| [`packages/cli`](../packages/cli) | 11 | 2,822 | `doctor.ts` 805L、`nudge.ts` 321L、`mcp-bridge.ts`、`watch.ts` 等 | 残留前身项目 `OPEN_ARTIFACT_*` 变量；硬编码宿主私有路径；与直连 HTTP MCP 重复 |
| [`packages/clipper-core`](../packages/clipper-core) | 11 | 2,437 | `extractor.ts` 726L、`markdown.ts` 326L、`templates/` 1,008L | 全局单例 `registerSiteAdapterRunner` 导致站点适配器滞留扩展端；Server 仅用 2 函数 |
| [`packages/views`](../packages/views) | 95 | 35,210 | `views/` 56f / 23.8kL；`components/` 5.4kL；`lib/` 4.1kL | 唯一消费者仅 `apps/web`；69/100 导出死掉；Portal 插槽与 3 源状态冲突 |
| [`apps/web`](../apps/web) | 81 | 27,786 | `pages/` 27f / 12.9kL；`components/` 36f / 12.3kL；`router.tsx` 650L | 远超薄壳定位，自带 7 个重页面与 19 个设置页；`AppShell` 1,239L 上帝组件 |
| [`packages/ui`](../packages/ui) | 217 | 52,522 | `patterns/` 94f / 28.8kL；`editor/` 51f / 10.8kL；`primitives/` 64f / 10.8kL | 72.7% 导出包外无消费；业务严重倒灌 `patterns/`；4 套 Markdown 管线并存 |
| [`packages/i18n`](../packages/i18n) | 8 | 8,529 | `zh-CN.ts` + `en-US.ts` 各 3,950 个 leaf key | 544 个（13.8%）僵尸 key（`bb.*` 100% 废弃、`mobile.*` 73.9% 废弃） |
| [`apps/clipper`](../apps/clipper) | 90 | 19,449 | `ui/` 36f / 7.4kL；`core/` 22f / 4.8kL；`content/` 3.5kL | 端内自写 8 站点 Adapter、BYOK AI 网关与 1.1kL 模板编辑器；Popup/SidePanel 双膨胀 |
| [`apps/mobile`](../apps/mobile) | 29 | 5,179 | Expo Router + WebView 混合壳（`web.tsx` 484L + `capture.tsx` 638L） | 7 个重型 RN 原生依赖 0 引用；`cached_documents` 表仅单测调用未接通 |
| [`apps/desktop`](../apps/desktop) | 13 | 1,558 | `src/` 1,137L + `src-tauri/src/lib.rs` 268L（无 Sidecar） | `quick-capture.html` 打包路径断链；`apps/web` 0 调用 `bridge.ts`；端口 `4100` 冲突 |
| `scripts/` · `e2e/` · `docs/` · `packaging/` | 49 | 25,680 | `scripts/` 3.5kL、`e2e/` 7.7kL、`docs/` 14.3kL（含 7 PNG）、`packaging/` 0.2kL | 7 个 `e2e/v*.spec.ts` 含考古断言；`docs/` 堆积 3 份过期施工计划且与表数严重脱节 |

---

## 2. 跨包穿透发现——6 条系统性“幽灵/断链/撕裂”铁证

通过将 6 条探索切片在主线程进行跨包调用链穿透验证，以下 6 组问题不是孤立文件的瑕疵，而是横跨多层的系统性架构失真：

### 2.1 Yjs CRDT 假绿灯幻影断链（DB → Server → SDK → UI → Views）
```text
[DB] document_yjs_states ──► [Server] YjsSyncHub (/api/v1/sync/:docId)
                                 ╳ (永不回写 contentMarkdown / outline_nodes / FTS / SSE)
                                 ╳ (REST/MCP 写入永不通知活跃 YjsRoom)
[Views] DocumentDetailView.tsx:840-853 (仅用 yjsOfflineEnabled 渲染绿点状态灯)
          ╳ (未启用 useInkadeYjsSync，未传 collaborativeDoc)
[UI] patterns/yjs-collaboration.ts ──► [SDK] sync-adapter.ts (拖入 yjs/y-indexeddb/y-protocols/lib0/idb 5重依赖)
```
- **实测证据**：全仓扫描 `useInkadeYjsSync` 仅在 [`packages/ui/src/patterns/yjs-collaboration.ts#L102`](../packages/ui/src/patterns/yjs-collaboration.ts#L102) 定义，`packages/views` 与 `apps/web` 中 **0 次调用**，编辑器 `collaborativeDoc` prop 从未被挂载。用户在 [`DocumentDetailView.tsx#L840-L853`](../packages/views/src/views/DocumentDetailView.tsx#L840-L853) 看到的“离线协同就绪绿点”仅仅读取了本地布尔偏好 [`useYjsOfflineEnabled`](../packages/views/src/lib/preferences-store.ts#L788)。
- **服务端断链**：[`apps/server/src/realtime/yjs-sync.ts`](../apps/server/src/realtime/yjs-sync.ts) 仅读写 `document_yjs_states` 二进制/base64 状态，既不落盘到 `documents.contentMarkdown` / `outline_nodes` / 修订历史 / FTS5，也不接收 REST/MCP 改写推流；即便未来强行接通，也立刻产生“Web 写了 Yjs 但 Agent 通过 `/mcp` 读不到最新正文”的双重真相源分裂。

### 2.2 `@inkade/views` 虚假边界引发的前端反向耦合网（SDK → UI → Views → Web）
- **实测证据**：全仓仅 `apps/web` 导入 `@inkade/views`（`mobile`/`desktop`/`clipper` 均未消费）；[`packages/views/src/index.ts`](../packages/views/src/index.ts) 的 **100 个具名导出中有 69 个在包外 0 引用**；同时 `apps/web/src/pages/` 自身滞留了 27 文件 / 12,865 行重页面（`ConnectAiPage` 1,259L、`GraphPage` 1,097L、19 个设置页 ~8.3kL），根本无法提供给假设的 Mode C 宿主完整使用。
- **高额桥接税**：为了维持“视图包不依赖路由器”的假象，[`AppShell.tsx`](../apps/web/src/components/AppShell.tsx)（1,239L）与 [`context.tsx`](../packages/views/src/context.tsx)（317L）维护了 `InkadeViewsProvider`（23 个 `hostActions` + 13 个环境槽）、`PageHeaderSlot` / `WorkspaceRightRailSlot` 反向 DOM `createPortal`、`hostActions.registerDocSidebarPanel(ReactNode)` 命令式往父级推 JSX，以及 8 种绕过 React 数据流的 `window.dispatchEvent("inkade:*")` 全局事件。当前工作区未提交的 V8.2 补丁（`AppShell.tsx#L1014` 对 `/docs/` 的路由路径守卫、`DocumentDetailView.tsx#L190` 对 `embeddedInList` 的补丁屏蔽），正是该反向控制流频繁跨路由泄漏的直接代价。

### 2.3 `AwaySummary` 全链路幽灵尸骸（Server → SDK → Views → UI → i18n → E2E）
- **实测证据**：[`packages/ui/src/patterns/AwaySummaryCard.tsx`](../packages/ui/src/patterns/AwaySummaryCard.tsx)（267L + 156L test）全仓生产代码 **0 引用**；[`useInkadeAwaySummary`](../packages/sdk/src/react/queries.ts#L860) 全仓生产代码 **0 引用**。
- **连环空转残渣**：尽管 UI 早已撤下，[`WorkspaceService.getAwaySummary`](../apps/server/src/services/workspace-service.ts)、[`packages/i18n/src/locales/zh-CN.ts#L2545-L2559`](../packages/i18n/src/locales/zh-CN.ts#L2545-L2559) 的 `agentControl.away*`（~13 个 key）、[`e2e/v35-agent-motion.spec.ts#L11`](../e2e/v35-agent-motion.spec.ts#L11)，以及 [`useThreadsWorkspace.ts#L145`](../packages/views/src/views/threads/useThreadsWorkspace.ts#L145)、[`useDailyMutations.ts#L506`](../packages/views/src/views/daily/useDailyMutations.ts#L506)、[`useInboxTriage.ts#L423`](../packages/views/src/views/inbox/useInboxTriage.ts#L423)、[`sdk/src/react/mutations.ts`](../packages/sdk/src/react/mutations.ts) 里的多处 `invalidateQueries(["away-summary"])` 仍在完整保留与维护。

### 2.4 `project_scope_rules` + `packages/ade-kit` 主仓未复用与双份重写（DB → Server → ADE-Kit → Web/Views）
- **实测证据**：[`packages/ade-kit/`](../packages/ade-kit)（8 文件 / 1,925L，35 个导出）设计初衷是服务外部 ADE 宿主插件与主仓共用，但目前全仓 **0 外部生产引用**。服务端 [`ScopeRuleService`](../apps/server/src/services/scope-rule-service.ts) 仅做了 CRUD 接口，`apps/server/src` 中既未在授权链路使用 `project_scope_rules` 表，也缺少 `match` 查询端点（且 `listRules` 未校验权限）。
- **逻辑各写一遍（缺少 Dogfooding）**：规则匹配逻辑被重写进 [`apps/web/src/pages/settings/types.ts#L395-L429`](../apps/web/src/pages/settings/types.ts#L395-L429)（`evaluateScopeRuleMatch`），派发提示词构建被重写进 [`packages/views/src/lib/mcp-snippet.ts#L36-L54`](../packages/views/src/lib/mcp-snippet.ts#L36-L54)（`buildAdeDispatchPrompt`），导致 `packages/ade-kit/` 与主仓逻辑长期脱节漂移。**正确方向不是砍掉外部插件底座，而是让主仓 `apps/web` 与服务端接口反向 dogfood 复用 `@inkade/ade-kit`，使其成为单一真相源。**

### 2.5 Clipper “端重于核”架构倒置（Clipper-Core → Server → Clipper）
- **实测证据**：[`packages/clipper-core/src/extractor.ts#L103-L107`](../packages/clipper-core/src/extractor.ts#L103-L107) 为了不直接依赖站点适配器，暴露了一个全局可变单例钩子 `registerSiteAdapterRunner()`，由 [`apps/clipper/src/core/adapters/registry.ts#L46`](../apps/clipper/src/core/adapters/registry.ts#L46) 通过模块副作用注入 8 个站点适配器（WeChat/Zhihu/XHS/Jike/Douban/V2EX/Xiaoyuzhou/VideoTranscript，共 11 文件 / 1,105L）。
- **恶果**：[`apps/server/src/services/clipper-service.ts#L3,L245`](../apps/server/src/services/clipper-service.ts#L3) 调用 `extractArticleFromDocument()` 抓取 URL 时完全吃不到这 8 个适配器；图片镜像在端侧（[`image-mirror.ts`](../apps/clipper/src/core/image-mirror.ts) 220L）与服务端重复各写一遍；而 [`apps/server/src/services/template-service.ts#L1`](../apps/server/src/services/template-service.ts#L1) 仅仅为了调基础变量替换函数 `renderTemplateVariables()`，被迫让整个服务端把含 `liquidjs`/`defuddle`/`turndown` 的 `@inkade/clipper-core` 拖进生产依赖。

### 2.6 五轨并存检索/向量双写与全量拉库（DB → Server → Core）
- **实测证据**：同一套知识库目前同时维护 **5 处检索/向量状态**：SQLite FTS5 `search_fts` + 旧表 `document_embeddings`（纯文本 JSON 浮点数组）+ `document_chunks` + 二进制 `chunk_embeddings` + 全量水合进 Node/Bun 内存的 [`OramaIndexService`](../apps/server/src/services/orama-index-service.ts)（398L）。[`semantic-search-service.ts#L695-L741`](../apps/server/src/services/semantic-search-service.ts#L695-L741) 明确注释为兼容 `workspace-service.ts#L996` 相关文档查询而持续双写旧表 `document_embeddings`。
- **全量拉库**：10+ 处服务端逻辑（含 `ask-service`、`briefing-service`、`clipper-service`、`context-pack-service`、`export-service`、`ingest-service`、`semantic-search-service`、`share-service`、`view-query-service`、`workspace-service`）直接调用 `documentRepo.listDocuments(..., { limit: null })` 把含完整 Markdown 正文的文档拉进 JS 内存再逐条过滤 Scope。

---

## 3. 审计顺手挖出的 8 个高危隐藏 Bug

在 0 客户阶段，以下实锤缺陷无需保留兼容包装，应当优先随瘦身直接根治：

| # | 位置（文件与行号） | 故障现象与危害 | 根因分析与处置建议 |
| :-: | :--- | :--- | :--- |
| 1 | [`packages/core/src/json.ts#L41-L68`](../packages/core/src/json.ts#L41-L68) | **大纲版本回滚/读取静默丢排期且遇到自定义 RRULE 直接失效** | `rawOutlineSnapshotNodeSchema` 遗漏 `scheduledStartMin`（[`revision-link.repo.ts#L97-L101`](../packages/db/src/repositories/sqlite/revision-link.repo.ts#L97-L101) 解析时静默剥离）；`recurrenceRule` 写死 4 词枚举 `TASK_RECURRENCE_RULES`，含 `FREQ=...` 自定义重复规则即整篇解析返回 `null`。应与 `types/outline.ts` 共用同一 schema |
| 2 | [`workspace.repo.ts#L94`](../packages/db/src/repositories/sqlite/workspace.repo.ts#L94) vs [`seed.ts#L54`](../packages/db/src/seed.ts#L54) | **首次登录认领默认工作区逻辑失效** | `claimWorkspaceOwnerIfUnset` 判断 `ownerUserId === "usr_default" \|\| ""`，但 `seed.ts` 写入的是 `"usr_local_owner"`，`"usr_default"` 全仓仅出现此一处 |
| 3 | [`apps/server/src/services/audit-rollback-service.ts`](../apps/server/src/services/audit-rollback-service.ts) | **批量回滚非原子且滥用 UI 预览字段存状态** | 注释宣称 `"Atomically rewinds"` 但未注入 `TransactionRunner`，循环回滚中途失败造成脏半状态；且 `import.schema.update` 回滚靠解析 `diffPreview.oldSnippet` 的序列化 JSON（`import-service.ts#L1240` → `audit-rollback-service.ts#L581`） |
| 4 | [`apps/server/src/services/calendar-service.ts#L168-L190`](../apps/server/src/services/calendar-service.ts#L168-L190) | **受限 Scoped Token 可越权读写全局日历订阅** | `assertSubscriptionPermission` 对 `read` 直接 `return` 放行；对 `write` 只要 Token 拥有工作区任意一个 Space 写权即允许增删全局 `spaceId: null` 日历订阅 |
| 5 | [`packages/db/src/repositories/sqlite/outline.repo.ts#L579-L580`](../packages/db/src/repositories/sqlite/outline.repo.ts#L579-L580) | **大纲节点搜索泄漏内部文档且绕过 `tagAllowlist`** | `searchOutlineNodes` 将行拉入内存并用 `propertiesJson.includes('"systemRole"')` 粗暴过滤，漏掉 `isSystemInternal` 与 `_system` 文档且未校验 `tagAllowlist` |
| 6 | [`apps/server/src/realtime/yjs-sync.ts#L564-L583`](../packages/server/src/realtime/yjs-sync.ts#L564-L583) | **Yjs 断连与停机同步竞态销毁房间** | `handlePeerClose` 与 `close()` 发出未 `await` 的 `void this.flushRoom(room)` 后紧接同步执行 `this.destroyRoom()` 销毁 `ydoc`，异步落盘失败只能回写已销毁对象 |
| 7 | [`apps/desktop/scripts/build.ts`](../apps/desktop/scripts/build.ts) vs [`tauri.conf.json`](../apps/desktop/src-tauri/tauri.conf.json) | **桌面端 QuickCapture 构建断链 + 端口全仓分裂** | `build.ts` 输出 `quick-capture.html` 到 `apps/desktop/dist/`，而 `tauri.conf.json` 指向 `../../web/dist`；`apps/web` 0 处接入 `bridge.ts`（`connect` 里的 1 处 `inkade://` 仅是 MCP 资源 URI）；默认端口分裂为 `4100`（Desktop/Clipper/SDK 测试）vs `3456`（Server/Vite/Mobile） |
| 8 | [`LibraryPowerTable.tsx#L301,L351`](../packages/views/src/views/library/LibraryPowerTable.tsx#L301) & [`db-reset-or-migrate.ts#L34-L60`](../scripts/db-reset-or-migrate.ts#L34-L60) | **渲染期模块变量 Hack & 迁移脚本静默丢 16 张表** | `LibraryPowerTable` 在组件渲染期对模块级 `let useInkadeViewsT` 赋值供子组件调用；`ORDERED_COPY_TABLES` 仅列 25/41 张表，静默丢弃后续新增的 16 张表 |

---

## 4. 历史包袱与冗余逻辑清退清单（纯减法清单）

> 基于 **0 线上用户** 前提，下列资产全部可以直接删除、合并或基线重建，不存在兼容包袱。

### 4.1 数据与领域层（`packages/db` + `packages/core` + `scripts/db-*`）

| 类别 | 确切路径 / 符号 | 体量 / 证据 | 问题定性 | 0 用户直接删改方案 |
| :--- | :--- | :--- | :--- | :--- |
| **历史迁移与快照膨胀** | [`packages/db/drizzle/`](../packages/db/drizzle)（`0000`–`0011` + `meta/0000`–`0008_snapshot.json`） | **33,682L**（97.66% 为 JSON 快照） | 无用户迁移历史 + `0009–0011` 无 snapshot 造成 Schema Drift + `0003` 对空库跑全表回填 | 清空重建单份 `0000_init.sql` + `0000_snapshot.json` + `0001_fts5.sql`，**直删 ~28,400L** |
| **旧版数据搬迁脚本** | [`scripts/db-reset-or-migrate.ts#L34-L342`](../scripts/db-reset-or-migrate.ts#L34-L342) + test | 428L | `--mode=migrate-data`、`sanitizeRowForTargetTable` 与漏 16 表的 `ORDERED_COPY_TABLES` | 删除全部 legacy 数据迁移分支，仅留 <40 行 `db:reset` |
| **DB 死代码与双轨旧表** | [`client.ts#L37-L52`](../packages/db/src/client.ts#L37-L52)（`tryLoadSqliteVec`）；[`sqlite.ts#L61`](../packages/db/src/schema/sqlite.ts#L61)（`contentJson`）；[`sqlite.ts#L488-L504`](../packages/db/src/schema/sqlite.ts#L488-L504)（`document_embeddings`）；10 Port 中 13 个未用方法 | 1 表 + 2 列/加载器 + 13 Port 方法 | `tryLoadSqliteVec` 0 引用；`contentJson` 全仓仅在 `public-site-service` 解构丢弃；`document_embeddings` 与 `chunk_embeddings` 双轨并存 | 全部删除；向量检索统一归口到 `chunk_embeddings` |
| **`core` 过宽导出与兼容映射** | [`packages/core/src/`](../packages/core/src) 1,244 导出中的 **374 个 `dead_all` + 97 个 `zero_prod`**；[`scope.ts#L18-L38,L330-L381`](../packages/core/src/scope.ts#L18-L38)（`AutonomyLevel`）；[`preferences.ts#L216-L223`](../packages/core/src/preferences.ts#L216-L223)（`normalizeLegacyInboxTab`） | 占全包导出 **37.9%**（多数为过度暴露的中间 `type`/Schema） | `AutonomyLevel` 注释自称 legacy compat（`ask` 返回空审批数组），与 `ExecutionMode` 双轨；6-tab 到 4-bucket 历史映射残留；中间类型导出过宽 | 仅收口过宽导出（不误删包内活跃逻辑）+ 删 `normalizeLegacyInboxTab`；将 `TokensSettings`/`ScopeRulesSettings`/`AutonomyDial` 迁至 `ExecutionMode` 后删 `AutonomyLevel` |
| **双套 Wikilink 与错位符号** | [`wikilink-ast.ts`](../packages/core/src/wikilink-ast.ts)（217L）vs [`markdown.ts#L357-L405`](../packages/core/src/markdown.ts#L357-L405)；[`types/artifact.ts#L71`](../packages/core/src/types/artifact.ts#L71)；[`events.ts#L265-L269`](../packages/core/src/events.ts#L265-L269)（`SyncAdapter`） | 217L + 错位接口 | 两套 wikilink 解析引入两套依赖；`artifactCapabilitiesArraySchema` 变量名与内容相反；`SyncAdapter` 误放事件定义末尾 | 合并 wikilink 解析（`wikilink-ast.ts` 仅服务导入服务）；修正命名；删/迁 `SyncAdapter` |

### 4.2 服务端层（`apps/server`）

| 类别 | 确切路径 / 符号 | 体量 / 证据 | 问题定性 | 0 用户直接删改方案 |
| :--- | :--- | :--- | :--- | :--- |
| **历史过渡重复路由** | [`v1/tasks.ts#L80-L100`](../apps/server/src/routes/v1/tasks.ts#L80-L100)（`/outline-nodes/tasks*`）；[`v1/ingest-pdf.ts#L213-L217`](../apps/server/src/routes/v1/ingest-pdf.ts#L213-L217)（`/imports/*`）；[`v1/documents.ts#L357-L369`](../apps/server/src/routes/v1/documents.ts#L357-L369)（`/export.md`）；[`bootstrap.ts#L97`](../apps/server/src/routes/v1/bootstrap.ts#L97) 双挂 RSS | 4 处重复端点 | 全仓仅被老 `e2e/` / `phase*` 测试或单一旧 SDK 方法引用 | 删掉全部别名路由并同步清掉 SDK 与测试引用，统一用规范路由 |
| **Phantom 依赖** | [`apps/server/package.json#L18,L28`](../apps/server/package.json#L18)（`@hono/mcp`、`drizzle-orm`） | `apps/server/src` **0 处导入** | 架构迁移后的幽灵依赖声明 | 从 `apps/server/package.json` 直接移除 |
| **单机无效缓存与孤立 Map** | [`cache/token-scope-cache.ts`](../apps/server/src/cache/token-scope-cache.ts)（118L）；[`cache/workspace-spaces-cache.ts`](../apps/server/src/cache/workspace-spaces-cache.ts)（30L）；4 套各自孤立的内存票据 Map | 148L 缓存 + 35+ 构造函数透传 + 无界 `lastTouchedAtMs` | 为毫秒微秒级本地 `bun:sqlite` 加跨 35+ Service 透传的易脏缓存，还迫使 `SseHub` 耦合缓存失效 | 删除两套进程缓存（改为单次请求内 memoization），合并瞬态票据为统一 Store 或无状态 HMAC 签名 |
| **Task/Outline 遗留路径** | [`outline-service.ts#L837-L985`](../apps/server/src/services/outline-service.ts#L837-L985)（`createTask`/`batchUpdateTasks`/`rescheduleTask`）；[`outline-task-helpers.ts`](../apps/server/src/services/outline-task-helpers.ts)（101L） | 250L 重复路径 | 仅被 `TaskService` 调转，且 `getOrCreateTasksInboxDocument` 绕过 `DocumentService` 审计直插 DB | 全部并入单一 `TaskService` 并通过 `DocumentService` 建档 |
| **服务端测试夹具复制** | 25 个 `phase*.test.ts` 复制 `startPhase*Server()`、11 个复制 `readToolText()` + [`verify-e2e.ts`](../apps/server/src/verify-e2e.ts)（807L） | 28 测试 11,283L + 807L | 79.8% 测试按 Phase 编年史命名，90 个用例平均 125 行/用例，夹具严重克隆 | 抽离共享 `test/harness.ts` 并按业务域合并，削减测试冗余 ~5,000+ 行 |

### 4.3 SDK / ADE-Kit / CLI / Packaging

| 类别 | 确切路径 / 符号 | 体量 / 证据 | 问题定性 | 0 用户直接删改方案 |
| :--- | :--- | :--- | :--- | :--- |
| **开放宿主包未复用** | [`packages/ade-kit/`](../packages/ade-kit)（8 文件） | **1,925L**（35 导出 **0 外部生产引用**） | 与 `views/lib/mcp-snippet.ts`、`web/pages/settings/types.ts` 重复重写导致脱节 | **保留作为对外三口契约之一**，并让 `apps/web` 与 `ScopeRuleService` 反向消费 `scope-rules`/`prompts` 以防腐烂 |
| **未消费 SDK 子路径** | [`sdk/src/embed-host.ts`](../packages/sdk/src/embed-host.ts)（336L+224L）；[`sdk/src/tool-catalog.ts`](../packages/sdk/src/tool-catalog.ts)（227L+86L）；[`sdk/src/sync-adapter.ts`](../packages/sdk/src/sync-adapter.ts)（463L+336L） | **~1,772L** + `zod`/`yjs`/`y-indexeddb`/`y-protocols`/`lib0`/`idb` 6 依赖 | `./tools` 与原生 HTTP `/mcp` 重叠；`./embed` 虽无仓内调用但属于 Mode B 对外宿主关键控制器；`./sync` 除空转 Yjs 外全 0 引用 | **保留 `./embed` 并接入 `e2e/embed.spec.ts` 真实守护**；删除 `./tools`（释放 `zod`）与未闭合 `./sync` 死代码 |
| **SDK 重复资源与僵尸 Hook** | [`resources/documents.ts#L365-L414`](../packages/sdk/src/resources/documents.ts#L365-L414)（6 个重复高亮方法）；12 个 0 调用 resource 方法；[`sdk/src/react/`](../packages/sdk/src/react) **35/114 僵尸导出**（含 `mutations.ts` 23/53 = 43.4%） | ~1,500L+ 冗余胶水 | `packages/views` 直接调 `client.*` 而无视 `sdk/react` mutations，造成两套并行写法 | 删掉 12 个 0 调用方法与 `documents.*` 高亮重复方法；砍掉 35 个僵尸 Hook，统一仅保留高频 Queries/Keys |
| **CLI 历史残留与脆弱注入** | [`cli/src/nudge.ts#L169`](../packages/cli/src/nudge.ts#L169) & [`doctor.ts#L682`](../packages/cli/src/doctor.ts#L682)（`OPEN_ARTIFACT_CODEX_BIN`）；[`core/src/wake.ts#L269-L315`](../packages/core/src/wake.ts#L269-L315) 硬编码 `/Applications/ChatGPT.app/...` 与 `~/.gemini/antigravity/daemon/hub_*.json`；`mcp-bridge.ts`（181L） | 805L `doctor.ts` + 321L `nudge.ts` + 181L `mcp-bridge.ts` | 前身项目 Open Artifact 命名残留；脆性硬编码外部 IDE 私有目录；原生 HTTP `/mcp` 已普及却双轨维护 stdio bridge | 清除历史残留与私有路径耦合；推广原生 HTTP `/mcp`；`doctor` 压缩至 `<150L`（精简版可直接整包移除 CLI 与 `packaging/`） |
| **手写 PKZIP 轮子与空壳插件** | [`scripts/build-ade-plugins.mjs#L205-L307`](../scripts/build-ade-plugins.mjs#L205-L307) + [`packaging/ade-plugins/`](../packaging/ade-plugins) | 398L + 158L | 自写 103 行 CRC32+ZIP（仓内已装 `fflate`）；打包 7 家未全部验证的宿主方言与 4 个 marketplace JSON | 改用 `fflate.zipSync`；只保留实测宿主模板或直接退回标准 HTTP `/mcp` 配置 |

### 4.4 Web 壳层与业务视图（`apps/web` + `packages/views`）

| 类别 | 确切路径 / 符号 | 体量 / 证据 | 问题定性 | 0 用户直接删改方案 |
| :--- | :--- | :--- | :--- | :--- |
| **死文件 / 悬空事件 / 死枚举** | [`AskInkadeDrawer.tsx`](../apps/web/src/components/AskInkadeDrawer.tsx)（62L）；[`useCommandPaletteState.ts#L484-L488`](../apps/web/src/components/command-palette/useCommandPaletteState.ts#L484-L488)（`inkade:dispatch-ade`）；[`context.tsx#L81`](../packages/views/src/context.tsx#L81) & [`RightRailManager.tsx#L58`](../apps/web/src/components/shell/RightRailManager.tsx#L58)（`"comments"`）；[`packages/views/src/index.ts`](../packages/views/src/index.ts)（69/100 导出） | 1 死文件 + 1 死事件 + 1 死枚举 + 69 死导出 | 迭代替换后的残存死代码；`./views/InboxView` 与 `./views/inbox` 双大小写出口 | 全部删除；合并 `packages/views` 回 `apps/web` 后自然消除边界导出 |
| **V7/V8 遗留补丁与兼容性别名** | [`apps/web/src/index.css#L44-L107`](../apps/web/src/index.css#L44-L107)（`.fc-R7` / `.fc-classic-JIC.fc-classic-k3f`）；[`AuthGate.tsx#L58-L60`](../apps/web/src/components/AuthGate.tsx#L58-L60)（`inkade:pane:sidebar` 旧键）；[`AppShell.tsx#L719`](../apps/web/src/components/AppShell.tsx#L719)（`inkade:threads:initial-mode` 双通道）；[`AppShell.tsx#L525,L730`](../apps/web/src/components/AppShell.tsx#L525)（`hideFab` 与 `normalizeLegacyInboxTab`） | 64L 脆性 CSS + 4 处过渡补丁 | 绑定 FullCalendar 构建期哈希类名；`sessionStorage` 与 URL `?mode=conflicts` 双轨并存 | 移除哈希 CSS 覆写与全部兼容旧 key / 别名 |
| **失步路由表与三重分屏** | `isPaneManagedRoute` / `isPageSlotRoute` / `classifyRouteTab`（`/ask`、`/graph` 已失步）；[`WorkspaceSplitPane.tsx`](../packages/views/src/components/WorkspaceSplitPane.tsx)（380L）+ [`DocumentSplitPane.tsx`](../packages/views/src/views/document-detail/DocumentSplitPane.tsx)（45L）+ `DocumentListView` 内嵌 `studioDocId/splitDocId` | 3 份硬编码路由判断 + 3 套分屏实现 | 每增删路由必漏改白名单；分屏逻辑写出 3 套且彼此触发全局面板冲突 | 迁至 TanStack Router `staticData`；收敛为单一分屏容器（精简版直接移除应用内分屏） |

### 4.5 UI 组件库与国际化（`packages/ui` + `packages/i18n`）

| 类别 | 确切路径 / 符号 | 体量 / 证据 | 问题定性 | 0 用户直接删改方案 |
| :--- | :--- | :--- | :--- | :--- |
| **11 个文件级死资产与过度导出** | [`sidebar.tsx`](../packages/ui/src/primitives/sidebar.tsx)（740L）、[`context-menu.tsx`](../packages/ui/src/primitives/context-menu.tsx)（353L）、[`number-ticker.tsx`](../packages/ui/src/primitives/number-ticker.tsx)+2 测试（417L）、[`scrub-input.tsx`](../packages/ui/src/primitives/scrub-input.tsx)+测试（187L）、[`toolbar.tsx`](../packages/ui/src/primitives/toolbar.tsx)（91L）、[`AwaySummaryCard.tsx`](../packages/ui/src/patterns/AwaySummaryCard.tsx)+测试（423L）、[`host-bridge.css`](../packages/ui/src/theme/host-bridge.css)（60L）、空目录 `src/hooks/`；以及 [`index.ts`](../packages/ui/src/index.ts) 93 行 `export *` | 文件级 2,271L + 72.7% 导出包外无消费 | 505/695 导出大多为过度 `export *`（实现在包内活跃）；通用基础原语（如 `context-menu`/`toolbar`）属备胎组件 | **保留基础 `primitives/` 通用备用原语**，重点将 `index.ts` `export *` 改显式按需导出；历史墓碑 `AwaySummaryCard` / `number-ticker` 归入低优 TODO 清理，删空目录 `src/hooks/` 与幽灵依赖 `@tiptap/extension-bubble-menu` |
| **原语重叠与重表单泛滥** | [`primitives/sheet.tsx`](../packages/ui/src/primitives/sheet.tsx)（237L，仅 1 处用）vs [`drawer.tsx`](../packages/ui/src/primitives/drawer.tsx)（628L）；[`form.tsx`](../packages/ui/src/primitives/form.tsx) 被气泡菜单/链接弹窗等 1-2 字段微表单强引入 `react-hook-form + zod` | 237L + 表单重封装 | 同类侧滑容器维护两套；小弹窗重度依赖表单校验栈 | 将 `TaskDetailDrawer` 迁至 `Drawer`，删除 `sheet.tsx`；小弹窗改用 `@base-ui/react/field` 或轻量受控 state |
| **`theme/tokens.css` 死变量与覆盖** | [`packages/ui/src/theme/tokens.css`](../packages/ui/src/theme/tokens.css)（1,775L） | 15 个 0 使用变量 + 6 个死选择器/动画 | 重复定义 `:root` 与 `data-surface="light"`、`.dark` 与 `data-surface="dark"`；存在仓内根本没有的 `avatar`/`radio-group` slot 规则；Sepia 色值在 CSS 与 `InkadeArtifactBlock.tsx` JS 硬编码分裂 | 删除 15 个死变量（`--chart-*`、`--ease-bounce*` 等）及不存在组件选择器，消除重复预设 |
| **`packages/i18n` 僵尸 Key** | [`zh-CN.ts`](../packages/i18n/src/locales/zh-CN.ts) & [`en-US.ts`](../packages/i18n/src/locales/en-US.ts)（各 3,950 个 leaf key） | **544 个（13.8%）未使用** | `bb.*`（134/134 = 100% 死，旧内置插件外迁残渣）、`mobile.*`（215/291 = 73.9% 死，原生 9 个视图未实现）、`reviewCenter.*`（12/27）、`agentControl.away*`（~13）、`trash.*`（5/14） | 批量删除 `bb.*`、`agentControl.away*` 及废弃原生端命名空间，立减 ~380–544 key |

### 4.6 多端、测试与文档治理（`apps/clipper` / `mobile` / `desktop` / `scripts` / `e2e` / `docs`）

| 类别 | 确切路径 / 符号 | 体量 / 证据 | 问题定性 | 0 用户直接删改方案 |
| :--- | :--- | :--- | :--- | :--- |
| **`apps/clipper` 废弃与双写** | [`apps/clipper/manifest.json`](../apps/clipper/manifest.json)（97L）；[`interpreter.ts`](../apps/clipper/src/core/interpreter.ts)（266L）；[`ui/templates/`](../apps/clipper/src/ui/templates)（1,142L）；[`offline-queue.ts`](../apps/clipper/src/core/offline-queue.ts)（474L）；`usePopupController` + `useSidePanelController`（1,607L） | ~3,586L 冗余/错位 | 根 `manifest.json` 完全不参与构建且权限过期；扩展端自写 3 家 AI HTTP 请求；自建 1.1kL 模板编辑器；双轨离线队列 | 删除过期 `manifest.json`、端侧 AI 网关（统一走 Server `/api/v1/ai`）；合并 Popup/SidePanel 核心状态机 |
| **`apps/mobile` 废依赖与空表** | [`apps/mobile/package.json`](../apps/mobile/package.json)；[`v35-primitives.ts`](../apps/mobile/src/lib/v35-primitives.ts)（137L）；[`sqlite-offline-backend.ts`](../apps/mobile/src/storage/sqlite-offline-backend.ts)（165L） | 7 个 0 引用原生包 + 302L | 安装 `@shopify/flash-list`/`reanimated`/`worklets`/`svg` 等但 UI 0 导入；`cached_documents` 表仅单测使用未接离线阅读 | 移除 7 个原生依赖与 `v35-primitives.ts` 死代码（精简版直接冻结 Mobile 壳） |
| **微观战术 ESLint 规则** | [`scripts/eslint-plugin-inkade-architecture.mjs`](../scripts/eslint-plugin-inkade-architecture.mjs)（`no-priority-left-stripe`、`no-toolbar-odometer`） | 253L (+119L test) | 依赖文件名+Tailwind 正则做单次视觉规训，而真正重要的大文件/越界问题却未拦截 | **保留 `no-reexport-shim`**（长期高价值护栏），删掉两条微观视觉正则规则 |
| **编年史 E2E 与单测债** | `e2e/v*.spec.ts` 7 文件（4,408L，占 `e2e/` 60.5%）；全仓 33 个 `phase*.test.ts(x)`（11,304L） | **15,712L** | `e2e/v*` 充斥对已删除旧 DOM（`daily-week-ribbon`/`onboarding-guide-card` 等）的 `toHaveCount(0)` 考古断言；`verify:e2e` 与 `test:e2e` 命名割裂 | 按业务域合并重组为 7–8 个域 E2E 与领域单测，剔除历史控件负向断言 |
| **过期文档与施工计划堆积** | [`INKADE-V8-UX-CRAFT-REBUILD-PLAN.md`](./INKADE-V8-UX-CRAFT-REBUILD-PLAN.md)（618L）、[`INKADE-V8.1-KANBAN-REBUILD-PLAN.md`](./INKADE-V8.1-KANBAN-REBUILD-PLAN.md)（102L）、[`INKADE-V8.2-...md`](./INKADE-V8.2-DOCUMENT-INSPECTOR-AND-COLUMN-HEADERS-PLAN.md)（268L）；`ARCHITECTURE.md` / `CLIPPER-ARCHITECTURE.md` / `TECH-STACK.md` / `MOTION-CRAFT-SPEC.md` | 988L 施工计划 + 6 份脱节文档 | 已完成施工 SOP 长期污染 `docs/`；`ARCHITECTURE.md` 滞后 22 张表与 8 份迁移；`MOTION-CRAFT-SPEC.md` 仍在宣传被 ESLint 封杀的 `NumberTicker` | 删掉 V8/8.1/8.2 施工计划；用本审计确定终态后重写 `ARCHITECTURE.md` 等核心文档 |

---

## 5. 功能架构与系统分层不合理之处（现状痛点 → 第一性原理理想架构）

### 5.1 领域模型与持久化架构重塑

```text
现状持久化痛点:
  documents.propertiesJson (混装 systemRole / isSystemInternal / inboxArchived / trust / 用户 Frontmatter)
     └──► 4 处手写不一致的 json_extract & 内存字符串匹配过滤
  outline_nodes (10 任务列) ◄── 每次单节点改写触发 DELETE+全量重插 ──► document_tasks (无稳定 ID，标题哈希易漂移)
  "10 个窄 Port" 教条 ──► SearchConfigRepo (1,550L / 9 域) + 10 个 *Direct 旁路撕裂 Service/Repo 事务边界

理想持久化架构:
  documents (提升 visibility, trust_tier 一等索引列 + 独立 document_triage)
  outline_nodes (剥离任务冗余列，仅保 nodeId/checked/task_id) ◄──► document_tasks (单一任务事实表)
  纯 DAO Port (按 Bounded Context 拆分，零业务逻辑) ◄── 单一 Service Unit-of-Work 统一触发 FTS/Links/Revision
```

- **清理 `propertiesJson` 控制面混装**：将 `visibility`（`'user' | 'system_hidden' | 'tasks_inbox'`）与 `trust_tier`（`'owner' | 'agent' | 'clip' | 'ingest' | 'collaborator'`）提升为 `documents` 表的一等索引列，由服务端写入强制赋值，前端/Frontmatter 不可覆写；Inbox 归档与延后状态拆出至 `document_triage`。
- **规范化任务模型与修订快照**：确立 `document_tasks` 为单一任务索引表或完全收敛至大纲节点引用，彻底终止“单节点变更全表重插”与基于标题哈希的脆性 ID 匹配；大纲版本快照改存增量/轻量结构，避免单节点微调全篇重序列化。
- **破除“10 Port 教条”与 `*Direct` 分裂脑**：按真实域拆出独立纯 DAO Port（如 `CalendarRepo`、`IngestRepo`、`RagIndexRepo`、`BriefingRepo`、`WakeRepo`、`PublicSiteRepo`、`HighlightRepo`），剥离 Repo 内暗含的 FTS/Revision/Link 副作用，消灭所有 `*Direct` 旁路。
- **收敛 56 变体事件与双表回滚状态机**：`audit_logs` 回归不可变访问记录，批量回滚抽象为独立 `mutation_batches` + 专门的 `undoPayload` 列并在单一 `tx.runInTx` 内原子执行；56 个 SSE 事件收敛为 ~12 个（泛型 `entity.changed` + 少数强业务事件 `agent.tool.*`、`wake.*`）。

### 5.2 服务端协议与用例分发层重塑

```text
现状分叉:
  REST routes/v1/* (zValidate + audit-middleware AsyncLocalStorage) ──┐
                                                                    ├──► 各自校验/各自补 trustTier/各自写 Conflict 快照 ──► Services (网状+循环)
  MCP mcp/server.ts (手动 runTool + 自建审计 + 独有 Wake 附带)       ──┘

理想形态:
  REST (Hono) / Streamable HTTP (/mcp) ──► 统一 UseCase Dispatcher (鉴权 + 显式 ExecutionContext 审计 + Trust 标注 + 冲突快照 + Wake)
                                                │
                                                ▼
                                        无环分层 Services (Infra工具 -> 核心领域 -> 聚合/索引)
```

- **消灭 REST 与 MCP 分叉**：构建统一的 `UseCase / Command Dispatcher`，在一个地方完成 Scope 校验、显式 `ExecutionContext` 审计追踪（废弃易错的 `AsyncLocalStorage` + `runSuppressed` + 伪造 `transport: "rest"` hack）、信任元标注与 Wake 附带，使 REST 与 MCP 降级为薄传输适配器。
- **解开服务循环与上帝类**：将 `parseMarkdownListToOutlineOps` 下沉至 `@inkade/core`，彻底切断 `OutlineService ↔ TemplateService` 循环依赖；将 `clipper-service.ts` 中的全局 SSRF 防护与网络抓取抽离为 `lib/ssrf-fetch.ts`；将 1,165 行 `WorkspaceService` 拆分为 `WorkspaceStatsService`（用 SQL 聚合替换 90 天 N+1 查询）与 `GraphService`；废除单机 SQLite 下高风险的进程内存缓存，将 4 套零散票据 Map 收敛为统一 `EphemeralTicketStore` 或无状态 HMAC 短效票据。

### 5.3 前后端契约与 SDK 胶水消除
- **现状痛点**：每新增一个后端接口，必须人工同步维护 4 处样板代码（`core` types → `server/routes` → `sdk/resources` 3.0kL → `sdk/query-keys` + `sdk/react` 2.5kL），导致近半数 `sdk/react` mutation 从未被前端消费。
- **理想架构**：评估改用 Hono RPC（`hc<AppType>`）或路由表驱动客户端，彻底砍掉数千行手写 HTTP 包装；统一前端唯一调用规范，消除“SDK 封装一套、Views 绕过直接调 `client.*`”的割裂。

### 5.4 前端分层、壳层桥接与单源状态重塑
- **消融 `@inkade/views` 假边界**：在无第二个 React 宿主的前提下，将 `packages/views/src/views/*` 与 `apps/web/src/pages/*` 合并归拢到 `apps/web/src/features/*`（垂直切片），由 TanStack Router 直驱路由，彻底消除 `InkadeViewsProvider`、Portal 挖洞槽位、8 个 `CustomEvent` 与双套页面标准。
- **壳层与路由元数据单源化**：利用 TanStack Router `staticData` 声明顶栏插槽、右轨模式与 Embed 裁剪行为，删除三份失步的路由白名单；以声明式布局取代 `useEffect` 命令式注册 JSX。
- **建立严格三层单源状态**：
  1. **服务端数据**：100% TanStack Query（严禁复制进 Zustand/useState）；
  2. **视图瞬态筛选/搜索/选中项**：100% URL Search Params 单向受控读出，彻底消灭 `prevUrl*Ref + useEffect` 双向镜像及切换筛选顺手写服务端 Preferences 的冲突；
  3. **外观与面板尺寸偏好**：收敛至单一 Preferences Store（消灭 20+ 散落 `localStorage`/`sessionStorage` key）。
- **拆解 Top 15 上帝文件**：优先拆解 `LibraryPowerTable.tsx`（1,416L）、`useDocumentDetailState.ts`（1,302L，35 个 `useState` + 24 个 `useEffect`）、`ConnectAiPage.tsx`（1,259L）、`AppShell.tsx`（1,239L）、`TasksAgendaView.tsx`（1,234L）、`useInboxTriage.ts`（1,131L）、`BackupSettings.tsx`（1,129L，31 个 `useState`）、`BriefingsPanel.tsx`（1,117L）、`GraphPage.tsx`（1,097L）、`IntelligenceSettings.tsx`（1,042L）。

### 5.5 UI 基础库瘦身与双引擎编辑器独立成域
- **`packages/ui` 回归纯粹原子底座（52.4kL → ~7–9kL）**：移除所有 `@inkade/core` 业务类型与 `@inkade/sdk` 依赖，保留纯无状态原语（`@base-ui/react` + Tailwind）与精简 Theme；把 `Kanban`、`Agent` 卡片群、`ScopeTreePicker`、`Backlinks`、`LocalGraph`、`PdfStudyViewer`、`tag-pill`/`space-icon`/`bucket-meter` 等业务复合组件迁回业务特征层。
- **整合内聚的双引擎编辑器域包 `packages/editor`**：合并原本撕裂在 `ui/editor/` 与 `ui/patterns/{article-editor,outline-editor,article-reader}/` 中的源码，将 **4 套 Markdown 解析/渲染管线**、**5 套选区浮动条**、**3 套 `@floating-ui` 触发菜单**、**2 套 Mermaid 缩放壳**与 **2 套拖拽底座** 统一收口。

### 5.6 开放集成与多端架构边界
- **做实三口开放契约（外部 ADE 插件体系）**：以原生 **Streamable HTTP `/mcp` + SSE**（AI 读写总线）、**Mode B (`?embed=1` + `embedTicket` + `@inkade/sdk/embed`)**（宿主 UI 嵌入）与 **`@inkade/ade-kit`**（规则匹配 / Prompt / 线程同步，主仓 `apps/web` 同步消费防漂移）作为三大核心对外契约；放弃伪边界 Mode C（`@inkade/views` 拆包）与多余的 `@inkade/sdk/tools`。
- **Clipper 回归纯采集/传输层**：8 个站点 Adapter 下沉 `@inkade/clipper-core/adapters` 并取消全局可变注册单例，使服务端 URL 剪藏与浏览器扩展零漂移共用；全仓统一默认服务端口常量 `DEFAULT_SERVER_PORT = 3456`。

### 5.7 工程治理与测试文档纪律
- **ESLint 护栏专注长期架构红线**：保留 `eslint-plugin-boundaries`、禁止服务端直引 `drizzle-orm`、`no-reexport-shim`、`i18n` 与 `check:licenses`；移除 `no-priority-left-stripe`、`no-toolbar-odometer` 等针对单次视觉改版的脆弱正则规则。
- **终结编年史资产命名**：测试与 E2E 一律按业务域命名归档；临时施工规划留在外置看板/PR 描述，严禁长期堆入 `docs/`。

---

## 6. 双视角终态架构对比——「视角 A：完整版提纯」vs「视角 B：精简核心版」

由于 Inkade 目前仍处于 **0 线上客户** 阶段，究竟是“保留全部已构建功能但清理债务（视角 A）”，还是“砍掉低 ROI 特性蔓延模块、先把最核心闭环做透（视角 B）”，是决定重构规模的最重要战略抉择。

### 6.1 两种终态架构核心指标对比

| 评估维度 | 当前现状 | 视角 A：完整版提纯（全能力去债归位） | 视角 B：精简核心版（第一性原理极简底座 · 推荐） |
| :--- | :--- | :--- | :--- |
| **产品核心定位** | 全家桶形态（笔记 + ADE + 日历 + 花园 + RAG + 多维表 + 沙箱 + 简报 + 四端） | 保留全部既有功能与四端矩阵，清除历史包袱与错误分层 | 聚焦 **「双引擎笔记 + ADE 会话总线 + Scoped HTTP MCP + 轻量剪藏」** |
| **包与端拓扑** | 9 packages + 5 apps（14 子项目） | 7–8 packages + 5 apps（合并 `views`/`ade-kit`，独立 `editor`） | **5–6 packages + 3 apps**（仅 `server` / `web(PWA)` / `clipper`） |
| **数据库表数量** | 42 张表（37 业务 + 4 Auth + FTS） | ~38 张表（删旧向量/迁移垃圾，规范化拆分） | **~14 张核心业务表**（含 Auth/FTS 共 ~19 表，**业务表削减 62%**） |
| **代码规模预估** | ~30.3 万行（源码 27.8 万行） | **~21–22 万行（净减 ~28%–30%）** | **~8–10 万行（净减 ~65%–70%）** |
| **服务端运行依赖** | 36 个外部/工作区依赖 | ~32 个（去掉 `@hono/mcp`/`drizzle-orm`/冗余） | **~12 个**（释放 `unpdf`/`ts-ics`/`croner`/`@orama/orama`/`ai`/`shiki`/`yjs` 等） |
| **核心优势与适用阶段** | 功能面最全，但修改牵一发动全身、认知与维护税极重 | 适合已明确所有功能都是近期刚需、且具备多端维护人力的场景 | **极低维护熵增、极快产品迭代**：在 0 客户期把每日大纲/调研长文/ADE 联动打磨到极致后再按需增量回挂外围模块 |

### 6.2 特性模块、集成模式与多端矩阵 ROI 评估矩阵

| 模块 / 能力 / 端 | 现存关键资产与体量 | 维护复杂度与问题 | 视角 A（完整版提纯） | 视角 B（精简核心版） |
| :--- | :--- | :--- | :--- | :--- |
| **1. Briefings 定时简报引擎** | `briefing-service` (1.7kL) + `BriefingsPanel` (1.1kL) + `croner` + 2 表 | 内部维护调度器与伪造审计上下文，与外部 ADE 定时调用重复 | 保留并从 `ThreadsView` 解耦抽离 | **裁剪 / 外置**：改由外部 ADE 定时调 `/mcp` 实现 |
| **2. Artifact HTML 双源沙箱** | `artifact-service` + `sandbox-host` (1.7kL) + `sandbox-origin` (625L) + `InkadeArtifactBlock` (781L) + 1 表 | 双域名 CSP 隔离 + 票据签发 + 前端独立渲染器，架构极重 | 移出 `core`，规范化票据机制 | **裁剪 / 降级**：取消后端双源宿主，或仅作无执行预览 |
| **3. Import Hub / DOCX / 多源摄入 / PDF** | `import-service` + `docx.ts` (2kL) + `ingest-service` + `pdf-service` (1.5kL) + `PdfStudyViewer` + 4 表 | 单文件超大且独占 `unpdf`/`feedsmith`/`papaparse`/`pdfjs-dist` 重依赖 | `docx` 移出 `core`，拆分设置页 31 个状态 | **拆为独立 CLI 导入器 / 外置连接器**，保留基础 MD/JSON 导入 |
| **4. Digital Garden 静态站发布** | `public-site-service` + `garden-export` (1.1kL) + `PublicSitePage` + `DigitalGardenDialog` + 1 表 | 内置 Shiki+Remark+RSS 静态站生成器，偏离核心知识库总线 | 与 `PublicSharePage` 渲染壳合并去重 | **裁剪 / 拆为独立导出插件**（释放 `shiki`/`feed` 服务端依赖） |
| **5. 内置 Orama RAG & Ask 问答** | `semantic-search` + `orama` + `ask-service` + `ai-*` (2.8kL) + `AskInkadePanel` + 3 表 | FTS5 + 双向量表 + 内存全量 Orama 五轨同步，且全表拉库 | 下线旧 `document_embeddings`，统一分块向量与 `Ask` 入口 | **裁剪内置 LLM/RAG**：核心仅提供极准 **SQLite FTS5 + Wikilink + ContextPack**，问答交给宿主 ADE |
| **6. 外部日历 ICS 订阅** | `calendar-service` (503L) + `TasksAgendaView` (1.2kL) + FullCalendar + `ts-ics`/`rrule-temporal` + 2 表 | 含越权漏洞、FullCalendar 混淆类名补丁与独立块排布算法 | 修复权限漏洞与 CSS 补丁，拆解 `TasksAgendaView` | **裁剪**：核心任务聚焦待办清单与 Daily 排期，暂不做重型外部日历叠加 |
| **7. 多维表数据库 & 知识图谱** | `property-schema` (736L) + `LibraryPowerTable` (1.4kL) + `InkadeViewBlock` + `GraphPage` (1.1kL) + `LocalGraphPanel` + 2 表 | 全空间文档拉入内存 JS 过滤/排序；独占 `sigma`/`graphology`/`d3-force` | 拆分巨型表与图谱组件，优化视图查询 | **裁剪 / 延后**：保留 `tags` + 轻量 `frontmatter` + 双向链接列表 |
| **8. Yjs CRDT 实时协同** | `yjs-sync` (600L+) + `sdk/sync` + `yjs-collaboration` + 1 表 + 5 个 Yjs 家族依赖 | **当前已断链空转**，且与文本优先的 MCP/Revision 模型天生冲突 | 真正补完双向写回或加锁冲突协调 | **彻底删除**：单人+ADE 协作下乐观锁 `version` + Revision 足以保证无损 |
| **9. 4 种外部集成模式** | Mode A (MCP+CLI+7 插件) / Mode B (iframe+embed) / Mode C (`@inkade/views`) / Mode D (`sdk/react`) | Mode C 严重拖累内部前端，Mode A/B/D 是真实可复用的外部 ADE 宿主生态接口 | 保留 Mode A/B（`ade-kit` + `sdk/embed` + `/mcp`）并主仓自用防漂移，合并 Mode C `@inkade/views` | **聚焦三口开放契约：Streamable HTTP `/mcp` + Mode B (`iframe`/`sdk/embed`) + `@inkade/ade-kit`**，放弃 Mode C 与 `@inkade/sdk/tools` |
| **10. 非 Web 多端壳** | `apps/clipper` (19.5kL) / `apps/mobile` (5.2kL) / `apps/desktop` (1.6kL) | Clipper 端重于核；Mobile 为 WebView 壳带废依赖；Desktop 断链无 Sidecar | 修复 Desktop 构建与桥接；Clipper 适配器下沉瘦身；清理 Mobile 废依赖 | **保留瘦身版 Clipper（砍 50% 端侧冗余）**；**冻结 Desktop 与 Mobile**（先用 PWA 替代） |

---

## 7. 分波次重构路线图（Wave 0 / Wave 1 / Wave 2）

建议按 **“先收公共净收益、后做战略边界拍板”** 的节奏推进。**Wave 0 与 Wave 1 无论最终选视角 A 还是视角 B 都 100% 收益且必做**。

> 以下分波次概要已细化为可执行方案与验收标准，见 [`ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md`](./ARCHITECTURE-REFACTOR-EXECUTION-PLAN.md)。

### Wave 0 · P0 立即止血与无痛清淤（预估 1–2 天，几乎零架构风险）
- **目标**：在不误删通用备用原语、不削弱三口开放契约的前提下，消除假绿灯断链、完成 DB 单基线归零并直接修复已实锤的高危 Bug。
- **执行清单**：
  1. **DB 基线归零**：清空 [`packages/db/drizzle/`](../packages/db/drizzle) 12 份迁移与 9 份旧 snapshot，生成单份 clean `0000_init.sql` + `0000_snapshot.json` + `0001_fts5.sql`（立减 ~2.84 万行）；精简 [`scripts/db-reset-or-migrate.ts`](../scripts/db-reset-or-migrate.ts) 删除遗漏 16 表的 `--mode=migrate-data`。
  2. **撤除假绿灯与清理幽灵配置**：撤除 `DocumentDetailView` / `OfflineSyncSettings` 的 Yjs 假绿灯状态与 `yjs-sync.ts` 竞态；清理 `apps/server/package.json` 的 `@hono/mcp` / `drizzle-orm`、过期 `apps/clipper/manifest.json`；全仓默认端口统一为 `3456`（第 1 类历史墓碑如 `bb.*`、`AwaySummary`、`AskInkadeDrawer` 等单列至 Optional Backlog 按需清理，不阻塞主干）。
  3. **直接修复实锤 Bug**：修复 `outlineSnapshotSchema` 丢 `scheduledStartMin`/拒绝 RRULE、`claimWorkspaceOwnerIfUnset` `"usr_default"`、`CalendarService` 读写越权、`searchOutlineNodes` 内部文档/标签漏滤与 `LibraryPowerTable` 模块变量赋值。

### Wave 1 · P1 核心架构归位（预估 1–2 周，消除日常开发最大摩擦）
- **目标**：理顺所有包边界、状态真理与服务调用链，使后续功能开发不再在多包胶水中绕圈。
- **执行清单**：
  1. **前后端边界合并**：将 `packages/views` 并入 `apps/web/src/features/*`（彻底取消 Mode C 伪边界、Portal 回流槽与 8 个 `CustomEvent`）；用 TanStack Router `staticData` 替换 3 份失步路由白名单；落地三层单源状态（清理 `prevUrl*Ref + useEffect`）。
  2. **UI 与编辑器正本清源**：将 `Kanban` / `Agent` 卡片 / `ScopePicker` / `Backlinks` / `LocalGraph` / `PdfStudyViewer` 等业务复合组件迁出 `@inkade/ui`，将编辑器与 Reader 聚拢为纯净 `packages/editor`，统一 4 套 Markdown 管线与浮层/Mermaid/拖拽底座。
  3. **服务端 Dispatcher 与仓储规范化**：引入统一 `UseCase Dispatcher` 收口 REST 与 `/mcp`；拆分 `OutlineService ↔ TemplateService` 循环与 `ssrf-fetch.ts`；废除单机 SQLite 进程内存缓存；提升 `documents.visibility` 与 `trust_tier` 一等列并按域拆分纯 DAO Port，消除 `*Direct` 旁路与全量 `limit: null` 拉库。
  4. **Clipper 核心下沉**：将 8 个站点适配器迁入 `@inkade/clipper-core/adapters` 并取消全局可变单例，消除与服务端图片镜像、AI 请求的双写；全仓统一 `DEFAULT_SERVER_PORT = 3456`。

### Wave 2 · P2 终态产品边界拍板（按「视角 A vs 视角 B」二选一推进）
- **若选择视角 B（精简核心版 · 强烈推荐）**：
  - 按第 6.2 节矩阵，果断移除/外置 Briefings、Artifact 沙箱宿主、Digital Garden、Import Hub/DOCX、Ingest/PDF、ICS 日历、PropertySchema/Graph、内置 Orama RAG 与 Ask 后端服务；
  - 冻结 `apps/desktop` 与 `apps/mobile`（主用 `apps/web` PWA）；瘦身 `apps/clipper` 50% 冗余（砍端侧 BYOK AI 与模板可视化编辑器）；
  - 重写瘦身后的 `docs/ARCHITECTURE.md`（~14 张核心表、5–6 个干净包），将测试收拢为高质量业务域单测 + 5–6 个核心 E2E。
- **若选择视角 A（完整版提纯）**：
  - 逐一拆解 Top 15 巨型前端文件与 `WorkspaceService`；重构 `AuditRollbackService` 实现真正的单事务结构化回滚；修补 `CalendarService` / `ScopeRuleService` 权限缺口；
  - 补齐 `apps/desktop` 的 `apps/server` Sidecar 与 `/quick-capture` 主包路由接入，清理 `apps/mobile` 7 个死依赖并决定是否接通离线缓存；
  - 按业务域彻底重组 33 个 `phase*.test.ts` 与 7 个 `e2e/v*.spec.ts`，更新全套架构文档。

---

## 8. 6 切片只读探索范围索引

| 切片编号 | 负责范围与主要对象 | 关键实测覆盖量 |
| :---: | :--- | :--- |
| **T1** | [`packages/core/`](../packages/core)、[`packages/db/`](../packages/db)、[`scripts/db-*`](../scripts/db-reset-or-migrate.ts) | 146 文件 / 68,469 行；核清 42 表、33.7kL 迁移快照与 1,244 个 `core` 导出全仓引用图 |
| **T2** | [`apps/server/`](../apps/server) | 109 文件 / 42,372 行；逐一盘点 43 Services（21.9kL）、21 Routes、MCP、Realtime、Auth 与 Cache |
| **T3** | [`packages/sdk/`](../packages/sdk)、[`packages/ade-kit/`](../packages/ade-kit)、[`packages/cli/`](../packages/cli)、[`packages/clipper-core/`](../packages/clipper-core)、[`packaging/`](../packaging) | 76 文件 / ~17,000 行；跨全仓统计 SDK 6 子路径、32 Resource/196 方法与 `sdk/react` 114 导出消费率 |
| **T4** | [`apps/web/`](../apps/web)、[`packages/views/`](../packages/views) | 176 文件 / 62,996 行；解剖 Top 15 巨型组件、Shell Slot 回流链、V8.2 根因与 7 层状态冲突 |
| **T5** | [`packages/ui/`](../packages/ui)、[`packages/i18n/`](../packages/i18n) | 221 文件 / 60,929 行；扫描 `ui` 695 导出包外引用图与 `i18n` 3,950 个 key 僵尸占比 |
| **T6** | [`apps/clipper/`](../apps/clipper)、[`apps/mobile/`](../apps/mobile)、[`apps/desktop/`](../apps/desktop)、[`scripts/`](../scripts)、[`e2e/`](../e2e)、[`docs/`](../docs) | ~179 文件 / 51.8kL；体检三端真实完成度、工程门禁、测试债与 11 份文档时效性 |
