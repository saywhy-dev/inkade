# AGENTS.md

Repository working rules for coding agents collaborating on **Inkade**.

## Project Stage & Zero-Compatibility Policy

- **Pre-Release / Zero External Users — Never Design Around Backward Compatibility**: Inkade has **not** been released yet and currently has **zero external production users**. Do **not** consider backward/legacy compatibility when designing, refactoring, or implementing any feature — never keep deprecated schemas, old API/URL shapes, dual-write bridges, fallback shims, or legacy adapters. Always choose the cleanest enterprise design, migrate all callers and tests in the same wave, and delete obsolete code/tables outright.

## Mission & Non-Negotiable Constraints

1. **Permissive Licenses Only**: Every new dependency or vendored component must be MIT, Apache-2.0, BSD, or ISC (file-level MPL-2.0 requires explicit human approval). **Never introduce AGPL/GPL/BSL code** into the repository.
2. **Single Source of Truth**: Domain types, validation schemas, and scope authorization rules live in `packages/core`. Do not duplicate entity shapes or permission checks inside `apps/*` or external host integrations.
3. **Server-Enforced Scope Boundary**: Agent permission scoping (`spaceIds`, `tagAllowlist`, `allowedEntityTypes`, `allowedTrustTiers`, `permission`, `denyHardDelete`) must be enforced in server/core business logic via 6-mouth fail-closed SQL Scope Pushdown (`buildEntityScopeConditions` / `buildSqlEntityScopePushdown` across REST, `/mcp`, `/events`, Sync V2 `/api/v1/sync/{pull,checksums,push,blobs}`, FTS5 `search_fts`, and `entity_chunks` vector retrieval in `RagIndexRepo`). System prompts are guidance only, never a security boundary.
4. **Repository Ports & Layer Purity**: `@inkade/db` exposes `StorageDialect`, `TransactionRunner`, and 37 narrow repository port interfaces (`InkadeRepositories` in `packages/db/src/repositories/ports/index.ts`) backed by single-baseline Drizzle SQLite migrations (`drizzle/0000_enterprise_kernel.sql` [61 tables + 5 guidance trust triggers] + `0001_fts5.sql` [`search_fts` FTS5 virtual table]). `apps/server/src/routes/**` and `apps/server/src/services/**` must never import `drizzle-orm` or `InkadeSqliteDb` directly (enforced by ESLint). List endpoints default to lightweight `DocumentSummary` (omitting `contentMarkdown`, `contentJson`, `contentText`).
5. **Dual-Engine & Structured Entity Write Integrity**:
   - `outline` documents mutate through stable `nodeId` operations — never overwrite an entire outline with raw text in a way that drops `AdeThreadBinding` references.
   - `article` and `clip` documents keep clean Markdown as canonical content with revision snapshots on update, using fenced ```` ```inkade-task ```` embeds (`@inkade/editor/task-embed`) to reference first-class `TaskRecord` items instead of shadow regex task tables.
6. **ADE-Agnostic Core & External Host Adapters**: Keep Inkade's domain, API transport, UI modules, and embed protocol completely host-neutral inside `packages/*` and `apps/*`. Host-specific ADE plugins (e.g., standalone Cursor, Claude Code, Codex, OpenCode, or custom host integrations) live in independent repositories or built manifests (`dist/ade-plugins`) consuming Inkade via `/mcp`, Web embed + `inkade.embed.v1`, or `@inkade/ade-kit` + `@inkade/sdk/react` (see `docs/INTEGRATION-GUIDE.md`).
7. **Mandatory Internationalization (`@inkade/i18n`)**: Every user-facing string in `packages/ui`, `packages/editor`, `apps/web`, `apps/clipper`, `apps/desktop`, and `apps/mobile` (JSX text, `placeholder`, `title`, `aria-label`, `label`, `description`, and Toast notifications) MUST use `@inkade/i18n` (`useInkadeTranslation` / `t(...)`), never hardcoded Chinese or English literals. Both `zh-CN` and `en-US` catalogs must stay 100% key-symmetric and verified by `bun run lint` and `bun run check:i18n`.

## Package Dependency Direction

```text
packages/core        (zero internal deps, zero IO; exports `.`, `./clipper-lite`, `./protocol-lite`)
packages/i18n        (zero internal deps; i18next + react-i18next; zh-CN & en-US catalogs)
packages/clipper-core (extractor + markdown + liquidjs templates; shared by clipper & server)
  ├── packages/db       (core + drizzle)
  ├── packages/sync-engine (core; exports `.`, `./idb`, `./worker`, `./sqlite-adapter`)
  ├── packages/sdk      (core + sync-engine + fetch/SSE + zero-DOM react hooks; exports `.`, `./offline`, `./embed`, `./react`)
  ├── packages/ade-kit  (core only — zero `@inkade/sdk` references; hosts pair it with `@inkade/sdk` / `@inkade/sdk/react` themselves)
  ├── packages/cli      (core + sdk + ade-kit)
  ├── packages/ui       (i18n + Base UI + Tailwind v4 pure primitives; zero @inkade/core or @inkade/sdk)
  └── packages/editor   (core + i18n + ui + tiptap + shiki + mermaid; exports `./core`, `./render`, `./composer`, `./template`, `./task-embed`, `./article`, `./outline`, `./reader`)
        ├── apps/server    (core + clipper-core + db)
        ├── apps/web       (core + desktop + editor + i18n + sdk + ui + ade-kit)
        ├── apps/desktop   (core; Tauri v2 thin shell + bridge)
        ├── apps/clipper   (core + clipper-core + editor subpaths + i18n + sdk + ui)
        ├── apps/mobile    (core + i18n + sdk)
        └── external hosts (consume /mcp, Web embed + inkade.embed.v1, or @inkade/ade-kit + @inkade/sdk/react)
```

Never import `apps/*` from `packages/*`.

## Control UI Component Layer (Channel 3)

`@inkade/ui` is the single UI source of truth and mixes three layers:

- `src/control-ui/` — Control UI integration facade: `control-ui.css` (single canonical on-demand recipe closure shared by Web, Desktop, and Clipper extension pages; never `styles/index.css`), `skin.tsx` (`InkadeSkinBoundary`, `INKADE_SKIN_IDS`), `labels.ts`, and `adapters/` (Inkade→Control UI prop mapping).
  High-level adapters (`CodeDiff`, `Resizable*`, `Timeline*`) are exported only from the main `@inkade/ui` entry, never from `primitives`/`composites`, so extension bundles stay lean.
- `src/appearance/` — shared multi-surface appearance engine (`@inkade/ui/appearance`): `InkadeAppearanceBoundary`, `applyUiAppearanceToDocument`, `SurfaceThemeControl`, `AccentPresetControl`, `SkinSelectControl`, and `IconPackSelectControl` shared across Web, Desktop, and Clipper extension pages (with server-synced "Follow Main App Appearance" + independent override).
- `src/primitives/` — the lightweight single barrel (`@inkade/ui/primitives`) for extensions and thin hosts. It must stay free of editor/heavy dependencies.
- `src/composites/` — 14 zero-business pure UI composites (`@inkade/ui/composites`, including `BoardLane`/`BoardTrack`, `EditorPopoverSurface`, `TagChipsInput`, and `StepperNumberInput`). Forbidden imports: `@inkade/core`, `@inkade/sdk`, `@tanstack/react-router`; all user-facing copy must go through `@inkade/i18n`.
- `src/vendor/skins/` — vendored pure-CSS skins (`minimal`, `modern-apple`, `linear`, `sketch`, `cuicui`, `mastra`, `rig`, `xp`, `windows-98`); the default `inkade` skin lives in `src/control-ui/inkade-skin.css` (adapted from `@ctrl-ui/react` MIT refined geometry). `data-skin` is applied only to the app content subtree by
  `<InkadeSkinBoundary>`, never to `<html>`, and the skin object never carries `colorScheme` or
  `motion`.
- `src/icons/` — switchable semantic icon engine (`@inkade/ui/icons` for 242 semantic proxy icons + static default `solar-linear` pack; `@inkade/ui/icons/packs` for `IconPackProvider` + lazy-loaded `solar-duotone`, `lucide`, `phosphor`, and `pixel` packs; `SKIN_DEFAULT_ICON_PACKS` links `"auto"` mode to all 10 Control UI skins with live hover preview and manual override). `BrandIcons` (9 AI host marks), `SpaceIcon` (`kubai-icons-react`), and `apps/mobile` (`@solar-icons/react-native`) stay decoupled.
- `patches/@ctrl-ui+react@0.15.0.patch` (with root `package.json` `patchedDependencies`) strips
  `lucide-react` fallbacks from Control UI; `INKADE_SKIN_ICONS` delegates all 89 consumed keys to semantic `@inkade/ui/icons` proxies so Control UI overlays switch packs in sync with the workspace.

## UI Architecture Invariants & Enforcement

| Invariant | Single Source of Truth | Automated Enforcement |
| :--- | :--- | :--- |
| Split-pane views never wrap in `workspaceCanvasWidth` or show fake width toggles | `WidthScope` + `resolveWidthContainerClass` (`apps/web/src/features/shell/geometry.ts`) & `ViewDisplayWidthControl` | ESLint `inkade-arch/no-canvas-width-on-split` + E2E `layout-craft-gates.spec.ts` |
| Semantic icon pack isolation & 100% 5-pack symmetry (`solar-linear`, `solar-duotone`, `lucide`, `phosphor`, `pixel`) | `packages/ui/src/icons/catalog.ts` + `packages/ui/src/icons/packs/*.ts` | ESLint `inkade-arch/no-direct-icon-library-import` + `bun run check:icons` + Clipper `verify-bundles.ts` |
| L1 shell geometry tokens (`--inkade-*`, `--z-graph-legend`) locked against skin overrides | `packages/ui/src/theme/tokens.css` | `bun run check:css-tokens` |
| `SegmentedControlItem` uses `pressed={boolean}` (auto-syncing `data-pressed` & `aria-pressed`), never dead `data-checked` or raw `data-pressed` | `packages/ui/src/primitives/segmented-control.tsx` | ESLint `inkade-arch/no-segmented-data-checked` + `controls-hygiene.test.ts` |
| Pure boundary contracts (`types/` no runtime fns, `db/` no `/api/v1/`, REST `:id` Zod params, `mcp` SSOT parity) | `packages/core/src/mcp/tools/*`, `ID_PREFIXES`, `routes/v1/**` | ESLint `inkade-arch/{no-runtime-in-types-file,no-http-path-in-db,require-zod-route-params,no-memory-pagination}` + `bun run check:mcp-ssot` (38 tools <= 42, 47 ID prefixes) |
| Enterprise Kernel V2 structural integrity (wiring, unique file ownership, markdown serializers, V2 Drizzle/Dexie/Mobile persisted shapes, gate integrity, composite `entity_roots` FK cascade orphans, FTS5 UNINDEXED columns, and tag-site rename registry) | `packages/core/src/entity-registry.ts`, `packages/db/drizzle/{0000_enterprise_kernel,0001_fts5}.sql` | `check:production-wiring`, `check:ownership`, `check:serializers`, `check:persisted-shape`, `check:gate-integrity`, `check:orphans`, `check:fts-schema`, `check:tag-sites` (all inside `check:static`) |
| React / state / storage hygiene (no render ref writes, no JSX IIFE, no magic sentinels, no raw `localStorage`/`clipper` keys, no inline `.slice(0,10)`, no silent catch, no deep/nested ternaries, no inline `useDebounceCallback` callbacks, no unstable `useEffect`/`useLayoutEffect`/`useMemo`/`useCallback` dependency re-creation in `mobile-editor`/bridge surfaces) | `packages/ui/src/composites/optional-select.tsx`, `apps/web/src/lib/storage.ts`, `apps/clipper/src/shared/storage/area.ts`, `features/shell/dates.ts`, `apps/web/src/features/mobile-editor/**` | ESLint `inkade-arch/*` (incl. `no-inline-debounce-callback`, which also rejects freshly created dependency arrays) + `no-nested-ternary` (`scripts/**`, `apps/mobile/**`) |
| No bilingual copy bypass: locale-forked UI copy (`locale === "zh" ? "保存" : "Save"`) and `labelZh`/`labelEn`/`descZh`/`descEn` side fields are forbidden everywhere (no exceptions, including `packages/editor/src/template/` after its `@inkade/i18n` migration) | `packages/i18n` catalogs + `t(...)` | ESLint `inkade-i18n/no-hardcoded-ui-string` (`bilingualLocaleBranch`, `bilingualBypassField`) + `bun run check:i18n` |
| Test focus/skip holes and cross-app coupling stay closed | `scripts/check-test-hygiene.ts` (real TypeScript-AST scan: `.skip`/`.only`/`.todo`/`.skipIf`/`.onlyIf`/`.failIf`, `.concurrent`/`.sequential` chains, `test["skip"]` bracket access, `import { test as t }` and `const { skip } = test` aliases) + `.dependency-cruiser.cjs` (`no-cross-app-imports` for apps/web + `no-non-web-cross-app-imports` for the rest) | `bun run check:test-hygiene` + `bun run check:deps` |
| Distribution artifacts model all 7 shipped outputs, embedded ADE bridge SHA-256 parity, whole-directory fresh/partially-stale/stale status (oldest output file, not only the newest), and full-file-list SHA-256 parity between `apps/web/dist-mobile-editor` and `apps/mobile/assets/web-dist` | `scripts/check-artifacts.ts` (`ARTIFACT_MANIFEST`, `auditAdePluginsCliParity`, `auditArtifactFreshness`, `auditMobileEditorAssetParity`) | `bun run check:artifacts` + `--strict-freshness` before release |
| Mutation & coverage gates cannot vacuously pass: any changed protected source (`apps/server/src/{routes,services,auth,mcp,realtime,security}`, `packages/{core,sync-engine,db,sdk}/src`) without a configured mutant target fails closed, timeouts (`> 10%` fail) never count as kills, and `apps/server/src/{routes,services}` have explicit coverage buckets with `requireInstrumentedFiles` | `scripts/run-mutation-tests.ts` (36 active targets + `PROTECTED_MUTATION_PREFIXES`, `MAX_TARGET_TIMEOUT_RATE_PCT = 10`), `scripts/check-coverage-ratchet.ts` (21 buckets) | `bun run test:mutation -- --mutate <changed>` + `bun run check:coverage` |
| Code health has zero exempt logic files (`SIZE_EXEMPT_FILES` empty), enforces `hardMaxLogicFileLines = 1000`, and ratchets function cyclomatic complexity (`<= 35`) and CJK copy across `.ts` **and** `.tsx` | `scripts/check-code-health.ts` (`SIZE_EXEMPT_FILES = empty`, `MAX_FUNCTION_CYCLOMATIC_COMPLEXITY = 35`, `highComplexityFunctions`, `isCjkAuditTarget`) | `bun run check:health:strict` (part of `check:static`) |
| Single responsive breakpoint & `<1440px` split-pane / right-rail exclusivity | `INKADE_BREAKPOINTS` (`packages/ui/src/lib/breakpoints.ts`) + `WorkspaceLayout.tsx` | E2E `layout-craft-gates.spec.ts` |
| Web bundle & PWA precache stay observable without blocking high-impact features (dynamic advisory baseline + accident guardrail) | `scripts/check-web-bundle-budget.ts` + `apps/web/vite.config.ts` (`CacheFirst` runtime caching) | `bun run scripts/check-web-bundle-budget.ts` (`[WARN]` advisory, `[FAIL]` accident guardrail only) |
| Clipper Runtime Split: injected content scripts stay strictly lean (`content-loader.js <= 15 KB` via `@inkade/core/protocol-lite`, `content-page-ui.js <= 650 KB` decoupled from `defuddle`/editor/icon packs/Zod; `background.js <= 1250 KB`) with per-chunk & per-entry closure attribution, while extension-owned local pages (`popup`/`sidepanel`/`options`) share `@inkade/ui/appearance`, canonical `control-ui.css` (10 skins + 5 icon packs), and lightweight `@inkade/editor/{render,composer,template}` subpaths | `packages/ui/src/control-ui/control-ui.css` + `packages/ui/src/appearance/` + `packages/editor/src/template/` + `apps/clipper/scripts/bundle-attribution.ts` | `apps/clipper/scripts/verify-bundles.ts` |
| Zero unresolved/unlisted deps, runtime cycles, or cross-layer dependency leaks; unused files/deps/exports bounded | `knip.json` + `.dependency-cruiser.cjs` + `scripts/check-knip.ts` | `bun run check:knip` (`dependencies`/`unlisted`/`unresolved`/`binaries` `[FAIL]`, `files <= 1`, `deadExports <= 75`) + `bun run check:deps` (CI blocking) |
| Web ↔ Native-First Mobile Parity & Co-Verification: changes to shared Markdown/triggers/outline/diff/theme/deep-link/Bridge v2/editor CSS MUST update both Web and `apps/mobile`, rebuild + `sync:web-dist` into APK assets (`7.00 MiB` advisory / `8.50 MiB` ceiling, `VIRTUAL_NOOP_TASK_EMBED`, no `vendor-datepicker`), and pass synchronized Web + Mobile verification (including Android 15 emulator smoke + visual QA for UI/editor changes) | `packages/core/src/{mobile-bridge,theme/appearance-tokens,markdown,triggers,outline}`, `apps/web/vite.mobile-editor.config.ts`, `apps/mobile/scripts/mobile-editor-bundle-contract.ts`, `docs/DEVELOPMENT-STANDARDS.md` §5 | `bun run check:static` + `bun run typecheck` + `bun run test` + `bun run test:e2e` + `bun run verify:mobile-editor` + `bun run --cwd apps/mobile sync:web-dist` + Android Release APK live check |
| WCAG 2.1 AA contrast & ARIA anti-rot gates across core routes and Control UI skins | `e2e/a11y-contrast-gates.spec.ts` (`@axe-core/playwright`, E2E-only) | `bun run test:e2e:a11y` (part of `bun run test:e2e` CI) |

## Web Bundle & Caching Policy (Dynamic Budget)

- **Experience-First, Not Size-First**: Web/Desktop assets are cached aggressively by browser HTTP cache and Workbox `CacheFirst` runtime caching (`apps/web/vite.config.ts`). A few MB of cached JS/CSS has minimal user-perceived cost compared to a 2x–10x UX upgrade. **Never reject, downgrade, or block high-value features or unified interactive components (e.g., rich-text composers, draft canvas flows, core editors) just to keep bundle size frozen at a historical floor.**
- **Dynamic Baseline (`[WARN]`, Non-Blocking)**: `scripts/check-web-bundle-budget.ts` tracks an advisory baseline (`advisoryInitialJs*` / `advisorySwPrecache*`) and advisory eager-chunk notices (`vendor-tiptap`, `vendor-markdown`, `vendor-calendar`, `vendor-temporal`). Exceeding advisory thresholds prints a `[WARN]` report so developers notice size shifts, **never fails the check**. When intentional high-value features land, update the advisory baseline numbers alongside the feature.
- **Accident Guardrails Only (`[FAIL]`)**: Hard failures are reserved strictly for build/bundling accidents:
  1. Purely on-demand heavy route-only engines (`vendor-mermaid`, `vendor-katex`, `vendor-pdf` / `pdf.worker`, `vendor-graph`, `vendor-tokenizer`, `vendor-shiki-*`) accidentally leaking statically into `index.html` or `sw.js` precache instead of staying lazy-loaded and cached on demand.
  2. Runaway build-config explosions (default hard ceiling: initial JS `<= 6 MiB raw / 2 MiB gzip`, SW precache `<= 12 MiB raw / 4 MiB gzip` / `<= 60` entries) — and even these ceilings are **explicitly adjustable** when intentional architectural upgrades require them.
- **Sub-Path Imports Stay Good Hygiene**: Prefer `@inkade/core/{clipper-lite,protocol-lite}` for extension scripts and `@inkade/editor/*` sub-paths (`/core`, `/article`, `/outline`, `/reader`, `/composer`, `/template`, and `/task-embed`) plus lazy loading where natural, so non-writing pages boot fast while rich surfaces still load instantaneously from local cache.
- **Clipper Extension Runtime Split**: `apps/clipper` strictly separates third-party injected content scripts (`content-loader.js <= 15 KB` using `@inkade/core/protocol-lite`, `content-page-ui.js <= 650 KB` free of `defuddle`/TipTap/multi-icon-packs/Zod) from extension-owned local pages (`popup.html`, `sidepanel.html`, `options.html`), which load instantaneously from local disk and share the canonical `@inkade/ui/appearance`, 10 Control UI skins, 5 semantic icon packs, and lightweight `@inkade/editor/{render,composer,template}` subpaths.

## Commands

```bash
bun install             # Install workspace dependencies
bun run check:static    # Run 19 static gates concurrently (incl. M0 wiring/ownership/serializers/persisted-shape/gate-integrity/orphans/fts-schema/tag-sites)
bun run check:licenses  # Enforce 100% permissive dependency licenses
bun run check:i18n      # Verify zh-CN / en-US dictionary symmetry & interpolation vars
bun run check:motion    # Verify UI motion primitive usage
bun run check:css-tokens # Verify CSS token contracts and skin namespace isolation
bun run check:icons     # Verify 5-pack semantic icon symmetry, lazy isolation, & zero direct third-party icon imports
bun run check:test-hygiene # Enforce test naming & ban E2E waitForTimeout / bun -e subproc tests
bun run check:mcp-ssot  # Verify 1:1 MCP tool/handler parity (<=42 tools), .describe(), & 47 ID_PREFIXES consistency
bun run check:knip      # Tiered Knip gate: hard 0 on unlisted/unresolved/binaries/deps; tracked files<=1 & deadExports<=75 baselines
bun run check:deps      # Enforce zero runtime cycles, layer boundaries, and MPL-2.0 isolation
bun run check:production-wiring # Verify registered runtime wiring entries across production files
bun run check:ownership # Verify unique workspace ownership of all tracked JS/TS files
bun run check:serializers # Verify clean markdown serializer extensions without banned legacy helpers
bun run check:persisted-shape # Verify Drizzle SQL, Dexie, and Mobile schemas match Enterprise Kernel V2
bun run check:gate-integrity # Enforce fail-closed gate integrity across verification surfaces
bun run check:orphans   # Enforce composite entity_roots ON DELETE CASCADE (PRAGMA foreign_key_check=0)
bun run check:fts-schema # Verify 10-column search_fts schema (7 UNINDEXED) and safe FTS query usage
bun run check:tag-sites # Verify entity_tags / tagAllowlist references are registered for atomic renames
bun run check:coverage  # Enforce 21 core LCOV coverage ratchet baselines (+ required instrumented V2 services)
bun run check:health    # Report AST codebase health metrics (files/functions/hooks/cyclomatic complexity/raw primitives)
bun run verify:mobile-editor # Audit dist-mobile-editor & apps/mobile/assets/web-dist (7.00 MiB advisory / 8.50 MiB ceiling, SHA-256 parity)
bun run db:reindex:properties # Rebuild derived entity_property_index from canonical entities & schemas
bun run lint            # Full uncached ESLint across workspace (adaptive concurrency; supports `-- <paths/flags>`)
bun run lint:fast       # Cached ESLint for rapid local iteration (`-- <paths>`; re-run `bun run lint` before handoff)
bun run lint:changed    # Lint only git-modified and untracked JS/TS files
bun run typecheck       # Incremental TS check across workspaces, scripts, and e2e concurrently
bun run test            # Sharded parallel test runner + isolated CPU-sensitive perf suite
bun test                # Direct single-process Bun test runner (or pass specific files)
bun run test:mutation   # Run AST mutation testing across 36 active core/security targets (1 retired; fail-closed protected prefixes; timeouts never count as kills)
bun run test:e2e        # Parallel Playwright E2E with per-worker isolated servers (INKADE_E2E_WORKERS)
bun run test:e2e:a11y   # Run @axe-core/playwright WCAG AA contrast & ARIA gates
bun run build:plugins   # Build multi-ADE plugin bundles (dist/ade-plugins)
bun run db:reset        # Drop and recreate clean Drizzle SQLite baseline schema
```

## Fast Verification & Execution Hygiene

- **Never bypass repo wrappers with bare `bunx eslint` / `eslint` / uncached `tsc`**: Always run ESLint through `bun run lint` (supports parameter passthrough such as `bun run lint -- <paths> --rule '...'` while keeping adaptive 4-worker concurrency), `bun run lint:fast -- <paths>`, or `bun run lint:changed`, and run TypeScript checks through `bun run typecheck` (or `bun run --filter <pkg> typecheck`) so `.tsbuildinfo` and `.eslintcache` stay active.
- **Iterate targeted, gate globally**: During active edits, run `bun run lint:changed`, `bun run check:static`, targeted `bun test <file>`, or targeted `bunx playwright test <spec>` instead of re-running all 14 full-repo gates on every small edit. Reserve full `bun run lint` + `bun run typecheck` + `bun run test` + `bun run test:e2e` for milestone handoffs.
- **No `eslint --cache` for cross-file API verification or `--rule` overrides**: `bun run lint:fast` is content-hashed per file and can miss transitive type breakages or CLI `--rule` flags; use uncached `bun run lint` (with `-- <paths> --rule '...'` if scoped) for cross-package changes and single-rule sweeps.
- **Keep perf assertions isolated**: Latency-asserting tests (`perf-1000-docs.test.ts`) run in Phase B of `bun run test` without parallel CPU load; avoid running heavy builds or E2E suites concurrently when executing `perf-1000-docs.test.ts`.
- **Hard ban on foreground blocking servers and `sleep` / `schedule` polling**: Start dev/test servers as daemons/terminals rather than foreground shell calls, and never poll with shell `sleep` or recurring `schedule` timers.
- **Subthread waiting is mandatory — BB wait, never a bare end-of-turn**: After spawning subthreads (`bbtools_thread_spawn` / `bb thread spawn --parent-self`), the coordinator **must** actively wait with `bbtools_thread_wait` (`timeoutMs <= 600000`) or `bb thread wait <id> --timeout 10m`. **Never** end the turn and rely on completion callbacks alone: a thread that hangs without reaching `idle` or `error` would otherwise stall the whole chain with no one watching. For a parallel batch, wait on each spawned thread in turn (each call returns as soon as any of them settles) and handle each completion as it lands. On timeout, inspect `bb thread log <id> --all`: if it is still making progress, keep waiting; if it is stuck, steer it back with `bbtools_thread_send` / `bb thread tell` so it self-corrects in its own context. Use `bbtools_thread_stop` only as a last resort after messaging fails to revive a hard deadlock, and prefer recovering in the original thread over taking it over.
- **Bound every dispatched brief**: each subthread brief must require its own scripts, browser probes, and test commands to carry finite timeouts and clean up processes before exiting, and long work must be split into single-turn closed-loop units.
- **Parallelize isolated browser probe/repro batches (override sequential loops)**: When verifying multiple isolated Playwright scripts or `repro-*.ts` suites (`port: 0` + isolated temp dataDir/DB), run them with bounded concurrency (`maxConcurrency: 4` via `scripts/lib/exec-parallel.ts` `runParallelSteps`, or `bun run test:e2e`) rather than a sequential shell `for` loop — even if a generic workflow skill suggests sequential re-runs.
- **Keep coordinator contexts lean**: Delegate heavy file scans and browser/screenshot QA to read-only subagents so main threads avoid repeated context compactions and TTFT cliffs.

## Documentation Discipline

- Development & anti-rot engineering standards: `docs/DEVELOPMENT-STANDARDS.md`
- Architecture blueprint: `docs/ARCHITECTURE.md`
- Code hygiene & architecture living spec: `docs/CODE-HYGIENE-LIVING-SPEC.md`
- Technology ADRs: `docs/TECH-STACK.md`
- Self-hosting & deployment runbook: `docs/DEPLOYMENT.md`
- Open host integration guide: `docs/INTEGRATION-GUIDE.md`
- Design system & architecture docs: `docs/UX-DESIGN-SYSTEM.md`, `docs/CLIPPER-ARCHITECTURE.md`, `docs/MOBILE-NATIVE-ARCHITECTURE-PLAN.md`
- Living UI/UX visual baseline & screen catalog: `docs/ui-baseline/INDEX.md` (`docs/ui-baseline/manifest.json`) — consult existing captures first before UI/UX audits, refresh impacted screen captures whenever changing UI features, and supplement missing states on demand (see `docs/ui-baseline/README.md`).
- Update `docs/` whenever changing core data models, scope semantics, Web ↔ Mobile parity contracts, or ADE adapter contracts.
