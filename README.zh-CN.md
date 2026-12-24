<div align="center">

<img src="./apps/web/public/icon.svg" width="64" height="64" alt="Inkade" />

<h1>Inkade</h1>

<p><strong>开源、可自托管的工作与知识空间，让你和任意编程 Agent 共享每日大纲、Markdown 文档、任务与项目。</strong></p>

<p>权限在 SQLite 查询层强制下推，不靠系统提示词自觉。Web 与移动端共享本地优先离线同步。纯 MIT 协议。</p>

<p>
  <a href="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="TypeScript 和 Bun" src="https://img.shields.io/badge/TypeScript%20%2B%20Bun-111827?style=flat-square" />
  <img alt="MCP: 40 个受限工具" src="https://img.shields.io/badge/MCP-40%20scoped%20tools-0f766e?style=flat-square" />
</p>

<p>
  <a href="./README.md">English</a>
  &nbsp;·&nbsp;
  <strong>简体中文</strong>
  &nbsp;·&nbsp;
  <a href="#快速开始">快速开始</a>
  &nbsp;·&nbsp;
  <a href="#功能导览">功能导览</a>
  &nbsp;·&nbsp;
  <a href="#移动端应用">移动端</a>
  &nbsp;·&nbsp;
  <a href="#网页剪藏扩展">剪藏</a>
  &nbsp;·&nbsp;
  <a href="#安全边界与离线同步">安全</a>
  &nbsp;·&nbsp;
  <a href="#mcp-与开放集成">MCP</a>
  &nbsp;·&nbsp;
  <a href="#多端客户端与仓库结构">多端</a>
  &nbsp;·&nbsp;
  <a href="#项目现状与取舍">现状</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/zh-CN/hero-article-sandbox-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/zh-CN/hero-article-sandbox-light.png" />
  <img alt="Inkade 三栏工作台：左侧空间导航、中间文章工作台与零 Cookie 交互沙盒、右侧四标签检查器与实时编程 Agent 线程" src="./docs/assets/showcase/zh-CN/hero-article-sandbox-light.png" width="100%" />
</picture>

<sub><em>完整三栏工作台（自动适配 GitHub 浅色与深色模式）：左栏为空间与置顶导航，中栏为 Markdown 长文与零 Cookie <code>*.sandbox</code> 交互沙盒，右栏为四标签检查器与活跃的 Claude Code / Codex 线程。</em></sub>

</div>

---

## 为什么做 Inkade

大多数 AI 编程工具把对话和调研锁在单一编辑器里。大多数笔记和协作软件要么采用受限许可（闭源、AGPL 或 BSL），要么把任务和文档拆成互不相通的模块，要么只能靠系统提示词口头约束 Agent 的读写范围。

Inkade 把长文调研、每日大纲、任务、项目与网页剪藏统一放进一个可自托管的 SQLite 工作区，让任意支持 MCP 的编程 Agent 在硬性权限边界内与你协同工作。

### 真实日常工作流

1. **采集与剪藏。** 通过纯 MIT 浏览器扩展保存网页文章，将链接或灵感放进收件箱，或在手机端随时速记。
2. **在每日大纲中规划。** 在稳定节点树上记录当日工作，每个条目拥有独立 ID，不会因并发编辑而整篇覆盖。
3. **按最小权限派发给 Agent。** 在设置中签发限定到特定空间、标签或实体类型的令牌，通过 Streamable HTTP `/mcp` 接入 Claude Code、Codex、Cursor、OpenCode、Pi、Copilot 或 Antigravity。
4. **审阅变更或一键回滚。** 以行级 Diff 审阅 Agent 写入的内容，在文档侧栏查看关联会话，或按批次一键撤销整轮跨实体改动。

---

<a id="快速开始"></a>

## 快速开始

### 1. 使用 Docker Compose 自托管

单容器内含 API、Streamable HTTP `/mcp`、SSE 实时事件、离线同步接口、Web PWA、独立沙盒宿主与持久化 SQLite WAL 存储。

```bash
git clone https://github.com/saywhy-dev/inkade.git && cd inkade
bun run init:env   # 生成 .env 与 64 位随机 INKADE_AUTH_SECRET
docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

打开 `http://127.0.0.1:3456` 创建所有者账号后，公开注册会自动关闭（除非显式设置 `INKADE_ALLOW_SIGNUP=true`）。

若需要将重型 PDF 解析与全文索引拆分到独立无状态计算节点，可使用 [`docker-compose.split.yml`](./docker-compose.split.yml)。反代、S3/R2 对象存储与 Litestream 备份配置见 [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)。

### 2. 接入任意 MCP 客户端

在 **设置 → 集成**（`/settings/integrations`）签发受限令牌，填入 MCP 客户端配置即可。可通过 `?toolsets=knowledge|daily|execution|ade|all` 按需裁剪工具集。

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

<details>
<summary>从源码本地运行开发（需要 Bun &gt;= 1.3）</summary>

```bash
bun install

# 终端 1：启动 API、/mcp、SSE、离线同步与沙盒宿主（http://localhost:3456）
INKADE_LOCAL_AUTO_AUTH=true bun run dev:server

# 终端 2：启动 React 19 + Vite Web 工作台（http://localhost:5173）
bun run dev:web

# 可选：注入演示空间、文档、项目、任务与交互沙盒样本
bun run scripts/seed-showcase.ts --url http://localhost:3456 --locale zh-CN
```

切勿在公网环境中开启 `INKADE_LOCAL_AUTO_AUTH=true`。生产部署请保持 Better Auth 认证启用并配置高强度随机 `INKADE_AUTH_SECRET`。

</details>

---

<a id="功能导览"></a>

## 功能导览

### 每日大纲与实时 Agent 调度

在全键盘、中文 IME 安全的大纲树上编排每日脉络。任意节点都可以绑定外部编程 Agent 会话，实时展示 `Running` / `Waiting` / `Done` 状态胶囊，并由 Agent 将结论精准追加为子节点。

<img alt="Inkade 每日大纲、实时 Claude Code 与 Codex 线程绑定及右侧 Focus 栏" src="./docs/assets/showcase/zh-CN/daily-outline-threads.png" width="100%" />

### 项目与里程碑

使用固定项目前缀（如 `INK`）、里程碑进度追踪与关联规范文档管理交付，并通过 `inkade://projects/{id}/context` 向 Agent 暴露经所有者签署的项目指导文档。

<img alt="项目与里程碑总览" src="./docs/assets/showcase/zh-CN/projects-overview.png" width="100%" />

### 任务、看板与日程轴

在列表、带项目作用域列的看板与接入 ICS 订阅的日程视图之间自由切换。列表与看板卡片均展示 `KEY-123` 编号，正文支持内嵌实时 `inkade-task` 卡片，并严格区分人类负责人与 AI 委派线程。

<img alt="带项目标识列与编号的任务看板" src="./docs/assets/showcase/zh-CN/tasks-kanban.png" width="100%" />

### 结构化资料库

提供列表分栏预览、强类型 PowerTable、网格、看板与高亮批注流五种视图，支持自定义对象 Schema、保存视图（含离线 SQLite 回退）与 SQL 全局排序下推。

<img alt="结构化资料库 PowerTable" src="./docs/assets/showcase/zh-CN/library-powertable.png" width="100%" />

### 知识图谱

基于 WebGL ForceAtlas2 呈现有向链接（`wikilink`、`embeds`、`blocks`、`relates_to`、`governs`）与跨大纲镜像，针对大规模工作区内置度数与边数预算保护。

<img alt="WebGL 知识图谱" src="./docs/assets/showcase/zh-CN/knowledge-graph.png" width="100%" />

### 受限令牌与 Context Packs

按空间树、标签、实体类型（含 `custom:*`）与内容信任等级签发最小权限令牌（`read`、`append`、`write`、`admin`），并按 Token 预算组装 Context Packs（`inkade://pack/{slug}`），对关联文档逐跳重新鉴权。

<img alt="Inkade 集成配置中心、受限 MCP 权限围栏与宿主预设" src="./docs/assets/showcase/zh-CN/connect-mcp-scopes.png" width="100%" />

### 演示模式、`.docx` 往返与公开站点

将包含 Shiki 代码块与 Mermaid 图表的 Markdown 文档直接转为 16:9 演示文稿并独立展示讲者备注。使用纯 TypeScript 实现标准 `.docx` 导入导出，并支持只读 `/share/$token` 分享与 `/site/$slug` 公开站点（含 RSS 2.0）。

<img alt="Inkade 16:9 演示模式与 Mermaid 流程图及讲者备注抽屉" src="./docs/assets/showcase/zh-CN/presentation-mode.png" width="100%" />

### 皮肤与可切换图标包

在不刷新页面的前提下实时切换三套纯 CSS 皮肤（`Inkade`、`Minimal`、`Linear`）与四套开源图标包（`Solar Linear`、`Solar Duotone`、`Lucide`、`Phosphor`，242 枚键对称图标），悬停即可实时预览。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/zh-CN/multi-skin-themes-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/zh-CN/multi-skin-themes.png" />
  <img alt="Inkade 多皮肤对比：Inkade 浅色、Linear 深色、Minimal 柔纸与 Inkade 深色" src="./docs/assets/showcase/zh-CN/multi-skin-themes.png" width="100%" />
</picture>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/zh-CN/icon-packs-showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/zh-CN/icon-packs-showcase.png" />
  <img alt="Inkade 外观设置中的 Lucide 实时悬停预览与 Solar Linear、Solar Duotone、Lucide、Phosphor 四套图标包对比" src="./docs/assets/showcase/zh-CN/icon-packs-showcase.png" width="100%" />
</picture>

<details>
<summary>展开查看深色模式三栏主图</summary>
<br />
<img alt="Inkade 深色模式三栏工作台、交互沙盒与四标签检查器" src="./docs/assets/showcase/zh-CN/hero-article-sandbox-dark.png" width="100%" />
</details>

---

<a id="移动端应用"></a>

## 移动端应用（`apps/mobile`）

移动端基于 Expo 58 与 React Native 0.88（Fabric）构建，与 Web 端复用同一套 SQLite 离线同步引擎。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/zh-CN/mobile-showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/zh-CN/mobile-showcase.png" />
  <img alt="Inkade 移动端 Android 15 五屏实拍：今日、待办、收件箱、资料库与离线阅读" src="./docs/assets/showcase/zh-CN/mobile-showcase.png" width="100%" />
</picture>

- **原生壳与本地全文检索。** 四个主 Tab（`今日`、`待办`、`收件箱`、`资料库`）、底部拇指区 `+` 速记入口、本地 SQLite FTS5 秒级搜索，中英文 100% 键对称。
- **内置离线编辑画布。** 富文本阅读与长文/大纲编辑运行于随安装包打包的静态 `@inkade/editor-host` 产物，不依赖远程 JS 热更新。
- **纯离线本地库优先。** 首次安装可在 `local_only` 模式下直接离线使用，后续连接服务器时通过 `expo-sqlite` 无缝迁移或同步。
- **系统级集成与安全擦除。** 令牌仅存储在系统 Keychain / Keystore（`expo-secure-store`），登出或吊销时物理清除本地 SQLite 文件；支持 Android 系统分享（`ACTION_SEND`）、Android 桌面小组件、iOS Share Extension 与 WidgetKit。

<details>
<summary>展开查看 5 张 1080×2400 单屏原图</summary>
<br />
<table>
  <tr>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/daily.png"><img src="./docs/assets/showcase/zh-CN/mobile/daily.png" width="100%" alt="今日" /></a><br /><sub>今日</sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/tasks.png"><img src="./docs/assets/showcase/zh-CN/mobile/tasks.png" width="100%" alt="待办" /></a><br /><sub>待办</sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/inbox.png"><img src="./docs/assets/showcase/zh-CN/mobile/inbox.png" width="100%" alt="收件箱" /></a><br /><sub>收件箱</sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/library.png"><img src="./docs/assets/showcase/zh-CN/mobile/library.png" width="100%" alt="资料库" /></a><br /><sub>资料库</sub></td>
    <td width="20%" align="center"><a href="./docs/assets/showcase/zh-CN/mobile/reader.png"><img src="./docs/assets/showcase/zh-CN/mobile/reader.png" width="100%" alt="离线阅读" /></a><br /><sub>离线阅读</sub></td>
  </tr>
</table>
</details>

---

<a id="网页剪藏扩展"></a>

## 网页剪藏扩展（`apps/clipper`）

纯 MIT 协议的 Manifest V3 浏览器扩展，支持 Chrome、Edge 与 Firefox。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/zh-CN/clipper-showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/zh-CN/clipper-showcase.png" />
  <img alt="Inkade 网页剪藏扩展 Chromium 实拍：一键剪藏弹窗、W3C 网页高亮与划词浮条、Shadow DOM 沉浸阅读视图与伴随侧边栏" src="./docs/assets/showcase/zh-CN/clipper-showcase.png" width="100%" />
</picture>

- **一键弹窗与站点适配。** 在浏览器 DOM 内通过 `defuddle` 与 8 套站点适配器提取干净 Markdown，套用 Liquid 模板，并在后台防盗链镜像图片为工作区附件。
- **W3C 网页高亮与划词浮条。** 在隔离的 `#inkade-clipper-root` Shadow DOM 内回显持久化多色高亮，不污染宿主样式；划词即可弹出浮条记批注或剪藏片段。
- **Shadow DOM 沉浸阅读视图。** 一键切换无干扰阅读排版（浅色、暖纸、柔灰、深色），配合可折叠侧轨浏览目录与本页已同步高亮。
- **伴随侧边栏与离线队列。** 在原网页旁查看入库状态、批注与知识回忆，并派发给外部编程工具；断网或令牌失效时暂存本地待传队列，重连后继续同步。

<details>
<summary>展开查看 4 张 2880×1780 Retina Google Chrome 实拍原图</summary>
<br />
<table>
  <tr>
    <td width="50%" align="center"><a href="./docs/assets/showcase/zh-CN/clipper/popup.png"><img src="./docs/assets/showcase/zh-CN/clipper/popup.png" width="100%" alt="一键剪藏弹窗" /></a><br /><sub>剪藏弹窗</sub></td>
    <td width="50%" align="center"><a href="./docs/assets/showcase/zh-CN/clipper/highlights.png"><img src="./docs/assets/showcase/zh-CN/clipper/highlights.png" width="100%" alt="网页 W3C 高亮与划词浮条" /></a><br /><sub>W3C 高亮</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><a href="./docs/assets/showcase/zh-CN/clipper/reader.png"><img src="./docs/assets/showcase/zh-CN/clipper/reader.png" width="100%" alt="Shadow DOM 沉浸阅读视图与高亮侧轨" /></a><br /><sub>阅读视图</sub></td>
    <td width="50%" align="center"><a href="./docs/assets/showcase/zh-CN/clipper/sidepanel.png"><img src="./docs/assets/showcase/zh-CN/clipper/sidepanel.png" width="100%" alt="伴随侧边栏与网页同步高亮" /></a><br /><sub>伴随侧边栏</sub></td>
  </tr>
</table>
</details>

---

<a id="安全边界与离线同步"></a>

## 安全边界与离线同步

### 数据库级硬隔离

- **全入口 SQL 作用域下推。** 令牌作用域（`spaceIds`、`tagAllowlist`、`allowedEntityTypes`、`allowedTrustTiers`、`permission`、`denyHardDelete`）在 REST、`/mcp`、SSE 事件、Sync V4、FTS5 全文检索与向量检索六处入口统一编译为 SQL 条件；空允许集直接 fail-closed 为 `0 = 1`。
- **所有者签署指导文档。** 空间与项目可挂载经所有者签署的指导文档；一旦文档被修改或信任等级降级，SQLite 触发器会自动撤销签署。
- **五级内容信任标识。** 所有可检索记录携带信任等级（`owner_authored`、`agent_authored`、`external_clip`、`external_ingest`、`collaborator_input`），Context Packs 默认排除外部剪藏与外部导入以防范间接提示注入。
- **跨实体批次可逆审计。** Agent 的多实体写操作共享 `batchId` 与乐观锁校验，支持一键原子回滚文档、大纲节点、任务、链接与评论改动。
- **双源零 Cookie 沙盒。** 交互式 HTML/JS 产物运行在独立的 `*.sandbox` 源，剥离 Cookie 并启用严格 CSP；不可信 SVG/HTML 下载强制返回 `Content-Disposition: attachment` 与 `X-Content-Type-Options: nosniff`。

### 本地优先 SQLite 同步（TLA+ 形式化验证）

Web 与移动端共用同一套双区 SQLite 适配器（`@inkade/sync-engine/sqlite-adapter`）。待提交改动保存在独立的 Outbox 区中，副本重建不会丢失离线编辑；本地检索基于支持 CJK 与 Emoji 分词的 `local_replica_fts`。

- **Web 端零 COOP/COEP 响应头依赖。** 在 Dedicated Worker 中运行同步 `wa-sqlite`（OPFS），隐私模式下自动降级至 `IDBBatchAtomicVFS`；大于 1 MiB 的待传附件自动溢出至外部侧车存储。
- **多标签页协调。** 通过 Web Locks 选主与 RPC 幂等去重避免多标签切换与重连重放产生重复写入。
- **形式化验证。** Sync V4 协议已在 [`.agents/skills/verify-sync-protocol/spec/`](./.agents/skills/verify-sync-protocol/spec/) 中通过 TLA+ / TLC 校验 15 条安全不变量与 3 条活性属性。完整表结构与协议细节见 [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)。

---

<a id="mcp-与开放集成"></a>

## MCP 与开放集成

Inkade 不绑定任何商业 IDE 或 Agent 宿主，提供三种接入方式：

| 接入方式 | 适用场景 | 入口与复用包 |
| :--- | :--- | :--- |
| **MCP + SSE + CLI** | Claude Code、Codex、Cursor、OpenCode、Pi、Copilot、Antigravity | `POST /mcp`、`GET /api/v1/events`、`@inkade/cli`（4 套 Hook 方言、7 套宿主配置） |
| **Web 嵌入面板** | 在桌面或云端 Agent 宿主内嵌入完整工作台 | `?embed=1&chrome=minimal`、60s 单次 `embedTicket`、`@inkade/sdk/embed` |
| **无头 TypeScript SDK** | 自研外壳、后台进程、React Native 或终端工具 | `@inkade/sdk`（纯 HTTP/SSE）、`@inkade/client-runtime`、`@inkade/ade-kit` |

<details>
<summary>展开查看 MCP 目录：10 个工具集共 40 个工具、8 个资源与 3 个工作流 Prompt</summary>

只读令牌仅可见 16 个只读工具。预设档位：`knowledge`、`daily`、`execution`、`ade`、`all`。

| 工具集 | 数量 | 工具列表 |
| :--- | :---: | :--- |
| `core` | 4 | `whoami_scope`, `list_spaces`, `ensure_space_path`, `update_space` |
| `docs` | 13 | `search_documents`, `list_documents`, `get_document`, `inspect_document_revisions`, `create_upload_url`, `get_context_pack`, `list_templates`, `upsert_document`, `scaffold_document`, `patch_document_section`, `trash_document`, `clip_url`, `create_from_template` |
| `outline` | 3 | `get_daily_outline`, `append_outline_node`, `batch_mutate_outline` |
| `tasks` | 3 | `manage_task`, `delegate_task`, `cancel_task` |
| `projects` | 1 | `manage_project` |
| `comments` | 2 | `manage_comment`, `reply_comment_thread` |
| `entities` | 5 | `discover_schema`, `query_entities`, `manage_entity_link`, `manage_object_type`, `manage_object` |
| `ade` | 6 | `list_bound_threads`, `get_thread_binding`, `manage_thread_binding`, `request_human_decision`, `poll_wake_events`, `get_viewer_context` |
| `artifacts` | 2 | `validate_document_artifact`, `upsert_document_artifact` |
| `admin` | 1 | `get_audit_logs` |

- **资源端点：** `inkade://scope`、`inkade://daily/today`、`inkade://doc/{id}`、`inkade://pack/{slug}`、`inkade://entity/{entityType}/{entityId}`、`inkade://projects/{projectId}/context`、`inkade://tasks/focus`
- **工作流 Prompt：** `sync_research_round`、`daily_triage_and_plan`、`review_document_marginalia`

</details>

完整的 SDK、短票握手与反代流式透传指南见 [`docs/INTEGRATION-GUIDE.md`](./docs/INTEGRATION-GUIDE.md)。

---

<a id="多端客户端与仓库结构"></a>

## 多端客户端与仓库结构

| 客户端 / 组件 | 目录 | 简介 |
| :--- | :--- | :--- |
| **Web 工作台与 PWA** | [`apps/web`](./apps/web) | React 19、TanStack Router / Query、离线 `wa-sqlite`、`/quick-capture`、统一文档与待办 `/trash`、`/share`、`/site` |
| **自托管服务端** | [`apps/server`](./apps/server) | Bun + Hono REST API、`/mcp`、SSE、Sync V4、独立沙盒宿主与可选拆分 Worker 节点 |
| **桌面端** | [`apps/desktop`](./apps/desktop) | Tauri v2 外壳、全局快捷键快记、本地独立 Sidecar 与 SHA-256 校验 Markdown 目录镜像 |
| **网页剪藏扩展** | [`apps/clipper`](./apps/clipper) | 纯 MIT MV3 扩展（Chrome / Edge / Firefox），支持 W3C 高亮回显与防盗链图片镜像 |
| **移动端** | [`apps/mobile`](./apps/mobile) | React Native（Expo 58）客户端，内置 `expo-sqlite` 同步与离线编辑画布 |
| **配套 CLI 与插件** | [`packages/cli`](./packages/cli) | `inkade mcp \| hook \| watch \| profile \| doctor \| auth` 与 `bun run build:plugins` |

<details>
<summary>展开查看单仓包结构（13 packages · 5 apps）</summary>

```text
packages/core            领域类型、实体注册表（27 内置类型 + custom:*）、查询 AST、Sync V4 与 MCP 契约
packages/i18n            经 check:i18n 守护的 en-US / zh-CN 键对称词典
packages/migration-core  跨端迁移编排核心
packages/clipper-core    共享网页提取（defuddle + 8 站点适配）与 Liquid 模板引擎
packages/db              SQLite WAL + FTS5 Schema、Drizzle 迁移与 8 个领域 Stores
packages/sync-engine     Web / Mobile 统一双区 SQLite 同步引擎（wa-sqlite / expo-sqlite）
packages/sdk             零 Zod 纯 HTTP / SSE 客户端（.、./embed、./react）
packages/client-runtime  合流 core、sdk 与 sync-engine 的无头客户端运行时
packages/ade-kit         宿主中立的空间路由、会话同步与纠偏辅助
packages/cli             配套 CLI 与 ADE 插件桥构建器
packages/ui              Base UI + Tailwind v4 组件库、3 套 CSS 皮肤与 4 套图标包
packages/editor          Tiptap / ProseMirror 文章与大纲编辑器、Shiki、Mermaid、KaTeX 与 PDF
packages/editor-host     嵌入 apps/mobile 的独立零路由离线编辑画布
```

</details>

---

## 数据所有权与备份

你的数据始终以标准开放格式掌握在自己手中：

- **全量工作区 ZIP 导出与导入。** 完整打包标准 Markdown、附件、任务、项目及 `_inkade/backup-manifest.json` 校验清单。
- **纯 TypeScript `.docx` 双向往返。** 不依赖外部二进制即可导入导出 `.docx` 文档。
- **桌面端 Markdown 镜像。** 将工作区实时同步为本地纯 Markdown 目录，并带 SHA-256 冲突检测。
- **持续 WAL 复制。** [`docker-compose.split.yml`](./docker-compose.split.yml) 提供可选的 Litestream 与 MinIO/S3 备份配置。

---

<a id="项目现状与取舍"></a>

## 项目现状与取舍

Inkade 当前处于 1.0 前的持续迭代阶段（`0.1.0`），部署前请先了解以下边界：

- **单写者 SQLite 架构定位。** 面向个人知识库与中小团队单机自托管场景（重型 PDF/FTS 计算可水平拆分到无状态 Worker 容器），并非多区域分布式数据库集群。
- **各端构建现状。** Web PWA、Docker 自托管镜像、Chrome/Firefox MV3 剪藏扩展、CLI、桌面端（Tauri v2）与 Android Release APK 均可直接从源码构建；iOS 原生工程需在 macOS 上通过 `expo prebuild` 与 Xcode 编译。
- **前置环境要求。** 自托管需要 Docker 与 Docker Compose；本地开发需要 Bun `>= 1.3`；构建桌面端需 Rust 工具链；构建 Android 安装包需 JDK 17 与 Android SDK。

---

## 开发验证、安全响应与开源许可

提交 Pull Request 前，建议在本地运行以下检查：

```bash
bun run lint:changed && bun run typecheck && bun run test
bun run check:static          # 20 项并发门禁（许可证、i18n、Schema、健康度与边界）
bun run test:e2e              # Playwright 端到端测试（Web、扩展与无障碍）
```

如需使用预设主题（`warm-paper`、`pure-graphite`、`studio-fog`、`museum-snow`）重新生成 README 展示图：

```bash
bun run build:web
bun run capture:showcase -- --theme warm-paper --dark-theme pure-graphite
bun run capture:mobile-showcase -- --compose-only --locale both
bun run capture:clipper-showcase -- --locale both          # 依赖本地 cua-driver 与 Google Chrome；加 --compose-only 仅重合成主题
```

### 详细文档

- [系统架构](./docs/ARCHITECTURE.md) · [技术选型](./docs/TECH-STACK.md) · [部署运维](./docs/DEPLOYMENT.md) · [宿主集成指南](./docs/INTEGRATION-GUIDE.md)
- [设计系统规范](./docs/UX-DESIGN-SYSTEM.md) · [移动端架构](./docs/MOBILE-ARCHITECTURE.md) · [剪藏扩展架构](./docs/CLIPPER-ARCHITECTURE.md)
- [开发标准](./docs/DEVELOPMENT-STANDARDS.md) · [门禁账本](./GATES.md) · [安全策略](./SECURITY.md) · [更新日志](./CHANGELOG.md) · [第三方声明](./THIRD-PARTY-NOTICES.md)

如发现安全漏洞，请按 [`SECURITY.md`](./SECURITY.md) 中的流程私下报告。

本项目基于 **[MIT License](./LICENSE)** 开源。所有运行时依赖均限定在宽松开源协议（MIT、Apache-2.0、BSD、ISC、CC0-1.0），零 AGPL、GPL 或 BSL 代码，每次运行 `bun run check:licenses` 自动核验。
