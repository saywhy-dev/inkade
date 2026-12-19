# composer-sizing-and-panel-rhythm Specification

## Purpose

Enforce static Tailwind-class sizing for `RichMarkdownComposer`, typed vertical rhythm and close-button clearance across `Drawer`/`Dialog` panels, and clean `PopoverPopup` density props without `viewportClassName` leaks.

## Requirements

### Requirement: Pure-Class RichMarkdownComposer Sizing with Static Tailwind Maps
`RichMarkdownComposer` SHALL NOT emit an inline `style={{ minHeight }}` attribute on its surface element. It SHALL expose `minHeightClassName?: string`, resolve default heights for `minRows` `1..12` via static Tailwind literal lookup maps split by `variant="bordered"` vs `variant="borderless"` (`preset="inline" variant="borderless" minRows={1}` resolving to `min-h-7`), and dynamically sync `editorClassName` in `useComposerEditor`.

#### Scenario: Borderless inline task title matches compact single-line rhythm
- **WHEN** `TaskDetailDrawer` renders the task title with `RichMarkdownComposer preset="inline" variant="borderless" minRows={1}`
- **THEN** the composer surface carries no inline `style` attribute, resolves to the 28px (`min-h-7`) height tier without dead bottom space, and honors caller `minHeightClassName`/`surfaceClassName` overrides.

#### Scenario: All borderless multi-row composers eliminate dead vertical padding
- **WHEN** borderless composers across Web, Editor, and Clipper render with configured `minRows`
- **THEN** their minimum height excludes bordered chrome (`+18px`) and Tailwind v4 statically compiles every lookup class without runtime string interpolation.

### Requirement: Typed Drawer and Dialog Body Padding
`control-ui-base.css` SHALL define explicit `[data-padding="compact"]` and dialog `[data-padding="none"]` body rules. `DrawerPanel` and `DialogPanel` SHALL expose typed `padding?: "default" | "compact" | "none"` props without leaking DOM attributes or breaking `CuDrawerBody` types.

#### Scenario: Drawer and Dialog compact padding resolves cleanly without collapsing to 0px
- **WHEN** a drawer or dialog renders `DrawerPanel` or `DialogPanel` with `padding="compact"`, `"default"`, or `"none"`
- **THEN** computed padding matches the explicit CSS rule for that mode and no unknown `padding` attribute leaks onto the DOM element.

### Requirement: Unified DrawerHeader Bordered Rhythm and Centralized Close Clearance
`DrawerHeader` SHALL expose `bordered?: boolean` with two explicit intentional regions: borderless (`pb-0` + body `pt-4` = 16px Header-to-Body) and bordered (`py-3` symmetrical 12px bar + 1px divider + body `pt-4` = 16px Divider-to-Body / 29px header-to-body text). `DrawerPopup` and `DialogPopup` SHALL set `data-has-close-button="true"` to drive `--_popup-header-close-clearance: 2.75rem` centrally.

#### Scenario: Drawer header-to-body spacing, skeleton, and close clearance stay aligned
- **WHEN** `TaskDetailDrawer`, `SpaceOverviewDrawer`, `LibraryHealthAuditDrawer`, `GlobalShortcutsDrawer`, or `MobileViewSwitcherDrawer` renders
- **THEN** duplicate `border-b`/`pb-*`/`py-*`/`pt-*` and `pr-7`/`pr-8` hacks are removed, `TaskDetailDrawer:447` skeleton drops `pt-8` to match standard `DrawerPanel` `16px` top padding cleanly, and header content clears the close button automatically.

### Requirement: Single-Channel PopoverPopup Density with Inner Scroll Preservation
`PopoverPopup` SHALL standardize spacing on `density="default" | "compact" | "flush"` (or explicit `padding`) and SHALL remove deprecated `viewportClassName` after auditing and migrating all ~30 callers individually, keeping `overflow-*`/`max-h-*` scroll constraints on inner scrollable elements rather than the popup surface.

#### Scenario: PopoverPopup rejects deprecated viewportClassName without clipping scrollable content
- **WHEN** Web, Editor, or Clipper renders `PopoverPopup`
- **THEN** spacing is declared via `density`/`padding` and `className`, inner scroll containers preserve `overflow-*`/`max-h-*`, and `PopoverPopupProps` rejects `viewportClassName`.

### Requirement: Living Spec Parity, Static Gates, and Mobile Editor Sync
`docs/UX-DESIGN-SYSTEM.md` SHALL match active `inkade-skin.css` radii (`10/10/12/16/18px`) and converged craft contracts, refreshing affected `docs/ui-baseline/` screenshots. `scripts/check-css-tokens.ts` SHALL enforce semantic/L1 tokens, 7-skin `--pill-radius` parity, and allowlisted pill checks, and `prepare:mobile-editor` + `verify:mobile-editor` SHALL pass at Wave 3 and Wave 4b.

#### Scenario: Static, unit, mobile-editor, and E2E gates pass end-to-end
- **WHEN** `bun run check:static`, `bun run verify:mobile-editor`, `bun run lint`, `bun run typecheck`, `bun run test`, and `bun run test:e2e` execute after Wave 4b
- **THEN** all checks pass without flagging valid circular primitives, TagPill remove buttons, `FilterChip shape="rounded"`, or `AdeThreadChip` dots, and block future regressions.
