# Spec Delta

## ADDED Requirements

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
