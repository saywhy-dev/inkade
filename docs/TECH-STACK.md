# Inkade 技术选型与架构决策记录（Tech Stack & ADRs）

本文档记录 Inkade 在项目启动与 v1.0 定盘阶段对每一层技术栈的深度权衡、开源库选型与最终决策，确保长期演进不偏离**纯宽松开源（MIT / Apache-2.0 / BSD / ISC / CC0-1.0）、全栈 TypeScript 同构、成熟库优先于重复造轮子、从单机平滑演进到多租户**的核心目标。

---

## 选型总览

| 分层 | 最终选型 | 开源协议 | 替代方案与未选用理由 |
| :--- | :--- | :--- | :--- |
| Monorepo & 运行时 | **Bun Workspaces (`bun@1.3.x`) + Node 24 兼容标准 ESM TypeScript** | MIT | 极速安装/测试体验与原生 SQLite 支持，且坚持 Web Standard API 确保 Node 24 / Docker 可移植 |
| 后端框架 | **Hono** | MIT | 相比 NestJS/Express 更轻、全类型安全、原生支持 Web Fetch/SSE/Streamable HTTP，未来可跑 Bun / Node / Docker / Edge |
| MCP 协议层 | **官方 `@modelcontextprotocol/sdk` + `@hono/mcp`（Streamable HTTP）** | MIT | 原生挂载在 `apps/server` 的 `/mcp`，与 REST 共用同一套 Auth + Scope 鉴权中间件，零额外桥接进程 |
| 数据库 & ORM | **Drizzle ORM + SQLite (WAL + FTS5) → PostgreSQL** | Apache-2.0 / Public Domain | 相比 Prisma 无重型二进制引擎、SQL 可控性强；单机零依赖启动，多租户阶段平滑迁 PG + `pgvector` |
| 认证 & 权限 | **Better Auth + 自建热生效 Scoped `api_tokens`** | MIT | 全栈 TS 原生适配 Drizzle；支持自托管单用户与未来多租户 OAuth/Passkey；Agent 细粒度权限完全自主可控 |
| Web 前端 | **React 19 + Vite + TanStack Router + TanStack Query + Zustand + React Hook Form + Tailwind v4** | MIT | 路由按需懒加载与查询缓存能力成熟，`zustand` 统一收敛客户端偏好存储，`react-hook-form` + `zod` 统一表单校验 |
| UI 组件体系 | **`cosscom/ui`（`@base-ui/react` + Tailwind v4 + CVA + Solar Icons / Kubai Icons / Lobe Icons）** | MIT / Apache-2.0 / ISC / CC BY 4.0（署名见 `THIRD-PARTY-NOTICES.md`） | 源码级归属纯粹 `packages/ui`（零 `@inkade/core` / `@inkade/sdk` 耦合，仅依赖 `@inkade/i18n`）；基于 Base UI（MUI 团队无障碍底层），提供 `PreviewCard`、`Command`、`Toolbar`、`Drawer`、`Sidebar`、`Composer` 等原语，搭配 Solar Icons（480 Design，`@solar-icons/react`）、Kubai Icons（Space 局部彩色动效）与 `@lobehub/icons-static-svg` 宿主品牌 Logo |
| 富文本与大纲编辑器 | **Tiptap（MIT 核心）+ 自定义 `AdeThreadChip` 扩展 + 键盘原生大纲引擎（`@inkade/editor`）** | MIT | 从 `packages/ui` 解耦为独立 `@inkade/editor` 包（`.`, `./core`, `./article`, `./outline`, `./reader`, `./katex.css`），ProseMirror 中文 IME 与自定义 NodeView 最稳，100% MIT 可控 |
| 实时与离线协同 | **Scope 过滤 SSE（12 变体 `InkadeEvent`）+ Sync V4 + `@inkade/sync-engine` 统一 SQLite 双区（`wa-sqlite` OPFS/IDB VFS & `expo-sqlite`）** | MIT | `entity.changed` 泛型事件 + 11 个专项实时事件（含 `sync.poke`）支撑多端低噪声缓存失效；Web 与 Mobile 共用 `@inkade/sync-engine/sqlite-adapter` 双区 Schema（Outbox Zone 含 `local_rpc_dedup` + Replica Zone 含 `local_replica_fts` / `local_replica_property_index` / `local_replica_tags`），彻底退役 Dexie/IDB 旧方案 |
| 桌面端 | **Tauri v2（轻壳封装 + `@inkade/desktop/bridge`）** | MIT / Apache-2.0 | 直接渲染 `apps/web` `/quick-capture?chromeless=1` 悬浮快记并打通系统托盘待办角标与 `inkade://` 深链（嵌入式 Sidecar 暂缓） |
| 移动端 | **Phase 1-2: 极致响应式 PWA + 快捷收集；Phase 3: Expo React Native** | MIT | 防止过早被 iOS/Android 商店审核与双端适配拖死；核心产品跑通后再复刻原生体验 |
| 网页剪藏与共享解析核 | **共享 `@inkade/clipper-core`（`defuddle/full` + `turndown` + `liquidjs`）+ 自研 React 19 MV3 扩展 + 共享 Tailwind v4 编译器（`scripts/tailwind-v4-compiler.ts`）** | MIT | Web 与扩展共享 `tailwindcss` + `@tailwindcss/oxide` 编译管线（严禁引入 MPL `lightningcss`），剪藏与服务端模板渲染统一收口至 `@inkade/clipper-core`，离线重试统一走扩展内 Sync V4 Outbox 与 `offline-queue-normalize.ts`（零 Zod），严禁整仓 Fork 或引入 AGPL/MPL 依赖 |

---

## 模块级成熟开源库选型矩阵（禁止手搓脆弱轮子）

原则：凡涉及边界安全、树排序、AST 解析、文本 Diff、路径匹配、日期计算、拖拽、语法高亮、图表渲染、快捷键调度、ZIP 归档与无障碍原语，一律采用经过实战验证且许可证合规的成熟库。

| 所属模块 | 能力需求 | 选定开源库 | 协议 | 不自己手写的原因 |
| :--- | :--- | :--- | :--- | :--- |
| `packages/core` | 运行时契约校验 | `zod` (v4) | MIT | 单一 Schema 定义类型校验、REST 入参与 MCP Tool 参数校验 |
| `packages/core` | 前缀全局唯一名义 ID（Branded IDs） | `nanoid` + Branded Types | MIT | 密码学安全随机分布、`ids.ts` 边界解析与名义类型隔离，防止跨实体 ID 误传 |
| `packages/core` | 大纲节点 `orderKey` 排序 | `fractional-indexing` | CC0-1.0 | 避免浮点精度耗尽与连续同位置插入冲突 |
| `packages/core` | Markdown AST / TOC / GFM / Slug / 章节 Patch | `unified` + `remark-parse` + `remark-stringify` + `remark-gfm` + `mdast-util-to-string` + `github-slugger` | MIT / ISC | 正则解析 Markdown 会误匹配代码块内的 `#`、`[[link]]` 与 `#tag`；AST 偏移量可保证未改动章节字节级无损 |
| `packages/core` | 自然语言任务排期、RFC 5545 重复规则与 Markdown 任务双向同步 | `chrono-node` + `rrule-temporal` + `temporal-polyfill` | MIT / Apache-2.0 | 中英文自然日期/具体时刻识别与 DST-aware 重复任务实例化，并基于 `remark` AST 原位读写文章 `- [ ]` 行 |
| `packages/core` | 修订历史行级 Diff | `diff` | BSD-3-Clause | 标准 Myers Diff + Unified Patch 计算，直接支撑审阅条与修订对比 |
| `packages/core` | `ProjectScopeRule` 路径匹配 | `picomatch` | MIT | 高性能标准 glob 语义，兼容 Windows/POSIX 路径风格 |
| `packages/core` | Notion 数据库 / CSV 列推断与结构化导入 | `papaparse` + `zod` | MIT | 严格 RFC 4180 CSV 解析与零运行期异常字段映射；自动推导 Space 属性 Schema（`number` / `date` / `checkbox` / `url` / `select` / `text`）并绑定文档 Frontmatter 属性 |
| `packages/core` | Obsidian `[[WikiLink]]` AST 识别与双向链接重写 | `micromark-extension-wiki-link` + `mdast-util-wiki-link` + `unified` + `remark-frontmatter` | MIT | 基于真实 Markdown AST 提取与重连 `[[target#anchor\|alias]]` 与 `![[asset]]` 嵌入，彻底隔离行内代码与围栏代码块，避免正则误伤代码片段 |
| `packages/db` | ORM 与 SQLite 迁移工具链 | `drizzle-orm` + `drizzle-kit` + `bun:sqlite` | Apache-2.0 / MIT | 强类型 SQL 构建 + 冻结 GA 基线 `drizzle/` 迁移（`0000_enterprise_kernel.sql` 64 表 + `0001_fts5.sql` `search_fts` + `0002_index_jobs.sql` + `meta/0000_snapshot.json`，仅允许末尾追加连续 `idx >= 3` 增量迁移，现已提交 `0003_worker_jobs_and_fts_leases.sql`），`InkadeDbKernel` + 7 领域 Stores + WAL/FTS5 混合查询 |
| `apps/server` | HTTP 路由与参数校验 | `hono` + `@hono/zod-validator` | MIT | Web Standard Request/Response、SSE 流原生支持、按域拆分路由 |
| `apps/server` | 定时 Agent 简报调度 | `croner` | MIT | 标准 5/6 字段 Cron 解析、IANA 时区支持、防重入保护（`protect: true`）与可控停机清理（`stop()`），零 GPL 风险 |
| `apps/server` | 原生 PDF 页文本提取与精读索引 | `unpdf` | MIT | 零原生二进制依赖的服务端 PDF 逐页文本解析引擎，直连 FTS5 与 `@orama/orama` 分块向量检索，兼容 `DocumentAsset` 与伴生大纲 |
| `apps/server` | RSS / Atom / JSON Feed 抓取解析 | `feedsmith` | MIT | 统一严格解析 RSS 2.0 / Atom 1.0 / JSON Feed 1.1，配合 SSRF 防护、`ETag`/`Last-Modified` 条件请求与 `@inkade/clipper-core` 正文清洗 |
| `apps/server` | 外部 ICS 日历解析与条件缓存同步 | `ts-ics` + `rrule-temporal` + `temporal-polyfill` | MIT / Apache-2.0 | 严格类型 VEVENT/EXDATE/RRULE 解析与 DST 展开，配合 SSRF 校验及 `ETag`/`Last-Modified` 条件同步 |
| `apps/server` | 实时协同与结构化日志 | `y-protocols` (`sync` / `awareness`) + `pino` | MIT | 标准 Yjs 二进制 Wire Protocol 替代手工字节编码；`pino` 输出零敏感信息（自动脱敏）的结构化 JSON 日志与 `X-Request-Id` 追踪 |
| `apps/server` | Streamable HTTP MCP 服务端 | `@modelcontextprotocol/sdk` + `@hono/mcp` | MIT | 官方协议栈，原生兼容 MCP Tools 与 Resources |
| `apps/server` | 认证与会话 | `better-auth` | MIT | Drizzle 原生适配器，支持多租户扩展 |
| `apps/server` | 完整 Markdown 知识库打包导出 | `fflate` | MIT | 极轻量零依赖流式 ZIP 生成 |
| `packages/ui` | 纯粹无障碍 UI 原语、表单、动效、图标与设计令牌 | `@base-ui/react`, `tailwindcss`, `class-variance-authority`, `clsx`, `tailwind-merge`, `tw-animate-css` + `@solar-icons/react` + `kubai-icons-react` + `@lobehub/icons-static-svg` + `react-hook-form` + `@hookform/resolvers` + `usehooks-ts` | MIT / Apache-2.0 / ISC / CC BY 4.0 | 完整焦点管理、键盘导航、显式具名导出、零 `@inkade/core`/`@inkade/sdk` 依赖；全站采用 Solar Icons、`SpaceIcon` 采用 Kubai 局部动效、AI/ADE 宿主采用 Lobe Icons；`<Form>` / `<FormField>` / `<FormMessage>` 统一接入 RHF + Zod，`usehooks-ts` 与 `INKADE_MEDIA_QUERIES` 收口响应监听，数字统计直接采用稳定 `tabular-nums` |
| `apps/web/src/features/*` | 业务工作台视图、日程时间轴与统一客户端偏好状态 | `zustand` (`persist`) + `@tanstack/react-virtual` + `@fullcalendar/react` (v7 MIT 插件) + `react-hook-form` + `@hookform/resolvers` + `usehooks-ts` + `date-fns` | MIT | `usePreferencesStore`（`apps/web/src/features/shell/preferences-store.ts`，唯一持久键 `inkade:preferences:v1`）取代分散多键与 `CustomEvent`；列表/表格/队列统一虚拟化；FullCalendar v7（`timegrid`/`daygrid`/`interaction`/`themes/classic`）直接引入原生 CSS 子路径并独立打包至 `vendor-calendar` |
| `packages/clipper-core` | 跨扩展/服务端共享网页提取、Markdown 与模板引擎 | `defuddle/full` + `turndown` + `liquidjs` | MIT | 统一网页正文提取、GFM/KaTeX/代码块转换与沙箱化 `Liquid` Declarative Template 编译，由 `apps/clipper` 与 `apps/server` 共用，杜绝双端逻辑漂移 |
| `packages/editor` | 富文本编辑、大纲树 DnD、PDF/图表阅读与 HTML 导出 | `@tiptap/react` + `@tiptap/starter-kit` + `@tiptap/markdown` + `@atlaskit/pragmatic-drag-and-drop` + `react-markdown` + `rehype-slug` + `shiki` + `mermaid` + `katex` + `dompurify` + `papaparse` + `@tanstack/react-table` | MIT / Apache-2.0 | 统一 Markdown 编辑与 ProseMirror 大纲交互；按需懒加载语言 grammar 的双主题 `shiki/core` 与离线 Mermaid SVG 缓存；独立 HTML 导出全量走 AST 管道并用 DOMPurify 净化 |
| `packages/sdk` | Subpath 分包、SSE 解析与零 Zod 边界 | `eventsource-parser` + `@tanstack/react-query` + `@inkade/core/pure` | MIT / ISC | 拆分 `.` / `./embed` / `./react`（已退役 `./offline`），全量依赖零 Zod `@inkade/core/pure` 与零 DOM `controllers/*`；统一 WHATWG SSE 解析、`queryOptions` 与 Sync V4 `Local-First` hooks |
| `packages/i18n` | 跨端国际化与强类型文案 | `i18next` + `react-i18next` | MIT | 零打包器宏依赖，UI / Editor / Web / Clipper / Desktop / RN 统一共享 `zh-CN` / `en-US` 词典 |
| 根工程门禁 | 插件 ZIP 打包、CLI 解析、硬编码文案与架构守卫 | `fflate` + `node:util` `parseArgs` + `eslint` + `@typescript-eslint/parser` + `eslint-plugin-i18next`（+ `scripts/check-i18n.ts`） | MIT | `fflate.zipSync` 生成多 ADE 插件归档，原生 `parseArgs` 解析 `@inkade/cli` 与工程脚本；ESLint 聚焦 `no-reexport-shim` / `no-service-cycle` / `no-feature-cycle` 与 UI 字符串国际化强制检验 |
| `apps/web` | 路由、状态缓存、懒加载分包、快捷键与 PWA | `@tanstack/react-router` (`validateSearch` + Zod) + `@tanstack/react-query` + `@tanstack/react-virtual` + `date-fns` + `@tanstack/react-hotkeys` + `pdfjs-dist` + `vite-plugin-pwa` | MIT / Apache-2.0 | `apps/web/src/features/shell/route-search.ts` 集中定义路由查询 Schema；`apps/web/src/features/shell/app-hotkeys.ts` 集中声明全站快捷键 SSOT 与自定义改键；Vite `manualChunks` 拆分 `vendor-pdf`、`vendor-graph`、`vendor-calendar` 等重依赖，并提供无壳 `/quick-capture` 悬浮路由 |

---

## 关键架构决策记录（ADRs）

### ADR-001：为什么采用纯 MIT 技术积木自研核心平台？
- **背景**：部分既有开源知识库方案采用 AGPL-3.0 / BSL 1.1 等限制性许可，或耦合特定后端模型，难以在 Day 1 原生支撑「大纲节点 + 文章视图 + Scoped MCP + ADE 会话总线」。
- **决策**：采用全栈 TypeScript + 纯宽松许可积木自建核心平台。
- **权衡**：前期基建投入更多，但长期彻底避开传递性许可风险，确保开放集成与商用友好。

### ADR-002：为什么用「`outline_nodes` 节点表 + Markdown 文章」双引擎，而不是纯 Markdown 或纯 Block JSON？
- **背景**：纯 Markdown 文件在人/Agent 编辑后行号漂移，挂在某条想法上的 ADE 会话容易断链；而纯私有 Block JSON 导致 Agent 通过 MCP 读写长文调研报告时格式丢失且消耗大量 Token。
- **决策**：`outline` 类型以带稳定 `nodeId` 的结构化树表存储；`article` / `clip` 类型以干净 Markdown 为核心并辅以基于 `remark` AST 的章节级 Patch 与 `document_revisions` 历史快照。
- **结果**：同时满足条目级会话绑定不漂移、Agent 长文调研写入无损可读。

### ADR-003：为什么选 Tiptap（MIT）而不是 Plate 或 BlockSuite？
- **背景**：需要既能渲染极简现代文章视图，又能在编辑器里嵌入交互式 `AdeThreadChip`（显示外部 Agent 运行状态与一键跳转），同时保持轻量化以适应内嵌工作台场景。
- **决策**：选用 Tiptap（MIT 核心）+ 基于 `cosscom/ui` 定制的工具栏与 Slash 命令菜单。
- **理由**：ProseMirror 底层在中文 IME 输入、选区、自定义 NodeView 和 Yjs 集成上是行业最稳基线；不依赖商业扩展，100% MIT 可控。

### ADR-004：为什么先确立乐观锁 SSE 总线，再叠加 Yjs Real-time Sync？
- **背景**：Day 1 需要零冲突的大纲原子节点变更，并确保移动端与无 DOM 宿主也能轻量同步。
- **决策**：通过 `outline_nodes` 细粒度节点变更 + 文档乐观锁 `version` + 按 Scope 过滤的 SSE 实现轻量同步，并结合 Yjs (`y-protocols` + `/api/v1/sync/:docId`) 补齐多人/多端实时协同编辑。

### ADR-005：为什么服务端与外部宿主集成共用 `packages/core` 与 `packages/ade-kit`？
- **背景**：不同 AI 编码宿主（CLI / 桌面 / Web / 编辑器扩展）的集成形态差异很大。
- **决策**：将「项目仓库 → Space 自动匹配规则」「Scope 权限判定」「大纲 ↔ 会话状态机」「给 Agent 注入的精简上下文模板」全部下沉到纯 TS 包 `packages/core` 和 `packages/ade-kit`。
- **结果**：主仓保持彻底的宿主中立与纯净边界；所有具体宿主适配器均在独立仓库或由 `bun run build:plugins` 产出的外部插件包中维护，通过 `/mcp` + `INKADE_TOOL_DEFINITIONS`、Mode B 可裁剪 Web 嵌入（反代 + `embedTicket` + `@inkade/sdk/embed` `inkade.embed.v1`）或 Mode C 零 DOM `@inkade/sdk/react` + `@inkade/ade-kit` 接入。

### 决策补充 · ADE 无关三模式集成架构与开放契约

| 层次 | 包 / 产物 | 目标宿主 | 架构约束 |
| :--- | :--- | :--- | :--- |
| **Mode A · 后端契约** | `@inkade/core` + `@inkade/cli` + `/mcp` + `/api/v1/events` | 所有 MCP 客户端与终端宿主 | 开放 `AdeKind`（开放 slug）、`@inkade/core` `INKADE_TOOL_DEFINITIONS` 单一工具定义、12 变体判别联合 `InkadeEvent`（泛型 `entity.changed` + 11 个专项实时事件，含 `sync.poke` 与瞬态 `agent.tool.started` / `agent.tool.finished`）与 `claim_thread_binding` / `get_thread_binding` |
| **Mode B · Web Embed** | `apps/web` `?embed=1` + `@inkade/sdk/embed` | iframe / WebView 宿主 | URL 裁剪参数（`embed` / `chrome` / `hide` / `theme` / `density` / `readonly` / `host` / `embedTicket`）、相对 `./` 构建产物、`X-Forwarded-Prefix` 动态 `<base>` + 条件 SW 抑制、60s 单次 `embedTicket` 与 `createInkadeEmbedHost` 双向 `postMessage` Bridge |
| **Mode C · Headless SDK** | `@inkade/sdk`（`.` / `./embed` / `./react`，依赖零 Zod `@inkade/core/pure`）+ `@inkade/sync-engine`（`.` / `./sqlite-adapter` / `./browser`）+ `@inkade/ade-kit` | React Native / TUI / Daemon 等无 DOM 宿主 | 纯 HTTP 资源客户端 + 零 DOM 控制器 + SQLite 双区 Sync V4 + TanStack Query v5 `queryOptions` 与 SSE 同步，通过 `tsconfig.react-headless.json` 与 `.dependency-cruiser.cjs` 严格禁止 DOM 类型与 Zod/remark 污染 |

### ADR-006：为什么复用 MIT `defuddle/full` + 自研架构，而不整仓 Fork `obsidian-clipper`？
- **背景**：网页剪藏的通用清洗难点（DOM 降噪、MathML→LaTeX、主流站点提取）已由 [`defuddle`](https://github.com/kepano/defuddle) 以 MIT 协议拆出；而传统扩展栈与 Inkade 全仓的 Bun + React 19 + `@inkade/core` + `@inkade/sdk` + `@inkade/i18n` 技术栈差异较大。
- **决策**：在 `apps/clipper` 中**采用纯 MIT 自研 MV3 架构**，直接使用 `defuddle/full` + 增强型 GFM Turndown + 洁净室自研中文/视频 `SiteAdapter` + 声明式模板过滤器引擎 + Shadow DOM 页内交互，并通过 `@inkade/sdk` 直连 Inkade 服务端（详见 [`docs/CLIPPER-ARCHITECTURE.md`](./CLIPPER-ARCHITECTURE.md)）。

### ADR-007：为什么选用 `cosscom/ui`（Base UI + Tailwind v4）作为唯一设计系统底座？
- **背景**：部分组件库组合浮层存在嵌套焦点冲突与维护割裂；而知识库应用高度依赖悬停预览卡（`PreviewCard`）、命令面板（`Command`）、文本选区工具条（`Toolbar`）、移动端抽屉（`Drawer`）、侧边栏布局（`Sidebar`）与对话组件（`Composer` / `Chat`）。
- **决策**：采用 100% MIT 协议的 [`cosscom/ui`](https://github.com/cosscom/ui)（基于 `@base-ui/react` 与 Tailwind v4），将组件源码按 `primitives / patterns / theme` 分层沉淀在 `packages/ui`。
- **结果**：拥有全部组件源码所有权；半透明细腻边框与中性色系统让高密度大纲与长文阅读具备清晰克制的视觉质感，同时通过 CSS 变量兼容任意宿主亮/暗主题。

### ADR-008：为什么设立自动化许可证门禁，并强制优先复用成熟开源库？
- **背景**：依赖树深处可能潜伏 GPL/AGPL/BSL/MPL 传递依赖，手动抽查极易遗漏；同时自写 Markdown 章节切分、排序编码或 Glob 匹配往往在特殊输入上埋雷。
- **决策**：在根仓库引入 `bun run check:licenses`（[scripts/check-licenses.ts](../scripts/check-licenses.ts)），每个阶段验收强制扫描全量 `node_modules`（允许 MIT / Apache-2.0 / BSD / ISC / CC0-1.0 / 0BSD / Unlicense，阻断 AGPL / GPL / LGPL / BSL / SSPL / 未确认 MPL）。
- **实践拦截记录**：该门禁已在首版研发期实际拦截并规避了两项隐性传递协议风险：
  1. 将 `mermaid` 锁定在 `~11.17.2`（避免 `mermaid@12` 引入 `elkjs` 的 `EPL-2.0 OR GPL-3.0-or-later`）；
  2. 在 `apps/web` 的 Vite 构建中直接使用 MIT 协议的 `tailwindcss` + `@tailwindcss/oxide` 实现 Tailwind v4 集成，避免 `@tailwindcss/vite` 传递引入 `lightningcss`（MPL-2.0）。
- **结果**：在不牺牲工程质量与交付稳定性的前提下，100% 守住商用友好的底层底线。

### ADR-009：前端工程化收口：`zustand` + `usehooks-ts` + `react-hook-form` + 路由级分包
- **背景**：随着 Web 与 Clipper 扩展功能增长，分散的 `localStorage` 多键、基于 `window.CustomEvent` 的状态/排版广播、手写媒体查询监听、零散 `useState` 表单校验及全量同步路由导入逐渐产生同步漂移与首屏包体膨胀风险。
- **决策**：
  1. 使用 **MIT 协议 `zustand`**（`persist` 中间件 + `useShallow` 选择器 Hooks）在 `apps/web/src/features/shell/preferences-store.ts` 建立单一状态真相源（统一存储键 `inkade:preferences:v1`），彻底替代旧 `localStorage` 多键与 `CustomEvent` 总线（`apps/web/src/lib/theme.ts` 仅保留无状态主题涟漪动效工具）；
  2. 引入 **`usehooks-ts`** 收口 `useMediaQuery`、`useEventListener`、`useResizeObserver`、`useCopyToClipboard`、`useDebounceValue` / `useDebounceCallback`、`useLocalStorage` 与 `useIsomorphicLayoutEffect`，并配合 `@inkade/ui` 的 `INKADE_BREAKPOINTS` / `INKADE_MEDIA_QUERIES` 集中管理响应式断点；
  3. 引入 **`react-hook-form` + `@hookform/resolvers/zod`** 与 `@inkade/ui` `<Form>` 原语体系，结合 `@inkade/i18n` 的 `validation.*` 双语错误词条，在保持 `DialogPopup` / `DrawerPopup` `[&>form]` 直接子元素约束的前提下实现声明式表单校验；
  4. 在 `apps/web/src/features/shell/route-search.ts` 集中定义路由查询 Zod Schema，直连 TanStack Router Standard Schema `validateSearch`；配合 `apps/web/src/router.tsx` 的按需懒加载与 Vite `manualChunks` 实现重依赖分片加载。

---

## V6 企业级成熟开源依赖与许可证总表（精确版本与 Workspace 分布）

> 以下清单经 `bun run check:licenses`（1485 个依赖包零 AGPL/GPL/BSL）与工作区 `package.json`、`node_modules` 实测核验：

| 开源库 | 声明版本范围 | 许可证 | Workspace Placement | 职责与核心用途 |
| :--- | :--- | :--- | :--- | :--- |
| `chrono-node` | `^2.10.3` | MIT | `@inkade/core` | 中英文自然语言任务排期（如 `tomorrow 10:00` / `下周一`）确定性日期与时刻解析 |
| `rrule-temporal` | `^2.3.0` | MIT | `@inkade/core`, `apps/server` | RFC 5545 `RRULE` 跨时区/夏令时（DST-aware）重复任务实例化 |
| `temporal-polyfill` | `^1.0.8` | MIT | `@inkade/core`, `apps/server`, `apps/web` | TC39 Temporal API 标准时区日历运算垫片，支撑 `rrule-temporal` 与多时区调度 |
| `@fullcalendar/react` + `@fullcalendar/core` / `daygrid` / `timegrid` / `interaction` / `list` | `^7.1.5` | MIT | `apps/web` | 任务 `/tasks` Schedule × Deadline 日程视图（周/日视图、拖拽改期与缩放调时长） |
| `ts-ics` | `^2.4.9` | MIT | `apps/server` | RFC 5545 外部 `.ics` 日历订阅解析与只读叠加事件投影（配合 SSRF DNS/IP 防护） |
| `remark-frontmatter` | `^5.0.0` | MIT | `@inkade/core` | Markdown AST 解析与导出时的 YAML Frontmatter 块无损提取与回写 |
| `yaml` | `^2.9.1` | ISC | `@inkade/core` | YAML Frontmatter 与 ```` ```inkade-view``` ```` 块声明式查询规约解析与序列化 |
| `@tanstack/react-table` | `^8.21.3` | MIT | `@inkade/editor`, `apps/web` | Space 属性表（`table` 模式）动态列绑定、排序、行内编辑与 `inkade-view` 内嵌视图表格 |
| `papaparse` | `^5.7.1` | MIT | `@inkade/editor`, `apps/server`, `apps/web` | RFC 4180 CSV 解析与 Notion/CSV 列类型推断导入（`select` / `number` / `date` / `checkbox` / `url`） |
| `@atlaskit/pragmatic-drag-and-drop` | `^4.0.0` | Apache-2.0 | `@inkade/editor`, `apps/web` | 大纲跨层级拖拽、大纲节点排序、`/library` 看板（Board）列间拖放改属性 |
| `ai` | `^7.0.181` | Apache-2.0 | `apps/server` | Vercel AI SDK 统一文本/流式生成、引用问答与结构化摘要网关（含离线检索降级回退） |
| `@ai-sdk/openai` | `^4.0.123` | Apache-2.0 | `apps/server` | OpenAI 模型与 Embedding Provider 适配器 |
| `@ai-sdk/anthropic` | `^4.0.108` | Apache-2.0 | `apps/server` | Anthropic Claude Chat Provider 适配器 |
| `@ai-sdk/openai-compatible` | `^3.0.94` | Apache-2.0 | `apps/server` | Ollama / DeepSeek / OpenRouter / 自建 OpenAI-compatible 网关适配器 |
| `gpt-tokenizer` | `^4.1.2` | MIT | `@inkade/core` | `o200k_base` 精确 Token 计数与 Context Pack `maxTokens` 预算确定性裁剪 |
| `@orama/orama` | `^3.1.18` | Apache-2.0 | `apps/server` | 纯本地内存 BM25 + 向量混合检索引擎，驱动 `/ask` 跨文档引用检索与相似文档召回 |
| `fflate` | `^0.8.2` | MIT | `apps/server`, root scripts | 高性能零原生依赖 ZIP 解压/打包（Obsidian Vault 导入、工作区导档、Garden 导出与多 ADE 插件归档） |
| `unpdf` | `^2.2.2` | MIT | `apps/server` | 服务端 PDF 全文分页抽取，供 FTS5 索引、RAG 切块与页面蒸馏 |
| `pdfjs-dist` | `^6.5.438` | Apache-2.0 | `apps/web` | 浏览器端 PDF Canvas/TextLayer 渲染（独立 `vendor-pdf` Chunk），支持选区归一化高亮标注与页码锚点跳转 |
| `feedsmith` | `^3.1.0` | MIT | `apps/server` | RSS / Atom / JSON Feed 统一解析，支撑 External RSS Feeds 定期同步摄入 |
| `micromark-extension-wiki-link` + `mdast-util-wiki-link` | `^0.0.4` / `^0.1.2` | MIT | `@inkade/core` | Remark/Micromark AST 级别 `[[WikiLink]]` 与 `![[Asset]]` 提取及重命名重写 |
| `react-resizable-panels` | `^4.24.2` | MIT | `apps/web` | 桌面端分屏对照面板（Split View）无障碍可拖拽分隔条与比例持久化 |
| `sigma` + `@react-sigma/core` + `graphology` + `graphology-layout-forceatlas2` | `^4.0.6` / `^6.0.0` / `^0.26.0` / `^0.10.1` | MIT | `apps/web` | WebGL 大规模知识图谱渲染（`/graph`，独立 `vendor-graph` Chunk）、ForceAtlas2 布局与按空间/类型过滤 |
| `feed` | `^6.0.0` | MIT | `apps/server` | Digital Garden 公开花园标准 RSS 2.0 XML（`/site/:slug/feed.xml` 与 `/api/v1/public/sites/:slug/feed.xml`）生成 |
| `croner` | `^11.0.1` | MIT | `apps/server` | 标准 Cron 表达式解析、时区感知 `nextRunAt` 计算与定时 Agent Briefing 后台调度 |

### ADR-010：V6 企业级成熟开源积木全栈选型与许可证合规
- **背景**：V6（Phase 40–47）覆盖静默自治、Schedule×Deadline 双向日程、Space 属性 Schema 与表格/看板数据库视图、混合 RAG 引用问答与 Context Pack、Obsidian/PDF/RSS 数据摄入与双向大纲镜像、多标签分屏与 WebGL 知识图谱、Digital Garden 静态/RSS 发布以及 Cron 定时简报调度等重计算与复杂交互场景。若自行实现 Cron 时区、RRULE 重复规则、ZIP/ICS/RSS/PDF 解析、Token 分词或 WebGL 图渲染，将产生大量脆弱边界 Bug 且难以维护。
- **决策**：
  1. **严格许可证白名单门禁**：全量依赖仅选用 **MIT / Apache-2.0 / BSD / ISC**（零 AGPL/GPL/BSL），通过 `bun run check:licenses` 自动扫描 `package.json` 与 `bun.lock` / `node_modules` 强校验；特别是日历选用 `@fullcalendar/react` v7 的 MIT 开源插件集，PDF 选用 Apache-2.0 `pdfjs-dist` 与 MIT `unpdf`。
  2. **AST 与标准协议优先**：Frontmatter（`remark-frontmatter` + `yaml`）、Obsidian WikiLink（`micromark-extension-wiki-link` + `mdast-util-wiki-link`）、RFC 5545 重复规则/日历（`rrule-temporal` + `temporal-polyfill` + `ts-ics`）、Feed 摄入与发布（`feedsmith` + `feed`）、Token 预算（`gpt-tokenizer`）均在对应协议域采用标准库，禁止手写正则拆分代码块、CSV 或 Cron 下次触发时间。
  3. **客户端按需分包与离线降级**：重型依赖 `pdfjs-dist` 与 `sigma`/`graphology` 隔离在 `apps/web` 路由懒加载分片（`vendor-pdf` / `vendor-graph`）中，避免拖累首屏与移动端包体积；服务端 `@orama/orama` + `ai` SDK 支持外部未配置 LLM Key 时的本地确定性摘要与引用降级，保证全离线与 E2E 测试环境下 `/ask`、Context Pack 与 Scheduled Briefings 100% 可测可用。
  4. **单点边界与审计可逆**：所有写入路径（含静默批写、`x-inkade-batch-id`、Import Hub 提交、定时简报产出）共用 `AuditBatchId` 审计账本与 `TokenScope` 服务端强制下推（SQL Scope Pushdown + SSRF DNS 校验 + Public Site Allowlist 字段白名单），从底层消除跨空间越权与不可逆自动化风险。


### ADR-011：Control UI 通道 3 混合组件架构（`@ctrl-ui/react@0.15.0`）
- **背景**：Inkade 需要 ChatGPT Desktop 级精细交互与多皮肤切换，同时要求低成本跟进上游高频迭代（实测 73 天 56 个版本）。纯 npm 只有 1 套皮肤；全量 Registry Vendor 需手工合并数百文件并重写 230 处别名。
- **决策**：
  1. **唯一组件实现源**：`@ctrl-ui/react@0.15.0`（MIT，peer `@base-ui/react@1.9.0`、`react@19.3.1`、`shiki@4.6.0`、`diff@9.0.0`、`@tanstack/react-virtual@3.14.28`、`react-resizable-panels@4.24.2`、`@tiptap/*@3.35.0` 等均已与 `bun.lock` 对齐）。
  2. **按需 CSS**：`packages/ui/src/control-ui/control-ui.css`（Web，34+ recipe + `theme.css`，约 312 KB 原始）与 `control-ui-clipper.css`（Clipper ~23 recipe），严禁 `@import "@ctrl-ui/react/styles/index.css"`（816 KB 全量）。
  3. **皮肤分发**：`refined` 随 npm 包；`modern-apple` 与 `linear` 以纯 CSS vendored 至 `packages/ui/src/vendor/skins/`；`modern-apple-glass-filter.tsx` 暂不引入（`blur` 优雅降级）。
  4. **`bun patch` 瘦身**：`patches/@ctrl-ui+react@0.15.0.patch` 将 46 个模块的顶部静态 `lucide-react` fallback 替换为零依赖 `dist/lib/lucide-fallback.js`；`lucide-react@^1.87.0`（ISC）仅作为未映射键的兜底依赖保留。`INKADE_SKIN_ICONS` 对 dist 实际消费的 89 个图标键 100% 覆盖。
  5. **i18n 与标签**：Control UI 的 254 条英文默认串通过 `packages/ui/src/control-ui/labels.ts` + `@inkade/i18n` `controlUi.*` 注入；`control-ui/**` 与 `composites/**` 纳入 `UI_I18N_FILES`。
  6. **Clipper 隔离**：扩展只消费 `@inkade/ui/primitives` / `@inkade/ui/composites`；`apps/clipper/scripts/verify-bundles.ts` 强制 `styles.css ≤ 500 KB`、page script 预算与 `useVirtualizer` / `react-resizable-panels` / `diffArrays` 黑名单。

### ADR-012：Desktop 离线镜像与单事实源策略
- **背景**：Desktop 端（Tauri v2）既需要支持将文档导出为本地 Markdown 目录供用户阅读/备份，又需要保持离线编辑与同步状态严格符合客户端单一事实源原则（`I6`），避免再造一套独立可写本地 ledger 与 Web/Mobile `@inkade/sync-engine` 产生双写分叉。
- **决策**：
  1. **复用统一双区引擎**：Desktop 壳渲染 Web 应用并复用 `@inkade/sync-engine`（SQLite 双区 Outbox + Replica）作为唯一可写同步事实源，**禁止**为桌面端单独引入第二套可写本地 ledger。
  2. **只写镜像与严格校验（`apps/desktop/src/markdown-mirror.ts`）**：本地 Markdown 目录镜像（`_inkade-mirror-manifest.json` + `_inkade-mirror-journal.json`）采用预写 journal + 写入后回读 SHA-256 验证机制；发现损坏 journal 或外部用户修改时保留原文件并上报冲突（`external-modification` / `unmanaged-path`），绝不静默覆盖用户文件或推进未验证 manifest。
  3. **迁移对账独立验证**：工作区级迁移记录（`_inkade-storage-migration-v3-v4.json`）与写入代次文件均通过 `@inkade/core/worker-safe` 纯零 Zod 解析器严格校验，并保留 18 Class A 与 4 Strict Class B 行数对账机制。
- **结果**：桌面端具备可靠的本地可恢复 Markdown 目录镜像，同时 100% 保持多端 Sync V4 单一状态归属。

### ADR-013：采用 `@inkade/core/pure` 子入口隔离而非物理拆出 `@inkade/contracts` 包
- **背景**：`ARCH-PLAN.md`（C3）原计划评估是否将零 Zod 领域常量、类型与纯工具物理拆出为独立 `@inkade/contracts` 包，以消除 `@inkade/sdk` 与 `apps/clipper` 注入脚本中的 Zod/remark 打包体积膨胀。
- **决策**：**不物理拆出 `@inkade/contracts` 包**，而是在 `@inkade/core` 内新增零 Zod 子入口 `@inkade/core/pure`（`packages/core/src/pure.ts`），配合 `@inkade/core/protocol-lite` 与 `@inkade/core/worker-safe` 分层隔离，并由 `.dependency-cruiser.cjs` 永久锁死依赖边界（禁止 `@inkade/sdk` / Clipper 运行时导入 Zod 或 `@inkade/core` 根 barrel）。
- **实测依据（Stage C · C3 里程碑记录）**：
  - `sdk-root` 产物体积下降 **71.5%**（0 Zod）；
  - `sdk-embed` 产物体积下降 **93.9%**（0 Zod）；
  - `sdk-react` 产物体积下降 **65.8%**（0 Zod / 0 `remark`）；
  - `clipper background.js` 产物体积下降 **54.6%**（0 Zod）。
- **权衡与结论**：在获得同等包体隔离与零 Zod 收益的前提下，彻底避免了多包双源维护、跨包发版/版本漂移和重复导出成本，守住 `@inkade/core` 单一事实源约束。

---

## 兼容政策演进说明（历史内部期 → GA）

- **首次对外发布前（历史内部期）**：曾采用零兼容策略，不保留 deprecated schema、旧 URL/API、双写桥或永久 fallback shim。
- **首次对外发布（GA）生效期**（自 Stage B `B9e` 切换起执行）：冻结 `0000_enterprise_kernel.sql` / `0001_fts5.sql` / `0002_index_jobs.sql` / `meta/0000_snapshot.json`（由 `check:drizzle-immutability` 与 `check:protected-paths` Tier G2 守护），仅允许末尾追加连续 `idx >= 3` 增量迁移；Sync 线协议维护 `[N-1, N]` 双向兼容窗口（低于 `N-1` 走 D5 永久 fail-closed 护栏与逃生导出）；五端单向一次性 `v3 -> v4` 迁移器留存至 GA+1；全工作区 ZIP 导出必含 `_inkade/backup-manifest.json`。内部无用户代码仍保持零死代码、零双写桥与零永久宽容 shim。
