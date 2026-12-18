# Design: Mobile V2.3 Full-Stack Audit Remediation

## Architecture Principles
1. **Single Source of Truth & Strict Layering**: Domain validation, scope predicates, and sync contracts remain in `@inkade/core`, `@inkade/sdk`, `@inkade/sync-engine`, and `apps/server`; `apps/mobile` never duplicates authorization logic or weakens server-side 6-mouth SQL scope pushdown.
2. **Single Inkade Native Theme & Device-Local Appearance**: Keep 10 skins retired on mobile; keep appearance preferences (`surface`, `accent`, `typeset`, `motionProfile`) strictly device-local; sync only `reader` (`readerFont`, `fontSize`, `paper`) bidirectionally.
3. **Fail-Closed Lifecycle & Purge Completeness**:
   - Runtime 401 `SESSION_EXPIRED` enters a recoverable re-auth state rather than leaving the app permanently connected with a stuck `frozenGeneration`; successful re-auth invokes `engine.resumeAfterRelogin()` and releases writes.
   - Revocation/sign-out disposes `DraftSafetyController` and cancels reading-progress timers *before* wiping KV so unmounting editors never write ownerless drafts back; `saveDraft`/`loadDraft` enforce non-empty matching `ownerKey`; `purgeMobileUserKvData()` wipes `THEME_PREFS_SYNC_META_KEY` and resets in-memory `ThemeProvider` state; WebView storage clear failures propagate into `cleanup_failed`.
4. **Dual-Track Write Integrity & Optimistic Rollback**:
   - Eliminate `keepPreviousData` cross-day contamination in `useInkadeDailyOutline` / `useDailyTabState` / `resolveDailyTargetDoc`.
   - Order `enqueueMutation` / rollback optimistic replica state on rejection or enqueue failure; reconcile/rollback on server rejection (`VERSION_CONFLICT`/403); move Capture attachment binding off racing REST calls onto outbox/post-create binding and return `documentId` from Daily capture.
   - Update SQLite replica after REST document revision restores and keep WebView `(expectedVersion, baseContentSha256)` paired across continuous edits.
   - Surface `SQLITE_FULL` to `isQuotaExceededError`, handle `PROTOCOL_MISMATCH_BLOCKED` gracefully, and never orphan `blocked_by_dependency` conflict dependents invisibly.
5. **Editor Crash-Draft Safety & Bridge Hardening**:
   - Invert `flushOnSuspend` so `canvas.flushNow()` completes before `markDirty({ immediate: true })` and `handlePlatformSuspend()`, sync live draft snapshots so `latestDraftMarkdownRef` does not lag 650ms behind typing, and hook `beforeRemove` / pre-navigation flush before doc switches.
   - Intercept all `a[href]` inside `MobileEditorCanvasPage`, tighten canvas WebView navigation allowlist, validate inbound bridge messages, enforce clip read-only lock in `handleEnterEditMode`, normalize Read-Mode AI rewrite selection matching, wire `client.pdf.fetchBytes` + local cache without introducing `pdfjs-dist` into `packages/editor-host` (keeping `verify:mobile-editor` closure clean), and filter/implement unsupported Outline commands.
6. **Native Media Streaming & Lifecycle Safety (`inkade-media`)**:
   - Cap media size uniformly on iOS and Android, downsample photos natively, avoid 4–6x Base64 memory amplification (prefer file-URI/streaming upload or bounded compressed payloads), persist voice recordings before transcription for retry/offline resilience, and settle Android pending Promises in `OnDestroy`.
7. **Native Modal Serialization, A11y & Automated Guardrails**:
   - Serialize all sheet transitions (`ProjectFormSheet`, `MobileAgendaQuickSheet → Detail`, `TaskDetailStateSheet → Detail`) through `useSerialSheetTransition`; make `ConfirmActionSheet` scrollable/footer-pinned; lift `ToastHost insideModal` above keyboard/footer; raise light/light-dimmed `warning` on `warningSubtle` to >= 4.5:1 WCAG AA; expand touch targets >= 44pt/48dp; tighten ESLint mobile rules and upgrade test mocks for delayed Modal unmount & font scaling.

## Wave Dependency DAG
`w1_foundation_i18n_core` (serial/strong) → `w2_session_sync_isolation` (serial/strong) → [`w3a_daily_tasks_agenda` || `w3b_inbox_threads_capture_media` || `w3c_library_spaces_projects_search_settings` || `w3d_editor_host_doc_ai_pdf`] (4 disjoint worktree slices) → `w4_primitives_guards_convergence` (exclusive_singleton/strong).
