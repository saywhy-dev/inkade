<div align="center">

<h1>Inkade</h1>

<p><strong>本地优先、纯 MIT 协议的 AI 时代个人知识中枢与宿主中立 Agent 协作底座</strong></p>

<p>
  <a href="./README.md">English</a>
  &nbsp;·&nbsp;
  <a href="./README.zh-CN.md"><strong>简体中文</strong></a>
  &nbsp;·&nbsp;
  <a href="./docs/ARCHITECTURE.md">系统架构蓝图</a>
  &nbsp;·&nbsp;
  <a href="./docs/DEPLOYMENT.md">部署运维手册</a>
  &nbsp;·&nbsp;
  <a href="./docs/INTEGRATION-GUIDE.md">宿主集成指南</a>
  &nbsp;·&nbsp;
  <a href="./SECURITY.md">安全策略</a>
</p>

<p>
  <a href="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/saywhy-dev/inkade/actions/workflows/ci.yml/badge.svg" /></a>
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg" />
  <img alt="TypeScript Strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6.svg" />
  <img alt="MCP V2 Streamable HTTP" src="https://img.shields.io/badge/MCP%20V2-36%20Tools%20%2B%20Resources-10b981.svg" />
  <img alt="双引擎: 大纲 + Markdown" src="https://img.shields.io/badge/%E5%8F%8C%E5%BC%95%E6%93%8E-%E5%A4%A7%E7%BA%B2%20%2B%20Markdown-171717.svg" />
  <img alt="SQLite WAL + FTS5" src="https://img.shields.io/badge/Storage-SQLite%20WAL%20%2B%20FTS5-0f766e.svg" />
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/showcase/hero-article-sandbox-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/showcase/hero-article-sandbox-light.png" />
  <img alt="Inkade 文档工作台：双源隔离交互沙盒与页边批注审阅流" src="./docs/assets/showcase/hero-article-sandbox-light.png" width="100%" />
</picture>

</div>

---

## 为什么构建 Inkade？

当下的 AI 研究与研发工作流长期割裂在两个世界中：

- **ADE / IDE 内置便签**：离编码会话很近，但知识被锁死在单一宿主工具内部，缺少网页剪藏、长文调研排版、跨引擎任务管理与长期知识沉淀。
- **传统笔记与知识库**（Notion、Obsidian、Logseq、Outline、Memos）：要么采用非完全宽松开源协议（AGPL / BSL / 闭源），要么仅靠外挂胶水对接 AI，缺乏节点级会话绑定、服务端 SQL 级硬权限边界、可回滚审计账本与安全的交互式沙盒能力。

**Inkade** 采用 **100% 宽松开源协议（MIT）** 与全栈严格 TypeScript 架构，围绕**通用知识原语**与**宿主中立开放协议**构建完整闭环：

1. **双引擎内容模型**：**稳定 `nodeId` 每日大纲树**（`fractional-indexing`）+ **纯净 Markdown 长文与网页剪藏**（`remark` AST 章节级 Patch、修订快照与行内 Track Changes），彻底杜绝人类编辑与 Agent 写入互相覆盖或破坏引用。
2. **服务端 SQL 级硬边界与可逆自治**：按 `Space` 目录继承、标签白名单、文档类型与权限级别（默认锁定 `denyHardDelete: true`）在 REST、原生 **Streamable HTTP `/mcp`**、FTS5 检索、SSE 实时流、Embed 通道与帧限幅 Yjs WebSocket 间统一生效，并配有可一键整批撤回的 **Quiet Autonomy 审计账本（`rollbackBatch`）**。
3. **宿主中立协同与双源沙盒**：原生 **MCP V2**（36 个高内聚工具、7 工具集 / 4 预设分片与标准投影 Resources）、`?embed=1` 宿主内嵌协议（`inkade.embed.v1`）、无 DOM `@inkade/sdk/react`，以及运行于无 Cookie 隔离域名（`*.sandbox`）并实时同步 Light/Dark 令牌的**双源交互式沙盒（Dual-Origin Artifacts）**。
4. **克制且可切换的现代界面**：基于 Control UI + Base UI + Tailwind v4 与语义图标引擎构建，内置 **10 套纯 CSS 皮肤**（`inkade`、`refined`、`modern-apple`、`linear`、`sketch`、`cuicui`、`mastra`、`rig`、`xp`、`windows-98`）、**5 套开放许可图标包**（`Solar Linear`、`Solar Duotone`、`Lucide`、`Phosphor`、`Pixelarticons`，支持随皮肤自动联动与手动锁定）以及 100% 键对称中英双语。

---

## 核心特性与最新实景预览

### 1. 文档工作台、双源隔离交互沙盒与批量页边批注
提供 `/docs/new` 无闪烁惰性草稿、左右分栏编辑、克制行内元信息条、右轨三标签可编辑检查器（`Properties` · `Relations` · `Activity`）、行内 Track Changes 修订对比与 PDF 批注阅读。Agent 可在长文内直接嵌入运行于 **`*.sandbox` 零 Cookie 隔离源**的交互式模拟器与数据组件（强 CSP + 主题同步 + `sources` 溯源），并与右侧批量页边批注（Marginalia）联动，将带精确锚点的审阅意见汇总派发回在线 Agent 会话。

<details>
<summary>展开查看 Dark 深色模式双源沙盒与页边批注实景截图</summary>
<br />
<img alt="Inkade Dark 模式双源沙盒与页边批注" src="./docs/assets/showcase/hero-article-sandbox-dark.png" width="100%" />
</details>

---

### 2. 每日大纲（Daily Outliner）、实时 ADE 会话绑定与右侧 Focus 栏
基于稳定节点 ID 组织每日工作流，搭配右侧 **Focus 栏**、写作期静默相关资料浮现与语音转骨架快速捕获。任意条目均可一键派发给外部 Agent（**Claude Code**、**Cursor**、**Codex**、**Antigravity**、**GitHub Copilot**、**OpenCode**、**Pi**、**BB / Paseo** 或任意自定义 slug），行内实时呈现 `Running` / `Done` / `Waiting` 状态胶囊，并把 Agent 结论结构化写回子节点。

<img alt="Inkade 每日大纲、实时 Agent 线程绑定与 Focus 栏" src="./docs/assets/showcase/daily-outline-threads.png" width="100%" />

---

### 3. 结构化文档库 PowerTable、空间自定义属性与多视图知识库
任意空间与全库支持 **5 种视图模式**：**列表（List）**、**PowerTable 强类型表格**（TanStack Table + 空间自定义属性 Schema + 行内编辑与列汇总）、**网格（Grid）**、**看板（Board）**与**跨文档全局划线流（Highlights Feed）**。支持在长文中嵌入动态 `inkade-view` 实时查询块、多选文档发起严格闭卷带引文 **Ask AI** 综合综述、保存自定义筛选视图以及按需触发可回滚的**知识库体检**。

<img alt="Inkade 文档库 PowerTable 与空间自定义强类型属性" src="./docs/assets/showcase/library-powertable.png" width="100%" />

---

### 4. 全局统一任务中心：列表、多维看板与 FullCalendar 日程轴
统一汇聚大纲待办节点（`outline_nodes`）与长文/剪藏中的 Markdown `- [ ]` 待办行（`document_tasks`），支持 **列表（List）**、**看板（Board）**（支持按排期 `Overdue` / `Today` / `Upcoming` / `Anytime` 或按优先级 `P1`–`P4` 切换分组）以及 **日程轴（Agenda）**（FullCalendar 时间轴 + 外部只读 ICS 日历订阅），内置自然语言快捷排期、耗时估算、保存视图、来源文档跳转与 Agent 状态透传。

<img alt="Inkade 全局统一任务看板" src="./docs/assets/showcase/tasks-kanban.png" width="100%" />

---

### 5. WebGL 知识图谱（双向链接 · 大纲镜像 · 语义关联）
基于 Sigma WebGL 画布集中呈现显式 `[[Wikilink]]` 引用、跨大纲 `Outline Mirror` 绿色镜像连线以及 `@orama/orama` 混合语义虚线关联，支持按空间、文档类型、标签与孤立节点秒级筛选与力导向重排。

<img alt="Inkade WebGL 知识图谱" src="./docs/assets/showcase/knowledge-graph.png" width="100%" />

---

### 6. 16:9 演示模式、纯 TS DOCX 往返与公开数字花园
任意带 `---` 分页符的 Markdown 文档均可一键进入 16:9 演示舞台，完整支持 GFM 表格、Shiki 代码高亮、Mermaid 流程图与独立演者备注抽屉（`<!-- notes: ... -->` 导出 `.docx` 时自动隔离，不外泄内部提词）。同时支持只读**单文公开分享（`/share/$token`）**与空间级**公开数字花园站点（`/site/$slug`）**（含白名单投影嵌入式视图）。

<img alt="Inkade 16:9 演示模式、Mermaid 架构图与演者备注抽屉" src="./docs/assets/showcase/presentation-mode.png" width="100%" />

---

### 7. 一键连接 AI（`/connect`）、MCP V2 权限围栏与透明 Context Packs
可视化签发按空间树、标签与文档类型受限的 Scoped Token（默认锁定 `denyHardDelete: true`），一键生成 **9 类主流宿主**（`Claude Code`、`Cursor`、`Codex`、`Antigravity`、`GitHub Copilot`、`OpenCode`、`Pi`、`BB / Paseo` 与通用 Streamable HTTP）接入配置；支持 **36 个 MCP V2 工具**按 7 工具集 / 4 场景预设（`?toolsets=knowledge|daily|ade|all`）按需裁剪、透明 BPE Token 计费的 **Context Packs**（`inkade://pack/{slug}`）以及 `inkade doctor` 一键诊断。

<img alt="Inkade AI 连接、Scoped MCP 权限控制台与多宿主配置生成" src="./docs/assets/showcase/connect-mcp-scopes.png" width="100%" />

---

### 8. 可组合多主题引擎、10 套纯 CSS 皮肤与 5 套可切换图标包
在不破坏布局几何契约、无需刷新页面的前提下，自由切换工作台视觉语言。将 **10 套纯 CSS Control UI 皮肤**（`inkade`、`refined`、`modern-apple`、`linear`、`sketch`、`cuicui`、`mastra`、`rig`、`xp`、`windows-98`）、**5 套开放许可语义图标包**（`Solar Linear`、`Solar Duotone`、`Lucide`、`Phosphor`、`Pixelarticons`，242 个语义图标 100% 键对称，非默认包按需懒加载 + `CacheFirst` 缓存，支持 `Auto` 随皮肤自动匹配与手动锁定）与 **4 档表面明暗**（浅色、暖象牙柔光、暗色、柔雾石板）、**4 种强调色**（墨靛、森绿、暖陶、石墨纯素）、**暖纸阅读模式（Sepia）**及 `Inset` / `Flush` 壳层风格正交组合，并在 **设置 → 外观（`/settings/appearance`）** 中支持悬停与方向键实时预览。

<img alt="Inkade 2×2 多皮肤与自动匹配图标包实景对比：Modern Apple + Solar Duotone、Linear 深色 + Lucide、Sketch 手绘 + Phosphor、Windows 98 + Pixelarticons" src="./docs/assets/showcase/multi-skin-themes.png" width="100%" />

<img alt="Inkade 5 套可切换语义图标包实景对比与外观设置悬停实时预览：Solar Linear、Solar Duotone、Lucide、Phosphor 与 Pixelarticons" src="./docs/assets/showcase/icon-packs-showcase.png" width="100%" />

---

## 与同类开源知识库对比

| 维度 | **Inkade** | Outline / AFFiNE / Memos | Obsidian（本地仓库） |
| :--- | :--- | :--- | :--- |
| **开源协议** | **100% MIT / 宽松依赖** | BSL-1.1 / AGPL / 混合协议 | 闭源应用 |
| **内容引擎** | **稳定大纲树 + 纯净 Markdown 双引擎** | 单一 Block JSON 或纯 Markdown | 本地 Markdown 文件 |
| **MCP 支持** | **原生内置 Streamable HTTP `/mcp`（36 工具 + 工具集分片 + Resources）** | 依赖社区胶水桥接 | 社区插件 |
| **权限与审计** | **服务端 SQL 级下推（Space / 标签 / 类型）+ 可回滚账本** | 通常仅工作区级或依赖 Prompt | 全盘本地文件系统暴露 |
| **交互式沙盒** | **双源无 Cookie 域名 + CSP + 主题令牌同步** | 无或同域弱隔离 | 受限本地脚本 |
| **Agent 会话同步** | **行内 `AdeThreadBinding` + 防抖唤醒 + Context Packs** | 非原生能力 | 非原生能力 |
| **网页剪藏** | **官方 MIT MV3 扩展（Chrome / Edge / Firefox）+ 防盗链图片镜像** | 支持不一 | 社区 / 闭源插件 |
| **多主题与换肤** | **10 套纯 CSS 皮肤 × 5 套语义图标包（Auto 联动）× 4 档明暗 × 4 强调色 + 实时预览** | 仅基础浅色 / 深色 | 依赖社区主题 / CSS 片段 |

---

## 系统架构与单仓结构

Inkade 严格遵循单一依赖流向，将纯领域规则与基础设施解耦在零 Shim 的 Bun TypeScript Monorepo 中：

```text
packages/core          零 IO 领域契约（Zod v4）、TokenScope SQL 谓词、MCP V2 单源定义（36 工具 / 7 工具集）、AST 与 Diff 纯算法
packages/i18n          100% 键对称的 zh-CN / en-US 双语词典，由 ESLint 与自动化门禁守护
packages/clipper-core  浏览器扩展与服务端共用的网页正文提取（defuddle + 8 大中文/视频站点适配）与 Liquid 模板引擎
packages/db            Drizzle SQLite (WAL + FTS5) 23 个窄接口仓储 Port + 单源迁移序列（0000_init.sql .. 0004_universal_primitives.sql，42 表）
packages/sdk           5 个清晰子包（./、./offline、./sync、./embed、./react）
packages/ade-kit       宿主中立的工程→空间路由、线程状态同步与纠偏辅助
packages/cli           配套 CLI（inkade mcp | hook | watch | profile | doctor）
packages/ui            Control UI（通道 3）+ Base UI + Tailwind v4 + Solar Icons + 10 套纯 CSS 皮肤（@inkade/ui/primitives 与 13 个 composites，零 core/sdk 耦合）
packages/editor        5 层单向 DAG 编辑器包（/core、/article、/outline、/reader、/composer、/render）、Shiki、Mermaid、KaTeX 与 PDF 阅读器

apps/server            单进程 Hono 服务（19 域 REST + /mcp + SSE + 限幅 Yjs WS + 双源沙盒宿主，默认端口 3456）
apps/web               React 19 + Vite + TanStack Router/Query 工作台、响应式 PWA、/quick-capture、/share/$token 与 /site/$slug
apps/clipper           MIT Manifest V3 浏览器剪藏扩展（W3C 双向高亮、侧边栏、内置+按需临时 Session DNR 防盗链镜像）
apps/desktop           Tauri v2 轻桌面外壳 + @inkade/desktop/bridge + 全局悬浮快记快捷键
apps/mobile            Expo React Native 轻客户端壳（SQLite 离线变更队列同步）
```

---

## 快速上手

### 方式一：本地开发启动（Bun）

前置依赖：[Bun `>= 1.3`](https://bun.sh)

```bash
git clone https://github.com/saywhy-dev/inkade.git
cd inkade
bun install
```

双终端分别启动后端与前端开发服务器：

```bash
# 终端 1 — API、/mcp、SSE、Yjs WebSocket 与沙盒宿主（http://localhost:3456）
INKADE_LOCAL_AUTO_AUTH=true bun run dev:server

# 终端 2 — React + Vite Web 工作台（http://localhost:5173）
bun run dev:web
```

> **安全提示**：切勿在公网环境中设置 `INKADE_LOCAL_AUTO_AUTH=true`。公网部署请保持登录认证启用，并配合随机 32 字节以上的 `INKADE_AUTH_SECRET`。

可选：写入一份贴近真实研发场景的开源演示数据集（包含空间、双源沙盒长文、每日大纲 Agent 线程、看板任务与知识图谱）：

```bash
bun run scripts/seed-showcase.ts --url http://localhost:3456
```

---

### 方式二：单容器 Docker Compose 自托管（生产推荐）

生产 `Dockerfile` 会自动构建前端 PWA 并在 runner 阶段按依赖闭包裁剪非必要跨端/可选 peer 包：

```bash
cp .env.example .env
# 生成 64 位随机十六进制密钥，并填入 .env 的 INKADE_AUTH_SECRET 与 INKADE_BASE_URL：
openssl rand -hex 32

docker compose up -d --build
curl -fsS http://127.0.0.1:3456/api/v1/health
```

首次启动访问你的域名并完成**所有者（Owner）账号初始化**。首个管理员账号创建完成后，公开注册入口会自动上锁（`POST /api/auth/sign-up/*` 返回 `403 SIGNUP_DISABLED`，除非显式开启 `INKADE_ALLOW_SIGNUP=true`）。

---

### 方式三：接入任意 MCP Agent（`POST /mcp`）

前往 **Connect AI（`/connect`）** 或 **设置 → 权限令牌（`/settings/tokens`）** 创建最小权限令牌，填入你的 Agent 配置（可通过 `?toolsets=knowledge|daily|ade|all` 按需裁剪暴露的工具集）：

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

关于三种宿主接入方式（**纯 MCP + SSE + CLI**、**Web `iframe` 嵌入 `?embed=1`（`inkade.embed.v1` + `@inkade/sdk/embed`）**、**无 DOM Headless SDK（`@inkade/sdk/react` + `@inkade/ade-kit`）**），请参阅 [`docs/INTEGRATION-GUIDE.md`](./docs/INTEGRATION-GUIDE.md)。

---

## 部署架构选型与 Cloudflare 适配说明

- **VPS + Docker Compose + Caddy / Nginx（综合首选）**：单容器一体化承载 19 域 REST、`/mcp`、SSE 长连接（`/api/v1/events`）、Yjs WebSocket 实时协同（`/api/v1/sync/:docId`）、前端静态 PWA、双源沙盒宿主以及 SQLite WAL + 附件持久化卷。反向代理关闭 SSE 响应缓冲即可。
- **家庭主机 / VPS + Cloudflare Tunnel（`cloudflared`）+ Cloudflare R2 备份（零开端口推荐）**：无需公网 IP 或开放入站端口即可暴露 `127.0.0.1:3456`，绕过 `/api/*` 与 `/mcp` 缓存，并用 Litestream 或 `sqlite3 .backup` 将增量快照同步至 R2。需注意 Cloudflare 免费版 Universal SSL 仅覆盖一级泛域名（`https://{id}.inkade-sandbox.example`），不直接覆盖 `*.sandbox.example.com`。
- **纯 Cloudflare Workers + D1 + Pages（当前暂不直接支持）**：因服务端直接依赖 `bun:sqlite` WAL/FTS5 混合查询、有状态 `Bun.serve` WebSocket Yjs 同步房间、本地持久化目录 `INKADE_DATA_DIR`、内存 `@orama/orama` 索引以及 `croner` 调度，无法直接无状态运行在 Workers isolate 内。

完整的环境变量清单、Caddy/Nginx 配置模板、Cloudflare Tunnel 避坑及线上 SQLite 备份恢复手册，请查看 **[`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)**。

---

## 工程质量与防腐门禁

项目全量门禁覆盖许可证合规、国际化对称性、架构边界、代码变异测试、无障碍对比度与真实端到端验证：

```bash
bun run check:static       # 9 项并发静态门禁：licenses、i18n、motion、css-tokens、icons、test-hygiene、mcp-ssot、knip、deps
bun run lint               # 全仓 ESLint（自定义 inkade-arch/* 架构规则 + 零硬编码 UI 文案拦截）
bun run typecheck          # 全仓增量 TypeScript 严格检查（含 workspaces、scripts、e2e）
bun run test               # 6 分片并行单测 + 4 项 CPU 隔离性能基准测试
bun run check:coverage     # 7 个核心目录 LCOV 覆盖率棘轮门禁
bun run test:mutation      # 16 个核心与安全靶点 AST 变异测试（>= 85% 击杀率）
bun run build:web && bun run scripts/check-web-bundle-budget.ts
bun run --filter @inkade/clipper build && bun run --filter @inkade/clipper verify
bun run verify:e2e         # 真实 HTTP + /mcp + SSE + PWA 端到端冒烟测试
bun run test:e2e           # 并行 Playwright 端到端测试（含 test:e2e:a11y WCAG 2.1 AA 对比度与 ARIA 门禁）
```

---

## 开源许可

本项目基于 **[MIT License](./LICENSE)** 开源，依赖树中禁止引入任何 AGPL / GPL / BSL 组件。
