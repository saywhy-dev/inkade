# Inkade 第一性原理地基重构、实体互联与全站体验收敛 — 最终版实施计划（v2.0 FINAL）

> **文档状态**：FINAL v2.0（经深度源码审计 + 7 项对抗性红队推翻校准 + 产品负责人已锁定全部风格与交互拍板）  
> **锁定代码基线**：`main @ b240f197`（`@thread:thr_za426fnrcg` Loop 3 已干净提交，0 未提交改动）  
> **隔离实施分支 / Worktree**：`feat/first-principles-convergence`（独立 worktree 执行，全门禁与实机视觉终验通过后再合入 `main`；落地启动第一步将本文档同步写入 `docs/FIRST-PRINCIPLES-CONVERGENCE-PLAN.md`）  
> **已锁定产品决策**：
> - **Tag 默认视觉风格**：柔和语义着底胶囊（8–10% OKLCH 低饱和底色 + 同色细描边 + 语义圆点 / Bear `TagCon` 图标；`Mono` 强调色自动切为 Linear 细描边 + 6px 彩色圆点；支持 `parent/child` 层级与服务端自定义色）
> - **文档结构化属性默认呈现**：智能原地显示前 3–4 项（标题正下方唯一主战场，无边框两列键值表，空笔记 0px 占位，超出折叠；彻底删除 Inspector 重复属性表单与标题下黄色必填大横幅）
> - **阅读宽度默认值**：`768px`（`48rem`）光学舒适宽 + 宽表/代码块/Mermaid 适度突破正文栏宽
> - **地基改造授权**：不回避底层重构——同步升级 SQLite 迁移 `0009`、SyncEngine 协议、单源认证连接状态机、`packages/core` 统一筛选 AST、服务端聚合端点与双引擎统一画布外壳

---

## 0. 对抗性红队审查复盘：为什么 v1.1 的 7 处“省事妥协”必须推翻重做

在最终锁定前，对 v1.1 方案逐层对照源码进行了对抗性红队审计，精准揪出 7 处如果按旧方案硬做必将埋下长期架构雷区的“表层补丁”，并在本版全部升级为**地基级正交重构**：

| # | v1.1 原本的“省事妥协” | 实查源码暴露的致命隐患 | **v2.0 FINAL 地基级彻底解法** |
| :--- | :--- | :--- | :--- |
| **RT-1** | 用 `quote = ""` 硬塞 `document_highlights` 做整篇文档评论 | `packages/core/src/types/highlights.ts:129` 强校验 `quote.min(1)`，且被 `SyncEngine` 与 `MCP create_highlight`（`domain-drift.test.ts`）共用；硬塞会导致锚定器把它判成孤儿批注沉底。 | **`0009` 正式加列 `document_highlights.anchor_kind ('quote' \| 'document')`**，全栈贯通 Core / DB / SyncEngine / MCP / Web / Mobile，行内批注与整篇讨论成为同一原语的一等双形态。 |
| **RT-2** | 仅前端改 Tag 样式，治理沿用前端 N 次循环改文档 | `document_tags` 只有 `(document_id, tag)`；`tag-rewrite.ts` 在前端循环发 `PATCH /documents/:id`，非原子、断网半残、超 `limit:300` 漏改、且无法持久化自定义标签色。 | **`0009` 新增 `workspace_tags` 表 + 服务端单事务治理 API（`GET/PATCH/DELETE /api/v1/tags`）**，一次性原子更新文档标签、正文 inline `#tag`、任务标签与 SavedView，并接入 `SyncEngine` 跨端同步色板。 |
| **RT-3** | 只在 UI 层做横幅去重，未修三方状态机脑裂 | `WebSyncProvider.tsx:107` 仅在 `token_revoked` 通知 `AuthGate`，收到 `session_expired` 根本不通知！导致 `AuthGate` 报离线黄条、`RealtimeSSE` 报致命红条、`SyncEngine` 报会话过期大黄框——三方脑裂叠高 140px。 | **新建单一权威有限状态机 `SessionConnectivityStore`** 统管 Auth / Sync / SSE 状态跃迁，401 自动压制离线误报与 SSE 重连并拉起**不丢草稿的原地重登 Modal**；全局唯一 `GlobalStatusBannerHost` 保证顶部最多 1 条 `36px` 轻条。 |
| **RT-4** | 「批注转待办」直接塞进原文 Markdown 或无外键关联 | `task/mutations.ts:95` 对 article/clip 传 `documentId` 会往原文末尾追加 `- [ ]` 污染只读剪藏与精修文章；不传 `documentId` 又失去与原文档/原批注的双向关系。 | **`0009` 为 `document_tasks` 与 `outline_nodes` 增加可空溯源外键 `source_doc_id` / `source_highlight_id`**，任务干净落入今日或空间待办，不污染原文，同时批注卡实时呈现待办完成状态并支持双向跳转。 |
| **RT-5** | 只在 `apps/web` 抽一个 `useViewFilterController` Hook | `saved-view.ts` 用 `dimId`，Web 用 `dimensionId`，Library/Tasks/Inbox 各自维护 2,710 行重复的 URL ↔ sessionStorage ↔ ref 双写补丁，Mobile 也无法共用。 | **下沉唯一权威 `CanonicalFilterRule` AST + URL 编解码器至 `packages/core/src/filter-rules.ts`**，Web `useViewFilterController`、SavedView、Space Hub、Mobile 全部共用单一契约，净删 1,400+ 行重复代码。 |
| **RT-6** | 只改 `DocumentArticleEditStage` 宽度与批注轨 | `ArticleReader.tsx:235`（`clip` 剪藏、只读锁定、公开分享 `/share/$token`）有**一模一样**的 `72ch` 套壳挤压与文末降级 Bug！ | **抽离共享 `DocumentCanvasFrame`（纯 CSS 3 轨 Grid + `@container doc-canvas` 宽块突破）**，Article Edit / Article Read / Clip / Outline / Daily / Public Share 统一共用，读/写切换 0px CLS。 |
| **RT-7** | 前端直接复用多路 `limit:500` 查询拼 Space Hub 与 Inbox | `useInboxSources.ts` 挂载即并发 4 个 `limit: 300/500` 文档请求；`QuickCaptureDrawer` 打开即拉全库文档；`useArticleEditorController` 积压 15 hooks、`useComposerEditor` 442L。 | **新增 2 个 SQL 聚合端点（`GET /spaces/:id/summary`、`GET /inbox/feed`）** 消灭大库瀑布；QuickCapture 改轻量最近 30 缓存 + 按需搜索；同步拆解 `useArticleEditorController` 与 `useComposerEditor` 历史高危大模块。 |

---

## 1. 第一性原理总纲与七大系统不变量

> **产品第一性原理**：Inkade 是**数据与权限中立的个人与通用知识中枢 + 宿主中立的开放协同协议（MCP / Embed `?embed=1` / SDK）**。一切设计必须通过黄金试金石：去掉“团队研发排期 / 写代码”依然对普通知识工作者极度顺手；放回多 ADE / Agent 场景下靠通用原语 + 开放协议自然涌现顶级人机协同。

| 编号 | 系统不变量 | 自动化 / 实机验收硬标准 |
| :--- | :--- | :--- |
| **I1** | **阅读与写作画布神圣不可侵犯** | 默认正文光学宽 `768px`（`48rem`），宽表/代码块/Mermaid 自动突破栏宽；外侧批注轨物理独立，**0px 侵占正文宽度**，桌面端绝不把批注扔到文末。 |
| **I2** | **四元实体一等互联，零排期税** | 基于真实数据库外键打通 `Space ↔ Document ↔ Task ↔ Highlight/Thread ↔ Inbox`，不引入 Team / Cycle / Sprint，不强迫手工建表。 |
| **I3** | **全局横幅单通道仲裁（Budget = 1）** | `SessionConnectivityStore` 统一驱动 Auth / Sync / SSE，顶部任何时刻最多 1 条 `36px` 系统条；文档页内最多 1 条上下文条；暗色/亮色 10 皮肤全过 WCAG AA。 |
| **I4** | **内容页单主战场（Single Owner）** | Space、Tags、Properties、Comments/Marginalia、Attachments、TOC、Backlinks 各有唯一主交互位置，清零 3–4 处重复控件。 |
| **I5** | **设置体系单一视觉语法，零旧页拼装** | 拆掉全部 `<OldPage embedded />` 竖排缝合；Track B 10 页统一 `SettingsSectionHeader + SettingsGroup(action) + SettingRow + SettingsDisclosure`，技术日志全部折叠；整页访问 Track A 路由不陷孤岛。 |
| **I6** | **深度模块替代浅切片与命令式补丁** | 全仓满足 `check:health:strict`（文件 ≤400L、函数 ≤120L、CC ≤35），同时消灭 60-field 扁平对象、2,710 行重复筛选状态机、80 行 `MutationObserver` 轮询与 `querySelector` 补丁。 |
| **I7** | **全端同步 + 离线一致 + 单一术语** | 所有新列/表纳入 Drizzle `0009` + `migrations-inline.ts` + `SyncEngine`；中文界面清零「三英一中」混排；Web / Mobile / Desktop / Clipper / Docs 同步收敛。 |

---

## 2. 底层数据模型、SyncEngine 与后端 API 地基升级（Wave 0 核心）

### 2.1 数据库迁移 `packages/db/drizzle/0009_first_principles_foundations.sql`
同步更新 `packages/db/src/schema/sqlite/*`、`packages/db/src/migrations-inline.ts`（确保 `migrations-inline.test.ts` 双向互操作测试 100% 通过）：

```sql
-- 1. 统一文档批注与整篇讨论原语（废除 quote="" 脏 hack）
ALTER TABLE `document_highlights` ADD COLUMN `anchor_kind` text NOT NULL DEFAULT 'quote';
CREATE INDEX `idx_document_highlights_doc_kind` ON `document_highlights` (`workspace_id`, `document_id`, `anchor_kind`, `status`);

-- 2. 工作区一等标签元数据表（支持自定义色板、图标、描述与单事务原子治理）
CREATE TABLE `workspace_tags` (
  `workspace_id` text NOT NULL,
  `tag_key` text NOT NULL,
  `display_name` text NOT NULL,
  `color` text,
  `icon` text,
  `description` text NOT NULL DEFAULT '',
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  PRIMARY KEY(`workspace_id`, `tag_key`),
  FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

-- 3. 任务溯源外键（批注转待办不污染原文，同时保持双向活联动）
ALTER TABLE `document_tasks` ADD COLUMN `source_doc_id` text REFERENCES `documents`(`id`) ON DELETE set null;
ALTER TABLE `document_tasks` ADD COLUMN `source_highlight_id` text REFERENCES `document_highlights`(`id`) ON DELETE set null;
CREATE INDEX `idx_document_tasks_source_doc` ON `document_tasks` (`workspace_id`, `source_doc_id`);
CREATE INDEX `idx_document_tasks_source_hl` ON `document_tasks` (`workspace_id`, `source_highlight_id`);

ALTER TABLE `outline_nodes` ADD COLUMN `source_doc_id` text REFERENCES `documents`(`id`) ON DELETE set null;
ALTER TABLE `outline_nodes` ADD COLUMN `source_highlight_id` text REFERENCES `document_highlights`(`id`) ON DELETE set null;

-- 4. 文档可选视觉身份与成熟度（直接进入 DocumentSummary，零额外查询）
ALTER TABLE `documents` ADD COLUMN `icon` text;
ALTER TABLE `documents` ADD COLUMN `doc_status` text;
CREATE INDEX `idx_documents_ws_status` ON `documents` (`workspace_id`, `doc_status`, `trashed_at`);
```

### 2.2 领域契约、SyncEngine 与 MCP 1:1 对齐（`packages/core` + `packages/sync-engine`）
1. **统一筛选 AST (`packages/core/src/filter-rules.ts`)**：
   - 定义权威 `CanonicalFilterRule = { readonly dimId: string; readonly operator: "is" | "is_any_of" | "is_not"; readonly values: readonly string[] }`；
   - 提供纯函数 `encodeFilterRulesToParam` / `decodeFilterRulesFromParam` / `normalizeFilterRules` / `mergeLegacyScalarParams`，作为 `SavedView`、Library、Tasks、Inbox、Space Hub 与 Mobile 的唯一事实来源。
2. **批注与讨论契约 (`packages/core/src/types/highlights.ts` + `packages/core/src/mcp/tools/*`)**：
   - `HIGHLIGHT_ANCHOR_KINDS = ["quote", "document"] as const`；
   - `createDocumentHighlightInputSchema` 使用 `.superRefine`：`anchorKind === "quote"`（默认）强校验 `quote.trim().length >= 1`，`anchorKind === "document"` 允许 `quote === ""` 且强制 `noteMarkdown.trim().length >= 1`；同步更新 MCP `create_highlight` 工具定义确保 `check:mcp-ssot` 与 `domain-drift.test.ts` 全绿。
3. **SyncEngine 完整同步 (`packages/core/src/types/sync.ts` + `packages/sync-engine` + `apps/server/src/services/sync/`)**：
   - `SYNC_CLASS_A_ENTITY_TYPES` 增补 `"workspace_tag"`，确保自定义标签配色与原子重命名在离线副本中 100% 一致；
   - `document`、`outline_node`、`document_highlight`、`attachment_meta` 的同步投影同步包含 `icon`、`docStatus`、`anchorKind`、`sourceDocId`、`sourceHighlightId`、`documentId` 绑定变更；
   - 新增 Sync Mutation Ops：`tag.upsert_meta`、`attachment.bind_document`。

### 2.3 后端 REST 端点升级（严格 `AuthorizedDocument` / SQL Scope Pushdown，配齐权限矩阵与变异测试）
1. **`PATCH /api/v1/attachments/:id`**（`apps/server/src/routes/v1/attachments.ts` + `AttachmentService`）：
   - 将同工作区内 `documentId === null` 的孤儿附件原子绑定至目标 `documentId`（校验目标文档写权限、拒绝抢占已归属其他文档的附件，并写入 `sync_changelog`）。
2. **`GET /api/v1/tags`、`PATCH /api/v1/tags/:tag`、`DELETE /api/v1/tags/:tag`**（新建 `apps/server/src/routes/v1/tags.ts` + `TagService`）：
   - `GET` 单 SQL 聚合 `workspace_tags LEFT JOIN document_tags`（受 Scope 可见空间过滤）返回全量 `{ tag, count, color, icon, description }`；
   - `PATCH` 支持更新配色/图标/描述，以及**单事务原子重命名 / 合并**（跨 `workspace_tags`、`document_tags`、`documents` 正文 inline `#tag`、`document_tasks.tags_json`、`saved_views` 一次提交 + 审计批次留痕）；
   - `DELETE` 单事务原子清理全库标签。
3. **`GET /api/v1/tasks` 增强**：支持 `docId?: DocumentId`，命中 `doc_id = :docId OR source_doc_id = :docId`（同时覆盖文档内原生任务与从该文档批注衍生的任务）；`POST /api/v1/tasks` 支持可选 `sourceDocId` 与 `sourceHighlightId`（严格校验源文档读权限）。
4. **`GET /api/v1/spaces/:id/summary`**：单次 SQL 聚合返回单 Space 的文档数、未完/已完成待办数、活跃/待审线程数、未解批注数与置顶文档列表，消灭 Space Hub 首屏多路大查询。
5. **`GET /api/v1/inbox/feed`**：单次服务端分页聚合返回四类高信号事件（待分拣剪藏 + 未读 Agent 批次 + 等待人工输入线程 + 带新回复的批注讨论），彻底取代前端 `useInboxSources.ts` 的 4 个 `limit: 500` 瀑布查询！

---

## 3. 全局连接与认证状态机重构（彻底根治三横幅雪崩与设置路由孤岛）

### 3.1 `SessionConnectivityStore` 单一状态机（`apps/web/src/lib/session-connectivity-store.ts`）
彻底拆掉 `auth-reachability.ts` 孤立布尔、`AppShell` 的 `RealtimeStatusBanners`、`AuthGateSupport` 的离线黄条与 `SyncGuardBanners` 的互不感知堆叠：

```text
  [online] ──(network drop / 5xx)──► [offline_local] ──(server back + 200)──► [online]
      │                                     │
      ├──(SSE transient drop)──► [reconnecting]
      │                                     │
      ├──(401 session_expired)──────────────┴──► [auth_expired] ──(原地 ReAuth Modal 成功)──► [online + resumeSync + reconnectSSE]
      │
      └──(403/401 token_revoked)───────────────► [auth_revoked] (锁定只读/导出逃生包/清理撤销空间)
```

- **单一渲染出口 `GlobalStatusBannerHost`**：挂在 `AppShell` 最顶部（高于主画布，与 `AuthGate` 共享同一容器），**全站任何时刻最多渲染 1 条 `36px` 轻状态条**，优先级严格单调：`auth_revoked > auth_expired > offline_local > reconnecting > quota_degraded > pwa_update`。
- **关键纠偏**：
  - `WebSyncProvider` 收到 `session_expired` 时立即向 `SessionConnectivityStore` 派发 `SESSION_EXPIRED` 事件（修复 `WebSyncProvider.tsx:107` 漏报 Bug），自动压制离线黄条与 SSE 红条；
  - 点击「重新登录并恢复同步」弹出**原地重登弹窗（保留当前路由、未保存正文与 Outbox）**，成功后原子执行 `resumeAfterRelogin()` + `queryClient.invalidateQueries(whoami)` + 重连 SSE；
  - 校准 `InlineCallout` 与全局条在暗色模式下的对比度：红/琥珀提示使用高可读暗色前景色，右侧操作按钮改用柔和 `outline` / 语义描边按钮（彻底消灭全黑界面里刺眼的纯白大贴片按钮）。

### 3.2 `/settings/$section` 防孤岛与 `AccountSettings` 净化
- 整页访问 `/settings/account` 等 Track A 路径时，左侧导航栏展示完整分组（**个人偏好 4 项** + **工作区设置 10 项**），彻底避免被困在只有 4 项且没有跳转入口的孤岛中；弹窗 `⌘,` 依然保持轻量 4 项 + 底部「前往工作区设置 →」。
- `AccountSettings` 显示人类可读工作区名称（`ws_default` 收进可复制 Tooltip），在 `auth_expired / offline_local` 态隐藏失效的「暂无活跃会话记录」空框，改为清晰提示「重新登录后查看活跃设备」。

---

## 4. Inkade 四元实体互联模型（Knowledge–Action–Agent Quad）

不照抄 Linear 的 Team / Cycle / Sprint，以 Inkade 自己的四元闭环打通孤岛：

1. **Space Hub（`/spaces/$spaceId` 领域中枢）**：
   - 保留原 URL 零破坏，44px 单行顶栏内嵌三态轻量切换：**`文档`（默认） | `待办 (N)` | `协同 (N)`**（数据来自 `GET /spaces/:id/summary`，零首屏瀑布）；
   - 「待办」Tab 复用 `TasksWorkspace` 并锁定当前 `spaceId`，新建待办自动归属该空间；
   - 「协同」Tab 聚合该空间活跃/待审 `ade_thread_bindings` 与未解批注（按文档分组，一键直达审阅 Diff 或批注），让 Inkade 的 AI 协同护城河重回前台；
   - 点击顶栏空间名旁信息按钮可按需展开「空间概览抽屉」（空间说明、置顶关键文档、Schema 快速管理、该空间专属 ContextPack）。
2. **Document ↔ Task 双向活联动**：
   - **文档顶静默进度胶囊**：当 `GET /tasks?docId=` 返回 ≥1 条任务（包含文内 `- [ ]` 与从本篇批注衍生的任务）时，在标题元信息首行显示 `☑ 2/5`（0 条时不占位），点击原地展开轻量待办列表支持勾选/改期/追加；
   - **批注一键「转为待办」**：通过 `sourceDocId + sourceHighlightId` 外键将待办落入今日或空间待办（绝不污染只读剪藏或长文正文），批注卡片原地展示实时关联待办勾选框；
   - **任务抽屉多维关联**：`TaskDetailDrawer` 展示来源批注引用块（一键跳回原文档对应高亮）、自动抽取备注中的 `[[双链]]` 展示为可点击「关联文档」芯片组、并把数据库已有的 Outline 子任务（`subtasks`）清晰呈现与原地增删。
3. **行内双链 Hover Rich Preview + 跨视图 Side Peek**：
   - 编辑器与阅读器内的 `[[双链]]` / `@文档` 悬停 250ms（服从 `hoverPeek` 偏好）浮现轻预览卡：图标 + 标题 + 成熟度徽标 + 所属 Space + 摘要前 2 行 + 待办/批注计数 +「在右侧预览（Side Peek）」快捷图标；
   - Space Hub、Tasks 关联文档、反链列表与 `Shift/⌥+Click` 双链统一支持轻量 **Side Peek 抽屉/分屏**，维持列表上下文不迷路。
4. **写作期纯拉取式相关笔记浮现（落实 `PRODUCT-STRATEGY` G4）**：
   - 起草文档或 Daily 时，复用现有 Orama 混合语义检索在顶栏/右栏关系图标上以极静默微标提示「发现 N 篇相关历史笔记」，按需展开一键插 `[[双链]]` 或 Side Peek 对照，治好“善意的墓地”。
5. **Inbox 跨实体轻分拣中枢（严守 Quiet Autonomy）**：
   - 接入 `GET /api/v1/inbox/feed`，统一呈现四类真正需要人过目的事件（剪藏分拣 / 未读 Agent 批次 / 等待输入线程 / 带新回复的批注讨论），普通静默写入不弹红点，零审批疲劳。

---

## 5. 内容页四域重构、Tag 质感升级、批注零挤压与新建弹窗重塑

### 5.1 内容页四域唯一归属架构（`Article / Clip / Outline / Daily / PDF` 共用）
- **Zone 1 · 极薄顶栏（`44px`）**：左为 `Space 面包屑`（仅导航）+ 滚动淡入标题；右仅 4 槽：`批注与讨论角标 (N)` · `AI Diff`（条件亮起）· `分享` · `···` · `右栏开关`。
- **Zone 2 · 文档头 Hero（唯一属性主战场）**：
  - **可选文档图标 + H1 标题 + 可选成熟度徽标**（空态 0 占位，悬停标题区才浮现 `+ 图标 / + 状态 / + 属性 / + 附件`）；
  - **单行元信息条**：`[Space 胶囊]` + `[柔和语义着底 Tag 组 + 联想 Combo Picker]` + 按需出现的动态计数胶囊（`☑ 2/5` 待办、`📎 3` 点击原地展紧凑附件条、`🔗 domain.com` 剪藏来源条）；
  - **智能原地结构化属性表（已锁定）**：有 Space Schema 或已填属性时，在标题正下方直接以无边框两列键值行展示前 3–4 项（超出折叠为 `展开其余 N 项`）；空白笔记 0px 占位；必填缺失直接行内琥珀点标示并原地填写，**彻底删除标题下黄色大警告条与 Inspector 中重复的属性编辑表单**！
- **Zone 3 · 统一双引擎画布 `DocumentCanvasFrame`**：
  - 光学宽度重标定（保留 `65ch / 72ch / 88ch / full` 枚举向后兼容）：
    - `65ch` → **`42rem` (`672px`)**（专注窄栏）
    - `72ch`（默认）→ **`48rem` (`768px`)**（标准阅读，较原 ~640px 提升 +20%）
    - `88ch` → **`60rem` (`960px`)**（宽幅文档）
    - `full` → **`none` (`100%`)**（全宽）
  - **宽块居中突破**：在 `@container doc-canvas (min-width: 64rem)` 且外侧批注轨未展开时，`table`、`pre` 代码块、`.inkade-mermaid-block`、`.inkade-view-block` 自动突破正文栏宽至 `min(calc(100cqi - 5rem), calc(var(--prose-max-width) + 10rem))`；
  - **Edit / Read / Clip / Outline / Public Share 全部套用 `DocumentCanvasFrame`**，切换读写 0px CLS；
  - 文末只留 1 行极静默折叠胶囊「关联与反链 (N)」。
- **Zone 4 · 外侧独立批注轨 ↔ 正交 4-Tab Inspector**：
  - **3 轨 CSS Grid**：容器 `≥ 72rem`（`1152px`）且右栏/分屏关闭、非 `full` 模式时，启用 `minmax(2rem, 1fr) minmax(0, var(--doc-measure)) minmax(18rem, 1fr)`，**批注轨挂在正文外侧留白区，1px 不抢正文宽**（同时自动隐藏右侧 TOC 刻度条防重叠）；
  - **卡片默认紧致折叠 + 双向防碰撞**：静息态卡片仅显示色点 + 2 行摘要 + 回复/待办计数（`~76–96px`），点击/聚焦再平滑展开回复框、转待办与派发 Agent；碰撞求解器以激活卡片为锚心允许上方卡片合理上让，失锚批注收纳至顶部可折叠徽章；
  - **中窄屏 / 开右栏零沉底**：`<1152px` 或开右栏/分屏时，行内高亮末尾显示轻计数点（点击原地 Popover），全量行内批注 + 整篇文档讨论统一进入 **Inspector 第 2 Tab「批注与讨论」**（彻底废除桌面端把批注扔到 5,000 字文末！仅 `<768px` 保留底部 Sheet / 折叠抽屉）；
  - **正交 4-Tab Inspector**：`大纲 (TOC)` | `批注与讨论 (N)`（含整篇讨论输入框 + 批量汇总派发 Agent / 导出 Markdown） | `关系 (N)`（反链 + 图谱 + 语义相关） | `动态与信息`（AI 线程 + 版本 Diff + 附件与分享链接 + 字数/版本统计）。

### 5.2 Tag 视觉与交互终版规范（已锁定）
- **`packages/ui/src/primitives/tag-pill.tsx`**：
  - 默认 `tone = "tinted"`（替代死灰 `"neutral"`），形态从 `rounded-sm` 升级为 `rounded-full`（或 `rounded-md`），应用 `SEMANTIC_PALETTE` 的 `8–10% OKLCH` 低饱和底色 + `18–22%` 细描边 + 前置 `TagCon` 微图标/语义色点；
  - 读取 `workspace_tags` 自定义配色（未指定时保留确定性哈希配色），在 `accentPreset === "mono"` 时自动切换为克制 Linear 风格（微灰透明底 + 1px 细描边 + 6px 彩色语义圆点）；
  - 支持 `parent/child` 层级标签的浅色 `/` 视觉分隔；
  - 去除 `InlineTagPillEditor.tsx:117` 外层硬套的平灰底盒，升级为带**工作区已有标签实时联想（来自 `GET /api/v1/tags`）、色点预览、频次、键盘上下选与新建**的 Combo Picker。

### 5.3 新建内容弹窗（UnifiedCreationComposer）：通用附件一等化 + 编排微动效
- **通用附件**：
  - `PaperclipIcon` 提到芯片栏一级位置（与语音并排，带已挂附件计数微标）；
  - 删除 `accept="image/*"` 与 `.filter((f) => f.type.startsWith("image/"))`，支持图片、PDF、Markdown/TXT、音频、Office/压缩包全类型选择、整窗拖放与剪贴板粘贴；
  - 新增 **`ComposerAttachmentTray`**（图片缩略图支持“插入正文”或仅作附件；非图片显示类型图标、文件名、体积与进度；单 PDF 空正文时提示一键「以 PDF 精读文档导入」），提交后通过 `PATCH /api/v1/attachments/:id` 原子绑定到新建文档。
- **合规编排微动效（100% 过 `bun run check:motion`）**：
  - 新增共享 `<AnimatedCollapse open={boolean}>`（纯 CSS `grid-template-rows: 0fr → 1fr` + `opacity`，`--duration-quick` + `--ease-smooth-out`，自动服从 `prefers-reduced-motion` / `reduced-pulse`），平滑包裹标题行、标签/URL 展开行、语音条、附件托盘、草稿保护条与剪藏横幅；
  - `QuickCaptureModeTabs` 增加滑动胶囊指示器（`transform` 过渡 `--duration-fast`）；
  - `Create more` 连续创建成功时内容区做 `120ms` 轻上浮淡出 → 重置 → 焦点回标题，提交按钮短暂呈现 `✓ 已创建` 确认态。

---

## 6. 工作区设置 10 页 + 个人偏好 4 页：统一视觉语法逐页重构

### 6.1 统一设置视觉语法（全 14 页 0 例外）
- 升级 `packages/ui/src/composites/SettingRow.tsx`：`SettingsGroup` 新增头部右对齐 `action` 插槽；新增 `SettingsDisclosure`（支持设置搜索命中内部 `data-setting-id` 时自动展开并声明式滚动高亮，彻底删除 `SettingsLayout.tsx` 的 80 行 `MutationObserver + rAF + setTimeout` 轮询黑魔法！）。
- **Track A 个人偏好弹窗（4 页）**：宽度微调至 `780px`，移除顶栏重复小标题释放 `44px` 高度；下拉宽统一 `min-w-44` 消灭 `Classic Flush (无框平...` 截断；阅读宽度文案更新为 `专注 672px / 标准 768px / 宽幅 960px / 全宽`。
- **Track B 工作区设置（10 页全拆 `<OldPage embedded />` 硬拼，统一重写）**：
  1. **`workspace`（工作区与成员）**：修复单人模式成员行空姓名（补头像 + 默认「工作区所有者」显示）；邀请区收紧为紧凑单行表单 + 单行空态。
  2. **`spaces`（空间管理）**：标题中文化；slug/文档数/默认类型等宽对齐；行尾 `···` 收纳编辑/Schema/归档；已归档放底部 `SettingsDisclosure`。
  3. **`tags-templates`（标签与模板）**：上半区改用 `GET /api/v1/tags`，移除 29 个标签后外露的 `···` 噪点，加顶部搜索+排序+色点预览，点击/右键弹出治理与自定义色弹窗（走服务端单事务 API）；下半区用 `SettingsGroup title="文档模板" action={<Button>+ 新建模板</Button>}` 收紧模板为单行摘要，去掉悬空黑按钮与占屏代码框。
  4. **`publishing`（分享与公开站点）**：**彻底删除下方重复渲染同一批链接的红框 `DangerZone`**，统一行尾「复制链接 + `···`（打开 / 撤销确认）」；公开站点使用同构 `SettingsGroup(action)`。
  5. **`ai`（AI 与语义检索）**：中文标题清洗；AI 改写首行即时 Switch，关闭时平滑折叠网关大表单；向量模型仅选外部端点时展开端点字段；索引分块诊断折入 `SettingsDisclosure`。
  6. **`integrations`（AI 接入与采集）**：彻底拆掉 `<ConnectAiPage embedded />` 套壳！重组为 4 个同构 `SettingsGroup`（MCP 客户端接入 + **2×2 宽适权限角色卡**防折字 / Clipper 与桥接 / ContextPack / 外部采集源 RSS·Webhook·音频）。
  7. **`tokens-scope`（令牌与权限边界）**：全迁 `SettingsGroup(action)`（清理手写卡片与裸 `<h2>`）；`Project Scope Rules` 中文化为「目录作用域规则」；路径匹配测试器改为标准 `SettingsDisclosure`。
  8. **`sync`（离线同步与镜像）**：主屏撤掉开发者黑框日志与双标题！仅保留人类可读单行同步状态（「已同步 · 刚刚 · 0 待推送」）+ 主按钮「立即同步」+ `···`（校验/逃生包）+ 持久化配额条 + 本地 Markdown 镜像；UUID、Epoch/Seq、50 条原始日志全收进底部 `SettingsDisclosure`（有死信/冲突时主动浮出警示行）。
  9. **`storage-data`（存储与数据迁移）**：容量分段条与清理收为一精简组；导出 ZIP 与外部导入改为轻量动作行 + 分步导入弹窗（不再常驻铺开 400px 大表单）；本地到远端迁移向导折入 `SettingsDisclosure`。
  10. **`security-audit`（安全与写入账本）**：彻底拆掉双页拼装与 2 处悬空刷新条！Group 1 仅显示安全态势摘要，Origin/CSP 纵深明细折入 `SettingsDisclosure`；Group 2 分组头整合 `写入账本 | 审计明细` 与「复制摘要 / 刷新」，筛选条改弹性布局零截断，默认过滤只读 `sync/pull` 轮询噪声。

---

## 7. 代码质量排毒、编辑器减重与跨端闭环

1. **深度模块收敛（治本 + 全绿 `check:health:strict`）**：
   - `Library / Tasks / Inbox / SpaceHub` 全迁入基于 `packages/core/src/filter-rules.ts` 的 `useViewFilterController`（净删 **~1,400 行**重复状态机与竞态 ref）；
   - `QuickCapture` 从 18 个碎片 + 60-field 扁平投影收拢为 **7–8 个高内聚深度模块 + 3-Slice Context（`draft / attachments / actions`）**，取消打开弹窗即拉全量文档；
   - `DocumentArticleEditStageProps`（60+ props）与 `MarginaliaHighlightCardProps`（46 props）收敛为 4 组结构化对象 + `MarginaliaContext`；
   - `SettingsLayout` 改声明式 `registerAnchor + registerDisclosure`（删除 80 行 `MutationObserver` 轮询）；`CommandPalette` 改显式 `inputRef`（删除 `querySelector`）；
   - 顺手拆解 `packages/editor` 两大历史热点：`useArticleEditorController.ts`（15 hooks → 3 域 hook）与 `useComposerEditor.ts`（442L → 组合子模块），清理本轮相关 `check:knip` dead exports。
2. **全站简体中文术语拉齐（`packages/i18n`，`zh-CN` / `en-US` 100% 键对称）**：
   - 主侧栏：`收件箱` / `今日` / `待办` / `知识库` / `更多（AI 线程 · 关系图谱）`（`⌘K` 保留全部英文搜索别名）；
   - 设置页全量清除 `Spaces / SYNCENGINE / Project Scope Rules / Embedding Provider / Classic Flush` 截断与混排。
3. **跨端与文档严格同步（`DEVELOPMENT-STANDARDS.md` §5）**：
   - `apps/mobile`：适配 `workspace_tag` / `anchorKind` / `sourceDocId` / `icon` / `docStatus` 与新筛选 AST、中文术语、偏好同步，重建 `mobile-editor` 并执行 `bun run --cwd apps/mobile sync:web-dist` + `check:artifacts --strict-freshness` + Android 实机/单测冒烟；
   - `apps/desktop`：验证 Markdown 镜像与本地到远端迁移在重构设置页下 100% 正常；
   - `apps/clipper`：验证共享 `@inkade/ui`、`@inkade/i18n` 与 `verify-bundles.ts` 体积与对称门禁；
   - 同步更新 `docs/UX-DESIGN-SYSTEM.md`、`docs/ARCHITECTURE.md`、`docs/CODE-HYGIENE-LIVING-SPEC.md`、`docs/MOBILE-ARCHITECTURE.md`。

---

## 8. 分 Wave 并发实施排期与零冲突文件所有权（Wave 0 → Wave 5）

> **隔离启动**：基于 `main @ b240f197` 创建独立 worktree `feat/first-principles-convergence`，先落盘 `docs/FIRST-PRINCIPLES-CONVERGENCE-PLAN.md`，再按以下 6 个 Wave 顺序推进（同 Wave 内各 Worker 文件边界 100% 互斥，按 `pstack-models` 路由并发执行）。

### Wave 0 · 地基契约、迁移 `0009`、后端 API 与共享原语（串行）
- **文件范围**：
  - `packages/db/{drizzle/0009_first_principles_foundations.sql,src/schema/sqlite/*,src/migrations-inline.ts,src/repositories/**}`
  - `packages/core/src/{filter-rules.ts,types/highlights.ts,types/document.ts,types/saved-view.ts,types/sync.ts,types/tag.ts,frontmatter.ts,mcp/tools/*}`
  - `packages/sync-engine/src/**` + `apps/server/src/{routes/v1/{attachments,tags,tasks,spaces,inbox}.ts,services/{attachment,tag,highlight,task,space,inbox,sync}/**}` + `packages/sdk/src/**`
  - `packages/ui/src/{theme/tokens.css,theme/prose.css,primitives/tag-pill.tsx,primitives/animated-collapse.tsx,composites/SettingRow.tsx,composites/InlineCallout.tsx}`
  - `packages/i18n/src/locales/{zh-CN,en-US}/**`
  - `apps/web/src/lib/session-connectivity-store.ts` + `apps/web/src/features/shell/{GlobalStatusBannerHost.tsx,use-view-filter-controller.ts}`
- **退出门禁**：`migrations-inline.test.ts` + `check:mcp-ssot` + `check:i18n` + `check:motion` + `check:static` + 后端权限矩阵/单测 + `bun run test:mutation -- --mutate <changed server/core/db>` 全绿。

### Wave 1 · 认证连接状态机、双引擎文档画布与核心三件套 + 架构排毒（4 路并发，严格零文件冲突）
- **Worker 1A（文档四域 + `DocumentCanvasFrame` + 批注三层防挤压 + 编辑器减重）**：
  - 所有权：`apps/web/src/features/docs/**`、`packages/editor/src/core/{Marginalia*,marginalia-*,useMarginalia*}`、`packages/editor/src/reader/ArticleReader.tsx`、`packages/editor/src/article/article-editor/useArticleEditorController.ts`。
  - 交付：4 域零重复文档页（原地前 3–4 项无边框属性表、附件胶囊、可选图标/状态、正交 4-Tab Inspector 含「批注与讨论」+ 整篇讨论）+ `DocumentCanvasFrame`（Edit/Read/Clip/Share 共享 768px 宽与外侧独立批注轨）+ 卡片折叠与双向碰撞 + `useArticleEditorController` 拆解。
- **Worker 1B（UnifiedCreationComposer 通用附件 + 编排动效 + 深度模块整合）**：
  - 所有权：`apps/web/src/components/QuickCapture*`、`apps/web/src/components/quick-capture/**`、`apps/web/src/components/useQuickCapture*.ts`、`apps/web/src/features/capture/**`、`packages/editor/src/composer/useComposerEditor.ts`。
  - 交付：一级通用附件按钮 + 全类型文件 + `ComposerAttachmentTray` + 原子绑定 + `<AnimatedCollapse>` & Tab 滑块 & `Create more` 反馈 + 18 文件收拢为 7–8 深度模块 + 去除打开全拉文档 + `useComposerEditor` 减重。
- **Worker 1C（单源筛选接入 + 命令式 DOM 补丁清除）**：
  - 所有权：`apps/web/src/features/library/*filter*`、`apps/web/src/features/tasks/*filter*`、`apps/web/src/features/inbox/*filter*`、`apps/web/src/components/command-palette/**`、`apps/web/src/pages/settings/{SettingsLayout,settings-search-context}.*`。
  - 交付：三大视图切换至 `useViewFilterController` 净删千行重复代码；声明式 `registerAnchor + registerDisclosure` 替换 `MutationObserver` 轮询；`CommandPalette` 清理 `querySelector`。
- **Worker 1D（全局连接/认证单通道接入 + 暗色告警校准）**：
  - 所有权：`apps/web/src/components/AuthGate.tsx`、`apps/web/src/components/auth/**`、`apps/web/src/components/AppShell.tsx`、`apps/web/src/features/sync/{WebSyncProvider,WorkspaceSyncOverlays,SyncGuardBanners}.tsx`。
  - 交付：接入 `SessionConnectivityStore` + 原地重登 Modal + `GlobalStatusBannerHost` 保证全站顶部最多 1 条横幅，零矛盾报错。

### Wave 2 · 工作区设置 10 页 + 偏好弹窗 4 页逐页重构（2 路并发）
- **Worker 2A（Track A 4 页 + Track B 前 5 页 + 路由防孤岛）**：
  - 所有权：`apps/web/src/pages/SettingsPage.tsx`、`apps/web/src/components/SettingsModal.tsx`、`apps/web/src/pages/settings/{Personal*,Appearance,Account*,Workspace*,Spaces,TagsTemplates,Templates,ShareLinks,Intelligence,AiGateway*,Embedding*,RagIndex*}*`、`tags/**`、`templates/**`、`share-links/**`。
- **Worker 2B（Track B 后 5 页）**：
  - 所有权：`apps/web/src/pages/settings/{Integrations,TokensAndScope,SyncAndMirror,OfflineSync,StorageAndData,Storage,SecurityAndAudit,Security,AuditLogs,Backup*}*`、`offline-sync/**`、`scope-rules/**`、`tokens/**`、`storage/**`、`audit-logs/**`、`backup/**`、`apps/web/src/pages/ConnectAiPage.tsx`。

### Wave 3 · 四元实体互联模型落地（2 路并发）
- **Worker 3A（Space Hub + 文档待办联动 + Side Peek）**：
  - 所有权：`apps/web/src/features/spaces/**`、`apps/web/src/router.tsx`、`apps/web/src/features/shell/SidePeek*`、`apps/web/src/features/docs/DocumentTasksPopover.tsx`。
- **Worker 3B（批注转待办 + 写作期相关笔记浮现 + 双链富预览 + Inbox 聚合流 + 任务子任务）**：
  - 所有权：`packages/editor/src/article/node-views/`（双链 Hover Preview）、`apps/web/src/features/tasks/TaskDetailDrawer.tsx`、`apps/web/src/features/inbox/{useInboxSources,inbox-engine}*`、`apps/web/src/features/daily/DailyOutlineView.tsx`。

### Wave 4 · 跨端同步 + 文档对齐
- 同步 `apps/mobile`（RN 新字段/术语/筛选/偏好 + `build:mobile-editor` + `sync:web-dist`）、`apps/desktop`、`apps/clipper`（`verify-bundles.ts`）、更新 `docs/{UX-DESIGN-SYSTEM,ARCHITECTURE,CODE-HYGIENE-LIVING-SPEC,MOBILE-ARCHITECTURE}.md`。

### Wave 5 · 全仓硬门禁 + 端到端长链路 & 大库压测 + 实机多视口终验
1. **静态与单元门禁**：`check:static`（11/11）+ `check:motion` + `lint`（无缓存）+ `typecheck` + `test`（全量）+ `test:mutation` + `check:artifacts --strict-freshness`；
2. **E2E 与大库压测**：全量 `bun run test:e2e`（含 `e2e/first-principles-workflow.spec.ts` 全链路闭环 + 401 单横幅压测 + 500 文档 / 150 标签 / 25 批注大库压测 + 10 套皮肤 WCAG AA 门禁）；
3. **真实浏览器 4 视口目视终审**：`1440×900`、`1280×800`、`1024×768`、`390×844` 逐图验收文档四域与 768px 宽表、外侧批注与窄屏批注 Tab、柔和语义 Tag、新建弹窗通用附件与动效、工作区设置 10 页、Space Hub 三 Tab 与暗色 401 单横幅，确保 **0 P0 / 0 P1 / 0 console error** 后合入 `main`。
