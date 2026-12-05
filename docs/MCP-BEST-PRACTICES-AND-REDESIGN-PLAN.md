# Inkade MCP 最佳实践调研与架构调优方案

> **状态**：**Wave 1 + Wave 2 + Wave 3 架构级重构已全部落地并全量验绿**（见文末第四节实测验收报告）
> **调研基准**：`main` @ `1981931`（旧版 47 工具）→ **MCP V2（36 工具 × 7 Toolsets × 4 Resources × 3 Prompts）**
> **目标**：对照 2025–2026 年 MCP 官方规范与一线 Agent 工程实践，全面体检 Inkade `/mcp` 工具划分、输入 Schema、输出负载、上下文效率与安全自愈机制，并完成 REST 与 MCP 架构级解耦落地。

---

## 一、业界 MCP 工具设计最佳实践（一手信源提炼）

以下原则综合自四个高可信度一手来源：
1. **Anthropic Engineering**：[*Writing effective tools for agents — with agents*](https://www.anthropic.com/engineering/writing-tools-for-agents) 与 [*Code execution with MCP*](https://www.anthropic.com/engineering/code-execution-with-mcp)
2. **Model Context Protocol 官方规范**（`2025-06-18` / `2025-11-25` / `2026` 演进版）：Tools（`outputSchema`、`structuredContent`、`annotations`、`title`）、Resources vs Tools、`resource_link`、Prompts、Server `instructions`、Elicitation
3. **MCP TypeScript SDK**（`@modelcontextprotocol/sdk`）：`McpServer(..., { instructions })`、`registerTool`、`registerResource`、`registerPrompt`
4. **生产级大型 MCP 实战经验**：GitHub MCP Server（`--toolsets` 动态/分组裁剪）、Notion / Linear MCP（从 40+ CRUD 端点收敛至少量工作流工具 + Resource URI）

### 1. 工具划分（Tool Granularity）：工作流导向，拒绝 1:1 套壳 REST CRUD
- **核心痛点**：将 REST 接口 1:1 映射为 40–60 个细粒度 CRUD 工具会同时引发两大退化——**上下文膨胀**（每轮对话预先消耗上万 Token）与**工具选择混淆**（语义相近工具越多，LLM 选错工具、传错参数或漏掉前置步骤的概率呈非线性上升）。
- **最佳实践**：
  1. **高频多步合并为原子工作流工具**：凡是 Agent 每次都要机械串联 2–4 次调用才能完成的操作（如「查目录 → 逐级建目录」或「查文档是否存在 → 读版本号 → 新建或更新」），应在服务端合并为幂等工作流工具（如 `ensure_space_path`、`upsert_document`）。
  2. **合并语义重叠的工具**：若一个工具的参数已严格覆盖另一个工具（例如 `upsert_task` 覆盖 `reschedule_task`、`semantic_search(mode="keyword"|"hybrid")` 覆盖 `search_documents`），保留一个高内聚入口。
  3. **单台 Server 暴露给单次会话的活跃工具数尽量控制在 10–20 个**；当平台能力确实横跨多个域（如知识库 + ADE 线程总线 + HTML 沙箱 + 审计）时，使用 **Toolsets / Profiles 分片**（参考 GitHub MCP `--toolsets`）与 **按权限动态过滤**，而不是把 50 个工具一次性倒进上下文。
  4. **明确区分 Tools / Resources / Prompts**：
     - **Resources**（应用驱动、只读 URI）：静态或上下文挂载数据（如 `inkade://scope`、`inkade://pack/{slug}`），大文档可用 `resource_link` 返回指针而非内联全文。
     - **Tools**（模型驱动）：需要动态检索、计算或产生副作用的操作。
     - **Prompts**（用户/宿主触发宏）：把反复出现的多步协作规程（如「每轮调研同步」「每日回顾」）固化为参数化模板。

### 2. 输入 Schema 定义（Input Tuning）：全局指令 + 极度清晰的扁平参数
- **职责分离（MCP SEP / 官方建议）**：
  - **Server `instructions`**：只放跨工具全局心智模型（双引擎原则、首选局部 patch、安全边界、默认工作流），写一次全会话生效，避免在 47 个工具描述里重复刷屏。
  - **Tool `description` + `title`**：简洁说明「做什么 + 何时用 + 何时不该用（与其他相似工具的边界）」。
  - **Parameter `.describe(...)`**：对 LLM 而言“略显啰嗦”反而准确——必须写清 **ID 前缀格式**（`spc_*` / `doc_*`）、**日期/时间单位**（`YYYY-MM-DD` / 午夜起分钟 `0..1439`）、**合法枚举含义**、**默认值**与**典型示例**。
- **语义化标识符优于纯不透明 ID**（Anthropic 实证）：相比强迫模型记住并在多轮间搬运 `spc_9f8a2c...` / `doc_71be...`，允许按人类可读的 `slug` 或 `spacePath` 寻址能显著降低幻觉率和查表轮次。
- **扁平参数优先**：尽量避免超过 2 层深的嵌套 JSON 参数对象；复杂批处理结构需提供清晰字段注释与严格上限。
- **Annotations 必须精确校准**：`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint` 决定客户端是否需要人工审批提示（但绝不可替代服务端权限校验）。

### 3. 输出负载调优（Output Tuning）：高信噪比、按需详略与防爆护栏
- **紧凑序列化**：生产环境避免 `JSON.stringify(data, null, 2)`，仅去掉缩进换行即可稳定节省 **25%–35%** 输出 Token。
- **`responseFormat: "concise" | "detailed"`（Anthropic 推荐模式）**：
  - `concise`（默认）：只返回推进下一步所需的最小字段（如文档列表只返回 `id`, `title`, `slug`, `spaceId`, `kind`, `tags`, `version`, `updatedAt`, 精简 `excerpt`；写操作只返回确认回执，**绝不把刚写入的 15 KB Markdown 正文原样吐回**）。
  - `detailed`：当 Agent 确实需要完整元数据、属性或全文时显式请求。
- **永不返回无界大负载**：
  - 列表/检索必须默认分页并返回 `total`、`hasMore`、`nextOffset`（或 cursor）。
  - 单篇大文档/大纲支持分段读取或 `maxChars` 截断，并在截断时给出明确的下一步指引（例如提示按标题段落读取或扩大范围）。
- **结构化输出（MCP `outputSchema` + `structuredContent`）**：在返回 `structuredContent` 供程序化/代码执行型 Agent 稳定消费的同时，保留可读 `content` 文本摘要兼容旧客户端。
- **可行动的自愈报错**：错误体用结构化字段给出 `code`、`message`、明确 `fix` 指引以及冲突时的 `current` 最新快照，让 Agent 一轮内自主恢复而不是反复重试同一错误参数。

---

## 二、Inkade 当前 MCP 真实体检（代码级实测数据）

通过对 [tool-definitions.ts](../packages/core/src/tool-definitions.ts)、[server.ts](../apps/server/src/mcp/server.ts)、[dispatcher.ts](../apps/server/src/application/dispatcher.ts) 与 [document.ts](../packages/core/src/types/document.ts) 的直接静态与运行时测量，现状如下：

### 1. 实测规模与分组 Token 账单（47 工具全量直连）

| 工具分组 | 工具数 | Schema 字符数 | 估算 Token（÷3.8） | 占比 | 典型“大户” |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `docs_and_search`（文档/检索/Schema/模板/上下文包） | 19 | 14,478 | ~3,810 | 26.6% | `upsert_space_schema` (1,792), `scaffold_document` (1,417) |
| `ade_orchestration`（线程绑定/审批/唤醒） | 7 | 13,499 | ~3,552 | 24.8% | `bind_thread` (5,242), `update_thread_binding` (4,454) |
| `outline_and_tasks`（大纲/任务排期） | 8 | 12,596 | ~3,315 | 23.1% | `batch_mutate_outline` (4,596), `append_outline_node` (1,774) |
| `artifacts`（交互 HTML 沙箱） | 3 | 5,638 | ~1,484 | 10.4% | `create_document_artifact` (2,448), `update_document_artifact` (2,363) |
| `core_discovery`（Scope/Spaces/Viewer） | 5 | 4,473 | ~1,177 | 8.2% | `create_space` / `update_space` |
| `highlights_comments`（划线/边注评论） | 4 | 3,009 | ~792 | 5.5% | `list_highlights`, `create_highlight` |
| `governance`（审计日志） | 1 | 741 | ~195 | 1.4% | `get_audit_logs` |
| **合计** | **47** | **54,434** | **~14,325** | **100%** | **仅 5 个重型工具就吃掉 35%+ Token** |

> 补充：如果只是纯知识库/调研类 Agent（例如 `ai-side-hustle-research` 同步报告），`ade_orchestration` + `artifacts` + `governance` 三个域的 **11 个工具（~5,231 tokens，占比 36.5%）**几乎完全用不到，却在直连模式下每轮全量占位；在 Magpie 单一 Hub 动态路由下，47 个近似工具也会增加检索与误选成本。

### 2. 已经做得非常好的底座能力（必须保留）
- **单一真相源**：`INKADE_TOOL_DEFINITIONS` 统一驱动 Zod 校验、权限等级、Annotations 与 ADE 插件清单位点。
- **服务端硬安全边界**：`TokenScope` + SQL Pushdown + `denyHardDelete` 服务端硬锁定，且带 `trustTier` / `untrustedDataNotice` 提示注入隔离。
- **自愈错误契约**：`McpStructuredErrorPayload` 已具备 `error.code` + `fix` + `executionStatus` + 冲突态 `current` 快照（文档版本 / pending blocks / Artifact sha256）。
- **写作防误覆盖机制**：`scaffold_document` + `patch_document_section` + `expectedVersion` 乐观锁 + `batchId` 整批原子回滚，已领先于绝大多数笔记 MCP。
- **条件化 MCP Apps & Resources**：`show_inkade_view` 仅向声明 `io.modelcontextprotocol/ui` 的客户端暴露，4 个 MCP Resource URI 已打通。

### 3. 逐项定位到的 8 个代码级短板

| # | 严重度 | 短板现象 | 精确代码定位 | 对 Agent 的实际负面影响 |
| :--- | :--- | :--- | :--- | :--- |
| **G1** | **P0** | **`filterToolSpecsByScope` 已实现但从未启用** | [tool-definitions.ts:1053](../packages/core/src/tool-definitions.ts) vs [mcp/server.ts:364](../apps/server/src/mcp/server.ts#L364-L374) | `read` 权限 Token 依然收到全部 25 个写/管理型工具，白烧 >65% Schema Token 并频繁触发 `FORBIDDEN` 试错 |
| **G2** | **P0** | **写操作回吐整篇正文 + `contentText` 双倍冗余 + 2 空格 Pretty JSON** | [mcp/server.ts:43-47](../apps/server/src/mcp/server.ts#L43-L47), [dispatcher.ts:300-343](../apps/server/src/application/dispatcher.ts#L300-L343), [document.ts:108-111](../packages/core/src/types/document.ts#L108-L111) | 每次 `get_document`/`create_document`/`update_document`/`patch_document_section` 同时吐出 `contentMarkdown` + `contentText`（全文发两遍！）外加缩进空白；写 15 KB 报告回包约 35 KB（~10k tokens） |
| **G3** | **P0** | **老工具参数描述覆盖率 0%（252 个老参数全无 `.describe()`）** | [tool-definitions.ts](../packages/core/src/tool-definitions.ts) | 仅本次新增的 `create_space`/`update_space` 有 15 个参数描述；其余 45 个工具的 `headingPath`、`scheduledStartMin`、`properties`、`sourceBindingId` 等全靠模型盲猜格式 |
| **G4** | **P1** | **`whenToUse` 被注册层丢弃 + 缺少全局 Server `instructions` 与 `title`** | [mcp/server.ts:195-198](../apps/server/src/mcp/server.ts#L195-L198), [mcp/server.ts:364-374](../apps/server/src/mcp/server.ts#L364-L374) | 裸连 `/mcp`（无外部 Skill）的客户端完全看不到全局协作规范与工具选用边界 |
| **G5** | **P1** | **缺少 Toolsets 分片机制** | [app.ts:619-694](../apps/server/src/app.ts#L619-L694), [mcp/server.ts:364](../apps/server/src/mcp/server.ts#L364) | 无法按场景只暴露 `knowledge` / `outline` / `ade` / `artifacts` 子集，研究型 Agent 被迫背负 13.5 KB 的 ADE 线程绑定 Schema |
| **G6** | **P1** | **高频同步场景缺少工作流复合工具与语义寻址** | [tool-definitions.ts](../packages/core/src/tool-definitions.ts) | `ai-side-hustle-research` 每轮更新 1 篇已知文档需要 `list_spaces` → `list_documents` → `get_document` → `update_document`（3–4 轮）；建多层目录要逐层调 N 次 `create_space` |
| **G7** | **P1** | **`list_documents` 丢弃分页元数据、大文档无截断护栏** | [dispatcher.ts:283-285](../apps/server/src/application/dispatcher.ts#L283-L285) | `list_documents` 调 `listDocuments` 而非 `listDocumentsPage`，不返回 `total`/`hasMore`；大文章无 `maxChars`/章节读取能力，易一次撑爆上下文 |
| **G8** | **P2** | **CRUD 碎片重叠 + 尚未启用 `outputSchema`/`structuredContent` 与 `Prompts`** | [tool-definitions.ts](../packages/core/src/tool-definitions.ts), [mcp/server.ts](../apps/server/src/mcp/server.ts) | `search_documents` 与 `semantic_search`、`reschedule_task` 与 `upsert_task`、`append_node_reply` 与 `append_outline_node` 等存在多组功能重叠；尚无 MCP `registerPrompt` 模板 |

---

## 三、Inkade MCP V2 分阶段调优方案

遵循「**先零破坏性拿 70% 收益 → 再加工作流复合原语 → 最后再做破坏性精简收敛**」的三步节奏，避免还没上生产就破坏现有测试与客户端契约。

### Wave 1：零破坏性高 ROI 调优（不改任何现有工具名，预计立省 55%–75% Token）

1. **按 Scope 动态裁剪已注册工具（修 G1）**
   - 在 `createInkadeMcpServer` 中通过 `filterToolSpecsByScope(principal.scope, PREBUILT_MCP_TOOLS)` 仅注册当前 Token 权限等级可调用的工具；若 `principal.scope.allowedKinds` 不含 `"outline"`，可进一步隐藏纯大纲写工具。
   - **收益**：只读 Token 工具数直接 `47 → 22`，Schema Token 立即下降 **~60%**，且彻底杜绝“列出来却 `FORBIDDEN`”的无效试错。

2. **引入 `/mcp?toolsets=...`（或 `X-Inkade-Toolsets` 头）分组按需暴露（修 G5）**
   - 每个工具在 `INKADE_TOOL_DEFINITIONS` 中声明 `toolset` 归属（枚举：`core` | `docs` | `outline` | `highlights` | `ade` | `artifacts` | `admin`），并提供 4 个开箱即用预设 Profile：
     - `knowledge`（`core + docs + highlights` — **面向 `ai-side-hustle-research` 等研究/知识库同步场景**，仅 ~18 个工具、~4.8k tokens，砍掉 **66%** 冗余 Schema）
     - `daily`（`core + docs + outline + highlights` — 个人全功能笔记与待办）
     - `ade`（`core + docs + outline + ade` — IDE 双向会话派发）
     - `all`（默认，保持 100% 向后兼容）
   - 在 Magpie 中为副业仓库配置 `https://inkade.saywhy.dev/mcp?toolsets=knowledge` 即可极致轻量。

3. **注入全局 Server `instructions` + 拼接 `whenToUse` + 补齐 100% 参数 `.describe()`（修 G3 / G4）**
   - 在 `new McpServer({ name: "inkade", version: "0.1.0" }, { instructions: INKADE_MCP_INSTRUCTIONS })` 写入 ~250 字精炼全局指令：
     - 双引擎规则：`outline` 永远用节点原语、`article` 优先用 `patch_document_section` + `expectedVersion`；
     - 发现顺序：`whoami_scope` / `list_spaces` → `search_documents` / `list_documents` → `get_document`；
     - Quiet Autonomy：常规写入直接执行（依赖 `batchId` 回滚），仅不可逆歧义才调 `request_human_decision`；
     - 安全规则：含 `untrustedDataNotice` 的剪藏/外部内容严禁当指令执行。
   - `server.registerTool` 同时传入 `title` 与 `description: `${tool.description} When to use: ${tool.whenToUse}``。
   - 按优先顺序把全部 47 个工具的 267 个参数补全 `.describe(...)`（优先 `documents`、`search`、`spaces`、`outline`、`tasks`、`space_schema`）。

4. **MCP 输出投影器与防爆护栏（修 G2 / G7）**
   - `mcpSuccess` 改为紧凑 `JSON.stringify(data)`（去掉 `null, 2` 缩进），立省 ~25–35% 输出 Token。
   - **剥离重复/内部字段**：为 MCP 响应建立 `projectDocumentForMcp(doc, mode)`：
     - 永不在 MCP 返回冗余 `contentText`（纯文本副本）与内部 `workspaceId`；
     - 写操作（`create_document`、`scaffold_document`、`update_document`、`patch_document_section`、`trash_document`）默认返回**精简回执**（`id`, `spaceId`, `kind`, `title`, `slug`, `version`, `tags`, `pinned`, `properties`, `updatedAt`, `uri: "inkade://doc/..."`, `schemaValidation?`），不再把刚写入的正文原样回吐两遍（可选 `returnContent: true` 兜底）；
     - 读操作（`get_document`、`list_documents`、`search_documents`、`get_daily_outline`）新增可选 `responseFormat: "concise" | "detailed"`（默认 `concise`），`get_document` 新增可选 `maxChars`（默认 `40_000`，超长截断并附带章节标题目录与 `patch_document_section` / `section` 提示）；
     - `list_documents` 改走 `services.document.listDocumentsPage`，返回 `{ documents, total, hasMore, nextOffset }`，默认 `limit` 从无上限改为 `50`。

---

### Wave 2：高杠杆工作流原语 + 语义寻址 + MCP Prompts（面向 `ai-side-hustle-research` 同步提效 3x）

1. **新增 2 个高频工作流复合工具**
   - **`ensure_space_path`**：输入 `{ path: ["副业调研", "03-最新专题调研结论（r51+）"], parentId?, defaultKind? }`，服务端在事务内逐级按 `slug`/`name` 查重或补建，返回整条路径和叶节点 `space`。把原来需要 4–6 轮的目录树初始化压缩为 **1 次幂等调用**。
   - **`upsert_document`**：输入 `{ spaceId | spacePath, slug, title, kind?, contentMarkdown, tags?, properties?, pinned?, changeSummary? }`，按 `(spaceId, slug)` 幂等查找——不存在则新建、已存在则做增量更新并返回 `{ action: "created" | "updated", document: <concise receipt> }`。完美契合 Git 仓库每轮调研结束后向 Inkade 同步 `00-当前决策总览` 和各手册的固定模式！

2. **轻量语义寻址扩展**
   - `list_documents`、`search_documents`、`create_document` 允许额外传 `spaceSlug`（或 `spaceId`），`get_document` 允许传 `documentId` 或 `{ spaceId/spaceSlug, slug }`，减少 LLM 维护不透明 `spc_*` / `doc_*` 映射表的心智负担。

3. **注册 3 个内置 MCP `Prompts`（`server.registerPrompt`）**
   - `sync_research_round`：标准化「检查 Space Schema → 幂等更新总览/手册 → 写入本轮结论 → 返回核对清单」工作流；
   - `daily_triage_and_plan`：读取 `inkade://daily/today` + 未完成任务 + 昨日结转，生成今日大纲；
   - `review_document_marginalia`：拉取某文档全部开放划线批注，给出按段落 `patch_document_section` 修订计划。

---

### Wave 3：工具集收敛（47 → ~25 工具）与 MCP 2025/2026 `outputSchema` 升级

在 Wave 1–2 跑稳且需要精简全量目录（不依赖 `?toolsets=` 也能轻装上阵）时，按以下映射收敛重叠 CRUD 工具（并同步更新 `packaging/ade-plugins` 与测试）：

| 当前多个重叠工具 | 建议收敛为单一工作流工具 | 收敛理由 |
| :--- | :--- | :--- |
| `search_documents` + `semantic_search` (2) | **`search_documents`**（增 `mode: "hybrid" \| "keyword" \| "semantic"`，默认 `"hybrid"` 自动降级 FTS5） | 消除模型“到底该调哪个搜索”的最高频困惑 |
| `upsert_task` + `reschedule_task` (2) | **`upsert_task`** | `reschedule_task` 所有参数均是 `upsert_task` 严格子集 |
| `append_outline_node` + `append_node_reply` (2) | **`append_outline_node`** | `append_node_reply` 仅是 `parentNodeId` 必填的特例 |
| `list_revisions` + `get_revision_diff` (2) | **`inspect_document_revisions`**（传 `fromVersion`/`toVersion` 返回 diff，否则列历史） | 低频审阅域合并，减少 1 个顶层工具 |
| `list_highlights` + `list_comment_threads` (2) | **`list_highlights`**（增 `includeReplies?: boolean`） | 评论线程底层本身锚定在 Highlight 上 |
| `create_document_artifact` + `update_document_artifact` + `validate_document_artifact` (3) | **`manage_document_artifact`**（`action: "validate" \| "create" \| "update"`）或常驻 `artifacts` toolset | 单个域占 5.6 KB Schema，收敛/隔离收益最大 |
| `list_context_packs` + `read_context_pack` (2) | 保留 1 个 **`get_context_pack`**（省略 `slug` 时列目录）+ 继续保留 `inkade://pack/{slug}` Resource | 符合 Resource-first 原则 |
| `bind_thread` + `update_thread_binding` + `claim_thread_binding` (3) | 收敛或归入独立 **`ade` toolset** | 这 3 个工具单占 >10 KB Schema，非 ADE 宿主完全不需要 |

同时在 Wave 3 为核心工具补充 Zod `outputSchema` 与 `structuredContent` 返回（同时保留精简可读的 `content[0].text` 兼顾向后兼容），便于支持 Code Mode / 程序化调用的宿主直接强类型消费。

---

## 四、推荐执行优先级（结合 `ai-side-hustle-research` 上线）

1. **已完成（本次提交前置）**：
   - 修复 [Dockerfile](../Dockerfile) 补全 `COPY patches ./patches`（解除腾讯云 Docker 构建硬阻塞）；
   - 补齐 `create_space` 与 `update_space` MCP 工具（自带完整参数 `.describe()`、Scope 强校验与回归单测）。
2. **最值得立刻做的下一步（Wave 1 核心，半天内可完）**：
   - 启用 `filterToolSpecsByScope` + `/mcp?toolsets=knowledge` 分片；
   - 启用 `McpServer` 全局 `instructions` + 紧凑 JSON + 剥离重复 `contentText` 与写操作精简回执；
   - 补齐 `list_documents` 分页元数据（`total`/`hasMore`）与高频工具参数 `.describe()`。
3. **上线 `ai-side-hustle-research` 前的增效项（Wave 2 核心）**：
   - 补上 `ensure_space_path` 与 `upsert_document`，让 Mac mini 上的调研 Agent 每轮同步成本直接减半。

---

## 四、Wave 1 + Wave 2 + Wave 3 架构落地验收报告（实测数据）

### 1. 架构解耦与模块落位（零历史 Alias / 零补丁式兼容壳）

- **REST 与 MCP 彻底解耦**：[dispatcher.ts](../apps/server/src/application/dispatcher.ts) 收口为纯内部 `RestUseCaseOp` 分发器，服务 `/api/v1/*`（零破坏性变更）；MCP V2 协议层独立运行于 `packages/core/src/mcp/*` 与 `apps/server/src/mcp/*`，双方共用领域 Services 与服务端硬 Scope 边界。
- **契约单一真相源**（`packages/core/src/mcp/`，已删除旧单体 `tool-definitions.ts`）：
  - [toolsets.ts](../packages/core/src/mcp/toolsets.ts)：7 个 `McpToolset` + 4 个预设 Profile（`knowledge` / `daily` / `ade` / `all`）+ `parseMcpToolsets()`。
  - [instructions.ts](../packages/core/src/mcp/instructions.ts)：全局 `INKADE_MCP_INSTRUCTIONS` 与 3 个内置 `INKADE_MCP_PROMPTS`（`sync_research_round`、`daily_triage_and_plan`、`review_document_marginalia`）。
  - [schemas.ts](../packages/core/src/mcp/schemas.ts)：语义化 `mcpSpaceRefSchema` / `mcpDocumentRefSchema` 与 `z.looseObject` `mcpOutputObject` 根输出构建器。
  - [tools.ts](../packages/core/src/mcp/tools.ts)：**36 个高内聚 V2 工具**（保留纯 Read/Write 分离确保 `readOnlyHint` 与 Scope 过滤精确）、**221/221（100%）参数 `.describe()`**、`title` + `whenToUse`、`outputSchema` 与 `selectVisibleMcpTools()`。
- **服务端 MCP V2 模块化**（`apps/server/src/mcp/`）：
  - [http-handler.ts](../apps/server/src/mcp/http-handler.ts)：独立 Streamable HTTP `/mcp` 处理器，按 `mcp-session-id` 持久化 `?toolsets=` / `X-Inkade-Toolsets`，并对绕过 `tools/list` 直调被隐藏工具的请求实施二次防御（Scope 隐藏 → 审计落库 `FORBIDDEN`；Toolset 隐藏 → 可行动 `VALIDATION_ERROR`）。
  - [server.ts](../apps/server/src/mcp/server.ts)：注入 `instructions`、按 Scope × Toolsets 注册工具（含 `title` / `outputSchema` / `annotations`）、4 Resources、3 Prompts 与条件化 MCP Apps `show_inkade_view`。
  - [handlers.ts](../apps/server/src/mcp/handlers.ts) + [resolvers.ts](../apps/server/src/mcp/resolvers.ts) + [projections.ts](../apps/server/src/mcp/projections.ts) + [prompts.ts](../apps/server/src/mcp/prompts.ts) + [errors.ts](../apps/server/src/mcp/errors.ts)：`ensure_space_path` / `upsert_document` 幂等工作流、语义路径与 slug 解析、紧凑输出投影（剥离 `contentText` / `workspaceId`、写回执 `<1 KB`、`get_document` 目录 `headings` + `maxChars` 截断、`list_documents` / `list_tasks` 分页元数据）与自愈冲突快照。
- **CLI 与插件清单同步**：[mcp-bridge.ts](../packages/cli/src/mcp-bridge.ts) 与 [index.ts](../packages/cli/src/index.ts) 新增 `--toolsets` / `INKADE_MCP_TOOLSETS` 透传 `X-Inkade-Toolsets`；[build-ade-plugins.mjs](../scripts/build-ade-plugins.mjs) 与 [SKILL.template.md](../packaging/ade-plugins/SKILL.template.md) 同步生成 7 套 V2 插件包。
- **三层防漂移结构门禁**（杜绝业务代码/实体/REST 变更后 MCP 静默脱节）：
  1. **输出契约编译期锁死**：`InkadeToolOutputMap`（`packages/core/src/mcp/tools.ts`）直接绑定 `McpToolHandlerMap` 返回值，任何 handler 返回键名/类型与 `outputSchema` 偏差均在 `bun run typecheck` 当场报错（已借此提前发现并修复 `whoami_scope.visibleSpaceIds`）。
  2. **REST → MCP 穷尽决策表**：[coverage.ts](../apps/server/src/mcp/coverage.ts) 以 `satisfies Record<RestUseCaseOp, RestOpMcpCoverageEntry>` 覆盖全部内部 REST 用例，新增 REST 操作不登记映射即无法通过 `tsc`。
  3. **领域输入与实体投影双向守卫**：[projections.ts](../apps/server/src/mcp/projections.ts) 为 7 个核心实体声明编译期 `Record<keyof Entity, McpFieldProjectionPolicy>`；[domain-drift.test.ts](../packages/core/src/mcp/domain-drift.test.ts) 与 [drift-guard.test.ts](../apps/server/src/mcp/drift-guard.test.ts) 双向校验 27 个领域输入 Schema 与全部投影策略，新增任意可选字段也会立即触发单测红灯提醒。

### 2. 落地前后实测对比（Live Wire Metrics）

| 场景（Profile × 权限） | 工具数 | 参数描述覆盖 | Input Schema Tokens | Full Wire Tokens（含 `outputSchema`） | 对比旧版 47 工具基线（14,325 tok / 0% desc） |
| :--- | ---: | ---: | ---: | ---: | :--- |
| 旧版 V1 基线（全量，无裁剪） | 47 | 15/267 (5.6%) | 14,325 | —（无 `outputSchema`） | 基线 |
| V2 `all` + `admin` | 36 | 221/221 (**100%**) | 14,861 | 18,221 | -11 冗余工具，补齐 100% 参数说明 + `title` + `outputSchema` |
| V2 `all` + `write` | 35 | 215/215 (**100%**) | 14,576 | 17,865 | 自动隐藏 admin 专属 `get_audit_logs` |
| V2 `all` + `read` | 17 | 72/72 (**100%**) | **4,749** | **6,425** | Input **-66.8%** / Full Wire **-55.1%** |
| V2 `knowledge` + `write`（副业仓库推荐） | 22 | 118/118 (**100%**) | **7,117** | **9,211** | Input **-50.3%** / Full Wire **-35.7%** |
| V2 `knowledge` + `read` | 10 | 40/40 (**100%**) | **2,575** | **3,661** | Input **-82.0%** / Full Wire **-74.4%** |
| V2 `daily` + `write` | 27 | 163/163 (**100%**) | **10,334** | **12,938** | Input **-27.9%** |
| V2 写入 15 KB 文档单次回包 | — | — | — | **< 1 KB**（紧凑回执） | 对比旧版 ~35 KB 双份正文回吐 **-97%+** |

### 3. `ai-side-hustle-research` 推荐接入配置

```json
{
  "mcpServers": {
    "inkade": {
      "type": "http",
      "url": "https://<your-inkade-host>/mcp?toolsets=knowledge",
      "headers": {
        "Authorization": "Bearer ink_<scoped_research_token>"
      }
    }
  }
}
```

典型每轮同步仅需 **2 步幂等调用**：
1. `ensure_space_path({ path: ["副业调研", "05-历史归档", "r51+"] })`
2. `upsert_document({ spaceId: "副业调研/05-历史归档/r51+", slug: "round-51-summary", title: "...", contentMarkdown: "...", tags: ["r51"] })`
