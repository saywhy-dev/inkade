# AGENTS.md — Inkade 工程地图

宽松开源、宿主无关的 AI-Native 工作与知识内核（Bun/Hono/SQLite/React 19/Expo/Tauri/MV3）。细则见 `docs/` 与门禁脚本。

## GA 兼容与基线

- **Drizzle 冻结**：`0000_enterprise_kernel`/`0001_fts5`/`0002_index_jobs` SQL 与 `meta/0000_snapshot.json` 永久冻结，仅允追加 `idx>=3` 增量（如 `0003_worker_jobs_and_fts_leases.sql`），由 `check:drizzle-immutability` 与 Tier G2 守护。
- **Sync V4 窗口**：维持 `[N-1, N]` 兼容（`protocolVersion=4`, `LOCAL_SYNC_STORAGE_VERSION=4`）；`< N-1` 走 D5 fail-closed 与逃生导出；`v3->v4` 迁移留至 GA+1；禁静默丢数据。
- **备份与零 shim**：全量 ZIP 导出必含 `_inkade/backup-manifest.json`（校验异常标 `partial`）。内部代码零死代码、零双写桥、零永久 shim。

## 非协商约束

1. **许可证**：仅 MIT/Apache-2.0/BSD/ISC；文件级 MPL-2.0 需人工批准；禁 AGPL/GPL/BSL（`check:licenses`）。
2. **单一事实源**：领域类型、校验 schema 与 scope 规则仅在 `packages/core`，禁在 `apps/*` 或宿主复制。
3. **强制 Scope**：REST、`/mcp`、`/events`、Sync V4、FTS5、`RagIndexRepo` 与 `compileObjectQueryToSql` 全走 fail-closed SQL Scope Pushdown（空允许集 → `0 = 1`）。system prompt 不是安全边界。
4. **写入口分层**：`apps/server/src/{routes,mcp}/**` 禁导 `drizzle-orm`/原始 schema 或直调 `kernel.*` 写方法；写操作收敛至 `CommandPipeline`（无锁 `prepare` + 短事务 `commit` + `PostCommitQueue`）。列表默认 `DocumentSummary`。
5. **双引擎**：`outline` 走稳定 `nodeId` 增量操作（禁覆写丢 `AdeThreadBinding`）；`article`/`clip` 走干净 Markdown + revision + ```` ```inkade-task ````（`TaskRecord`）；共用 `ARTICLE_MARKDOWN_EXTENSIONS`。
6. **ADE 无关**：领域、传输、UI 与 embed 协议保持宿主中立；宿主经 `/mcp`、`inkade.embed.v1` 或 `@inkade/ade-kit`+`@inkade/sdk`（纯 HTTP）/ `@inkade/client-runtime`（含离线 Sync V4 运行时）接入。
7. **强制 i18n**：全部用户可见文案走 `@inkade/i18n`（`zh-CN`/`en-US` 100% 对称，禁硬编码或双语旁路字段）。
8. **结构健康**：逻辑文件 `<=1000L`（硬顶 `HARD_CAP_LOGIC_FILE_LINES`），`apps/mobile/app/**` `<=220L`，CC `<=35`（硬顶 `HARD_CAP_CC`）；用 `ignoreExpectedError` 禁静默 catch；`asNeverEscapes` 只降；`SIZE_EXEMPT_FILES` 为空。
9. **内核结构**：禁 legacy DDL；多态表经 `objects(type_id,id)` 复合 FK 级联；标签重命名原子覆盖 `entity_tags`/saved view/`tagAllowlist`；单 SQL 零正文孤儿 GC；`BlobProcessorRegistry` 锁外执行。
10. **棘轮与考官隔离**：棘轮只收紧（迁移须 `retired: true`+`replacedBy`）；`check:domain-literals` 全 `0/0`；5 分片 `.eslint-suppressions/*.json` 禁增；`@inkade/core/parity` 仅测试可读；`verify:native-plugins` 守原生插件；`feature`/`refactor` 禁改 Tier G1/G2。
11. **性能四铁律**：走 `SyncRuntimeCoordinator`（禁直连 `ObjectReplicaController`）、以 `SYNCED_ENTITY_CACHE_REGISTRY` 为失效真源、守 ESLint 性能规则、量化预算单测常驻 `bun run test`。

## 包依赖方向

`core` / `i18n` → `db` | `sync-engine` | `sdk`（零 `sync-engine`） → `client-runtime`（L2.5，合流 `core`+`sync-engine`+`sdk`） | `ade-kit` | `cli` / `ui` → `editor` → `editor-host` → `apps/*`（`clipper-core` 供 `clipper`/`server`）。`packages/*` 禁 import `apps/*`。

## UI、节奏与验证

- `<1440px` split-pane 与 right-rail 互斥；改 UI 必同步 Web↔Mobile parity、`prepare:mobile-editor` 与 `docs/ui-baseline/`。
- 禁裸 `eslint`/`tsc`（跨文件用 uncached `lint`）；`perf-1000-docs.test.ts` 独占运行，禁并发重构建/E2E。
- WIP=1，单线复用工作树（并发写才新建，`<=1+泳道`）；切片 `<=40–60` 生产文件（`check:diff-budget`）。
- 文档/技能/`**/AGENTS.md` 零个人路径、私有主机名或内部会话引用（`check:privacy-hygiene`）。

## 常用命令

```bash
bun run lint:changed && bun run typecheck && bun run test
bun run lint                     # 5 分片 uncached ESLint
bun run check:static             # 21 项并发门禁（含 domain-literals 0/0）
bun run prepare:mobile-editor    # 移动离线编辑器构建/同步/校验
bun run report:entropy-gc        # 熵增热点报表（-- --json）
```

## 文档指针

- [DEVELOPMENT-STANDARDS.md](./docs/DEVELOPMENT-STANDARDS.md) — 门禁、治理工具、测试与命令总表
- [ARCHITECTURE.md](./docs/ARCHITECTURE.md) — 架构、拓扑/目录、Schema、Sync V4、MCP V2.5
- [TECH-STACK.md](./docs/TECH-STACK.md) · [UX-DESIGN-SYSTEM.md](./docs/UX-DESIGN-SYSTEM.md) · [ui-baseline/INDEX.md](./docs/ui-baseline/INDEX.md)
- [CODE-HYGIENE-LIVING-SPEC.md](./docs/CODE-HYGIENE-LIVING-SPEC.md) · [GATES.md](./GATES.md) · [DEPLOYMENT.md](./docs/DEPLOYMENT.md) · [INTEGRATION-GUIDE.md](./docs/INTEGRATION-GUIDE.md)
- 子目录：[apps/mobile/AGENTS.md](./apps/mobile/AGENTS.md) · [apps/clipper/AGENTS.md](./apps/clipper/AGENTS.md)
