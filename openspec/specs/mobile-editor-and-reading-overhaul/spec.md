# mobile-editor-and-reading-overhaul Specification

## Purpose

Defines the mobile document reading and editing experience across the React Native host and embedded `@inkade/editor-host` WebView canvas, including tap-to-edit transitions, metadata strip ergonomics, 0ms native first-frame veil rendering, controlled in-stack WebView pooling, `onPressIn` local-replica prefetch, and `InteractionManager` hydration yielding.

## Requirements

### Requirement: Smart Tap-to-Edit by Document Kind
The mobile editor canvas SHALL support frictionless single-tap transition from Read Mode to Edit Mode on editable personal note kinds while protecting web clips and interactive elements from accidental mode switches.

#### Scenario: Tap prose body on an article or outline note in read mode
- **WHEN** a document with `kind` equal to `"article"` or `"outline"` is displayed in `"read"` mode and the user performs a short tap (pointer displacement `< 8px`, duration `< 350ms`, no non-collapsed text selection) on plain body content
- **THEN** the canvas emits `{ kind: "request_edit_mode", documentId }` over the Bridge v2 channel
- **AND** the React Native host transitions the document into `"edit"` mode and focuses the editor

#### Scenario: Tap interactive elements or clip body in read mode
- **WHEN** the user taps a link (`a[href]`), wikilink (`[data-wikilink]`), button, checkbox (`input[type="checkbox"]`, `[role="checkbox"]`), highlight/comment mark (`mark[data-highlight-id]`, `mark[data-comment-id]`), Mermaid zoom button, code header, collapsed outline pill, or anywhere inside a `"clip"` document
- **THEN** the canvas MUST NOT emit `request_edit_mode`
- **AND** the document remains in `"read"` mode with explicit `doc-header-edit-btn` still available in the header

---

### Requirement: Hysteresis-Collapsed Metadata Strip in Read Mode
The mobile document reader SHALL display a compact single-line metadata pill beneath the read header that reveals space and tag/kind context and collapses smoothly with scroll hysteresis.

#### Scenario: Compact metadata pill displays and opens document stats
- **WHEN** a document opens in `"read"` mode at the top of the viewport (`scrollY <= 12`)
- **THEN** `DocumentMetadataStrip` (`testID="doc-meta-pill"`) is visible showing the document's space color indicator, space name, and tag/kind summary
- **AND** tapping `doc-meta-pill` opens the unified document info sheet on the `"stats"` tab

#### Scenario: Scrolling down collapses metadata strip without boundary flicker
- **WHEN** the user scrolls down past `scrollY > 36` in `"read"` mode
- **THEN** `resolveMetaStripVisibleForScroll` transitions the metadata strip to hidden while keeping it hidden within the hysteresis deadband (`12 < scrollY <= 36`)
- **AND** scrolling back into the top band (`scrollY <= 12`) or tapping `DocumentCollapsedTopReveal` restores both the header and the metadata strip

---

### Requirement: Authenticated Selection-Contextual Native Action Bar and Note Sheet
Read-mode text selections inside the mobile canvas SHALL flow through the authenticated Bridge v2 protocol to a native glass action bar supporting 1-tap annotation, attributed quote copy, and first-class linked task creation without colliding with the desktop Web selection toolbar.

#### Scenario: Read-mode text selection emits structured anchor over Bridge v2
- **WHEN** the user selects non-empty text inside `.inkade-prose` in `"read"` mode
- **THEN** the desktop Web `ReaderSelectionToolbar` overlay remains hidden inside `html[data-mobile-editor="true"]`
- **AND** the canvas emits `read_selection_change` containing `active: true`, trimmed `quote`, bounded `prefixContext` and `suffixContext`, and finite viewport `rect` coordinates
- **AND** React Native displays `DocumentSelectionActionBar` (`testID="doc-selection-action-bar"`) with Highlight & Note, Copy Quote, and Create Task actions

#### Scenario: Highlight & Note opens Craft-style note sheet and persists comment
- **WHEN** the user taps Highlight & Note (`doc-selection-annotate-btn`) on `DocumentSelectionActionBar`
- **THEN** `DocumentSelectionNoteSheet` (`testID="doc-selection-note-sheet"`) opens serialized via `useSerialSheetTransition` showing the quote preview, 4 color swatches (`amber`, `emerald`, `blue`, `rose`), and optional note input
- **AND** saving creates a `text_quote` comment via `useLocalFirstEntityCommentMutations` with `quote`, `prefixContext`, `suffixContext`, `color`, and `bodyMarkdown`, invalidates document comments, clears the canvas selection (`clear_selection`), and shows confirmation feedback

#### Scenario: Copy Quote copies attributed Markdown excerpt
- **WHEN** the user taps Copy Quote (`doc-selection-quote-btn`)
- **THEN** React Native copies a Markdown blockquote containing the selected text and wikilink attribution for the source document, clears the canvas selection, and shows a copied toast

#### Scenario: Create Task creates a first-class linked task
- **WHEN** the user taps Create Task (`doc-selection-task-btn`)
- **THEN** React Native calls `useLocalFirstTaskMutations().create` with `spaceId: document.spaceId`, a concise sanitized title derived from `quote`, `descriptionMarkdown` containing the quoted excerpt and document wikilink, `properties: { sourceDocumentId: document.id }`, and `parseQuickSyntax: false`
- **AND** invalidates task queries, clears the canvas selection, and displays a confirmation toast

#### Scenario: Unauthenticated or invalid Bridge v2 messages fail closed
- **WHEN** a host-to-canvas message (including `set_keyboard_inset` or `clear_selection`) arrives without a matching per-mount `sessionToken`, from an untrusted origin/source, or fails Zod schema validation
- **THEN** `registerMobileCanvasBridge` rejects the message and mutates neither canvas state nor CSS custom properties

---

### Requirement: Bear-Style Unified Document Info Sheet and Lean Typography Sheet
The mobile reader inspector sheets SHALL unify Table of Contents with Annotations, Backlinks, Related, and Stats, and strip redundant global skin controls from the document typography sheet while exposing `readerFont`.

#### Scenario: Unified info sheet supports TOC and all inspector tabs
- **WHEN** the user taps `doc-reader-toc-btn` or `doc-reader-relations-btn` on `DocumentReaderFloatingBar`
- **THEN** `DocumentRelationsSheet` (`testID="doc-relations-sheet"`) opens directly to the `"toc"` or `"annotations"` tab respectively, allowing seamless switching across `toc`, `annotations`, `backlinks`, `related`, and `stats`
- **AND** selecting a heading in the `"toc"` tab scrolls the canvas via `scrollToHeading` and closes the sheet
- **AND** standalone `DocumentTocSheet` is removed with zero dead exports

#### Scenario: Lean typography sheet exposes readerFont without 10-skin grid
- **WHEN** the user opens `DocumentTypographySheet` (`testID="doc-typography-sheet"`)
- **THEN** the sheet renders with `detent="half"` (0.62 of the viewport, the medium-height tier; `MobileBottomSheetDetent` exposes only `compact | half | tall`), displays the live specimen preview, `readerFont` (`sans` / `serif` / `mono`), `fontSize`, `paper`, and `surface` controls
- **AND** changing `readerFont` updates `useMobileTheme`, pushes the updated theme payload to the WebView canvas immediately, and persists the remote preferences patch
- **AND** `TypographySkinGrid` is no longer rendered inside `DocumentTypographySheet`

---

### Requirement: Wide Table & Code Block Horizontal Scroll Isolation and Mobile Touch Hygiene
Wide content blocks inside the mobile canvas SHALL scroll horizontally inside their own containers without causing page-level horizontal overflow or sticky touch hover artifacts.

#### Scenario: Wide table and long code block render inside a 390px viewport
- **WHEN** an article containing a wide multi-column Markdown table and a long single-line code block is rendered in `packages/editor-host` at `390px` viewport width
- **THEN** the table wrapper and code block container apply `overflow-x: auto` and `overscroll-behavior-x: contain` with a right-edge scroll fade cue
- **AND** `document.documentElement.scrollWidth <= window.innerWidth` holds strictly (zero page-level horizontal overflow)

#### Scenario: Mobile-native WebView touch hygiene applies cleanly
- **WHEN** interactive controls and prose render inside `html[data-mobile-editor="true"]`
- **THEN** tap highlight flash is suppressed (`-webkit-tap-highlight-color: transparent`), non-text chrome controls disable accidental text selection (`user-select: none`), and hover-only styles are gated under `@media (hover: hover)`

---

### Requirement: Dynamic Soft Keyboard Inset and Caret Visibility Calibration
Edit mode SHALL synchronize active bottom keyboard and toolbar occlusion height to the canvas and keep the active typing caret comfortably visible above the dock.

#### Scenario: Keyboard or Format Matrix height syncs to canvas CSS variable
- **WHEN** a document enters `"edit"` mode and the software keyboard opens or `MobileEditorFormatMatrix` toggles
- **THEN** the native host computes the effective bottom occlusion height and sends `{ kind: "set_keyboard_inset", insetPx }` to the canvas
- **AND** the canvas writes `--inkade-mobile-keyboard-inset: <insetPx>px` on `document.documentElement`, extending `.inkade-mobile-canvas` bottom padding dynamically
- **AND** leaving `"edit"` mode resets `--inkade-mobile-keyboard-inset` to `0px`

#### Scenario: Caret near viewport bottom scrolls above keyboard inset
- **WHEN** the active caret/selection bottom edge falls below `window.innerHeight - insetPx - 28` while editing
- **THEN** `computeCaretKeyboardScrollDelta` computes the minimal positive scroll offset and scrolls the window so the caret sits at least `28px` above the keyboard/toolbar boundary

---

### Requirement: Offline Bundle Parity, Bilingual Symmetry, and Gate Integrity
All edits across `packages/core`, `packages/editor-host`, `packages/i18n`, and `apps/mobile` SHALL preserve strict layer purity, offline bundle closure, bilingual i18n symmetry, and testID contracts.

#### Scenario: Full verification suite passes cleanly
- **WHEN** implementation completes
- **THEN** `bun run prepare:mobile-editor && bun run verify:mobile-editor` succeeds with `packages/editor-host/dist` matching `apps/mobile/assets/web-dist` (<= 8.50 MiB, zero SDK/external links)
- **AND** `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts` maintain 100% key/interpolation symmetry
- **AND** `apps/mobile/app/doc/[docId].tsx` remains `<= 220` lines, `packages/editor-host/src/mobile-editor-canvas.css` remains `<= 1000` lines, `e2e/mobile/android-smoke.test.ts` passes, and `e2e/mobile-editor-bridge.spec.ts` passes all new and existing cases

### Requirement: Zero-Spinner Native First-Frame Read Veil and In-Stack WebView Reuse
Opening a cached Mobile document in `"read"` mode SHALL render a 0ms native first frame (prose blocks for `article`/`clip`, `ctrl.outlineNodes` for `outline`, or a lightweight card for deep-link anchors and `"edit"` mode), while WebView reuse SHALL be scoped strictly to in-stack switches with clean `packages/editor-host` state reset and authenticated `rotate_session_token`.

#### Scenario: Tapping an article or outline displays readable content immediately while deep-link anchors avoid scroll jumps
- **WHEN** a user taps an `article`, `clip`, or `outline` document already cached in the local SQLite replica or query cache in `"read"` mode without a deep-link anchor
- **THEN** the first rendered frame displays native title and formatted prose (`NativeRichTextFallbackBlock`) or native outline rows (`ctrl.outlineNodes`) with zero full-screen loading spinner overlay, handing over cleanly once the interactive WebView finishes `ready` + `init`
- **AND** when entering directly via `?nodeId=` / `?commentId=` deep link or `"edit"` mode, a lightweight anchor/edit transition surface renders instead of full-top prose preview so the viewport does not jump abruptly when the WebView scrolls to the target anchor

#### Scenario: In-stack document switch reuses WebView with clean editor state and authenticated token rotation
- **WHEN** a user navigates in-stack from Document A to Document B (e.g. wikilink click) inside the foreground document stack
- **THEN** dirty drafts for Document A flush first, `packages/editor-host` clears TipTap undo history, resets `scrollY` to `0`, aligns `mode`, and (when rotating session tokens) completes an old-token-authenticated `rotate_session_token` handshake before applying `document_update` for Document B
- **AND** when the app enters background, switches workspace, signs out, or encounters `401 TOKEN_REVOKED`, any reused WebView is destroyed immediately with zero cross-account content or dirty-buffer leakage

### Requirement: Touch-Down Document Prefetch and Lazy Relations and Workspace-Pool Fetching
Mobile document lists SHALL forward `onPressIn` through `MobileRow` to prefetch cached documents from local SQLite on touch-down, and Mobile document detail SHALL defer `backlinks`, `related`, `revisions`, and `workspaceDocsQuery` (`useInfiniteInkadeDocuments`) until their corresponding sheet or picker opens.

#### Scenario: Opening a document avoids eager background fetches for unopened inspector sheets and workspace document pools
- **WHEN** a user opens a document in Mobile detail view without opening the Relations sheet, Revisions sheet, or document-link picker
- **THEN** `backlinks`, `related`, `revisions`, and `workspaceDocsQuery` (`useInfiniteInkadeDocuments`) remain disabled and issue zero HTTP requests until the user opens the respective sheet or picker

#### Scenario: Aborted press-in or unauthorized target fails silently without corrupting navigation
- **WHEN** a user triggers `onPressIn` on a `MobileRow` and cancels the gesture by scrolling away, or presses a document whose access was revoked
- **THEN** prefetch never triggers navigation, never displays an error toast, and never caches unauthorized payloads

### Requirement: Session-Fenced In-Memory Credential Cache and Transition-Safe Mobile Hydration
The Mobile HTTP transport SHALL cache the resolved Bearer token in memory scoped to the active session lifecycle generation rather than executing asynchronous Keychain reads on every HTTP request, and Mobile background replica hydration SHALL yield to active navigation transitions so list scrolling and push/pop animations remain jank-free.

#### Scenario: Consecutive Mobile HTTP requests reuse cached token and invalidate immediately on auth change
- **WHEN** an authenticated Mobile session issues multiple HTTP requests during normal usage and subsequently rotates token, switches workspace, signs out, or receives `401 TOKEN_REVOKED`
- **THEN** steady-state requests reuse the in-memory token for the current session generation with zero redundant Keychain reads, and any sign-out, workspace switch, or `401` immediately clears the cached token so no subsequent request uses a stale credential

#### Scenario: Background sync hydration defers heavy cache updates until navigation transition settles
- **WHEN** a delta sync completes while a native stack push/pop transition is animating on Mobile
- **THEN** non-urgent background hydration yields until the active interaction completes, preserving smooth frame delivery without dropping or losing any delta updates
