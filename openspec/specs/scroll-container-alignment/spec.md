# scroll-container-alignment Specification

## Purpose

Eliminate phantom empty scroll gutters and right-edge misalignment by defaulting `<ScrollArea>` to overlay `"auto"`, adding overflow-only `::before` spacers on `xp`/`windows-98`, and unifying rail/lane/agenda/history scrolling containers.

## Requirements

### Requirement: Overlay-Default ScrollArea with Retro Overflow `::before` Spacer
`packages/ui/src/control-ui/adapters/inkade-scroll-area.tsx` SHALL NOT implicitly set `scrollbarGutter="stable"` when `lockAxis="x"` is provided, defaulting to `"auto"`. `xp/xp-scroll.css` and `windows-98/skin.css` SHALL reserve a col-2 Grid track only while vertically overflowing via an in-flow `::before` spacer (`grid-area: 1 / 2; inline-size: var(--cui-scroll-area-scrollbar-size)`), never colliding with `::after` `:focus-visible` outlines.

#### Scenario: Modern skins keep 0px overlay tracks and retro skins prevent text occlusion on overflow
- **WHEN** `WorkspaceSidebar`, `DailyFocusRail`, `DocumentInspectorPanel`, `VersionTimelinePanel`, `LibraryListMode`, `SettingsLayout`, or `DocumentDetailView` renders (empty or populated) under `inkade`, `xp`, or `windows-98`
- **THEN** modern skins show zero permanent right gutter and centered `mx-auto` columns stay optically centered, while `xp`/`windows-98` reserve zero blank strip when empty and reserve 17px/16px via `::before` when overflowing without occluding content.

### Requirement: Double-Declared Cross-Skin Scroll Gutter Token
`control-ui-base.css` SHALL declare `:where(:root, [data-skin]) { --cui-scroll-area-scrollbar-size: 0.375rem; }` inside `@layer components`, `xp` and `windows-98` skins SHALL double-declare `17px`/`16px` on both skin root and ScrollArea root, and `tokens.css` SHALL declare L1 `--inkade-scroll-gutter: calc(var(--cui-scroll-area-scrollbar-size) + 2px)`.

#### Scenario: Computed scroll gutter token and scrollbar widths match exact skin metrics
- **WHEN** runtime E2E inspects `--inkade-scroll-gutter` and `[data-slot="scrollbar"]` width across skins and `check:css-tokens` executes
- **THEN** `--inkade-scroll-gutter` evaluates to `8px`/`18px`/`19px`, actual `[data-slot="scrollbar"]` width measures `6px`/`16px`/`17px` (`inkade`/`windows-98`/`xp`), and zero L1 namespace violations occur.

### Requirement: Migration of All 10 Raw stable Sites Preserving Slots and Scroller Refs
All 10 raw `[scrollbar-gutter:stable]` sites plus `DocumentListView.tsx:190` SHALL migrate to `<ScrollArea lockAxis="x" scrollbarGutter="auto">`. `BoardLane` SHALL keep `data-slot="board-lane-body"` on its outer wrapper, pass `viewportRef={bodyRef}` and `contentClassName` (`flex flex-col gap-2 px-2.5 py-2 [&>*]:shrink-0 [&>.contents>*]:shrink-0` + `bodyClassName`); `FloatingTriggerMenu` SHALL keep `data-slot="floating-trigger-scroll"` with `viewportRef={scrollRef}`.

#### Scenario: BoardLane drag autoscroll, assertLaneMetrics, and FloatingTriggerMenu keep full scroller fidelity
- **WHEN** populated `BoardLane` swimlanes and `FloatingTriggerMenu` render (including `e2e/craft-wiring-invariants.spec.ts` `assertLaneMetrics` updated to `[data-slot="board-lane-body"] [data-scroll-area-viewport]` and `FloatingTriggerMenu.test.tsx`)
- **THEN** `bodyRef` and `scrollRef` target real scrolling viewports (keeping drag edge auto-scroll, `flex-col` card gaps, and `shrink-0` intact), lane header, body, and footer share `px-2.5` (10px), right edges align within `<= 1px`, and empty lanes reserve zero blank right track.

### Requirement: Single-Scroller Ownership and Alignment Fixes
Nested double vertical scrollbars in `AgendaPlanningSidebar`/`AgendaBacklogSection` (adding `shrink-0` to `AgendaMiniMonth`) and `DocumentHistoryReviewView`/`HistoryReviewCanvasBody` SHALL collapse to one scroller. Inverted `SettingsLayout:153` gutter logic, `LibraryStudioContentPane:315` table scrollbar overlap, `inkade-calendar:400` TimePicker offset, and `TagChipsInput` `scrollable={false}` SHALL be fixed.

#### Scenario: Agenda backlog rail aligns every section to one right edge even on 600px viewports
- **WHEN** populated or empty `/tasks?view=agenda` renders at standard and 600px heights in `e2e/layout-craft-gates.spec.ts`
- **THEN** `PaneHeader`, `AgendaMiniMonth`, `AgendaCapacityMeter`, `SegmentedControl`, and `BacklogTaskRow` cards share 10px padding and align within `<= 1px` with one vertical scroller in the backlog list, `AgendaMiniMonth` never collapses, and `TagChipsInput` scrolls cleanly with 60 tag suggestions.
