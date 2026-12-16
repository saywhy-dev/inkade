# Proposal — Pkg B · Mobile Editor & Reading Ergonomics Overhaul

## Why

Following Pkg A (`mobile-visual-and-navigation-foundation`), the mobile shell now has a coherent 4-step Warm Charcoal palette, unified top navigation, and a calm Settings Hub. However, the core reading and writing screen (`apps/mobile/app/doc/[docId].tsx` + `packages/editor-host`) still suffers from five ergonomic bottlenecks identified during our Inspicado benchmark (Craft, Bear, Notion) and codebase audit — and must also absorb all deferred Wave 4 (`M3 · 8.3`) reading/editor ergonomics work:

1. **Read-to-Edit Friction**: Users must hunt for the top-right `Edit` button even on personal `article` and `outline` notes instead of tapping the body directly (while web `clip` documents should remain read-first).
2. **Cluttered Read Header & Fragmented Inspector Sheets**: Metadata has no compact scroll-collapsing strip, TOC lives in a separate sheet disconnected from Annotations/Backlinks/Related/Stats, and `DocumentTypographySheet` still embeds a sprawling 10-skin 2-column grid (now redundant with Settings → Appearance) while missing the `readerFont` (Sans / Serif / Mono) switcher.
3. **Weak Mobile Selection Workflow**: Read-mode text selection relies on a desktop-styled Web popover (`ReaderSelectionToolbar`) that collides with native OS menus and cannot open a native Craft-style annotation composer or directly create a first-class linked task.
4. **Narrow-Screen Table/Code Overflow & Touch Polish**: Wide Markdown tables lack `overscroll-behavior-x: contain` and right-edge scroll cues at 390px, and the canvas CSS lacks explicit `mobile-native` touch hygiene (`-webkit-tap-highlight-color`, `@media (hover: hover)` hover gating, non-text `user-select: none`).
5. **Soft Keyboard Caret Occlusion**: When editing near the bottom of a long note or toggling the Format Matrix, the active keyboard + toolbar height is not pushed to the WebView canvas as `--inkade-mobile-keyboard-inset`, leaving the caret occluded behind the bottom dock.

## What Changes

- **Bridge v2 Contract (`packages/core`, `packages/editor-host`, `apps/mobile`)**:
  - Extend `packages/core/src/mobile-bridge.ts` (keeping `protocolVersion = 2`, unconditional `sessionToken`, and `isTrustedCanvasMessageEvent`) with `read_selection_change`, `request_edit_mode`, `set_keyboard_inset`, `clear_selection`, and expanded `MOBILE_SELECTION_INTENTS` (`highlight | annotate | quote | create_task | ask_agent`) plus anchor context/rect fields.
- **Smart Tap-to-Edit & Canvas Ergonomics (`packages/editor-host`)**:
  - Add tap-body-to-edit in read mode for `article` and `outline` documents (strictly ignoring interactive elements, text selections, and `clip` documents).
  - Hide Web desktop `ReaderSelectionToolbar` inside mobile WebView and emit debounced `read_selection_change` with quote, prefix/suffix context, and viewport rect.
  - Handle `set_keyboard_inset` to drive `--inkade-mobile-keyboard-inset` bottom padding and auto-scroll the active caret into the safe viewport (`>= 28px` clearance).
  - Add table/code `overscroll-behavior-x: contain`, right-edge table scroll fades, 390px zero-overflow enforcement, and `mobile-native` touch CSS hygiene; rebuild and sync `apps/mobile/assets/web-dist/**`.
- **Native Reader Chrome, Selection Actions & Lean Sheets (`apps/mobile`, `packages/i18n`)**:
  - Add a compact ~28–32px `DocumentMetadataStrip` (`doc-meta-pill`) with hysteresis scroll collapse/restore (`resolveMetaStripVisibleForScroll`) opening the Info sheet `stats` tab.
  - Add native glass `DocumentSelectionActionBar` and serialized Craft-style `DocumentSelectionNoteSheet` supporting 1-tap Highlight & Note, Copy Quote with attribution, and Create Linked Task (`useLocalFirstTaskMutations`).
  - Unify TOC into `DocumentRelationsSheet` (Bear-style 5-tab Info sheet: TOC / Annotations / Backlinks / Related / Stats), retire standalone `DocumentTocSheet` cleanly, and preserve all `doc-reader-*` testIDs.
  - Refactor `DocumentTypographySheet` to remove `TypographySkinGrid`, add `readerFont` (`sans` / `serif` / `mono`), and compact to `detent="half"` (0.62 medium height).
  - Add symmetric `zh-CN` / `en-US` i18n keys in `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts`.

## Impact

- Affected packages/apps: `packages/core`, `packages/editor-host`, `packages/i18n`, `apps/mobile`, `e2e/mobile-editor-bridge.spec.ts` (and synced `apps/mobile/assets/web-dist/**`).
- Zero database migrations, zero Sync V3 protocol changes, zero `apps/server` or desktop `apps/web` changes, zero new third-party dependencies.
- Supersedes the paused/cancelled `wave4-mobile-editor-reading-ergonomics` change cleanly.