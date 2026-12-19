# zero-cls-document-canvas Specification

## Purpose

Keep document canvas opening, cross-document switching, highlight rendering, and async block hydration optically stable (`CLS < 0.02`) through flush wide blocks, zero-width marks, binding isolation, joint Replica-First priming, intrinsic block placeholders, and pure `@inkade/ui` skeletons.

## Requirements

### Requirement: Flush Wide Blocks Aligned with Document Measure
`packages/ui/src/theme/prose.css` SHALL remove conditional `:not([data-has-margin-rail="true"])` wide-block breakout so tables, code blocks, Mermaid diagrams, and `InkadeViewBlock` align flush (`width: 100%`) with `--doc-measure` across all modes, viewports, and rail states.

#### Scenario: Wide blocks do not shrink or shift on hydration or mode switches
- **WHEN** a user opens an article containing tables and code blocks or switches between read and edit modes
- **THEN** every table and code block renders at `100%` of `--doc-measure` on Frame 0 and maintains constant width after comments hydrate.

### Requirement: Cross-Document Binding Isolation and Joint Replica Priming
`useInkadeThreadBindings` (`collaboration.ts:76`) SHALL omit `keepPreviousData` when `params.targetId` is set, and `DocumentDetailView` SHALL filter `b.target.entityType === "document" && b.target.entityId === doc.id` (ignoring `isPlaceholderData`). `DocumentDetailBodyContent` SHALL jointly prime Replica-First `commentsQuery` and (`inkade-view` docs) `allDocsQuery` within a single 150ms failsafe without blocking on `bindingsQuery`.

#### Scenario: Switching from a bound doc to an unbound doc never flashes 3-to-1 columns
- **WHEN** a user views Document A (with quoted binding, verified `data-has-margin-rail="true"`) then navigates to Document B (without comments or bindings), or opens a cached/cold annotated doc whose local replica comments hydrate within 150ms
- **THEN** Document A renders its binding rail, Document B renders centered with `data-has-margin-rail="false"` on Frame 0 without a 3-to-1 jump, and replica-primed annotated docs paint directly into the 3-track grid without post-paint shift.

### Requirement: Measure-Qualified Margin Rail Breakpoints and Pre-Paint Fit Reporting
`prose.css` SHALL delete the unguarded generic `@container doc-canvas (min-width: 72rem)` block (`:846-881`) and replace it strictly with measure-qualified blocks (`65ch: 66rem`, `72ch: 72rem`, `88ch: 82.5rem`). `DocumentCanvasFrame` SHALL match those thresholds (`1056`/`1152`/`1320`/`Infinity`) with zero `check:knip` dead exports, treat `measuredWidth === 0` as `false` (SSR `null` as `true`), and invoke `onMarginRailFitChange` inside `useLayoutEffect`.

#### Scenario: Wide 88ch measures and hidden mounts never compress or flash a 3-track grid
- **WHEN** `DocumentCanvasFrame` renders an `88ch` document in `1152–1320px`, inside a hidden drawer (`measuredWidth === 0`), or at `1024x768`
- **THEN** `88ch` is never compressed below 960px, hidden/narrow mounts resolve `data-has-margin-rail="false"` without rendering `document-canvas-margin-rail`, and `OutlineTickScrubber` renders on its final side pre-paint.

### Requirement: Dual-Channel Zero-Width Inline Highlight Marks
`packages/ui/src/theme/prose.css` SHALL zero horizontal padding (`padding-inline: 0`) on BOTH `.inkade-prose mark, .inkade-highlight` (`:430-438`) AND `.inkade-prose mark[data-inkade-mark]` (`:545-546`) so comment and persistent highlights add `0px` inline width. `useHighlightDomSync` SHALL diff-update marks instead of full unwrap-and-reinsert on typography preference changes.

#### Scenario: Anchored highlight mark injection preserves line wrapping verbatim
- **WHEN** anchored `mark[data-inkade-mark="true"]` comment highlights hydrate onto rendered article paragraphs
- **THEN** paragraph line breaks and bounding-box dimensions remain unchanged (`0px` shift).

### Requirement: Non-Collapsing Bounded InkadeView and Predictable Async Block Geometry
`shouldEnableWorkspaceDocsList` SHALL enable `allDocsQuery` for ```` ```inkade-view ```` docs under `DocumentDetailBodyContent`'s 150ms Replica gate. `InkadeViewBlock` SHALL cap its stage in a `max-h-[24rem]` `<ScrollArea>`, `useInkadeViewQuery` SHALL init `loading` synchronously, and empty-local loading SHALL render an `h-[24rem]` (`limit >= 10`) or `h-[12rem]` (`limit < 10`) skeleton. `block-geometry.ts` SHALL unify async blocks.

#### Scenario: Cold-open embedded views avoid 56px empty flashes and hold constant height when synced or full-viewport
- **WHEN** a cold-opened document containing a default `limit=24` `InkadeViewBlock` loads (both when synced local Replica populates matching rows within 150ms AND when empty local Replica `[]` hydrates into a full-viewport 24-row server response)
- **THEN** `InkadeViewBlock` renders without a 56px empty flash, holds constant outer height (`384px -> 384px` on 24-row hydration; `CLS < 0.02`), keeps short loaded tables compact without 240px dead space, and `MermaidBlock`/`InkadeArtifactBlock`/`InkadeTaskBlock` maintain predictable geometry.

### Requirement: Pure-CSS Canvas-Matched Document Skeleton and Hero Stability
`DocumentDetailSkeleton` SHALL use `@inkade/ui` `.inkade-doc-canvas-grid` and `.inkade-doc-canvas-main` classes with `data-slot="document-canvas"`, `data-doc-measure`, and `data-has-margin-rail` (never importing `@inkade/editor` into `AuthGate`/`AuthLoadingSkeleton`), deleting stale right ticks and retired bottom bar while leaving `RouteContentFallback` generic. `DocumentPropertiesGrid` SHALL distinguish pending schema loading from empty schema.

#### Scenario: Document open through hydration maintains Playwright CLS under 0.02
- **WHEN** Playwright runs `e2e/layout-shift-gates.spec.ts` across A(binding verified visible)->B(unbound), cached and cold `72ch`/`88ch` full-page and SidePeek loads with tables, code blocks, cold-open default `limit=24` non-empty `InkadeView` (both populated and empty `[]` local Replica), and real anchored `mark[data-inkade-mark]` comments
- **THEN** measured cumulative layout shift via `PerformanceObserver({ type: "layout-shift" })` stays strictly `< 0.02` with zero `waitForTimeout` calls.
