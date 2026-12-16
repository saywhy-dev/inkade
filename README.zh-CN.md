<div align="center">

<img src="./apps/web/public/icon.svg" width="68" height="68" alt="Inkade" />

<h1>Inkade</h1>

<p><strong>面向人类与自主编程 Agent 的开源知识中枢。</strong></p>

<p>在同一工作台沉淀长文研究与每日大纲，以服务端 SQL 级硬权限接入 Claude Code / Cursor / Codex，并运行双源隔离交互沙盒 —— 100% 自托管、纯 MIT 协议。</p>

<p>
  <a href="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="MCP V2: 40 工具" src="https://img.shields.io/badge/MCP%20V2-40%20Tools%20%2B%20Resources-10b981?style=flat-square" />
  <img alt="自托管 SQLite" src="https://img.shields.io/badge/Self--Hosted-SQLite%20WAL%20%2B%20FTS5-0f766e?style=flat-square" />
</p>

<p>
  <a href="./README.md">English</a>
  &nbsp;·&nbsp;
  <strong>简体中文</strong>
  &nbsp;·&nbsp;
  <a href="#快速上手">快速上手</a>
  &nbsp;·&nbsp;
  <a href="#核心特性与实景预览">核心特性</a>
  &nbsp;·&nbsp;
  <a href="#接入任意-mcp-agent">连接 AI</a>
  &nbsp;·&nbsp;
  <a href="#多端生态与开放协议">多端生态</a>
  &nbsp;·&nbsp;
  <a href="#与同类开源方案对比">方案对比</a>
  &nbsp;·&nbsp;
  <a href="#架构与部署">系统架构</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/hero-article-sandbox-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/hero-article-sandbox-light.png" />
  <img alt="Inkade 三栏工作台：左侧空间导航、中间文档与双源交互沙盒、右侧 Agent 实时线程与动态检查器" src="./docs/assets/showcase/hero-article-sandbox-light.png" width="100%" />
</picture>

<sub><em>完整三栏工作台（自动随 GitHub 浅色/深色主题切换）：左栏空间与置顶 · 中栏长文工作台与零 Cookie 交互沙盒 · 右栏 Claude Code &amp; Codex 实时协作线程与审计动态。</em></sub>

</div>

---

## 为什么选择 Inkade？

当下的 AI 研发与调研流割裂在两端：IDE 内置便签被锁死在单一宿主内，而传统笔记工具多将 AI 当成缺乏边界的文件倾倒区。**Inkade** 用一套 **100% MIT 协议**的自托管底座把两端合二为一：

- **人类与 Agent 共写不互踩**：同时提供**稳定节点每日大纲**与**纯净 Markdown 长文/剪藏**，配合修订快照与行内 Track Changes，人类编辑与 Agent 回写互不覆盖、不断链。
- **服务端 SQL 级硬权限，不靠提示词「自觉」**：每个 Agent 令牌都按空间树、标签、文档类型与权限档位严格受限（默认锁定禁止物理删除），并在 REST、`/mcp`、FTS5 检索、SSE 与 HTTP Sync V3（`/api/v1/sync/*`）间统一生效，且支持一键整批回滚。
- **宿主中立协议 + 双源隔离交互沙盒**：原生 **Streamable HTTP `/mcp`**、`?embed=1` 嵌入协议与无 DOM React SDK 可接入任意 Agent 或宿主；Agent 可在零 Cookie 的 `*.sandbox` 隔离域名中发布交互式模拟器和图表组件，并与工作台明暗主题实时联动。
- **可定制的克制界面，零协议锁定**：内置 **10 套纯 CSS 皮肤 × 5 套开放许可图标包**（支持自动联动与悬停实时预览）、4 档表面明暗与完整中英双语，依赖树零 AGPL / GPL / BSL 代码。

---

## 快速上手

### 1. Docker Compose 一键自托管（推荐）

单容器一体化承载 API、原生 `/mcp`、SSE（`/api/v1/events`）、HTTP Sync V3（`/api/v1/sync/*`）、Web PWA、双源沙盒宿主与持久化 SQLite WAL 存储：

```bash
git clone https://github.com/saywhy-dev/inkade.git && cd inkade
bun run init:env   # 自动生成 .env 与 64 位随机 INKADE_AUTH_SECRET
# 可选：编辑 .env 设置公网域名对应的 INKADE_BASE_URL 与沙盒源
docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

首次打开实例完成**所有者（Owner）账号初始化**后，公开注册入口会自动上锁（返回 `403 SIGNUP_DISABLED`，除非显式设置 `INKADE_ALLOW_SIGNUP=true`）。

### 2. 本地开发启动（`Bun >= 1.3`）

```bash
bun install

# 终端 1 — 服务端、/mcp、SSE、HTTP Sync V3 与沙盒宿主（http://localhost:3456）
INKADE_LOCAL_AUTO_AUTH=true bun run dev:server

# 终端 2 — React + Vite Web 工作台（http://localhost:5173）
bun run dev:web

# 可选 — 注入真实演示数据集（空间、双源沙盒长文、Agent 协作线程、看板与图谱）
bun run scripts/seed-showcase.ts --url http://localhost:3456
```

> [!CAUTION]
> 切勿在公网环境中开启 `INKADE_LOCAL_AUTO_AUTH=true`。公网部署请保持登录认证启用，并配置高强度随机 `INKADE_AUTH_SECRET`。

### 3. 接入任意 MCP Agent

<a id="接入任意-mcp-agent"></a>

在 **Connect AI（`/connect`）** 或 **设置 → 权限令牌** 签发最小权限令牌，直接填入 Claude Code、Cursor、Codex、Antigravity、Copilot、OpenCode、Pi、BB / Paseo 或任意 MCP 客户端（可用 `?toolsets=knowledge|daily|ade|all` 按需裁剪工具集）：

```json
{
  "mcpServers": {
    "inkade": {
      "type": "http",
      "url": "http://localhost:3456/mcp",
      "headers": {
        "Authorization": "Bearer ink_your_scoped_token"
      }
    }
  }
}
```

---

## 核心特性与实景预览

### 每日大纲（Daily Outliner）、实时 Agent 派发与 Focus 右栏
在稳定节点树上组织每日任务与研究脉络，搭配右侧 **Focus 栏**。任意节点均可一键派发给外部编程 Agent，行内实时呈现 `Running` / `Done` / `Waiting` 胶囊、随时下发纠偏指令，并将结构化结论精准写回子节点。

<img alt="Inkade 每日大纲、实时 Claude Code 与 Codex 线程绑定及右侧 Focus 栏" src="./docs/assets/showcase/daily-outline-threads.png" width="100%" />

### 一键连接 AI（`/connect`）、权限围栏与透明 Context Packs
可视化签发按空间、标签、类型受限的最小权限令牌（`read` / `append` / `write` / `admin`），一键复制 **9 类主流 AI 宿主**配置，并基于 40 个高内聚 MCP V2 工具按透明 Token 预算组装 **Context Packs**（`inkade://pack/{slug}`）。

<img alt="Inkade AI 连接控制台、Scoped MCP 权限围栏与 9 类主流宿主预设" src="./docs/assets/showcase/connect-mcp-scopes.png" width="100%" />

### 10 套纯 CSS 皮肤 × 5 套可切换语义图标包
在不破坏布局几何、无需刷新页面的前提下自由切换视觉风格。将 **10 套纯 CSS 皮肤**（`inkade`、`minimal`、`modern-apple`、`linear`、`sketch`、`cuicui`、`mastra`、`rig`、`xp`、`windows-98`）与 **5 套开放许可图标包**（`Solar Linear`、`Solar Duotone`、`Lucide`、`Phosphor`、`Pixelarticons` —— 242 枚键对称语义图标、皮肤自动联动、按需懒加载与悬停实时预览）正交组合。

<img alt="Inkade 2×2 多皮肤与自动匹配图标包实景对比" src="./docs/assets/showcase/multi-skin-themes.png" width="100%" />

<img alt="Inkade 5 套可切换语义图标包实景对比与悬停实时预览" src="./docs/assets/showcase/icon-packs-showcase.png" width="100%" />

### 全景工作台视图一览

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/library-powertable.png"><img alt="结构化文档库 PowerTable" src="./docs/assets/showcase/library-powertable.png" width="100%" /></a>
      <br /><strong>结构化文档库与 PowerTable</strong> — 列表、强类型表格、网格、看板与全局划线流 5 视图，支持空间自定义属性、文章内嵌实时 <code>inkade-view</code> 查询块与闭卷带引文 Ask AI。
    </td>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/tasks-kanban.png"><img alt="全局统一任务看板与日程轴" src="./docs/assets/showcase/tasks-kanban.png" width="100%" /></a>
      <br /><strong>全局统一任务与日程轴</strong> — 自动汇聚大纲待办与 Markdown <code>- [ ]</code> 勾选框，支持列表、排期/优先级看板及接入外部 ICS 订阅的 FullCalendar 日程视图。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/knowledge-graph.png"><img alt="WebGL 知识图谱" src="./docs/assets/showcase/knowledge-graph.png" width="100%" /></a>
      <br /><strong>WebGL 知识图谱</strong> — 同屏呈现 <code>[[双向链接]]</code>、跨大纲镜像连线与混合语义关联，按空间、文档类型、标签秒级筛选。
    </td>
    <td width="50%" valign="top">
      <a href="./docs/assets/showcase/presentation-mode.png"><img alt="16:9 演示模式与公开数字花园" src="./docs/assets/showcase/presentation-mode.png" width="100%" /></a>
      <br /><strong>16:9 演示、DOCX 与数字花园</strong> — Markdown 一键转演示幻灯片（Shiki/Mermaid + 隔离演者备注）、纯 TS <code>.docx</code> 无损往返，以及只读 <code>/share</code> 与 <code>/site</code> 发布。
    </td>
  </tr>
</table>

<details>
<summary>展开查看 Dark 深色模式完整三栏首图</summary>
<br />
<img alt="Inkade Dark 深色模式完整三栏工作台与双源沙盒及 Agent 检查器" src="./docs/assets/showcase/hero-article-sandbox-dark.png" width="100%" />
</details>

---

## 多端生态与开放协议

| 终端 / 协议 | 目录位置 | 核心能力 |
| :--- | :--- | :--- |
| **Web 工作台 & PWA** | `apps/web` | 完整三栏工作台、离线缓存 PWA、`/quick-capture`、`/share/$token`、`/site/$slug` |
| **轻量桌面端** | `apps/desktop` | Tauri v2 桌面壳，支持全局悬浮快记快捷键、原生桥接，以及本地独立 Sidecar / 远端托管双模式 |
| **官方网页剪藏扩展** | `apps/clipper` | 纯 MIT Manifest V3（Chrome / Edge / Firefox），支持 W3C 双向高亮与防盗链图片镜像 |
| **配套命令行 CLI** | `packages/cli` | `inkade mcp \| hook \| watch \| profile \| doctor \| auth`，打通本地 Agent 钩子与诊断 |
| **移动端客户端** | `apps/mobile` | Expo React Native 轻客户端，支持 SQLite 离线变更队列同步 |
| **三大开放集成通道** | `packages/sdk`, `packages/ade-kit` | Streamable HTTP `/mcp`、`?embed=1` 宿主嵌入协议（`inkade.embed.v1`）与无 DOM `@inkade/sdk/react`（[宿主集成指南](./docs/INTEGRATION-GUIDE.md)） |

---

## 与同类开源方案对比

| 能力维度 | **Inkade** | Notion / AFFiNE / Outline | Obsidian |
| :--- | :--- | :--- | :--- |
| **开源协议** | **100% MIT（零 GPL/AGPL/BSL）** | 闭源 / AGPL / BSL-1.1 | 闭源应用 |
| **内容引擎** | **稳定大纲树 + 纯净 Markdown 双引擎** | 单一 Block JSON 或纯 Markdown | 本地 Markdown 文件 |
| **原生 MCP 服务** | **内置 Streamable HTTP `/mcp`（40 工具）** | 外部或社区胶水桥接 | 社区插件 |
| **Agent 权限边界** | **SQL 级空间/标签/类型下推 + 一键回滚** | 工作区级或仅靠 Prompt 约束 | 全盘本地文件系统暴露 |
| **交互式沙盒** | **零 Cookie `*.sandbox` 源 + CSP + 主题同步** | 无或同域弱隔离 | 受限本地脚本 |
| **Agent 线程协同** | **原生节点/文档绑定 + Focus 栏实时纠偏** | 非原生能力 | 非原生能力 |
| **网页剪藏** | **官方 MIT MV3 扩展 + 防盗链图片镜像** | 支持不一 / 闭源 | 社区 / 官方插件 |
| **多皮肤与图标** | **10 套 CSS 皮肤 × 5 套图标包（Auto + 实时预览）** | 仅基础浅色 / 深色 | 依赖社区 CSS 主题 |

---

## 架构与部署

```mermaid
flowchart LR
  Clients["Web PWA · Tauri 桌面端<br/>MV3 剪藏 · 移动端 · CLI"] --> Server["单进程 Hono 服务 (:3456)<br/>REST · /mcp · SSE · HTTP Sync V3"]
  Agents["Claude Code · Cursor · Codex<br/>Antigravity · OpenCode · 任意 MCP"] -->|受限 Bearer /mcp| Server
  Server -->|SQL 权限下推| DB[("SQLite WAL + FTS5<br/>InkadeDbKernel + 7 领域 Stores")]
  Server -->|零 Cookie 短票| Sandbox["双源 *.sandbox 隔离宿主<br/>强 CSP · 实时主题桥接"]
```

- **生产部署建议**：推荐使用 **单台 VPS + Docker Compose + Caddy / Nginx**（在 `/api/v1/events` SSE 路由关闭响应缓冲），或使用 **家庭主机 + Cloudflare Tunnel（`cloudflared`）** 实现零公网端口暴露与 R2 / Litestream 增量备份。因服务端直接依赖 `bun:sqlite` WAL/FTS5、事务性 Sync Engine（`sync_changelog` / `sync_entity_checksums`）、本地文件系统 Blob（`INKADE_DATA_DIR`）、内存 `@orama/orama` 与 `croner` 调度器，暂不支持纯 Cloudflare Workers / D1 无状态直跑。详见 **[`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)**。

<details>
<summary>展开查看单仓包结构（11 packages · 5 apps）</summary>

```text
packages/core          零 IO 领域契约（Zod v4）、TokenScope SQL 谓词、MCP V2 单源定义（40 工具 / 10 工具集）、AST 与 Diff
packages/i18n          100% 键对称的 zh-CN / en-US 双语词典，由 ESLint 与自动化门禁守护
packages/clipper-core  浏览器扩展与服务端共用的网页正文提取（defuddle + 8 大站点适配）与 Liquid 模板引擎
packages/db            Drizzle SQLite (WAL + FTS5) 单源基线 + InkadeDbKernel + 7 个领域 Store（object、work、proseTree、blob、searchRag、syncAudit、workspaceAuth）
packages/sdk           3 个清晰子入口（./、./embed、./react）+ 零 DOM 生命周期控制器
packages/sync-engine   Web & Mobile 统一 SQLite 双区离线同步引擎（Outbox + Replica）
packages/ade-kit       宿主中立的工程→空间路由、线程状态同步与纠偏辅助
packages/cli           配套 CLI（inkade mcp | hook | watch | profile | doctor | auth）
packages/ui            Control UI（通道 3）+ Base UI + Tailwind v4 + 10 套 CSS 皮肤 + 5 套语义图标包（零 core/sdk 耦合）
packages/editor        5 层单向 DAG 编辑器包（/core、/article、/outline、/reader、/composer、/render）、Shiki、Mermaid、KaTeX 与 PDF
packages/editor-host   独立零路由嵌入式编辑器宿主（core + editor + ui + i18n；Vite 产物直接同步移动端资源）

apps/server            单进程 Hono 服务（19 域 REST + /mcp + SSE + HTTP Sync V3 + 双源沙盒宿主）
apps/web               React 19 + Vite + TanStack Router/Query 工作台、响应式 PWA、/quick-capture、/share 与 /site
apps/clipper           MIT Manifest V3 浏览器剪藏扩展（W3C 双向高亮、侧边栏、防盗链图片镜像）
apps/desktop           Tauri v2 桌面外壳（本地独立 Sidecar + 远端托管双模式）+ 全局悬浮快记快捷键
apps/mobile            Expo React Native 轻客户端壳（SQLite 离线变更队列同步）
```

</details>

<details>
<summary>展开查看工程质量与防腐门禁（10 项自动化检查）</summary>

```bash
bun run check:static       # 14 项并发静态门禁：licenses、i18n、motion、css-tokens、icons、test-hygiene、mcp-ssot、knip、deps、health、artifacts、orphans、fts-schema、ratchet-lock
bun run lint               # 全仓 ESLint（自定义 inkade-arch/* 架构规则 + 零硬编码 UI 文案拦截）
bun run typecheck          # 全仓增量 TypeScript 严格检查（含 workspaces、scripts、e2e）
bun run test               # 分片并行单测 + CPU 隔离性能基准测试
bun run check:coverage     # 核心工作区 LCOV 覆盖率棘轮门禁
bun run test:mutation      # 核心与安全靶点 AST 变异测试门禁（>= 85% 击杀率）
bun run build:web && bun run scripts/check-web-bundle-budget.ts
bun run --filter @inkade/clipper build && bun run --filter @inkade/clipper verify
bun run verify:e2e         # 真实 HTTP + /mcp + SSE + PWA 端到端冒烟测试
bun run test:e2e           # 并行 Playwright 端到端测试（含 WCAG 2.1 AA 对比度与 ARIA 门禁）
```

</details>

---

## 文档与开源许可

- [系统架构蓝图](./docs/ARCHITECTURE.md) · [部署运维手册](./docs/DEPLOYMENT.md) · [宿主集成指南](./docs/INTEGRATION-GUIDE.md) · [设计系统规范](./docs/UX-DESIGN-SYSTEM.md) · [工程开发标准](./docs/DEVELOPMENT-STANDARDS.md) · [安全策略](./SECURITY.md)

本项目基于 **[MIT License](./LICENSE)** 开源，依赖树中禁止引入任何 AGPL / GPL / BSL 组件。
