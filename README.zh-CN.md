<div align="center">

<img src="./apps/web/public/icon.svg" width="68" height="68" alt="Inkade" />

<h1>Inkade</h1>

<p><strong>数据与权限中立的开源 AI-Native 工作与知识内核。</strong></p>

<p>基于 <strong>Enterprise Kernel V2</strong>、本地优先 <strong><code>wa-sqlite</code> Sync V4</strong>、<strong>6 口 Fail-Closed SQL Scope Pushdown</strong> 与原生 <strong>MCP V2.5（40 工具）</strong>—— 在纯 <strong>MIT</strong> 技术栈上统一每日大纲、纯净 Markdown、一等任务与项目、以及零 Cookie 交互式沙盒。</p>

<p>
  <a href="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="TypeScript & Bun" src="https://img.shields.io/badge/stack-TypeScript%20%2B%20Bun-111827?style=flat-square" />
  <img alt="MCP V2.5: 40 Tools" src="https://img.shields.io/badge/MCP%20V2.5-40%20Tools%20%C3%97%2010%20Toolsets-10b981?style=flat-square" />
  <img alt="Sync V4: wa-sqlite" src="https://img.shields.io/badge/Sync%20V4-wa--sqlite%20OPFS%2FIDB-0f766e?style=flat-square" />
  <img alt="TLA+ Verified" src="https://img.shields.io/badge/TLA%2B-15%20Invariants%20%2B%203%20Liveness-4f46e5?style=flat-square" />
</p>

<p>
  <a href="./README.md">English</a>
  &nbsp;·&nbsp;
  <strong>简体中文</strong>
  &nbsp;·&nbsp;
  <a href="#快速开始">快速开始</a>
  &nbsp;·&nbsp;
  <a href="#实景展示">实景展示</a>
  &nbsp;·&nbsp;
  <a href="#mobile">移动端</a>
  &nbsp;·&nbsp;
  <a href="#architecture">系统架构</a>
  &nbsp;·&nbsp;
  <a href="#security-and-trust-boundaries">安全模型</a>
  &nbsp;·&nbsp;
  <a href="#local-first-sync-v4">Sync V4</a>
  &nbsp;·&nbsp;
  <a href="#mcp-and-integration">MCP 集成</a>
  &nbsp;·&nbsp;
  <a href="#ecosystem">多端生态</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/zh-CN/hero-article-sandbox-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/zh-CN/hero-article-sandbox-light.png" />
  <img alt="Inkade 三栏工作台：左侧空间导航、中间文章工作台与零 Cookie 交互沙盒、右侧 4 标签检查器与实时 Agent 协作线程" src="./docs/assets/showcase/zh-CN/hero-article-sandbox-light.png" width="100%" />
</picture>

<sub><em>完整三栏工作台（自动随 GitHub 浅色/深色主题切换）：左栏空间与置顶 · 中栏长文工作台与零 Cookie <code>*.sandbox</code> 交互沙盒 · 右栏 4 标签检查器与 Claude Code / Codex 实时线程。</em></sub>

</div>

---

## 为什么选择 Inkade？

今天的 AI 编程与研究工作流被撕裂在两个极端：

1. **IDE / ADE 内置对话与便签**：离代码很近，但知识被锁死在单一工具里，缺乏结构化工作项、长文知识库、过程记忆溯源与跨工具知识图谱。
2. **传统笔记与协作软件**：要么协议受限（闭源 / AGPL / BSL），要么把待办、划线、评论拆成互不相通的影子表，要么只能靠系统提示词「口头约束」Agent 的访问权限。

**Inkade** 用一套可自托管、**100% MIT 协议**的语义工作与知识内核弥合这一断层——让人类与任意编程 Agent（Claude Code、Codex、Cursor、OpenCode、Pi、Copilot、Antigravity 或自建 MCP 客户端）共享一个强类型、可审计、具备数据库级硬边界的工作空间。

- **单一对象根，零影子表**：`objects(type_id, id)` 统一承载 **27 类内置实体**（`18 Class A + 8 Class B + 1 Derived`）与零 DDL `custom:*` 开放对象，**11 张多态表**通过复合外键声明 `ON DELETE CASCADE`（`PRAGMA foreign_key_check = 0`）。
- **双引擎文档 + 一等工作项**：稳定 `nodeId` 的 **Daily 每日大纲**（`fractional-indexing`，绝不整篇覆写导致线程断链）+ 纯净 **Markdown 长文/剪藏**（AST 章节级 Patch、修订历史、内嵌 ```` ```inkade-task ```` 实时任务卡片）+ 一等 **Task / Project / Milestone**（`KEY-123` 单调序列号、Linear 式人机双轨责任）。
- **数据库级硬隔离，不靠 Prompt 自觉**：`TokenScope` 在 **6 处入口**（REST、`/mcp`、SSE、Sync V4、FTS5 与 RAG 向量检索）统一编译为 SQL 谓词；空允许集直接 fail-closed 为 `0 = 1`。
- **零 COOP/COEP 的形式化本地优先引擎**：Web 与 Mobile 共享 `@journeyapps/wa-sqlite`（`OPFSCoopSyncVFS` + 隐私模式 `IDBBatchAtomicVFS`）与 `expo-sqlite` 双区适配器，经 **TLA+ / TLC 验证 15 条安全不变量 + 3 条活性属性**。

### 与同类方案对比

| 维度 | **Inkade** | 闭源 / AGPL 云协作套件 | 本地文件型笔记软件 |
| :--- | :--- | :--- | :--- |
| **开源协议** | **纯 MIT（零 AGPL/GPL/BSL）** | 闭源 / AGPL / BSL-1.1 | 闭源客户端 |
| **数据模型** | **`objects(type_id, id)` + 27 类实体 + `custom:*`** | 块 JSON 或封闭数据库表 | 无结构 Markdown 文件 |
| **文档与工作项** | **稳定大纲 + Markdown + 一等任务/项目** | 依赖插件或割裂模块 | 社区正则勾选框 |
| **原生 MCP 服务** | **内置 Streamable HTTP `/mcp`（40 工具）** | 外部胶水包装 / 能力受限 | 社区插件 |
| **Agent 权限边界** | **6 口 SQL 下推 + 5 级 TrustTier + `batchId` 回滚** | 工作区级或仅靠提示词 | 暴露整块本地文件系统 |
| **过程记忆防篡改** | **Owner-Attested 签署（5 个 SQLite 触发器）** | 无硬性溯源保护 | 无硬性溯源保护 |
| **离线同步引擎** | **Sync V4 `wa-sqlite` / `expo-sqlite`（零 COOP/COEP，TLA+）** | 云端优先或闭源同步 | 第三方文件同步盘 |
| **交互式 Artifact** | **零 Cookie `*.sandbox` 隔离域 + CSP + 主题同步** | 无或同源弱隔离 | 本地脚本 |
| **外观定制** | **3 套纯 CSS 皮肤 × 4 套图标包（242 枚图标）** | 基础浅色 / 深色 | 社区 CSS 主题 |

---

## 快速开始

### 1. Docker Compose 单容器自托管（推荐）

单容器集成 Hono API、原生 `/mcp`、SSE（`/api/v1/events`）、Sync V4（`/api/v1/sync/*`）、Web PWA、双源沙盒宿主与持久化 SQLite WAL 存储：

```bash
git clone https://github.com/saywhy-dev/inkade.git && cd inkade
bun run init:env   # 自动生成 .env 与 64 位随机 INKADE_AUTH_SECRET
# 可选：在 .env 中配置公网域名 INKADE_BASE_URL、沙盒域或 S3/R2 附件驱动
docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

首次访问创建**所有者（Owner）账号**后，公开注册自动上锁（返回 `403 SIGNUP_DISABLED`，除非显式设置 `INKADE_ALLOW_SIGNUP=true`）。

> [!TIP]
> 需要将重型 PDF 解析与 FTS 分词与 API 主进程隔离？可使用 **`docker-compose.split.yml`**（单写者 `inkade-api` + 可水平扩展的无状态 `inkade-worker` + 可选 `litestream` / `minio` profiles）。详见 [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)。

### 2. 本地开发启动（`Bun >= 1.3`）

```bash
bun install

# 终端 1 — API、/mcp、SSE、Sync V4 与双源沙盒宿主（http://localhost:3456）
INKADE_LOCAL_AUTO_AUTH=true bun run dev:server

# 终端 2 — React 19 + Vite Web 工作台（http://localhost:5173）
bun run dev:web

# 可选 — 注入终态演示数据（空间、Kernel V2 文档、项目、任务与沙盒模拟器）
bun run scripts/seed-showcase.ts --url http://localhost:3456 --locale zh-CN
```

> [!CAUTION]
> 切勿在公网环境中开启 `INKADE_LOCAL_AUTO_AUTH=true`。生产部署请保持 Better Auth 登录认证启用并配置高强度随机 `INKADE_AUTH_SECRET`。

### 3. 接入任意 MCP Agent

在 **设置 → 集成（`/settings/integrations`）** 或 **设置 → 令牌与作用域（`/settings/tokens-scope`）** 签发最小权限令牌，填入任意 MCP 客户端即可（可用 `?toolsets=knowledge|daily|execution|ade|all` 按需裁剪工具面）：

```json
{
  "mcpServers": {
    "inkade": {
      "type": "http",
      "url": "http://localhost:3456/mcp?toolsets=execution",
      "headers": {
        "Authorization": "Bearer ink_your_scoped_token"
      }
    }
  }
}
```

---

## 实景展示

### 每日大纲（Daily Outliner）与实时 Agent 调度
在稳定节点树上编排每日研究与工程脉络（`fractional-indexing` + 中文 IME 安全快捷键），搭配右侧 **Focus 栏**。任意节点均可一键派发给外部编程 Agent，实时展示 `Running` / `Done` / `Waiting` 胶囊、支持中途纠偏，并将结论精准回写子节点。

<img alt="Inkade 每日大纲、实时 Claude Code 与 Codex 线程绑定及右侧 Focus 栏" src="./docs/assets/showcase/zh-CN/daily-outline-threads.png" width="100%" />

### 核心工作台一览

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/zh-CN/projects-overview.png"><img alt="一等项目与里程碑总览" src="./docs/assets/showcase/zh-CN/projects-overview.png" width="100%" /></a>
      <br /><strong>一等项目与里程碑</strong> — 创建即冻结项目前缀（如 <code>INK</code>）、可视化里程碑进度、绑定主文档与 Owner-Attested 指导文档（<code>inkade://projects/{id}/context</code>）。
    </td>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/zh-CN/tasks-kanban.png"><img alt="一等任务看板与日程轴" src="./docs/assets/showcase/zh-CN/tasks-kanban.png" width="100%" /></a>
      <br /><strong>一等任务、看板与日程轴</strong> — 列表、看板（带项目作用域标识列）与接入 ICS 订阅的 FullCalendar 日程视图，列表与看板卡片均展示 <code>KEY-123</code> 单调编号，支持服务端 KPI 统计、正文内嵌 <code>```inkade-task</code> 与人机双轨责任（<code>assignee_id</code> + <code>delegated_binding_id</code>）。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/zh-CN/library-powertable.png"><img alt="结构化文档库 PowerTable" src="./docs/assets/showcase/zh-CN/library-powertable.png" width="100%" /></a>
      <br /><strong>结构化文档库与 PowerTable</strong> — 列表（默认分栏预览）、强类型表格、网格、看板与全局批注流 5 视图，基于 <code>entity_property_schemas</code>、支持 <code>custom:*</code> 开放对象保存视图（含离线 SQLite 回退）、SQL 全局排序下推、实时 <code>inkade-view</code> 查询块与 4 标签检查器。
    </td>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/zh-CN/knowledge-graph.png"><img alt="WebGL 知识图谱" src="./docs/assets/showcase/zh-CN/knowledge-graph.png" width="100%" /></a>
      <br /><strong>WebGL 知识图谱</strong> — ForceAtlas2 布局呈现有向 <code>entity_links</code>（<code>wikilink</code>、<code>embeds</code>、<code>blocks</code>、<code>relates_to</code>、<code>governs</code>）与跨大纲镜像关联，支持按空间与标签秒级过滤，并内置面向大规模工作区的双向 Top-K 度数与边数预算保护。
    </td>
  </tr>
</table>

### 宿主集成（`/settings/integrations`）、作用域围栏与 Context Packs
签发按空间树、标签、`allowedEntityTypes`（含 `custom:*`）与 `allowedTrustTiers` 严格裁剪的最小权限令牌（`read` / `append` / `write` / `admin`），一键复制 MCP V2.5 配置，并按 BPE Token 预算组装 **Context Packs**（`inkade://pack/{slug}`，支持 1-hop 逐跳重鉴权扩展）。

<img alt="Inkade 集成配置中心、Scoped MCP V2.5 权限围栏与宿主预设" src="./docs/assets/showcase/zh-CN/connect-mcp-scopes.png" width="100%" />

### 16:9 演示模式、纯 TS `.docx` 往返与数字花园
将规范 Markdown（含 Shiki 高亮与 Mermaid 图表）一键转为 16:9 幻灯片并隔离讲者备注；使用纯 TypeScript（`fflate` + 标准 OOXML）实现 `.docx` 双向无损往返；并支持只读 `/share/$token` 分享与 `/site/$slug` 公开数字花园（含 RSS 2.0）。

<img alt="Inkade 16:9 演示模式与 Mermaid 流程图及隔离讲者备注抽屉" src="./docs/assets/showcase/zh-CN/presentation-mode.png" width="100%" />

### 3 套纯 CSS 皮肤 × 4 套开源语义图标包
在不改变 L1 布局几何、无需刷新页面的前提下实时换肤。将 **3 套纯 CSS 皮肤**（`inkade`、`minimal`、`linear`）与 **4 套语义图标包**（`Solar Linear`、`Solar Duotone`、`Lucide`、`Phosphor` —— **242 枚键对称语义图标**、皮肤自动联动、按需懒加载与悬停实时预览）正交组合。

<img alt="Inkade 2×2 多皮肤与自动图标包实景对比" src="./docs/assets/showcase/zh-CN/multi-skin-themes.png" width="100%" />

<img alt="Inkade 4 套可切换语义图标包与悬停实时预览实景对比" src="./docs/assets/showcase/zh-CN/icon-packs-showcase.png" width="100%" />

<details>
<summary>展开查看 Dark 深色模式完整三栏首图</summary>
<br />
<img alt="Inkade 深色模式完整三栏工作台与双源沙盒及 4 标签检查器" src="./docs/assets/showcase/zh-CN/hero-article-sandbox-dark.png" width="100%" />
</details>

---

<a id="mobile"></a>

## 原生移动伴侣（`apps/mobile`）

**拒绝整站套壳 WebView —— 真正的 Native-First 原生移动工作空间，底座直连离线 `expo-sqlite` Sync V4 引擎与独立隔离的离线 `@inkade/editor-host` 画布。**

<p align="center">
  <img alt="Inkade 移动端 Android 15 五屏实景：今日焦点与大纲记录流、原生任务工作台、收件箱剪藏与左滑分拣、资料库空间与文档、离线阅读器画布" src="./docs/assets/showcase/zh-CN/mobile-showcase.png" width="100%" />
</p>

<p align="center">
  <sub><em>Android 15 ARM64 Release APK 真机模拟器实拍（1080×2400，Demo Mode 09:41）：今日大纲 · 原生任务 · 统一收件箱 · 资料库 · 离线 <code>@inkade/editor-host</code> 阅读器。</em></sub>
</p>

- **Native-First 原生壳，告别桌面缩微套壳**：基于 **Expo 58 / React Native 0.88 (Fabric) / Expo Router** 构建 **4 个原生主 Tab**（`今日`、`待办`、`收件箱`、`资料库`）+ 拇指区全局 `+` 速记入口（`formSheet`）、`0ms` 本地 SQLite FTS5 全文检索与模块化设置（外观、阅读、同步、冲突、工作区）。原独立 `threads` Tab 已正式退役，统一收敛至 `收件箱` 审批/异常分拣与文档协同入口。
- **独立离线编辑画布（严守 App Store 2.5.2 / 4.7.2 合规）**：富文本阅读与双引擎 `Article` / `Outline` 编辑下沉至零路由静态产物（`packages/editor-host/dist` → `apps/mobile/assets/web-dist`，当前实测 **`7.24 MiB` / `75` 文件**，`7.00 MiB` 软基线 / `8.50 MiB` 硬天花板）。零远程 HTML/JS 热更新、零 PWA Service Worker，并彻底剥离 `pdf` / `graph` / `calendar` / `datepicker` / `temporal` 等桌面重包。
- **Local-First `expo-sqlite` Sync V4 与纯离线 `local_only` 本地库**：与 Web 端共享 `@inkade/sync-engine/sqlite-adapter` 双区模型（`local_outbox_*` + `local_replica_*` + `local_replica_fts` FTS5）。新装支持直接进入纯离线 `local_only` 模式，内建 **7 项远程受限能力矩阵**（`cloud_transcription`、`web_clip_ingest`、`share_links`、`remote_permissions`、`remote_ai_briefing`、`realtime_sse`、`workspace_switch`）遇限弹出友好引导前往应用内 `/connect` 连接页，绝不抛出 401；同时支持阅读字体、字号与纸张模式的无损双向 `UserPreferences` 同步。
- **移动端纵深安全与物理擦除**：Scoped Token 仅存 **Keychain / Keystore**（`expo-secure-store`，拒绝明文 SQLite KV 回退）；**Bridge v2** 强制同源 `event.origin` 校验、无条件 `sessionToken` 验证与切文档 `rotate_session_token` 轮换；登出或吊销时调用原生 `InkadeOfflineShellModule.releaseSqliteDbPath()` 执行 **5 步物理擦除**并核验 `.db` / `.db-wal` / `.db-shm` 彻底清除；Expo 原生插件默认 **fail-closed**（缺正式 upload keystore 抛 `GradleException` 拒绝签名、`network_security_config.xml` 默认 HTTPS-only 且禁通配明文与 `allowBackup="false"`、剥离 `SYSTEM_ALERT_WINDOW` 权限）。
- **原生系统集成与当代玻璃质感**：内置 **Android `ACTION_SEND` v2 暂存分享**（私密缓存目录、24 小时 TTL、上限 64 文件 / 10 MiB，正文绝不进入 URL query）、**Android `InkadeTodayWidgetProvider` 桌面小组件**、**iOS `InkadeShareExtension` + `InkadeTodayWidget` WidgetKit**（App Group `group.app.inkade.mobile`），按平台自动启用原生玻璃材质（**iOS 26+ `expo-glass-effect`**、**iOS `< 26` `expo-blur`**、**Android 12+ 自研 `modules/inkade-glass` GPU `RenderEffect`**），完整适配触感反馈、大字体、横竖屏 Safe Area 与 `en-US` / `zh-CN` 双语对称。

<details>
<summary><strong>展开查看 5 张 1080×2400 单屏原图</strong></summary>
<br />
<table>
  <tr>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/daily.png"><img src="./docs/assets/showcase/zh-CN/mobile/daily.png" width="100%" alt="今日" /></a><br /><sub><strong>今日</strong></sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/tasks.png"><img src="./docs/assets/showcase/zh-CN/mobile/tasks.png" width="100%" alt="待办" /></a><br /><sub><strong>待办</strong></sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/inbox.png"><img src="./docs/assets/showcase/zh-CN/mobile/inbox.png" width="100%" alt="收件箱" /></a><br /><sub><strong>收件箱（剪藏）</strong></sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/library.png"><img src="./docs/assets/showcase/zh-CN/mobile/library.png" width="100%" alt="资料库" /></a><br /><sub><strong>资料库</strong></sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/reader.png"><img src="./docs/assets/showcase/zh-CN/mobile/reader.png" width="100%" alt="离线阅读器" /></a><br /><sub><strong>离线阅读器</strong></sub></td>
  </tr>
</table>
</details>

```bash
# 构建、同步并校验独立离线编辑画布静态包（SHA-256 双向一致 + 体积预算）
bun run prepare:mobile-editor

# 校验 Expo 原生插件（14 份内存渲染产物 + Swift try? 单调白名单）
bun run verify:native-plugins

# 校验 prebuild 生成的 Android 工程（fail-closed 签名 + HTTPS-only 网络策略）
bun run --cwd apps/mobile verify:android-security

# 运行移动端单测、字段对等与 local_only 能力矩阵测试
bun run --cwd apps/mobile test
```

> **提示**：可在隔离非 5554 端口模拟器上一键复现本组双语截图：`bun run scripts/capture-mobile-showcase.ts --device emulator-5556 --avd InkadeA1 --apk <path-to-release.apk> --locale both`（内置 fail-closed 拦截，严禁操作 `emulator-5554`，退出时自动恢复系统状态栏）。

---

<a id="architecture"></a>

## 架构全景（Enterprise Kernel V2 · Foundation V3）

Inkade 采用单进程 Hono 服务端与严格的写入口收敛架构（`Transport -> PrincipalResolver -> CommandPipeline -> InkadeDbKernel -> PostCommitQueue`），以及严格单向依赖 DAG（`L0 core/i18n -> L1 db/sync-engine · L1.5 migration-core -> L2 sdk（零 sync-engine）/ade-kit/cli -> L2.5 client-runtime -> L3 ui/editor/editor-host -> L4 apps/*`）。

```mermaid
flowchart LR
  Clients["Web PWA · Desktop Tauri v2 · MV3 剪藏 · Mobile RN · CLI"] --> Server["Hono 服务 (:3456) · REST · /mcp V2.5 · SSE · Sync V4"]
  Agents["Claude Code · Codex · Cursor · OpenCode · Pi · 任意 MCP"] -->|"受限 Bearer /mcp"| Server
  Server --> Pipeline["PrincipalResolver + CommandPipeline"]
  Pipeline -->|"6 口 SQL 下推"| DB[("SQLite WAL + FTS5 · 67 张表 + objects(type_id, id)")]
  Pipeline -->|"PostCommitQueue"| SSE["SSE 总线（12 变体事件）+ sync.poke"]
  Server -->|"零 Cookie 短票"| Sandbox["双源 *.sandbox 隔离宿主 · 强 CSP"]
  Worker["可选 inkade-worker（PDF / FTS 计算平面）"] -.->|"内部租约 API"| Server
```

| 内核分层 | 核心实现与已核验指标 |
| :--- | :--- |
| **冻结基线与增量迁移** | `0000_enterprise_kernel.sql`（**64 张表** + **5 个指导信任触发器**）、`0001_fts5.sql`（`search_fts` **10 列**、**7 列 `UNINDEXED`**）、`0002_index_jobs.sql`、`0003_worker_jobs_and_fts_leases.sql` 与 `0004_query_indexes.sql`，共 **67 张非影子 SQLite 表**（+ `search_fts` 虚表），由 `check:drizzle-immutability` 锁定。 |
| **统一对象根与零孤儿级联** | `objects(type_id, id)` 统一 **27 类内置 `CORE_ENTITY_TYPES`**（**18 Class A + 8 Class B + 1 Derived**）、零 DDL `custom:*` 开放对象与 **49 个 `ID_PREFIXES`**。**11 张多态表**声明复合外键 `ON DELETE CASCADE`（`PRAGMA foreign_key_check = 0`，由 `check:orphans` 实测校验）。 |
| **单一内核与写管线** | 具体内核 `InkadeDbKernel`（`packages/db`）暴露 `sqlite` / `db` / `tx` 与 **8 个领域 Stores**（`object`、`work`、`proseTree`、`blob`、`searchRag`、`workerJobs`、`syncAudit`、`workspaceAuth`）。REST、`/mcp`、Import Hub、Sync V4 Push 与后台任务全量收敛至 `CommandPipeline`（无锁 `prepare` + 短事务 `commit` + `PostCommitQueue`）。 |
| **统一查询编译器** | `ObjectQueryAST -> SQLite SQL` 同时服务服务端主库与客户端 SQLite 副本——强制必填 `scopeFilter`、全量 `?` 参数绑定、keyset 游标（禁 `OFFSET`）与 `[custom:, custom;)` 半开区间 B-Tree 扫描。 |
| **Web 路由全景（以 `router.tsx` 为准）** | `/daily`、`/daily/$date`、`/tasks`、`/projects`、`/projects/$projectId`、`/inbox`（4 桶队列）、`/library`、`/spaces/$spaceId`、`/docs/new`、`/docs/$docId`、`/graph`、`/trash`（统一文档与待办恢复 + 批量清空）、`/settings/$section`（15 个规范分区）、`/share/$token`、`/site/$slug`、`/clipper/pair`、`/quick-capture`、`/invite/$token`。遗留 `/search` 仅承接 `inkade://ask` 深链重定向至 `/library`。 |

---

<a id="security-and-trust-boundaries"></a>

## 安全与透明信任边界

系统提示词不是安全边界。Inkade 在 SQL、触发器、浏览器源与审计账本层建立硬防线：

1. **6 口同源 Fail-Closed SQL Scope Pushdown**：`TokenScope`（`spaceIds`、`tagAllowlist`、`allowedEntityTypes` [含 `"*"` / `"custom:*"`]、`allowedTrustTiers`、`permission`、`denyHardDelete`）在 **REST、`/mcp`、SSE `/api/v1/events`、Sync V4 Pull/Push/Checksums/Blobs、`search_index + FTS5` 与 `entity_chunks` 向量检索** 6 处入口统一 SQL 下推，空允许集一律 fail-closed 为 `0 = 1`。
2. **Owner-Attested 分层过程记忆**：空间与项目可挂载经 Owner 签署的 Markdown 指导文档（`owner_attested_{at,by,hash}`）。**5 个 SQLite 触发器**在信任等级降级或内容被篡改时自动撤销签署。继承上限为 `depth <= 3`、单层 `1500` Token、总计 `6000` Token；`discover_schema` 仅返回元数据指针，绝不直灌未鉴权正文。
3. **5 级 `ContentTrustTier` 与 1-hop `ContextPack`**：全实体携带 `owner_authored`、`agent_authored`、`external_clip`、`external_ingest`、`collaborator_input` 分级标识。`ContextPack` 默认仅包含前两级以防间接提示注入，并沿 `entity_links` 对每条 1-hop 扩展执行逐跳重鉴权。
4. **`inkade.wake.v2` 与 Linear 式双轨责任**：结构化唤醒信封通过 3 层确定性点名路由（显式绑定/任务委派 → 项目负责人 → 无活跃 Agent）并受防环护栏约束（`hop < 2`、`recentRootHops < 3`）。任务严格区分人类 `assignee_id` 与 AI `delegated_binding_id`，由 `task_assignments` 账本审计，取消委派遵循分级优雅中断超时（`L1: 30s`、`L2: 120s`、`L3: 600s`）并经 `cancel_revert_status_id` 回退状态。
5. **跨实体 `batchId` 可逆审计**：跨文档、大纲节点、任务、项目、链接与评论的批次操作共用 `batchId`，基于乐观锁版本核查支持一键原子回滚。
6. **双源零 Cookie Artifact 沙盒**：交互式 HTML/JS Artifact 运行于隔离的 `*.sandbox` 源，剥离 Cookie、强制严格 CSP 并实时同步宿主主题令牌；不可信 HTML/SVG 下载强制 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff` 与 `default-src 'none'; sandbox`。

---

<a id="local-first-sync-v4"></a>

## 本地优先 Sync V4（`wa-sqlite` · 零 COOP/COEP · TLA+）

Inkade 的离线同步引擎通过 `@inkade/sync-engine/sqlite-adapter` 在 Web 与 Mobile 复用同一套 SQLite 双区 Schema 与 FTS5 全文索引，无需维护两套割裂的客户端数据库：

- **零 COOP/COEP 浏览器持久化**：Web 默认在 Dedicated Worker 内加载同步 `wa-sqlite.wasm`（`OPFSCoopSyncVFS`），不依赖 `SharedArrayBuffer`，免除跨源嵌入响应头负担；隐私模式或 OPFS 受限时按需懒加载异步 `wa-sqlite-async.wasm`（`IDBBatchAtomicVFS`）。
- **双区故障隔离**：**Outbox Zone**（`local_outbox_mutations`、`local_dead_letters`、`local_pending_blobs`、`local_rpc_dedup`）在副本重建时原封保留；**Replica Zone**（`local_replica_entities`、支持 CJK + Emoji 分词自动回填的 `local_replica_fts`、`local_replica_property_index`、`local_replica_tags`）可在 Schema/Scope/Epoch 变化时干净重建。
- **`>1 MiB` 外部 Blob 侧车与 SW 附件缓存**：大于 1 MiB 的待传附件自动溢出至 OPFS（`inkade-blobs/${ns}/`）或 IDB 侧车库，配合按命名空间隔离的 Service Worker `CacheStorage("inkade-att-${ns}")`。
- **多标签 Leader RPC 幂等去重**：Web Locks 选主 + `local_rpc_dedup` 消除标签切换与重连重放带来的重复提交；`pagehide`/`pageshow` 自动释放与重开句柄以兼容 `bfcache`。
- **协议契约与 D5 逃生护栏**：`protocolVersion = 4`、`LOCAL_SYNC_STORAGE_VERSION = 4`（GA 后维持 `[N-1, N]` 窗口）、**7 大判别操作家族**（`object.upsert`、`object.patch`、`object.lifecycle`、`relation.mutate`、`prose.patch`、`outline.batch`、`daily.append`）、**23 个服务端主权受保护字段**、6 列 `sync_client_id_aliases` 别名隔离、Mode C CVR 根范围对账（`space`、`project`、`document`、`task`、`custom:*`），以及 D5 永久 fail-closed 协议失配护栏与逃生包导出（全量 ZIP 强制携带 `_inkade/backup-manifest.json` 校验）。
- **TLA+ / TLC 形式化验证**：`.agents/skills/verify-sync-protocol/spec/SyncProtocol.{tla,cfg}` 验证 **15 条安全不变量**（Epoch/Scope Bootstrap 防漏、Manifest 失配不可绕过、CVR 与 `custom:*` 根防漏、动态类型不引发重置死循环、Tag/Trust 收窄撤回、协议失配零静默丢弃、HTTP 413 死信防护、有界 Pull 重启）及 **3 条活性属性**，零违例。

---

<a id="mcp-and-integration"></a>

## MCP V2.5 与开放集成

Inkade 不绑定任何商业 IDE 或 ADE，支持 **3 种宿主无关接入模式**：

| 接入模式 | 适用场景 | 协议与复用包 |
| :--- | :--- | :--- |
| **Mode A · 纯 MCP + SSE + CLI** | Claude Code、Codex、Cursor、OpenCode、Pi、Copilot、Antigravity、自研 Agent | `POST /mcp?toolsets=<spec>`、`GET /api/v1/events`（12 变体 SSE）、`/api/v1/sync/*`、`@inkade/cli`（`4` 套 Hook 方言、`7` 套宿主配置） |
| **Mode B · Web 嵌入（`iframe` / WebView）** | 在桌面或云端 ADE 内嵌入完整工作台面板 | `?embed=1&chrome=minimal`、`X-Forwarded-Prefix` / `INKADE_BASE_PATH`、60s 单次 `embedTicket`、`inkade.embed.v1`（`@inkade/sdk/embed`） |
| **Mode C · 零 DOM 无头 SDK** | React Native、终端 TUI、后台 Daemon 与自研外壳 | `@inkade/sdk`（`.` / `./embed` / `./react` + 零 DOM 控制器）、`@inkade/sync-engine`、`@inkade/ade-kit` |

**MCP V2.5 契约目录（`@inkade/core` 单一真源，由 `check:mcp-ssot` 守护）：**
- **40 个工具**（硬封顶 `<= 42`，只读 Token 仅可见 **16 个只读工具**，完整 Zod `inputSchema` 与 `outputSchema` / `structuredContent`）
- **5 套预设档位**：`knowledge`、`daily`、`execution`、`ade`、`all`
- **8 个注册资源端点**（7 条 URI 模板）：`inkade://scope`、`inkade://daily/today`、`inkade://doc/{id}`、`inkade://pack/{slug}`、`inkade://entity/{entityType}/{entityId}`、`inkade://projects/{projectId}/context`（含别名 `inkade://project/{id}/context`）、`inkade://tasks/focus`
- **3 个内置工作流 Prompt**：`sync_research_round`、`daily_triage_and_plan`、`review_document_marginalia`

<details>
<summary>展开查看 MCP V2.5 工具集分布（10 工具集 · 40 工具）</summary>

| 工具集 | 数量 | 工具列表 |
| :--- | :---: | :--- |
| `core` | 4 | `whoami_scope`, `list_spaces`, `ensure_space_path`, `update_space` |
| `docs` | 13 | `search_documents`, `list_documents`, `get_document`, `inspect_document_revisions`, `create_upload_url`, `get_context_pack`, `list_templates`, `upsert_document`, `scaffold_document`, `patch_document_section`, `trash_document`, `clip_url`, `create_from_template` |
| `outline` | 3 | `get_daily_outline`, `append_outline_node`, `batch_mutate_outline` |
| `tasks` | 3 | `manage_task`, `delegate_task`, `cancel_task` |
| `projects` | 1 | `manage_project` |
| `comments` | 2 | `manage_comment`（`entity` / `text_quote` / `pdf_region` + `@agent`）, `reply_comment_thread` |
| `entities` | 5 | `discover_schema`（仅元数据）, `query_entities`, `manage_entity_link`, `manage_object_type`, `manage_object` |
| `ade` | 6 | `list_bound_threads`, `get_thread_binding`, `manage_thread_binding`, `request_human_decision`, `poll_wake_events`, `get_viewer_context` |
| `artifacts` | 2 | `validate_document_artifact`, `upsert_document_artifact` |
| `admin` | 1 | `get_audit_logs` |

</details>

完整的 SDK、短票交换、反代流式透传与自定义宿主适配示例见 [`docs/INTEGRATION-GUIDE.md`](./docs/INTEGRATION-GUIDE.md)。

---

<a id="ecosystem"></a>

## 多端生态

| 终端 / 组件 | 目录 | 核心能力 |
| :--- | :--- | :--- |
| **Web 工作台 & PWA** | `apps/web` | React 19 + TanStack Router/Query、`wa-sqlite` Sync V4、4 标签检查器、`/quick-capture`、`/share/$token`、`/site/$slug` |
| **轻量桌面端** | `apps/desktop` | Tauri v2 外壳、全局悬浮快记快捷键、本地独立 Sidecar（`127.0.0.1:3456` + MCP 自动发现）与远端托管双模式 |
| **官方网页剪藏** | `apps/clipper` | 纯 MIT MV3 扩展（Chrome / Edge / Firefox），共享 `@inkade/clipper-core`（`defuddle` + 8 站点适配 + Liquid），W3C 双向高亮与防盗链图片镜像 |
| **移动端客户端** | `apps/mobile` | Native-First React Native + `expo-sqlite` Sync V4 + 独立离线 `@inkade/editor-host` |
| **配套 CLI** | `packages/cli` | `inkade mcp \| hook \| watch \| profile \| doctor \| auth` 与 `bun run build:plugins`（7 套宿主适配器） |
| **自托管服务端** | `apps/server` | 单容器 Bun/Hono + SQLite WAL，支持可选 `docker-compose.split.yml` 无状态计算节点、S3/R2/MinIO 对象存储与 Litestream 持续 WAL 备份 |

<details>
<summary>展开查看单仓目录结构（13 packages · 5 apps）</summary>

```text
packages/core            零 IO 领域单源：ENTITY_REGISTRY（27 类实体）、pure/protocol-lite/worker-safe 子入口、ObjectQueryAST、Sync V4、MCP V2.5（40 工具）
packages/i18n            100% 键对称的 zh-CN / en-US 词典，由 check:i18n 与 ESLint 守护
packages/migration-core  L1.5 跨端迁移编排核心（仅依赖 @inkade/core）
packages/clipper-core    扩展与服务端共享网页提取（defuddle/full + 8 站点适配）与 Turndown / Liquid 模板引擎
packages/db              冻结 GA Drizzle 基线（64 表）+ 增量迁移（共 67 表）+ InkadeDbKernel 与 8 个领域 Stores
packages/sync-engine     Web/Mobile 统一 SQLite 双区 Sync V4 引擎（.、./sqlite-adapter、./browser [wa-sqlite]）
packages/sdk             零 Zod 纯 HTTP/SSE 类型化客户端（.、./embed、./react）+ DraftSafetyController（零 @inkade/sync-engine）
packages/client-runtime  L2.5 无头运行时（合流 core + sdk + sync-engine：controllers/、queries/、mutations/、sync/、replica/、SYNCED_ENTITY_CACHE_REGISTRY）
packages/ade-kit         宿主中立的项目→空间路由、线程状态同步与纠偏辅助
packages/cli             配套 CLI（inkade mcp | hook | watch | profile | doctor | auth）
packages/ui              Control UI + Base UI + Tailwind v4 + 3 套纯 CSS 皮肤 + 4 套语义图标包（242 枚图标）
packages/editor          单向 DAG Tiptap/ProseMirror 编辑器（含 ./task-embed、./katex-css）、Shiki、Mermaid、KaTeX 与 PDF
packages/editor-host     独立零路由离线编辑器宿主（产物直接同步至 apps/mobile/assets/web-dist）

apps/server              Hono 后端：30+ 域 REST 路由、/mcp V2.5、SSE、Sync V4、双源沙盒与可选计算 Worker 平面
apps/web                 React 19 + Vite 工作台、wa-sqlite 离线 PWA、/quick-capture、/share 与 /site
apps/clipper             MIT MV3 Chrome/Edge/Firefox 剪藏扩展，严格 Runtime Split 包体预算
apps/desktop             Tauri v2 外壳 + 本地独立 Sidecar + SHA-256 校验 Markdown 目录镜像
apps/mobile              Native-First Expo React Native 应用 + expo-sqlite Sync V4 + 内嵌 @inkade/editor-host
```

</details>

<details>
<summary>展开查看工程质量与防腐门禁（20 项并发静态检查）</summary>

```bash
bun run check:static             # 20 项并发门禁：licenses, privacy-hygiene, version-parity, i18n, motion, css-tokens, icons, test-hygiene, protected-paths, mcp-ssot, knip, deps, health:strict, artifacts, orphans, fts-schema, drizzle-immutability, domain-literals (0/0), verify:native-plugins, ratchet-lock
bun run lint                     # 5 分片无缓存 ESLint（自定义 inkade-arch/* 规则与零硬编码 UI 文案拦截）
bun run typecheck                # 全仓增量 TypeScript 严格检查（含 workspaces、scripts 与 e2e）
bun run test                     # 分片并行单测/属性测试 + 隔离性能基准
bun run check:coverage           # LCOV 行覆盖率棘轮（24 桶：23 现役 + 1 退役替代校验）
bun run test:mutation            # AST 变异测试（timeout 不计击杀）
bun run build:web && bun run scripts/check-web-bundle-budget.ts
bun run prepare:mobile-editor    # 构建 @inkade/editor-host、同步至 apps/mobile/assets/web-dist 并校验 SHA-256
bun run --filter @inkade/clipper build && bun run --filter @inkade/clipper verify
bun run test:e2e                 # Playwright E2E（含离线 SQLite 混沌、Enterprise Kernel V2 与 WCAG 2.1 AA）
```

</details>

---

## 文档与开源许可

- [系统架构蓝图](./docs/ARCHITECTURE.md) · [技术选型与 ADR](./docs/TECH-STACK.md) · [部署运维手册](./docs/DEPLOYMENT.md) · [宿主集成指南](./docs/INTEGRATION-GUIDE.md) · [设计系统规范](./docs/UX-DESIGN-SYSTEM.md) · [移动端架构](./docs/MOBILE-ARCHITECTURE.md) · [剪藏扩展架构](./docs/CLIPPER-ARCHITECTURE.md)
- [工程开发标准](./docs/DEVELOPMENT-STANDARDS.md) · [门禁账本](./GATES.md) · [安全策略](./SECURITY.md) · [更新日志](./CHANGELOG.md) · [第三方声明](./THIRD-PARTY-NOTICES.md)

本项目基于 **[MIT License](./LICENSE)** 开源，依赖树严格限制为宽松许可（MIT / Apache-2.0 / BSD / ISC / CC0-1.0），零 AGPL / GPL / BSL 运行时依赖（由 `bun run check:licenses` 自动守护）。
