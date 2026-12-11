# Inkade Code Hygiene & Architecture Living Spec

> Canonical Living Spec for `/z2o-slice-delivery` zero-shim full-repo architecture convergence on branch `refactor/full-repo-hygiene` (branched from `main@366cab1`). Updated in place as each vertical slice merges and clears all anti-rot gates.

## Purpose & Primitives

Converge Inkade's full non-test codebase (1,013 files / 263,345 lines) onto highest-discipline architecture, zero compatibility shims, clear module boundaries, and machine-enforced anti-rot guardrails without regressing any existing product capability, open-host contract (`/mcp`, `?embed=1`, `@inkade/sdk`), or bundle/license constraint.

Core architectural primitives established and enforced by this Living Spec:

1. **Core Pure Primitives (`@inkade/core`)**:
   - `format.ts`: `formatBytes`, `formatDurationMs`, `formatClockSeconds` (zero heavy deps, zero i18n deps).
   - `text.ts`: `truncateText`, `normalizeLineEndings`, `computeReadingStats`, `stripMarkdownToExcerpt`, `containsCjk`.
   - `normalizers.ts`: `stripTagPrefix`, `normalizeTagKey`, `parseTagListInput`, `normalizedTagSchema`, `normalizedTagsArraySchema`, `coercedBooleanSchema`.
   - `deep-link.ts`: `InkadeDeepLinkRoute`, `parseInkadeDeepLink`, `formatInkadeDeepLink`, `parseInternalDocumentHref`, `sanitizeRelativeWebPath`, `DistributiveOmit`.
   - `document-kind-registry.ts`: `DOCUMENT_KIND_CAPABILITIES` (`Record<DocumentKind, DocumentKindCapabilities>`) + `getDocumentKindCapabilities`.
   - `markdown/fence.ts`: `INKADE_FENCE_LANGS`, `classifyInkadeFenceLang`, `parseFenceYamlOrKv`, `extractTypedFenceBlocks`.
   - Pure `packages/core/src/types/` contract layer (zero runtime algorithm engines inside `types/`).
2. **Offline & Sync Decoupling (`@inkade/sdk/offline`)**:
   - Zero-DOM / zero-`yjs` / zero-`idb` offline queue engine with Discriminated Union `OfflineQueuedMutation` (`pending | retry_wait | dead_letter | evicted`), `OfflineMutationGateway` narrow port, strategy handler map, single-flight serialization, and configurable `401` pause/retry policy.
3. **Declarative Registries & Two-Layer Config Architecture**:
   - `DocumentKind Capability Registry` (Core capabilities + Server strategies + Web UI registry, retiring 67-file / 178-branch scattered `kind` checks and 21 duplicate label maps).
   - `CanonicalFilterRule` & `useViewFilterController` SSOT (`packages/core/src/filter-rules.ts` + `apps/web/src/features/shell/use-view-filter-controller.ts`, consolidating URL-controlled & uncontrolled Library/Tasks filtering onto one canonical rule array & Base64URL codec).
   - `Settings` Two-Layer Hybrid Architecture (`SETTINGS_SECTION_REGISTRY` + `PreferenceSettingDescriptor` + `SettingsSearchRegistryContext` / `useSettingsDisclosureAutoExpand` callback registration replacing imperative `MutationObserver` DOM scanning).
   - `QuickCapture` Deep-Module 3-Slice Context (`apps/web/src/components/quick-capture/quick-capture-context.tsx` exporting `useQuickCaptureDraft`, `useQuickCaptureAttachments`, and `useQuickCaptureActions` from `QuickCaptureContextValue`).
   - `CommandPalette` Explicit `inputRef` Forwarding (`CommandPalette.tsx` -> `CommandSearchHeader.tsx` -> `use-command-palette-subpanel.ts` focusing via `searchInputRef` instead of CSS/DOM queries).
   - `WorkspaceNav & Command Registry` (single source for Sidebar, Breadcrumb, Mobile switcher, Shortcuts bridge, Shortcuts dialog, Command Palette) + store-backed `ShellDialogsRegistry`.
   - `UnifiedInbox` 8-kind Registry + shared `<InboxDetailShell>`.
   - Runtime-active `*_MCP_FIELD_POLICY` projection engine (`apps/server/src/mcp/projections.ts`) + unified `application/audit-runner.ts` + Zod-validated route params.
   - Strict unidirectional `packages/editor` internal DAG (`markdown -> core -> render -> composer -> article`) + unified block/callout/highlight/slash/preview/find-engine registries.
4. **Zero-Shim & Anti-Rot Discipline**:
   - Every deprecated API, dead tombstone, passthrough wrapper, duplicate toast facade (`lib/undo.ts`), sentinel string (`"__none__"`/`"__all__"` in business code), and raw `data-pressed` escape is migrated and deleted atomically — zero legacy shims left behind.
   - Every recurring defect family is encoded into permanent ESLint, `dependency-cruiser`, TypeScript, Knip, or CI static checks and documented in `docs/DEVELOPMENT-STANDARDS.md` & `AGENTS.md`.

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
  - Clipper bundle remains lean (`<= 480 KB` CSS, no `yjs`/`idb`/`tiptap` in content scripts).
- **Anti-Over-Abstraction Guardrails (Explicitly Rejected)**:
  - Keep `packages/db/src/schema/sqlite.ts` as a single declarative table file (add Drizzle `text({ enum })`, do not splinter across 10 files).
  - Keep semantic color unions (`HIGHLIGHT_COLORS`, `HOST_BADGE_TONES`, `PROPERTY_OPTION_COLORS`) distinct in `@inkade/core`; share only the UI visual palette map.
  - Keep MCP tool outer JSON Schema as flat `object` for broad host compatibility while validating strict `discriminatedUnion` rules at handler boundary.
  - Keep heterogeneous CRUD forms (`ScopeRules`, `Tokens`, `Templates`, `TemplateEditorForm`, `AuthGate`) as explicit typed React components, never a JSON form engine.
  - Keep `DocumentKindIcon` / `AdePlatformBadge` accessible to `packages/editor` & `apps/clipper` without introducing `@inkade/ui -> @inkade/core` circularity.

## Verification Contract

Before any slice merges into `refactor/full-repo-hygiene` (and after every merge commit):

1. **Stage 1 Review (Spec & Zero-Shim Fidelity)**: Confirm zero legacy shims, zero dead tombstones, zero out-of-scope file edits, and all slice acceptance criteria + behavior tests present.
2. **Stage 2 Anti-Rot Gates** (all must exit `0`):
   - `bun run check:static`（11 项并发：`licenses`, `i18n`, `motion`, `css-tokens`, `icons`, `test-hygiene`, `mcp-ssot`, `knip`, `deps`, `health:strict`, `artifacts`）
   - `bun run check:coverage`（21 核心目录 LCOV 棘轮）与 `bun run test:mutation`（含 4 项 Wave 0–3.5 新增受保护目标：`packages/core/src/filter-rules.ts` [>=80%]、`apps/server/src/services/tag-service.ts` [>=75%]、`apps/server/src/services/inbox-feed-service.ts` [>=70%]、`apps/server/src/services/sync/sync-push-tag-attachment.ts` [>=75%]）
   - `bun run lint` (uncached full workspace)
   - `bun run typecheck` (all packages + scripts + e2e)
   - `bun run test` (unit/integration + isolated perf)
   - Surface builds at milestone boundaries: `bun run build:web`, `bun run scripts/check-web-bundle-budget.ts`, `apps/clipper` build + `verify-bundles.ts`, `bun run test:e2e`.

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
