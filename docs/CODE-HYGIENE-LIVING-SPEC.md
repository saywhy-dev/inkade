# Inkade Code Hygiene & Architecture Living Spec

> Canonical Living Spec for Inkade architecture convergence and **Enterprise Kernel V2 (`arch/enterprise-kernel-v2`)**. Originally established during the zero-shim full-repo hygiene convergence and updated in place through M0–M8 Enterprise Kernel V2 delivery.

## Purpose & Primitives

Converge Inkade's full non-test codebase (live count measured via `bun run check:health`; 16 workspaces) onto highest-discipline architecture, zero compatibility shims, Enterprise Kernel V2 entity boundaries, and machine-enforced anti-rot guardrails without regressing any existing product capability, open-host contract (`/mcp` V2.5, `?embed=1`, `@inkade/sdk`), or bundle/license constraint.

Core architectural primitives established and enforced by this Living Spec:

1. **Core & Kernel Pure Primitives (`@inkade/core`)**:
   - `entity-registry.ts` & `protocol-lite.ts`: `ENTITY_REGISTRY` (`26` `EntityType` entries: `17` Class A + `8` Class B + `1` Derived, `ENTITY_TYPE_MANIFEST_HASH`, `assertRegistryComplete()`), `47` `ID_PREFIXES` (`ids-pure.ts`), and zero-Zod `@inkade/core/protocol-lite` for lean Clipper content scripts.
   - `format.ts`, `text.ts`, `normalizers.ts`, `deep-link.ts`, `markdown/fence.ts`, and pure `packages/core/src/types/` contract layer (zero runtime algorithm engines inside `types/`).
   - `wake.ts`, `guidance.ts`, `context-packs.ts`, `agent-control.ts`, `events.ts`: `inkade.wake.v2` loop-guarded (`MAX_WAKE_HOP=2`, `MAX_WAKE_RECENT_ROOT_HOPS=3`) deterministic routing, owner-attested hierarchical guidance (`<= 3` space depth), 5-tier `ContentTrustTier`, `12`-variant `InkadeEventPayloadMap`, and Linear-style `assigneeId` + `delegatedBindingId` with `CANCEL_ACK_TIMEOUTS_BY_LEVEL` & `delegate_race` conflict detection.
2. **Offline & Sync V2 Decoupling (`@inkade/sync-engine` & `@inkade/sdk/offline`)**:
   - Sync V2 protocol (`SYNC_MIN_PROTOCOL_VERSION = SYNC_MAX_PROTOCOL_VERSION = SYNC_SCHEMA_VERSION = 2`), `entityTypeManifestHash`, Mode C generalized `cvrRoots.roots[]` (`space`, `project`, `document`, `task`), `groupId` atomic push batches, and `assignedFields` write-back.
   - Client replicas carry `scopeRootType`/`scopeRootId` across Dexie `ReplicaDexieDb` `version(2)` (`[entityType+scopeRootId]`) and Mobile SQLite (`SYNC_SCHEMA_VERSION:ENTITY_TYPE_MANIFEST_HASH` contract).
   - Zero-DOM / zero-`yjs` / zero-`idb` offline queue engine in `@inkade/sdk/offline` with Discriminated Union `OfflineQueuedMutation`.
3. **Declarative Registries & Modular Enterprise Kernel Config**:
   - `ENTITY_REGISTRY`, `CLASS_A_MIGRATION_MANIFEST` (17 Class A types, Dependency Tiers 0–6), `OFFLINE_ACTION_REGISTRY`, `CanonicalFilterRule` & `useViewFilterController` SSOT, `Settings` Two-Layer Registry, `QuickCapture` 3-Slice Context, `CommandPalette` Explicit `inputRef`, `WorkspaceNav` & `ShellDialogsRegistry`, and Unified 4-Bucket Inbox (`exceptions | digest | clips | snoozed`).
   - Strict unidirectional `packages/editor` internal DAG (exposing `./core`, `./render`, `./composer`, `./template`, `./task-embed`, `./article`, `./outline`, `./reader`), with fenced ```` ```inkade-task ```` live embeds decoupled cleanly for Mobile via `VIRTUAL_NOOP_TASK_EMBED`.
4. **Zero-Shim & Permanent M0 Anti-Rot Gates**:
   - Zero compatibility shims or Kill-List legacy entities/tables/helpers (`0` matches guaranteed by CI scans and ESLint `inkade-arch/no-memory-pagination`, `check:serializers`, `check:persisted-shape`, `check:orphans`, `check:fts-schema`, `check:tag-sites`).
   - All 19 static gates run concurrently in `bun run check:static` (adding 8 M0 permanent gates: `check:production-wiring`, `check:ownership`, `check:serializers`, `check:persisted-shape`, `check:gate-integrity`, `check:orphans`, `check:fts-schema`, `check:tag-sites`), backed by empty `SIZE_EXEMPT_FILES` and `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35`.

## Behavior & Edge Cases

- **Security & Data Integrity Invariants**:
  - External ICS / calendar fetches use `safeFetchExternal` (DNS pinning, no TOCTOU).
  - Webhook rate limiting uses bounded/evicting structures; scope checks return explicit booleans rather than swallowing unexpected errors into `false`.
  - Yjs `flushRoom` reschedules persist retry on transient DB error; incoming WS JSON frames pass Zod validation; `yjsHub` is injected explicitly without global `WeakMap`.
  - Branded IDs (`DocumentId`, `OutlineNodeId`, `SpaceId`, etc.) are validated at every boundary (`briefing.ts`, REST route params via `zValidate("param", ...)`, deep-link parsers).
  - Invalid calendar dates (`2026-02-30`) are rejected uniformly by `dailyDateSchema` / `isValidDailyDate`.
  - Download `Content-Disposition` headers strip `\r\n` and emit RFC 5987 UTF-8 `filename*`; public/export origins use `resolveForwardedOrigin`.
  - `formatRelativeTime` guards invalid locales with `try/catch` fallback and bounded cache size (32).
- **UI & Concurrency Invariants**:
  - `ArticleReader` does not hijack scroll on unrelated re-renders when `controlledActiveHighlightId` is set.
  - Outline Zoom scope transitions serialize flush/drain before incrementing epoch; `highlightedNodeId` scrolls only on highlight identity change, not every SSE `nodes` update.
  - Clipboard writes flow through host-aware `copyTextWithHostFallback` (awaiting result before showing success toast).
  - Clipper reader toggle never performs async fetches inside a React `setState` updater; popup draft clear cancels pending debounced writes; Clipper offline queue serializes RMW operations via a mutex.
  - All `<SegmentedControlItem>` usages pass `pressed={boolean}`, never raw `data-checked` or `data-pressed`.
  - Mobile `inkade://` deep links share `@inkade/core/deep-link.ts` (zero double-encoding `%2520`, full route parity).
  - Clipper bundle remains lean (`content-loader.js <= 15 KB` via `@inkade/core/protocol-lite`, `content-page-ui.js <= 650 KB` without Zod/`defuddle`/multi-icon-packs, `background.js <= 1250 KB`) with per-chunk & per-entry transitive closure reporting via `apps/clipper/scripts/bundle-attribution.ts`.
  - Mobile bundle contract enforces `MOBILE_EDITOR_ADVISORY_BYTES = 7.00 MiB` (`[WARN]`) / `MOBILE_EDITOR_MAX_BYTES = 8.50 MiB` (ceiling), `VIRTUAL_NOOP_TASK_EMBED`, zero `vendor-datepicker`, and 73-file SHA-256 parity.
- **Anti-Over-Abstraction Guardrails (Explicitly Rejected)**:
  - Keep `packages/db/src/schema/sqlite/*.ts` cleanly modularized across 8 cohesive domain files (`workspace-auth`, `documents`, `entities-kernel`, `agent-collab`, `document-intel`, `sync-ops`, `extensions`, `work-items`) re-exported by `sqlite.ts`, backed by single baseline `0000_enterprise_kernel.sql` (62 tables + 5 triggers) + `0001_fts5.sql` — never fragment into dozens of single-table files.
  - Keep semantic color unions (`COMMENT_COLORS`, `HOST_BADGE_TONES`, `PROPERTY_OPTION_COLORS`) distinct in `@inkade/core`; share only the UI visual palette map.
  - Keep MCP tool outer JSON Object Schema broadly host-compatible (`<= 12` optional params & `<= 4000` JSON bytes with `LEGACY_MCP_BLOAT_BASELINE` on 4 legacy tools) while registering `inputSchema: tool.inputSchema` to preserve strict `.superRefine()` / discriminated checks at the boundary.
  - Keep heterogeneous CRUD forms (`ScopeRules`, `Tokens`, `Templates`, `TemplateEditorForm`, `AuthGate`) as explicit typed React components, never a JSON form engine.
  - Keep `DocumentKindIcon` / `AdePlatformBadge` accessible to `packages/editor` & `apps/clipper` without introducing `@inkade/ui -> @inkade/core` circularity.

## Verification Contract

Before any slice merges into the integration branch (and after every merge commit):

1. **Stage 1 Review (Spec & Zero-Shim Fidelity)**: Confirm zero legacy shims, zero Kill-List tokens, zero out-of-scope file edits, and all slice acceptance criteria + behavior tests present.
2. **Stage 2 Anti-Rot Gates** (all must exit `0`):
   - `bun run check:static` (**18 项并发**：`licenses`, `privacy-hygiene`, `version-parity`, `i18n`, `motion`, `css-tokens`, `icons`, `test-hygiene`, `mcp-ssot`, `knip`, `deps`, `health:strict`, `artifacts`, `orphans`, `fts-schema`, `drizzle-immutability`, `domain-literals`, `ratchet-lock`)
   - `bun run check:coverage`（**23 桶 LCOV 棘轮：22 现役 + 1 退役**，含 `requireInstrumentedFiles` on critical services）与 `bun run test:mutation`（单一事实源见 `scripts/run-mutation-tests.ts`；当前口径：**436 现役 + 10 退役 = 446 条，185 core**，受保护前缀 `--mutate` fail-closed，timeout `<= 10%` 且不计击杀）
   - `bun run release:gate`（Linux CI 执行 `--list --stage B --json` 契约校验；真机签收需附 `--mobile-evidence`）
   - `bun run lint` (uncached full workspace)
   - `bun run typecheck` (all 16 workspaces + scripts + e2e + `apps/server/tsconfig.verify.json`)
   - `bun run test` (unit/integration + isolated perf)
   - Surface builds & desktop/mobile parity at milestone boundaries: `bun run build:web`, `bun run scripts/check-web-bundle-budget.ts`, `bun run verify:mobile-editor`, `apps/clipper` build + `verify-bundles.ts`, `apps/desktop` migration tier & `reconcileMigrationCounts` tests, TLA+ TLC SyncProtocol check, `bun run test:e2e`.

## Decision Log & Slice Delivery Tracker

| Batch / Slice | Branch | Exclusive Write Scope | Status | Verification |
| :--- | :--- | :--- | :---: | :--- |
| Setup | `refactor/full-repo-hygiene` | `docs/CODE-HYGIENE-LIVING-SPEC.md` | `done` | Rebased on `main@366cab1` + synced `ec99ff6`; `check:static` PASS |
| Batch 1 · `W0A` | `refactor/hyg-w0a-core` (merged `bf55929`) | `packages/core/**` | `done` | `bd1fafa`: core `111 pass`, static/typecheck/lint PASS |
| Batch 1 · `W0B` | `refactor/hyg-w0b-server-p0` (merged `7272876`) | `apps/server/**` (P0 security/realtime/io/scope) | `done` | `9713d52..546f4e0`: server `232 pass`, static/typecheck/lint PASS |
| Batch 1 · `W0C` | `refactor/hyg-w0c-ui-i18n` (merged `dbe5ede`) | `packages/ui/**`, `packages/i18n/**` | `done` | `ace16ee..4e69fdb`: ui/i18n `82 pass`, clipper `436.5KB<=480KB` PASS |
| Batch 1 · `W0D` | `refactor/hyg-w0d-editor-or` (merged `ef8e667`) | `packages/editor/src/{outline,reader}/**`, `DiffViewer`/`ReviewHeaderBar` | `done` | `882a823..b5a814b`: editor `157 pass`; integrated gate `check:static` 6/6 + `typecheck` 3/3 + `lint` + `test` 987/987 PASS |
| Batch 2A · `W1-DB-SDK-CLI` | `refactor/hyg-w1-db-sdk-cli` (merged `a9bf0a8`) | `packages/{db,sdk,cli,ade-kit}/**` | `done` | Drizzle enums, `scope-pushdown.ts`, zero-`yjs`/zero-`idb` `@inkade/sdk/offline` Discriminated Union, zero `"__none__"`, `ade-kit/steering.ts` |
| Batch 2A · `W1-Editor-CA` | `refactor/hyg-w1-editor-ca` (merged `671575b`) | `packages/editor/src/{markdown,core,render,composer,article}/**`, `packages/editor/src/index.ts` | `done` | Unidirectional DAG (`markdown->core->render->composer->article`), decomposed `ArticleEditor`/`RichMarkdownComposer`/`DocumentFindBar`/`InkadeViewBlock` |
| Batch 2A · `W2-Server` | `refactor/hyg-w2-server` (merged `45fbe16`) | `apps/server/**`, `packages/core/src/types/{route-queries,index}.ts`, `packages/core/src/template-vars.ts` | `done` | Active `projectEntityByPolicy`, 6-module MCP handlers, `audit-runner.ts`, `route-queries.ts`, `zValidate("param")`, 7 decomposed services, deleted `acknowledgeSilent` |
| Batch 2B/3A · `W2-Mobile-Desktop` | `refactor/hyg-w2-mobile-desktop` (merged `b21d87f`) | `apps/mobile/**`, `apps/desktop/**` | `done` | Unified `@inkade/core` `deep-link.ts`, `ConnectionState` union, `useWebShellController.ts`, declarative `ThemeProvider` |
| Batch 2B/3A · `W2-Clipper` | `refactor/hyg-w2-clipper` (merged `d909fb8`) | `apps/clipper/**`, `packages/clipper-core/**` | `done` | 4-module mutex offline queue + `OFFLINE_ACTION_REGISTRY`, deleted `ChromeStorageOfflineBackend`, `clipper-catalog.ts`, `AI_PROVIDER_REGISTRY`, broke `dom-utils<->markdown` cycle |
| Batch 2B/3A · `W3-Web-Shell-Settings` | `refactor/hyg-w3-web-shell-settings` (merged `236c4bc`) | `apps/web/src/{features/shell,lib,pages/settings,router.tsx,routes}/**`, `ProseMirrorOutlineEditor.tsx` (clipboard) | `done` | `SETTINGS_SECTION_REGISTRY`, `document-kind-ui-registry.ts`, `workspace-commands.ts`, `useBoundMutation.ts`, `space-hierarchy.ts`, atomic clipboard fix |
| Baseline Sync · `main@87b84ae` | `main@87b84ae` (SSOT merge into `refactor/full-repo-hygiene`) | Full-repo SSOT merge (45 conflicts resolved, 18 prod fixes grafted, test architecture & harnesses unified, 5 campaign test files rehomed) | `done` | `check:static` 7/7 + `typecheck` 3/3 + `lint` 0 errors + `test` 1299/1299 (300 files) + `check:coverage` 7/7 + `build:web` + `bundle-budget` + `verify:e2e` 6/6 PASS |
| Batch 3B · `W3-Web-DDI` | `refactor/hyg-w3-web-ddi` (merged `e3524be`) | `apps/web/src/features/{docs,daily,inbox}/**` + 3 shared `features/agents/` primitives | `done` | Decomposed `useDocumentDetailState`/`useDailyMutations`/`useDocumentDetailMutations`, 8-kind Inbox registry + `<InboxDetailShell>`, `DailyOutlineView` -> `onBatchMutate`, `markAgentUpdateRead` |
| Batch 3B · `W3-Web-TLAK` | `refactor/hyg-w3-web-tlak` (merged `b1a7c16`) | `apps/web/src/features/{tasks,library,agents,threads,kanban,shared}/**` | `done` | Shared `features/shared/`, decomposed `TaskDetailDrawer`/`useTasksWorkspace`/`DocumentListView`/`AgentComposerPanel`/`ThreadsView`, `PROPERTY_FIELD_STRATEGIES`, 8 `data-pressed` & `ApprovalCard` interval fixes |
| Batch 3B · `W3-Web-CP` | `refactor/hyg-w3-web-cp` (merged `d90532c`) | `apps/web/src/{components,pages,features/capture,App.tsx}` (excl. `pages/settings`) | `done` | `WORKSPACE_NAV_ITEMS`/`WORKSPACE_SHORTCUT_SPECS`, `ShellDialogsRegistry` 34->1 prop, `features/capture/` unified offline queue, decomposed `GraphPage`/`CommandPalette`/`AuthGate` |
| Post-3B Cleanup | `refactor/full-repo-hygiene` | Full-repo zero-shim atomic deletion + E2E sync | `done` | Deleted `lib/undo.ts`, `kanban/{task-styles,pragmatic-dnd}.ts`, `acknowledgeSilent` (server+SDK), outline 4-callback fallback, `usePaperMode` aliases, dead i18n key; `1341/1341` tests, `check:coverage` 7/7, E2E 5/5 PASS |
| Batch 4 · `W4-Gates-Docs` | `refactor/hyg-w4-gates-docs` | `scripts/**`, `.dependency-cruiser.cjs`, `eslint.config.*`, `knip.json`, `tsconfig.scripts.json`, `docs/**`, `AGENTS.md` | `done` | 统一 `scripts/lib/fs-walk.ts`、`eslint-plugins/architecture/*` (19 rules) + `i18n.ts`、`build-ade-plugins.ts`（零 `.mjs` 垫片）、`seed-showcase.ts` 991L→223L、`check-web-bundle-budget.ts` 498L→358L；`.dependency-cruiser.cjs` 19 条边界；第 8 项并发门禁 `check:mcp-ssot`（36 tools/39 prefixes）；11 目标 `test:mutation` 378/417 (`90.65%` ≥ 85%)；发布 `docs/DEVELOPMENT-STANDARDS.md` 并同步 `AGENTS.md`/`ARCHITECTURE.md` |
| Convergence · `Wave 0–4A` | `feat/first-principles-convergence` | `packages/**`, `apps/**`, `scripts/run-mutation-tests.ts`, `docs/**` | `done` | `useViewFilterController` SSOT、`QuickCapture` 3-slice context、无 `MutationObserver` `SettingsSearchRegistry`、`CommandPalette` 显式 `inputRef`、4 项新受保护变异目标及全端原语对齐 |
| Enterprise Kernel V2 · `M0–M8` | `arch/enterprise-kernel-v2` | 全仓 `packages/**`, `apps/**`, `scripts/**`, `docs/**`, `AGENTS.md` | `done` | 8 项 M0 静态门禁（历史 19/19）+ `no-memory-pagination`；26 实体内核 & 61 表 `0000_enterprise_kernel.sql` + 37 Ports；6 口 SQL Pushdown；Sync V2（17A/8B/1D、Mode C `roots[]`、`groupId`、`assignedFields`、TLA+ 0 违例）；MCP V2.5（38 工具、`discover_schema`、`comments` 吸收划线）；Wake V2 & 双轨委派；Mobile `VIRTUAL_NOOP_TASK_EMBED` & 8.50 MiB 上限；Clipper `bundle-attribution`；Desktop 17 Class A 双向对账 |
| Stage A–D · `ARCH-PLAN v1.1` | `refactor/stageB-b1-error-contract` | 全仓 16 workspaces（`packages/**`, `apps/**`, `scripts/**`, `docs/**`） | `done` | **Stage A/B**：GA 切换 `Sync V4`（`protocolVersion = 4`、`LOCAL_SYNC_STORAGE_VERSION = 4`）、Drizzle 基线 `0000`–`0002` 冻结（仅允许 `idx >= 3` 增量）+ `check:drizzle-immutability`、`check:domain-literals` 全仓零违例、`check:privacy-hygiene`；**Stage C**：`0002_index_jobs.sql` 异步 FTS5、客户端缓存有界、零 Zod `@inkade/core/pure`（SDK 与 Clipper `background.js` 去 Zod/remark，详见 ADR-013）；**Stage D**：DraftSafety 单例与 Replica-First 收敛、`jsonParseAs=2`、`asNeverEscapes=1`、`ArticleEditorHandle` 全必填、拆解 9 个高 CC 函数（`highComplexityFunctions 20->11`, `maxCC 49->40`）、全量棘轮单调收紧与 `release:gate --list` 接入 CI |
