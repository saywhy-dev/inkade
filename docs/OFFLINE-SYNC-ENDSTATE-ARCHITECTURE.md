# Inkade 终态离线存储、编辑与多端同步架构蓝图

> **文档状态**：`ENDSTATE_ARCHITECTURE_V2.1_FINAL`（已历经 2 轮共 6 路独立 Subagent 红队对抗收敛，并已对齐最新基线 `main @ 93ab0942`）  
> **配套实施计划与协议 RFC**：[`docs/OFFLINE-SYNC-EXECUTION-PLAN.md`](./OFFLINE-SYNC-EXECUTION-PLAN.md)  
> **关联架构与战略基线**：[`docs/ARCHITECTURE.md`](./ARCHITECTURE.md) · [`docs/PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md`](./PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md) · [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md) · [`docs/MOBILE-ARCHITECTURE.md`](./MOBILE-ARCHITECTURE.md)  
> **核心工程原则**：**不做会被推翻的短期过渡垫片（Zero Throwaway Shims）**，直接锚定终态产品现象与终态数据/协议架构，按模块化垂直切片一次性建成。

---

## 1. 背景：仓库现状体检、开源项目深潜与社区共识

### 1.1 Inkade 当前离线能力全端实测审计（2026-12-06 基线）

对当前仓库 `main` 分支全端源码核查表明：**Inkade 目前仅打通了「离线新建 / 速记捕获 + 连线自动补发」（Offline Capture），尚未打通「已有文档的离线浏览、离线编辑、本地搜索与连线收敛」**；同时底层 SDK 与服务端存在多套未接线或分散的离线实现：

| 端 / 模块 | 离线读 | 离线写 | 连线同步 | 源码实证与现存断层 |
| :--- | :--- | :--- | :--- | :--- |
| **Web 极速捕获 (`/quick-capture`)** | 仅缓存 Space 列表 | 支持 | 自动重放 | `apps/web/vite.config.ts` Workbox 预缓存壳 + `apps/web/src/features/capture/quick-capture-offline.ts` `localStorage` 队列；已有真实 CDP `setOffline` E2E（`e2e/realtime-offline-auth-journeys.spec.ts`）。 |
| **Web 新建草稿 (`/docs/new`)** | 仅当前草稿 | 支持 | 自动重放 | `apps/web/src/features/shell/new-doc-draft.ts` + `useDocumentLocalDraftLifecycle.ts` 写 `localStorage` 并入 `create_document` 队列，`useAppShellPlatformSync.ts` 在 `online` 事件重放。 |
| **Web 已有文章 / 剪藏编辑** | **不支持** | **弱网丢稿风险** | **无自动补发** | `apps/web/src/App.tsx` 中 `QueryClient` 纯内存无持久化；`useDocumentDraftAndAutosave.ts` 与 `useDocumentSaveAndOutlineMutations.ts` 在 PATCH 失败时仅将状态标为 `unsaved`，改动留在 React 内存，刷新或崩溃即丢。 |
| **Web 已有大纲 / Daily / 任务** | **不支持** | **不支持** | **不支持** | `useOutlineSyncCoordinator.ts` 与 `useTaskDraftAutosave.ts` 直调后端 API，断网直接报错或回滚。 |
| **Desktop (`apps/desktop`)** | 依赖 Server 位置 | 同 Web | 同 Web | Tauri v2 薄壳（`apps/desktop/src-tauri/src/lib.rs`），未内嵌 Server sidecar；连本机 `127.0.0.1:3456` 天然离线，连 VPS/NAS 断网即不可用。 |
| **Mobile (`apps/mobile`)** | **不支持** | 仅原生快记 | SQLite 自动重放 | 原生快记用 Expo SQLite 队列与死信桶（`sqlite-offline-backend.ts` / `offline-sync-controller.ts`）；主工作区 WebView 直连远程 URL，断网直接弹出 `WebUnavailableOverlay.tsx` 遮罩。 |
| **Clipper (`apps/clipper`)** | 不适用 | 支持 | 队列 + 死信 | 自建独立 `chrome.storage` 互斥离线队列（`apps/clipper/src/core/offline-queue.ts`）与 `OfflineDeadLetterCard.tsx`，未与 Web/SDK 统一协议。 |
| **SDK / Server 未接线资产** | 接口已写未接 | 引擎已写未接 | **双真相源断层** | `packages/sdk/src/offline-queue.ts`（含 `update_document` / `batch_outline` / 409 冲突预览）、`IndexedDbOfflineCacheBackend`、`YjsDocumentSyncClient` 在 `apps/web` 中均为 **0 处调用**；`apps/server/src/realtime/yjs-room-store.ts` 仅落盘 `document_yjs_states` 表，**从未投影回写** `documents.content_markdown`、`outline_nodes`、`search_fts` 与 `document_revisions`；`OfflineSyncSettings.tsx` 统计永远为 0 的 `inkade-yjs:` 库。 |

### 1.2 开源笔记项目与行业同步流派实证横评（2024–2026）

经过对 **Linear (LSE)、Replicache / Zero / PowerSync、Notion (2025.8→2026)、TriliumNext、Joplin、SiYuan、Notesnook、Standard Notes、SilverBullet、AppFlowy、Obsidian、AFFiNE、Anytype** 以及 2024–2026 社区（Reddit `r/selfhosted` / `r/PKMS` / `r/LocalFirst`、HN、V2EX、GitHub Issues）的深度调研，提炼出以下硬核工程规律：

| 维度 / 项目 | 最值得借鉴的成熟机制 | 真实生产踩过的致命坑（Inkade 必须避开） |
| :--- | :--- | :--- |
| **Linear (LSE) & Replicache** | 客户端本地库充当主读层（0ms 交互）；单调 `sync_seq` 增量流；**CVR (Client View Record)** 在权限收窄/吊销时精准下发 `del`；本地 Outbox + 类 Git **Rebase**。 | Zero / PowerSync 强绑 **Postgres WAL 逻辑复制**（打破零依赖单文件 SQLite）；Replicache 已转向维护模式转向 Zero（仅学协议思想，不引旧包）。 |
| **Trilium / TriliumNext** | `entity_changes` + `maxEntityChangeId` 增量推拉；**按分片聚合 `content_hash`（Sector Hash Check）** 发现漂移仅重拉异常分片；内容寻址 `blobs` 去重。 | 版本号硬锁死同步；双端独立建库（不同 `sync_seed`）迁云直接 `Error 400` 无法合并；高频删建致变更日志风暴；反代断 WS 挂死同步。 |
| **Joplin & Standard Notes & Notesnook** | Joplin：`/delta` 压缩同实体短时高频变更；附件元信息与二进制解耦并维护 `fetchStatus`（`idle/downloading/cached/failed`）。<br>Standard Notes：严分 `sync_token`（全局水位）与 `cursor_token`（分页游标）；冲突支持 `duplicate_of` 副本。<br>Notesnook v3：**Merge-Conflict-Tolerant Sync**（单篇冲突绝不堵队列）。 | Joplin：移动端切后台被杀导致“有元数据无 Blob”或死循环卡 `Fetching resources`、残留锁致 HTTP 423 死锁、缺明文排障日志。<br>SN：混用 `sync_token`/`cursor_token` 或时钟偏移致**冲突副本雪崩**。<br>Notesnook v3：浏览器 `wa-sqlite`+OPFS 遇多标签句柄死锁与崩溃后 WAL 损坏。 |
| **SiYuan & SilverBullet & Obsidian** | SiYuan：本地派生 FTS5 索引永不同步；`refs/latest` 无变更快路径。<br>SilverBullet：全库文本 IndexedDB 离线 PWA + 离线秒搜。<br>Notion (2025.8)：极度务实的离线边界（AI/权限/动态嵌入离线诚实禁用）。 | SiYuan：活跃输入时 `Sync Perception`（#19713）误触发拉取制造冲突；全量 `.assets` 撑爆手机。<br>SilverBullet v2：把同步放 SW 导致**离线冷启动依赖调服务端算 IDB 库名死锁**、SW 僵尸态清库失效、强关标签覆盖内容。<br>Obsidian：移动端 5 万文件监听卡顿与“移动端同步税”。 |
| **社区五大劝退死罪（Reddit / HN / V2EX 共识）** | **高口碑共识**：瞬开 + 全库文本默认离线 + 零手动勾选；冲突绝不静默覆盖且随时能一键导出纯 Markdown 逃生舱；异常有明文日志可单条干预。 | ① **静默丢稿**（LWW 覆盖、防抖过长丢尾字、PWA 自动刷新杀编辑现场）；② **冲突轰炸**（满屏 `.sync-conflict` 或注入 `<<<<<<<` 崩解析器）；③ **假离线**（忘提前手选即白屏、数据库限 50 行）；④ **黑盒卡死**（Lie-Fi 无限转圈无排障日志）；⑤ **主线程冻结**。 |

### 1.3 开源组件「复用 vs 自研」选型裁决（严守 MIT / Apache-2.0 红线）

| 能力域 | 选型结论 | 准确许可 | 决策理由与排雷结论 |
| :--- | :--- | :--- | :--- |
| **同步协议与状态机** | **自研 `@inkade/sync-engine`** | MIT | 2026 年无任何宽松开源同步引擎同时支持单 SQLite + Server-Enforced Scope SQL 下推 + MCP 并发审计。**Triplit (AGPL-3.0) 禁选**；**RxDB** 生产级存储均为收费闭源 `rxdb-premium`；**LiveStore / Evolu** 强绑 OPFS+COOP/COEP 击穿 Embed/Sandbox；**Jazz / TinyBase** 偏向 CRDT 体系阻抗过大。 |
| **浏览器存储封装** | **复用 `Dexie.js`**（仅核心，严禁 Dexie Cloud） | Apache-2.0 (~25KB gz) | 替代裸 `idb` 样板，自带强类型复合索引、事务管理、跨 Tab `liveQuery` 与 `versionchange` 钩子；物理建两个独立库（`inkade_outbox` + `inkade_replica`）彻底防损坏连坐。 |
| **Markdown 3-Way Merge** | **复用 `node-diff3` + 现仓 `remark` AST 门禁** | MIT (~4KB gz) | 实查现仓 `diff` v9 已移除 `merge()`；`diff-match-patch` 仅 2-way 模糊补丁。采用 `node-diff3` (`excludeFalseConflicts: true`) + 基于现仓 `remark-parse` 与 `extractTypedFenceBlocks` 的**结构安全门禁**（破损即降级为冲突）。 |
| **20k 本地全文检索** | **Web/Desktop 复用 `minisearch`（混合分词）；Mobile 直用原生 `expo-sqlite` FTS5** | MIT (~7KB gz) | 实查现仓 `packages/core/src/cjk.ts` 全量吐出 Unigram+Bigram，20k 篇配 `@orama/orama` 会爆至 100MB+ 内存；`flexsearch` v0.8 IDB 适配器有失步坑。Web 端改用 `minisearch`（不存正文、驼峰/下划线拆分 + `Intl.Segmenter` + CJK `>=3` 字词补重叠 2-gram + 无 `Segmenter` 降级 CJK 2-gram 滑窗）；Mobile 直接桥接原生 SQLite FTS5。 |
| **确定性 ID 与跨端哈希** | **复用 `ulidx` + `@noble/hashes`**（纯 JS SHA-256 / xxHash） | MIT (<4KB) | iOS 自定义 Scheme WebView 中 `isSecureContext === false` 导致 `crypto.subtle` 为 `undefined`，采用纯 JS `@noble/hashes`（或桥接 `expo-crypto`）实现零安全上下文依赖的 SHA-256；Mobile 确认 `expo-crypto` 支撑 `ulidx` 随机熵源。 |
| **Mobile 离线静态壳与附件代理** | **Expo Native Module 封装 iOS `WKURLSchemeHandler` + Android `WebViewAssetLoader`（仅 `GET/HEAD`）+ 原生 HTTP 桥接（全部 API 写/同步）** | 平台原生 / MIT | 彻底解决 `react-native-webview` 无公开拦截 prop、iOS `httpBodyStream` POST 丢体、Android `WebResourceRequest` 无法读 POST Body、`SameSite`/CORS 与 `sandbox-host.ts` 403 问题。 |

---

## 2. 终态产品现象与 UX 验收标准（End-State Observable Phenomena）

终态交付时，用户感受到的不是一个“离线模式开关”，而是一个**无论有网没网、本机还是远端，永远瞬开、永远不丢稿、永远可预期**的知识中枢：

1. **0ms 本地首屏渲染（Zero-Spinner Read）**：冷启动从极轻 `lastActiveNamespace` 立即打开本地库（绝不先等 `whoami`！），点击任意 Space、Daily、文章、大纲、任务、划线、SavedView 均以 0ms 从本地持久库渲染，后台静默增量对账。
2. **本地毫秒落盘与零丢稿**：编辑器本地写 `outbox_vault` 与网络 Push 彻底解耦——**停顿 `<=250ms` 及 `visibilitychange`/`pagehide` 立即持久化到独立 Strict Outbox 库**；PWA 升级切为安全提示换代（绝不在复网瞬间强刷打断写稿！）；Lie-Fi 假在线 8s 超时熔断，绝不无限转圈。
3. **全库文本离线可读、可编、可搜**：个人/小团队 500–20,000 篇文档的文本与结构默认后台全量增量同步到本地，**零手动勾选**；断网时支持全库任意切换翻阅、写 Daily、勾选/排期 Markdown 与大纲任务、做划线，以及 `Cmd+K` 全局中英/代码词法秒搜与 `[[双链]]` 补全（`<20ms`）。
4. **离线完整创作闭环（Zero Temp-ID & Zero Cross-Device Daily Collision）**：在飞机上新建 Space → 建文档/打开今日 Daily → 写长文/建 20 个大纲节点/贴本地图片/划批注/打 `[[双链]]` → 强杀重开——全程完整可编辑；即便两台离线设备在同一天各自创建了今日 Daily 并渲染模板，连网后服务端通过自然键重定向与确定性模板节点 ID 自动合并入同一篇 Daily，零唯一索引报错、零模板翻倍。
5. **人 + 多设备 + MCP Agent 智能无损收敛（可追溯、可撤回）**：
   - 大纲节点（`nodeId` + `(orderKey, id)` 决胜 + 服务端祖先环检测 + 删除态编辑优先复活）、Markdown 任务（独立 `markdown_task.patch` 语义操作）与元数据（字段级 Patch + 标签集合增删）自动无感收敛，**绝对保护 `AdeThreadBinding.nodeId`**。
   - 长文离线冲突基于 `document_revisions` 自动执行 `node-diff3` + **Markdown AST 结构安全门禁**：仅当无重叠且围栏/表格/Frontmatter/专有块 100% 完好时自动合并落库，同时复核 `document_highlights` 锚点（失配标 `orphaned` 进边栏游离区绝不错贴他段）；凡含 Agent 改动或多段自动合并，文档顶部常驻**持久「自动合并回顾条」**（支持查看 Diff 与**一键撤回**合并前双版本）；真冲突或结构存疑则转交冲突抽屉（桌面并排 Diff，390px 移动端堆叠逐块切选 + 一键 `duplicateOf` 另存副本），且**单文档冲突绝不阻塞其他文档同步**。
6. **三端一致的附件分层离线（Markdown 零改写 + 半态自愈）**：离线贴图/录音生成确定性 `att_<ulid>` 与规范路径 `/api/v1/attachments/att_<ulid>/download`，三端分别经平台级 `AttachmentResolver` 离线秒显；连网自动先建文档再传 Blob，若中途断网导致他端暂时 404，服务端下发 `X-Inkade-Attachment-Status: uploading` 让前端渲染“上传中”占位并在收到 `attachment_meta put` 后热重载，绝不永久破图；无引用孤儿 Blob 经 24h 宽限期 Mark-and-Sweep 清理，不破坏编辑撤销栈。
7. **静默克制的同步可观测性与明文排障**：平时零红绿点噪音；仅在离线/同步中/有冲突时柔和浮现状态胶囊；设置页 `OfflineSyncSettings` 展示存储分桶、**最近 50 条同步事件明文日志（状态码/耗时/错误）**、死信单条「导出/重试/跳过」、孤儿缓存清理及一键导出未同步 `.md/.zip` 逃生包。
8. **诚实的在线边界与分层认证安全**：云端 AI Ask、云端语音转写、外部网页抓取、回收站恢复、MCP 外部唤醒、Token 权限与公开站点管理在离线时优雅标示“待联网”；严格区分 `401 SESSION_EXPIRED`（暂停同步、保本地库、重登无缝续传）与 `401 TOKEN_REVOKED`（立即清盘只读文本、索引与命名空间附件缓存，隔离未发草稿仅允逃生导出）；第三方嵌入 `?embed=1` 默认纯内存零落盘。

---

## 3. 核心架构裁决记录（ADR-SYNC-001 ~ ADR-SYNC-003）

### ADR-SYNC-001：采用「Server-Authoritative Sync Engine」，绝不做纯客户端 CRDT 主库
- **决策**：建立统一 `@inkade/sync-engine` 客户端内核与服务端 `/api/v1/sync/{push,pull,checksums,blobs}` + `sync_changelog`（下沉至 `@inkade/db` SQLite Repo 同事务原子写入并覆盖压缩）协议；服务端 SQLite 保持唯一权威真相源。
- **理由**：100% 保持零外部依赖单容器部署、Server-Enforced Scope SQL 下推、双引擎与 MCP 同源审计回滚，彻底规避 CRDT ↔ Markdown/SQL/FTS5 双真相源灾难。

### ADR-SYNC-002（裁决点 1）：多人协作定位与现有半接线 `YjsSyncHub` 的终态处置
- **产品定位裁决**：Inkade 长期锚定 **「极致单人多端 + 人与多 AI Agent（MCP）并发协同 + 轻量小团队异步共享（Space 权限隔离、批注审阅、可回滚审计、轻量在线编辑提示）」**；不将 Google Docs 式多人同一秒同改一行并互看光标跳动列为当前/中期主轴。
- **现存 `YjsSyncHub` 处置**：当前代码库中的 `apps/server/src/realtime/yjs-*`、`document_yjs_states`、`packages/sdk/src/yjs-sync-client.ts`、`packages/editor/src/core/yjs-prosemirror.ts`、`y-indexeddb` 及 `yjsOfflineEnabled` 偏好项属于**未接线且未投影 Markdown/FTS5 的半成品僵尸资产**。M1 先收紧其路由正则防止劫持 `/api/v1/sync/*`；待 M1–M4 新同步引擎通过全量混沌验证后，于 **M5 一次性彻底清淤下线**（同步更新 Mutation 靶点、Coverage 棘轮与 MCP 覆盖表）。
- **远期扩展门**：若未来团队 SaaS 阶段确需同屏实时光标共编，在 `Inkade Sync Engine` 之上叠加**无独立持久化负担的纯在线 Ephemeral Co-Editing Room**——仅在 ≥2 人同时在线打开同文档时从权威 Markdown 临时建房，空闲即序列化回标准 Markdown Revision 推进 `sync_seq`。

### ADR-SYNC-003（裁决点 2）：Desktop 双模式（远程自托管 + 可选零部署纯本地单机 Sidecar）
- **产品定位裁决**：`apps/desktop`（Tauri v2）原生支持两种一等模式 + 平滑迁移路径：
  1. **Mode A · 零部署纯本地单机模式（Zero-Setup Local Standalone）**：内嵌 `bun build --compile` 编译的单文件 `apps/server` Sidecar，双击即用（0 Docker / 0 账号 / 0 VPS），数据落 OS 标准 AppData 目录，**开箱自带完整 SQLite WAL、FTS5、Orama 语义检索与本机 MCP Server**（写 `~/.config/inkade/local-server.json` `0600` 供 `inkade mcp` 自动发现）；绑定 **`127.0.0.1:3456`（端口被占用时优雅回退 `127.0.0.1:0`）**，使浏览器 Clipper 扩展现有的并发本地探测（`probeLocalInkadeServers`）可直接发现本机 Sidecar 并走标准配对签发 Scoped Bearer Token，同时 Desktop WebView 通过环境变量注入的 256-bit `INKADE_SIDECAR_SECRET` 鉴权（防本机普通网页 CSRF/SSRF）；配 `<dataDir>/sidecar.lock` OS 独占锁 + `INKADE_SANDBOX_SAME_SITE=true`（绕过 macOS `*.sandbox.localhost` DNS 失效）；停机走 `POST /internal/shutdown` + stdin EOF + Win32 Job Object；内置**云盘同步路径红牌阻断检测** + **预迁移与启动 `VACUUM INTO` 热备（恢复前强制删残留 `-wal`/`-shm` 防二次毁库）** + **可选定时纯 Markdown 逃生镜像**。
  2. **Mode B · 远程自托管模式（Remote Server Mode）**：不启动本地 Sidecar，WebView 连远端 VPS/NAS 并运行完整 `@inkade/sync-engine`（Tauri WebView 免受 Safari ITP 7 天清库限制；Windows 保持默认 `http://tauri.localhost` 绝不开 `useHttpsScheme` 防 Mixed Content）。
  3. **Mode C · 平滑升级迁移（Local → Remote）**：明确区分「迁往空白远端工作区」与「合并导入已有远端工作区（重映射 `workspaceId`、ID 冲突重分配与附件断点续传）」，杜绝 Trilium 式 `Error 400`。

---

## 4. 全量 42 张 SQLite 表的同步分层与可见性边界契约

基于 [`packages/db/src/schema/sqlite.ts`](file:///Users/euanguo/Documents/projects/personal/inkade/packages/db/src/schema/sqlite.ts) 全量盘点，锁定精确同步范围（`visibility IN ('user', 'tasks_inbox')`；`trashed_at IS NOT NULL` 统一映射为客户端 `del`，回收站恢复页明示仅在线）：

| 同步层级 | 精确表与聚合粒度 | 同步策略与边界不变量 |
| :--- | :--- | :--- |
| **A 类 · 双向核心同步层（12 张表 → 10 个聚合同步实体）** | `workspaces`、`spaces`、`documents`（**内嵌聚合 `document_tags` 与 `document_triage`**，含 `visibility IN ('user','tasks_inbox')`）、`outline_nodes`、`document_highlights`（含 `anchorStatus: "anchored" \| "orphaned"`）、`highlight_comments`、`document_templates`、`saved_views`、`space_property_schemas`、`user_preferences`（**严格按 `principalKey` 过滤，含最新 `appearance` 跨端外观分区，绝不跨主体下发**） | 全量增量 Pull + Outbox 批量 Push（服务端 SQL Scope Pushdown）；聚合根共分区（`doc:<id>` / `daily:<date>` / `topo:spaces`）+ `dependsOn` 因果序；长文按 `baseVersion` + `node-diff3` + `remark` AST 门禁；独立 `markdown_task.patch` 支撑任务页离线编辑；偏好按 `mergeUserPreferences` 分区合并。 |
| **A' 类 · 客户端派生投影（2 张表，不反向 Push）** | `document_tasks`、`document_links` | Pull 校验 + 客户端离线直接复用 `@inkade/core` 纯函数本地重算；任务页编辑文章内 `- [ ]` 任务统一走 `markdown_task.patch` 语义操作而非覆写整篇；重复任务由服务端权威派生下一期 `taskSpawnedNextNodeId` 后 Pull 回显。 |
| **B 类 · 单向按需缓存层（6 张表）** | `attachments`（元数据全同步 + 二进制 `/download` 分层 LRU）、`document_assets`（**同步时剥离无上限 `extractedPagesJson`**，`annotations_json` 支持按 `annotationId` 元素级合并 + 确定性 `noteNodeId`）、`document_artifacts`（`fallbackMarkdown` 离线可读，超 400KB `htmlSource` 走流式指针）、`ade_thread_bindings`、`calendar_events_cache`（近 60 天）、`context_packs` | 仅新上传附件 Blob 与 PDF 注释支持离线入队，其余只读缓存；客户端收到 `document`/`highlight` `del` 时同步本地级联清除全部子实体。 |
| **C 类 · 纯服务端独占层（~24 张表，严禁下发）** | `api_tokens`、`project_scope_rules`、`audit_logs`、`mutation_batches`、`document_revisions`、`document_chunks`、`chunk_embeddings`、`ai_settings`（含 API Key）、`share_links`、`public_sites`、`rss_feeds`、`ingest_webhooks`、`agent_briefing_jobs/runs`、`thread_wake_events`、`bridge_sessions`、`document_yjs_states`、Better Auth 表 | `document_revisions` 留在服务端充当 3-Way Merge 共同祖先（修复 `wikilink-rebind.ts` `skipRevision: true` 保证 `v1` 祖先准确）；`sync_entity_checksums` 窄表（~18MB）在 SQLite 内为 `POST /sync/checksums` 提供 `<15ms / <1MB RAM` 分桶校验。 |

---

## 5. 全量 20 项深水区风险的确定性工程闭环（两轮 6 路红队汇总）

| 编号 | 等级 | 风险核心描述 | 确定性工程闭环方案 |
| :--- | :---: | :--- | :--- |
| **R1** | 高 | OPFS + SQLite WASM 需 COOP/COEP 击穿 `?embed=1` / `*.sandbox`，且多 Tab 文件锁崩溃 | Web/Desktop 选用 **Dexie.js (Apache-2.0)** + `CacheStorage`（零 COOP/COEP）；Web Locks 选 Leader Tab + `BroadcastChannel` 同步；监听 `pagehide`/`pageshow`/`db.onclose`/`versionchange` 防 `bfcache` 锁死；无痕降级 `MemoryLocalStore`。 |
| **R2** | 高 | Safari / iOS 普通标签页 ITP 7 天强清本地库（`persist()` 无法豁免） | 引导安装独立 PWA / 原生壳；Chromium/PWA 请求 `storage.persist()`；Outbox 非空常驻提醒 + 一键导出未同步 `.md/.zip` 逃生包。 |
| **R3** | 高 | Mobile 远程 WebView 断网白屏 + 自托管热更踩 **Apple 2.5.2/4.7.2** + `WKURLSchemeHandler` POST 丢体 / `isSecureContext=false` 无 `crypto.subtle` + 服务端 `sandbox-host.ts:122` 403 | **砍掉自托管热更**，静态壳随原生发版内置；Expo Native Module 封装 `WKURLSchemeHandler` (`inkade-app://localhost`) + `WebViewAssetLoader` (`https://appassets.androidplatform.net`) **仅拦 `GET/HEAD` 静态壳与附件**；**全部 API 写/同步走原生 HTTP 桥接 (`URLSession`/OkHttp + Keychain Bearer)** 一步绕开 CORS、`Sec-Fetch-Site`、`httpBodyStream` 丢体与 Token 暴露；SHA-256 用纯 JS `@noble/hashes`；原生与 WebView 共享 `expo-sqlite` 双区库与原生 **SQLite FTS5**。 |
| **R4** | 高 | 受限 Token 降权/吊销残留文本与附件 + 离线开库死锁 + 401 误清盘 + Mode C 14 万 ID 爆炸 | 按 `hash(serverInstanceId/Origin + workspaceId + principalId)` 隔离并落盘 `lastActiveNamespace` 0ms 开库；**Mode C 仅上报根容器（`space`/`document`）ID 差集**，本地按 `documentId` 级联删除子实体与命名空间附件缓存 `inkade-att-${ns}`；**401 严格区分 `SESSION_EXPIRED`（暂停重登保本地库）与 `TOKEN_REVOKED`（彻底清盘）**；`?embed=1` 默认纯内存零落盘。 |
| **R5** | 高 | 单 IDB 损坏连坐清光 Outbox + 双库跨库崩溃版本倒退 + `QuotaExceededError` 卡死 | **物理拆为两个独立 IDB 库**：`inkade_outbox_${ns}`（`durability: "strict"`、永不自动清）与 `inkade_replica_${ns}`（独立 `deleteDatabase()` 自愈）；确认顺序强制「先写 `replica`（带 `newVersion >= current.version` 单调守卫）→ 再在 `outbox` 单事务原子 Rebase+删除」；Worker 按 2–5MB 分片写；`QuotaExceededError` 降级链永不阻断 Outbox。 |
| **R6** | 高 | Tauri / iOS WKWebView 不支持 SW + 现仓附件路径为 `/download` + 离线先传 Blob 撞 FK/非 admin 死锁 + 半态 404 坏图 + 孤儿 Blob 误删 | 抽象三端 `AttachmentResolver`（Web SW / Desktop 鉴权 `fetch -> 引用计数 Blob URL` / Mobile 原生拦截）；统一路径 `/api/v1/attachments/:id/download`；先 `document.create`（带 `referencedAttachmentIds`）再传 Blob 解除 FK/权限死锁；半态 404 返回 `X-Inkade-Attachment-Status: uploading` 渲染占位并在 `attachment_meta put` 时热重载；未引用 Blob 经 **24h Mark-and-Sweep 宽限期**回收不伤 `Ctrl+Z`；SW 本地吐出补 `nosniff` + `CSP: sandbox`。 |
| **R7** | 高 | 现仓源码阻断：`YjsSyncHub` 劫持 `/api/v1/sync/*` + `sync_changelog` 挂 SSE 漏记 + `ON DELETE CASCADE` 漏日志 + `sandbox-host.ts` 跨源 403 | M1 收紧 `parseSyncRouteDocumentId` 仅匹配 `doc_` 且仅拦 `GET + Upgrade: websocket`；`sync_changelog` 与 `sync_entity_checksums` 下沉至 `packages/db/src/repositories/sqlite/` 同事务原子写入；硬删同步清子校验行 + 客户端 Mode B/C 统一级联清理；`origin-policy.ts` / `sandbox-host.ts` 放行已验签 Bearer + 受信原生壳 Origin；修复 `SseHub` `sync.poke` 过滤。 |
| **R8** | 高 | **跨分区并发推送撞 FK 死锁** + **双离线设备同日 Daily 唯一索引碰撞与模板翻倍** | 文档全子实体统一**聚合根共分区 `doc:<docId>`**（Daily 归 `daily:<date>`），`space.*` + `space_property_schema.*` 串行归 `topo:spaces`；辅以显式 `dependsOn?: MutationId[]` + 批内分层装箱 `Tier(space→template→doc/daily→child/view)`；Daily/`tasks_inbox`/`space_property_schemas` 按自然键重定向（`status: "redirected"` + `sync_client_id_aliases` 透明重写在途包）；离线 Daily 模板节点用确定性哈希 ID `nod_dtpl_<sha256>` 自动去重。 |
| **R9** | 高 | **单条 >512KB 陷入 0 条死循环/413** + **2,000 篇批量导入霸占 SQLite 写锁引发 8s 超时雪崩** | `document_asset` 同步剥离 `extractedPagesJson`；Pull 保底每页 `>=1` 条，超 `400KB` 单实体返流式指针 `{ oversize: true, contentUrl }`；Push 超 `400KB` 正文先分片（`<=384KB`）幂等传 `POST /api/v1/sync/blobs/:sha256/chunks/:i`；批量导入按 50 篇/事务分块 + 块间 `setImmediate` 让锁，收尾发 1 次 `sync.poke`；`sync_changelog` 对同实体旧行执行**覆盖压缩仅留最大 `sync_seq`**（总量恒定 `O(实体数)`）。 |
| **R10** | 高 | **PWA `controllerchange` 无条件 `reload()` + `skipWaiting` 复网强杀写稿现场** | `vite.config.ts` 切 `registerType: "prompt"` 禁用自动 `skipWaiting`/`clientsClaim`，移除 `main.tsx:25-29` 无条件 `reload()`；仅在零脏草稿/零 `in_flight` 时响应用户触发换代（先 `flushOutboxStrict()` + 关闭 Dexie），保留上版 chunk 缓存 1 周期并捕获 `vite:preloadError`。 |
| **R11** | 中高 | **连续 `A→B→C` Rebase 擦除远端改动 `R`** + Markdown 3-Way 假无冲突毁语法 + 划线锚点漂移 + AI 暗中合稿信任危机 | `OutboxCompactor` **跨 `patch_meta`/`highlight.*`** 强制同分区最多 1 条 `pending` `update_content`（带 `derivedFromMutationId`）；`A=conflict` 时将 `B` 折入 `A` 冲突项并暂停分区；`A=merged` 向活跃编辑器注入非破坏 Rebase（校验 `editorBaseSha256`）；合并采用 `node-diff3` + `remark` AST/专有围栏门禁；合并后复核 `document_highlights` 失配标 `orphaned` 进边栏游离区；自动合并挂**持久回顾条支持一键撤回**；修复 `wikilink-rebind.ts` `skipRevision: true`。 |
| **R12** | 中高 | **任务页离线勾选 Markdown 任务无独立 op 致整文冲突且丢重复任务派生** + 大纲删除态 404 回滚/成环 | 新增独立语义 op **`markdown_task.patch`** 走服务端 `MarkdownTaskEngineAdapter` 权威执行并派生重复任务；大纲 `outline.batch` 实现祖先环检测 + `(orderKey, id)` 决胜 + 删除锚点降级 + `create` 父已删回退文档根 + `delete` 幂等跳过 + `update` 已删节点编辑优先复活。 |
| **R13** | 中高 | Bootstrap 水位线反置漏拉并发修改 + 备份回滚永久失步 + 1C1G VPS 分桶校验 OOM | Mode A 第 1 页前先锁定 `bootstrapStartSeq`，拉完全部分页再追 `sync_seq > bootstrapStartSeq`；`sync_workspace_state` 增 `sync_epoch` 防回滚失步；`POST /sync/checksums` 基于 18MB 窄表 `sync_entity_checksums` 在 SQLite 内走覆盖索引 + Scope Pushdown 算 `COUNT/SUM(hash_hi/lo)`（`<15ms / <1MB RAM` + 15min 冷却）；加 60s + `visibilitychange` 兜底 Pull。 |
| **R14** | 中 | 1.5s 防抖丢尾字 + Lie-Fi 假在线无限转圈 + `minisearch` 驼峰/代码词/中文子串漏召回 | 本地落盘 `<=250ms` + `pagehide` 抢救；网络 Push/Pull 设 8s 首包超时熔断；`minisearch` 覆盖 `tokenize`（驼峰/下划线拆分保原词 + 中英切分 + `Intl.Segmenter` + CJK `>=3` 字词补重叠 2-gram + 降级 CJK 2-gram 滑窗），不存正文。 |
| **R15** | 中 | **Tauri v2 双 CSP 交集缺项 + macOS `*.sandbox.localhost` DNS 必挂 + Windows Mixed Content** | Windows 维持 `http://tauri.localhost` 禁开 `useHttpsScheme`；`index.html` + `tauri.conf.json` 同步补全 `worker-src 'self' blob:`、`media-src 'self' blob: https: http:`；`PdfStudyViewer.tsx` 用 `pdf.worker.min.mjs?url` 静态导入；Desktop Mode A 开 `INKADE_SANDBOX_SAME_SITE=true` 并在 `buildSandboxCspHeader` 纳入原生壳 `frame-ancestors`。 |
| **R16** | 中 | **Desktop Sidecar 暗礁**：`$bunfs` 读不到 `.sql`、Windows 无 `SIGTERM`、双开锁库、`VACUUM INTO` 回滚残留 WAL 二次毁库、云盘毁库、改域名丢草稿 | Drizzle SQL 静态内联；停机走 `POST /internal/shutdown` + stdin EOF + Win32 Job Object；启动抢占 `<dataDir>/sidecar.lock`；迁移前先 `VACUUM INTO` 快照，回滚时**强删残留 `.db-wal`/`.db-shm`**；云盘路径红牌阻断 + 定时纯 Markdown 逃生镜像；macOS 配 JIT entitlements 拆 `arm64`/`x64` + CI `codesign --verify`；`/whoami` 返稳定 `serverInstanceId` 支持改域名迁入旧 Outbox。 |
| **R17** | 低 | 隐性仓库 CI 门禁与半接线 Yjs 遗留 + `apps/web` 编辑器 chunk 断网 `ChunkLoadError` | M1–M5 显式更新 `mcp/coverage.ts`、`run-mutation-tests.ts`、`check-coverage-ratchet.ts`、`check-web-bundle-budget.ts`、`prune-docker-runner-modules.ts` 及 `packages/editor` Yjs 残留；空闲预热 `vendor-tiptap`/`vendor-markdown` 进 CacheFirst 并解除 `main.tsx:17` 子路径 SW 限制。 |

---

## 6. 20,000 篇文档客户端容量与性能校准预算

| 资源维度 | 校准后占用 / 耗时 | 工程保障手段 |
| :--- | :--- | :--- |
| **`inkade_outbox_${ns}`（独立库）** | **<1 MB**（常态为空，2 小时连续写稿经压缩后 <200 KB） | 强制 `durability: "strict"`，250ms 落盘，写入耗时 <3ms。 |
| **`inkade_replica_${ns}`（独立库）** | **~140 MB – 240 MB** | Worker 分片写入（≤2–5MB/事务），单文档读取 <5ms，列表查询 <15ms。 |
| **服务端 `sync_entity_checksums` 窄表** | **~18 MB**（12 万实体零正文） | SQLite 内交换律聚合 `COUNT/SUM(hash_hi/lo)`，1C1G VPS 单次校验 **<15ms / <1MB RAM**。 |
| **Two-Stage Bootstrap 冷启动** | 热集 **<800ms 可交互**；全量 20k 篇 Gzip/Brotli ~25–35MB，按 ≤512KB/批后台流式补齐（~6–15s） | 绝不阻塞首屏；断点续传游标持久化，单篇 >400KB 走流式下载指针防死循环。 |
| **本地全文检索** | Web/Desktop (`minisearch` Worker)：RAM **~25–45 MB**，搜索 **<15ms**；<br>Mobile（原生 SQLite FTS5）：额外 JS RAM **0 MB**，搜索 **<10ms** | 严禁存正文进 `minisearch`，驼峰/下划线拆分 + CJK ≥3 字词 2-gram，快照分片空闲节流持久化。 |
| **离线附件缓存** | 默认上限 **250 MB**（可配），命名空间物理隔离 `inkade-att-${ns}` | 热文档图片自动 LRU 缓存（单文件 `<=5MB`），PDF 手动 Pin 不参与 LRU 淘汰。 |

---

## 7. 多轮红队调研与方案演进日志（Audit Trail）

- **V1.0 → V2.0（首轮 4 路 Subagent：开源笔记 / 组件选型 / 社区口碑 / 仓库源码对抗）**：
  - 纠偏了 `YjsSyncHub` 路由正则劫持 `/api/v1/sync/*`、`sync_changelog` 必须下沉至 Repo 事务层、附件真实路径 `/download` 与先建文后传 Blob 解除 FK 死锁、Bootstrap 先锁 `bootstrapStartSeq`、Mode C 根容器 CVR 瘦身、`sync_epoch` 防备份回滚、单 IDB 拆双物理库、复用 `Dexie.js` + `node-diff3` + `minisearch`、Markdown AST 门禁与持久自动合并回顾条、Mobile 砍掉自托管热更合规 App Store、Desktop 跨平台停机与 Drizzle SQL 静态内联，以及全部隐性 CI 门禁清单。
- **V2.0 → V2.1 Final（第二轮 2 路独立红队：分布式状态机红队 + 跨平台与安全红队）**：
  - 彻底封堵了 12 处二次隐蔽高危漏洞：聚合根共分区 + `dependsOn` 消跨分区 FK 死锁；双离线设备同日 Daily / `tasks_inbox` 自然键重定向 + 确定性模板节点 ID；单实体 `>400KB` 流式指针/分片上传 + 批量导入分块让锁 + `sync_changelog` 同实体覆盖压缩；双 IDB 跨库单调版本守卫 + 跨 `patch_meta` 压缩 + 活跃 TipTap 编辑器 Rebase；新增 `markdown_task.patch` + 合并后划线锚点复核 `orphaned` + 大纲删除态编辑优先复活；`sync_entity_checksums` 窄表 1C1G `<15ms` 校验；Mobile API 写/同步全走原生 HTTP 桥接绕开 `sandbox-host.ts:122` 403 / `httpBodyStream` 丢体 / 非安全上下文无 `crypto.subtle`（换 `@noble/hashes`）；PWA 切 `registerType: "prompt"` 废除 `main.tsx` 无条件 `reload()`；401 区分 `SESSION_EXPIRED` vs `TOKEN_REVOKED`；Tauri Mode A 开 `INKADE_SANDBOX_SAME_SITE=true` 绕过 macOS `*.sandbox.localhost` DNS 失效 + 补齐双 CSP `media-src`/`worker-src`；Sidecar 加 `sidecar.lock`、回滚强删残留 `-wal`/`-shm` 与 `serverInstanceId`；附件半态 `X-Inkade-Attachment-Status: uploading` 热重载 + 24h Mark-and-Sweep GC；MiniSearch 驼峰/下划线拆分 + CJK ≥3 字词 2-gram。
