# Design — Pkg B · Mobile Editor & Reading Ergonomics Overhaul

## Context

Pkg A (`mobile-visual-and-navigation-foundation`, commit `d9c49ea7`) established the 2026 Warm Charcoal 4-step dark elevation tokens, Editorial Ink mono accent, unified top capsule navigation, Settings Inset Grouped Hub, and 0-Delta-E `packages/editor-host` canvas alignment.

`packages/editor-host` is already cleanly isolated from `@inkade/sdk` and `apps/*` (`editor-host-layer-purity`) and communicates with React Native (`apps/mobile/src/editor/**`) exclusively through the Bridge v2 schema in `packages/core/src/mobile-bridge.ts`, validated unconditionally with a per-mount `sessionToken` and `isTrustedCanvasMessageEvent`. Its Vite production bundle (`packages/editor-host/dist`) is synced into `apps/mobile/assets/web-dist` via `bun run prepare:mobile-editor` and audited by `bun run verify:mobile-editor`.

This change absorbs 100% of the superseded Wave 4 reading/editor ergonomics requirements (M4-1..M4-4) and upgrades the mobile document experience to match modern craft benchmarks (Craft, Bear, Notion): smart tap-to-edit by document kind, hysteresis-collapsed metadata strip, selection-contextual native floating action bar + Craft note sheet, Bear-style unified document info sheet, lean `Aa` typography sheet with `readerFont` (sans/serif/mono) and zero 10-skin bloat, isolated horizontal scroll for wide tables/code blocks, dynamic keyboard inset caret avoidance, and `mobile-native` WebView touch hygiene.

## Goals / Non-Goals

**Goals:**
- Support frictionless tap-body-to-edit for `article` and `outline` documents while keeping `clip` documents read-first and preserving explicit top-bar `Edit` / `Done` buttons (`doc-header-edit-btn`, `doc-edit-done-btn`).
- Provide a compact single-line metadata pill (`~28–32px`, space dot + space name + tags/kind) in Read Mode that smoothly collapses with hysteresis when scrolling down and restores near the top or via the reveal zone.
- Route read-mode text selections over the authenticated Bridge v2 channel (`read_selection_change`) to a native glass floating selection bar with 1-tap **Highlight & Note** (Craft-style note sheet with 4 colors + optional comment), **Copy Quote with attribution**, and **Create Linked Task** (`useLocalFirstTaskMutations`).
- Unify Document TOC (`toc`) with Annotations, Backlinks, Related, and Stats into a single Bear-style `DocumentRelationsSheet`, retiring the separate `DocumentTocSheet` cleanly with zero dead exports while keeping existing `doc-reader-*` testIDs intact.
- Strip the redundant 10-skin grid (`TypographySkinGrid`) from `DocumentTypographySheet`, add `readerFont` (`sans` / `serif` / `mono`) reusing Pkg A's `settings-helpers.ts` exports, and keep the sheet compact (`detent="half"`, 0.62 medium height).
- Isolate horizontal scrolling on wide Markdown tables and code blocks (`overscroll-behavior-x: contain`, right-edge fade cue, zero page-level overflow at 390px viewport).
- Sync effective bottom keyboard + toolbar/matrix occlusion height (`set_keyboard_inset`) into `--inkade-mobile-keyboard-inset` on the canvas and auto-scroll the active caret into view with `>= 28px` clearance above the toolbar.
- Apply `mobile-native` WebView CSS hygiene (`-webkit-tap-highlight-color: transparent`, `@media (hover: hover)` hover gating, `user-select: none` on non-text controls, `>= 16px` input font size).

**Non-Goals:**
- No DB schema / Drizzle DDL changes and no Sync V3 protocol changes.
- No changes to desktop Web reader/editor layouts (`apps/web/**`), `apps/server/**`, or `packages/editor/**` desktop behavior.
- No `@inkade/sdk` or network calls inside `packages/editor-host` (`editor-host-layer-purity` and App Store offline bundle rules remain strict).
- No weakening of ESLint rules, coverage ratchets (`packages/editor-host/src/ >= 74%`, `apps/mobile/app/ >= 85%`, `apps/mobile/src/ >= 70%`), `check:knip` (`deadExports=0`), or `e2e/mobile/android-smoke.test.ts` testID contracts.

## Decisions

### D1 · Single-Source Bridge v2 Schema Extensions in `packages/core/src/mobile-bridge.ts`
Extend the existing Zod discriminated unions in `packages/core/src/mobile-bridge.ts` (preserving `MOBILE_BRIDGE_PROTOCOL_VERSION = 2` and unconditional `sessionToken` + `isTrustedCanvasMessageEvent` validation):
- Expand `MOBILE_SELECTION_INTENTS` to `["highlight", "annotate", "quote", "create_task", "ask_agent"]`.
- Add optional anchor fields (`prefixContext`, `suffixContext`, `color`, `bodyMarkdown`, `rect`) to `dispatch_selection`.
- Add `Canvas -> Host` messages:
  - `read_selection_change`: `{ kind: "read_selection_change", documentId: string, active: boolean, quote?: string, prefixContext?: string, suffixContext?: string, rect?: { top: number, left: number, width: number, height: number } }` (numeric bounds finite and clamped/validated).
  - `request_edit_mode`: `{ kind: "request_edit_mode", documentId: string }`.
- Add `Host -> Canvas` messages:
  - `set_keyboard_inset`: `{ kind: "set_keyboard_inset", insetPx: number }` (`0..1200`).
  - `clear_selection`: `{ kind: "clear_selection" }`.

### D2 · Smart Tap-to-Edit & Native-Owned Read Selection Overlay
- **Tap-to-Edit**: Inside `packages/editor-host/src/MobileEditorCanvasPage.tsx` (with pure helper functions for unit testing), when `mode === "read"` and `documentKind !== "clip"`, a short tap (`pointerdown` → `pointerup`, displacement `< 8px`, duration `< 350ms`, collapsed DOM selection) on non-interactive body content dispatches `{ kind: "request_edit_mode", documentId }`. Interactive targets (`a[href]`, `button`, `input`, `[role="checkbox"]`, `[data-wikilink]`, `mark[data-highlight-id]`, `mark[data-comment-id]`, `[data-mermaid-zoom]`, `[data-code-header]`, `[data-outline-collapsed-pill]`, `[data-testid="inkade-view-block"]`) are strictly excluded. `clip` documents stay read-first and never auto-switch on body tap.
- **Native Selection Action Bar**: In `packages/editor-host/src/mobile-editor-canvas.css`, hide the desktop Web `ReaderSelectionToolbar` (`html[data-mobile-editor="true"] [data-inkade-overlay-owner="article-reader"][data-inkade-ui-overlay="true"] { display: none !important; }`) so there is never a Web/Native dual-toolbar collision. Instead, `useMobileEditorListeners` observes debounced (`~80ms`) `selectionchange` inside `.inkade-prose` during read mode and emits `read_selection_change` with `quote`, up to 48 chars of `prefixContext`/`suffixContext`, and viewport `rect`.
- **Native Actions (`apps/mobile/src/editor/`)**:
  - `DocumentSelectionActionBar` floats above the bottom safe area (or near selection when room permits) in read mode whenever an active selection exists, offering 1-tap **Highlight & Note**, **Copy Quote**, and **Create Task**.
  - **Highlight & Note** opens `DocumentSelectionNoteSheet` (serialized through `DocumentSheetsHost`'s `useSerialSheetTransition` so sibling `<Modal>` sheets never overlap), supporting 4 `CommentColor` swatches + optional note body + 1-tap "Highlight Only" or "Save Note", writing via `useLocalFirstEntityCommentMutations` with full `quote` / `prefixContext` / `suffixContext`.
  - **Copy Quote** formats `> ${quote}\n\n— ${wikilinkTarget}` via `formatMobileWikilinkTarget`, writes to `Clipboard`, clears canvas selection, and fires haptic + toast.
  - **Create Task** calls `useLocalFirstTaskMutations().create.mutateAsync` with `spaceId: document.spaceId`, sanitized concise `title` (<= 120 chars), `descriptionMarkdown: "> ${quote}\n\n${backlink}"`, `properties: { sourceDocumentId: document.id }`, `parseQuickSyntax: false`, invalidates task queries via `inkadeInvalidations.taskChanged`, clears selection, and fires haptic + toast.

### D3 · Hysteresis Metadata Strip & Bear-Style Unified Document Info Sheet
- **Metadata Pill**: `DocumentMetadataStrip` (`testID="doc-meta-pill"`) renders a single ~28–32px borderless row beneath `DocumentReadHeader` displaying the space color dot + space name, document kind or tag count badge, and opens `DocumentRelationsSheet` on the `stats` tab when tapped.
- **Scroll Hysteresis**: Add `META_STRIP_HIDE_SCROLL_Y = 36` and `META_STRIP_SHOW_SCROLL_Y = 12` with pure `resolveMetaStripVisibleForScroll(currentlyVisible, scrollY, mode)` in `editor-canvas-mappers.ts`, coordinated inside `useDocumentChromeState.ts` alongside `resolveQuickViewVisibleForScroll` and `shouldHideReaderChrome`. Tapping `DocumentCollapsedTopReveal` or scrolling back into the top band restores the header and metadata strip without oscillation.
- **Unified Info Sheet**: Extend `DocumentRelationsTab` to `"toc" | "annotations" | "backlinks" | "related" | "stats"` and render the TOC heading list as the `toc` tab inside `DocumentRelationsSheet`. Retire standalone `DocumentTocSheet` (deleting its definition and re-exports in `DocumentSheets.tsx` and `apps/mobile/src/editor/index.ts` for `check:knip` `deadExports=0`). Preserve all 4 `DocumentReaderFloatingBar` buttons and testIDs (`doc-reader-toc-btn` opens `{ kind: "relations", tab: "toc" }`, `doc-reader-relations-btn` opens `{ kind: "relations", tab: "annotations" }`, `doc-reader-typography-btn` opens `{ kind: "typography" }`, `doc-header-more-btn` opens `{ kind: "more" }`).

### D4 · Lean `DocumentTypographySheet` with `readerFont`
- Remove `TypographySkinGrid` and its skin imports from `DocumentTypographySheet.tsx` (10 global skins live exclusively in Settings → Appearance as landed in Pkg A).
- Add `readerFont` (`sans` / `serif` / `mono`) using `READER_FONT_OPTIONS`, `resolveReaderFontLabelKey`, and `buildReaderFontPreferencesPatch` from `apps/mobile/src/features/settings/settings-helpers.ts`, wired to `useMobileTheme().setReaderFont`, `onThemeChange`, and `persistRemotePatch`.
- Change `MobileBottomSheet` `detent` from `"tall"` to `"half"` (0.62 medium height; the primitive defines only `compact | half | tall`) so typography tweaks stay lightweight above the live canvas.

### D5 · Wide Table / Code Horizontal Scroll, Keyboard Caret Avoidance & `mobile-native` Touch Hygiene
- **Horizontal Scroll Isolation**: In `packages/editor-host/src/mobile-editor-canvas.css` (kept strictly `< 960L`, well under the 1000L health ceiling), add `overscroll-behavior-x: contain` to `.inkade-table-wrap`, `.tableWrapper`, `pre`, and `[data-slot="code-block-card"]` scroll containers; add right-edge scroll fade cues on table containers matching Light (`#FFFFFF`), Dark (`#141518`), Dark Dimmed (`#191B1F`), and Sepia (`var(--paper-sepia-bg)`), and enforce `scrollWidth <= clientWidth` on 390px narrow viewports.
- **Keyboard Inset & Caret Calibration**:
  - In `apps/mobile/app/doc/[docId].tsx` (kept strictly `<= 220L`) or `useDocumentDetailController.ts`, compute `effectiveCanvasKeyboardInsetPx` from active `keyboardHeight`, toolbar height (`54px`), and format matrix height (`260px` when open while keyboard is closed) during edit mode, and push `{ kind: "set_keyboard_inset", insetPx }` to the WebView whenever it changes (resetting to `0` on read mode).
  - In `packages/editor-host`, store `insetPx` as `--inkade-mobile-keyboard-inset` on `document.documentElement`, expand `.inkade-mobile-canvas` `padding-bottom: calc(116px + var(--inkade-mobile-keyboard-inset, 0px))`, and run pure `computeCaretKeyboardScrollDelta({ caretBottom, viewportHeight, keyboardInsetPx, clearancePx })` on inset increase / edit `selectionchange` / `focusin` to smoothly `window.scrollBy` the active caret at least `28px` above the bottom dock.
- **`mobile-native` Hygiene**: Add `-webkit-tap-highlight-color: transparent` across interactive canvas targets, `user-select: none; -webkit-touch-callout: none` on non-text controls (code headers, Mermaid zoom buttons, collapsed pills), `font-size: max(16px, 1rem)` on editable inputs to prevent iOS zoom, and gate hover visuals inside `@media (hover: hover)` to prevent sticky touch hover.

## Risks / Trade-offs

- **Offline Bundle Budget**: Current `packages/editor-host/dist` is `~7.03 MiB` (advisory 7.00 MiB, hard ceiling 8.50 MiB). Zero new npm dependencies are added; only lightweight TypeScript helpers and concise CSS rules are introduced, verified by `bun run prepare:mobile-editor && bun run verify:mobile-editor`.
- **File Line Ceilings**: `packages/editor-host/src/mobile-editor-canvas.css` is currently 806 lines (limit `<= 1000L`) and `apps/mobile/app/doc/[docId].tsx` is 159 lines (limit `<= 220L`). Keep CSS additions tight (`< 120` lines net) and keep route-shell logic inside `apps/mobile/src/editor/**` hooks/components.
- **Coverage & Knip Ratchets**: `packages/editor-host/src/` requires `>= 74%` LCOV across 100% instrumented files and `check:knip` enforces `deadExports=0`. Every new helper module must have unit tests and every retired symbol (`DocumentTocSheet`, `TypographySkinGrid`) must have all re-exports removed.
- **Android Emulator & Physical Device Keyboard Timing**: Automated verification covers unit tests, bridge contract tests, `e2e/mobile-editor-bridge.spec.ts` (390px viewport), and static `e2e/mobile/android-smoke.test.ts`; real-device iOS/Android IME frame timing differences should be noted honestly if not executed on physical hardware.
