# Design: Inkade Mobile V2.3 Architecture, 22-Primitive System & 6-Wave Delivery Plan

## 1. Visual & Theme Architecture (Single Inkade Native Language)
- Retire all 10 Web Control UI skins on mobile (`uiSkinId`, `SkinPickerSheet`, `skin-swatch-catalog`, `AppearanceSwatches` skin preview, `resolveSkinRadii`, `CANONICAL_SKIN_TOKENS` consumption in `apps/mobile/src/theme/*`).
- Lock deterministic mobile geometry tokens:
  - Radii: `control: 10`, `card: 14`, `group: 16`, `sheet: 24`, `pill: 999`.
  - Spacing: `screenX: 18`, `sectionGap: 28`, `rowMinHeight: 56`, touch targets `>= 48dp` (Android) / `>= 44pt` (iOS).
- Keep 3 orthogonal appearance controls:
  1. `surface`: `light` | `light-dimmed` | `dark` | `dark-dimmed` (2×2 grid) + `followSystem` (`system` toggle).
  2. `accent`: curated preset palette (`mono`, `cobalt`, `emerald`, `amber`, `violet`, `coral`).
  3. `reading`: `paperMode` (`default` | `sepia`) + `readerFont` (`sans` | `serif` | `mono`) + `fontSize` / `typesetPreset`.
- Cross-client preference sync (`apps/mobile/src/theme/preferences-sync-adapter.ts`): sync only `surface`, `accent`, `paper`, `readerFont`, `fontSize`, `typeset`, `motionProfile`; ignore and never overwrite remote `uiSkinId`.
- `packages/editor-host`: pin mobile canvas to canonical `inkade` base stylesheet while honoring synced `surface`, `accent`, `paperMode`, and reading typography over `bridge-contract.ts`.

## 2. Three-Layer Component System (`apps/mobile/src/components/native/index.ts`)
- **Layer 1 (`src/theme/`)**: Locked Inkade Native tokens covering the 4 surface domains (`canvas`, `groupedCanvas`, `trough`, `elevated`, `glass`, `hairline`, semantic tones).
- **Layer 2 (`src/components/native/` — max 22 primitives, single export barrel)**:
  - Layout & Shells (5): `MobileScreen`, `InsetGroup`, `MobileCard`, `MobileHeader`, `MobileSectionHeader`.
  - Data & Lists (5): `MobileRow` (default `inset="none"`, supports `inset="screen"`, `kind: "task"|"doc"|"nav"|"setting"|"inbox"`, text-aligned F-style inset hairline, max 3 metadata signals, built-in swipe actions), `MobileBadge`, `MobileProgressBar`, `MobileEmptyState` (+ `MobileSkeleton`), `NativeRichText` (+ `NativeInlineMarkdown`).
  - Inputs & Controls (6): `MobileButton` (`primary|ink|tonal|outline|ghost|destructive`, `md|compact|iconOnly`, `loading`), `MobileInput`, `MobileSearchInput`, `MobileSwitch`, `MobileSegmentedControl`, `MobileChip` (+ `MobileFilterBar`, `MobileTaskCheckbox`, `SpacePickerChips` converged into native).
  - Overlays, Chrome & Feedback (5): `MobileBottomSheet`, `ConfirmActionSheet`, `FloatingGlassBar` (+ `ScrollEdgeMask` 28px fade / `NativeGlassSurface`), `MobileBanner` (enforced global `Budget = 1` arbitration), `ToastHost`.
  - Theme Root (1): `InkadeMobileThemeProvider`.
  - All interactive primitives encapsulate consistent press scale (`0.97`, respecting `effectiveReducedMotion`), selection/outcome haptics, and accessible hitSlop/minHeight.
- **Layer 3 (`src/features/**`, `app/**`)**: Domain assembly only. Delete `SettingsHubPrimitives.tsx`, duplicate `SpacePickerChips` re-implementations, hardcoded light-only pills (`DailyJumpTodayPill`), and all business `Alert.alert` calls.
- **CI Guardrails (`scripts/eslint-plugins/architecture/rules-ui-primitives.ts` + `eslint.config.mjs`)**:
  - Forbid direct `TextInput`, `Switch`, and `Alert` imports from `react-native` inside `apps/mobile/src/features/**` and `apps/mobile/app/**` (test files exempt).
  - Forbid negative `marginHorizontal` overrides around `MobileRow` and hardcoded hex color literals in mobile feature UI outside `apps/mobile/src/theme/**`.

## 3. Four-Domain Surface Grammar (Synced with Doop `V-xSpE8n34` 13 Screens)
1. **Hybrid Workspace (`Daily`)**: `--color-paper` base + 7-day strip + single `tintedTrough` (`InsetGroup surface="trough"`) uniting Today Focus + Yesterday Rollover + open borderless white-paper stream + 28px-gapped Resurfacing.
2. **High-Frequency Scan & Triage (`Tasks`, `Inbox`)**: Open list on `--color-paper` with F-style text-aligned hairlines and 28px section gaps (no card boxes around rows); remove duplicate `+` in Tasks; merge Agenda unscheduled pill into top segment bar; Inbox unifies `pending` (ADE approvals, conflicts, failed bindings, briefing failures, Agent quiet digests with `undoBatch`, comment replies) / `clips` / `snoozed` / `sync`.
3. **Launchpad & Domain Console (`Library`, `Space Hub`, `Project Detail`)**: `--color-grouped` backdrop with horizontal Jump Back In cards / Project Hero card + white `InsetGroup` directories (read-only Saved Views, Spaces, Milestones, Main Spec, Related Docs). New routes: `app/space/[spaceId].tsx` and `app/project/[projectId].tsx` (`<= 220L` route shells).
4. **Editorial Paper & Settings (`Doc Read/Edit`, `PDF Study`, `Threads`, `Settings`)**:
   - Read mode sinks title into body `H1`, slims top bar to `[Search | Edit | More]`, adds `1.5px` progress track + `28px ScrollEdgeMask`.
   - Edit mode keeps the right CTA in the same capsule slot (`完成 ✓`), preserves vertical scroll anchor, and exposes the 3-row tactile Bear-style format keycap matrix (with Outline indent/outdent/focus row).
   - Inline AI & ADE sheet aligns with live server routes: **Mode A** (`client.ai.rewriteStream` red/green diff + apply-to-doc, plus lightweight `client.ai.askStream`) and **Mode B** (`client.threadBindings.upsert` with `@doc` context & selection anchor).
   - Threads detail adds `useSteerThreadBindingMutation` steering input, failed thread retry, and archive.
   - PDF Study activates a top `PDF 原文 / 笔记大纲` single-screen toggle when `client.pdf.getByDocument(docId)` returns an asset, with 4-color highlight creation (`client.pdf.createAnnotation`) and `✦ 提炼本页` (`client.pdf.distillPage`).
   - Settings migrates all 7 modal sheets to `expo-router` Stack routes (`app/settings/*`).

## 4. Safe Native Media Adapter Strategy
- Capture supports explicit `[速记 | 任务 | 长文 | 大纲]` morph tabs + template starter strip, unlocking `article` and standalone `outline` creation (`capture-submit-executors.ts`).
- Photo/Gallery, File Import, Voice Recording (`client.ingestAudio.transcribe`), and System Share/Export (`PublicShare` link creation + Markdown export) are isolated behind clean optional native adapters (matching `glass-surface-adapter.ts` / `swipeable-adapter.ts`) so headless Bun test suites and offline Expo builds always work deterministically with graceful fallbacks.

## 5. Wave Execution Topology (Zero-Conflict Disjoint Scopes)
- **W1 (`w1_theme_i18n_and_primitives`, serial)**: Pre-seed all symmetric `zh-CN`/`en-US` mobile i18n keys, retire 10 mobile skins, build/refactor all 22 native primitives, update shell floating dock & deep-link routes.
- **W2A || W2B || W2C || W2D (parallel_slices, disjoint scopes, depend on W1)**:
  - `w2a_daily_tasks_and_settings_stack`: Daily + Tasks + Settings Stack & Connect.
  - `w2b_inbox_and_threads_parity`: Unified Inbox + Threads Diff Approval & Steering.
  - `w2c_library_spaces_projects_and_search`: Library Launchpad + Space Hub + Project Detail/CRUD + Search.
  - `w2d_capture_polymorphic_and_media`: Polymorphic Capture (Note/Task/Article/Outline + Templates + Media/Audio adapters).
- **W3 (`w3_editor_host_doc_ai_and_pdf`, serial, depends on W1 + W2B)**: `packages/editor-host` skin cleanup & bridge updates, `doc/[docId]` Read/Edit ergonomics, Inline AI Rewrite + Dispatch ADE sheet, Single-Screen PDF Study, Public Share/Export, and `prepare:mobile-editor` + `verify:mobile-editor` parity sync.
- **W4 (`w4_arch_guards_and_full_convergence`, exclusive_singleton, depends on W2A–W2D + W3)**: Add ESLint mobile primitive guards + tests, finalize `app/_layout.tsx` Stack route wiring, update mobile test suites, and pass all static/lint/typecheck/parity/unit gates.
