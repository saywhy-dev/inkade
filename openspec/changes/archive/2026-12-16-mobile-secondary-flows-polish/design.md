# Design — Pkg C · Mobile Secondary Flows Polish

## Context

Pkg A (`mobile-visual-and-navigation-foundation`, commit `d9c49ea7`) unified the mobile palette, top header actions, Daily bottom bar, Library 4 views, and Settings Hub. Pkg B (`mobile-editor-and-reading-overhaul`, commit `f21033ac`) upgraded the document reading and editing ergonomics across `packages/core`, `packages/editor-host`, and `apps/mobile/src/editor/**`.

This final package (Pkg C) finishes the mobile craft overhaul across the remaining secondary flows so every entry point matches the same modern editorial polish (Notion, Bear, Craft, Superlist):
1. **Search (`app/search.tsx`, `src/features/search/**`)**: Currently renders a blank empty state whenever `trimmedQuery.length === 0`.
2. **Quick Capture (`app/capture.tsx`, `src/features/capture/**`)**: Currently has a duplicated target selector (top chevron pill that silently cycles targets on tap + repeated target chips in a 2-layer ~100dp bottom dock).
3. **Tasks Quick Sheet (`src/features/tasks/MobileTaskQuickSheet.tsx`)**: Currently renders Due Date as read-only text instead of quick 1-tap due-date actions.
4. **Connect (`app/connect.tsx`, `src/api/useConnectForm.ts`, `src/features/connect/ConnectFormFields.tsx`)**: Lacks clipboard server-URL detection and actionable recovery guidance on connection errors.
5. **Secondary Empty States (`app/threads.tsx`, `src/features/inbox/InboxTriageList.tsx`, `src/features/tasks/NativeTasksListParts.tsx`)**: Bare single-line empty states without descriptive context or a single primary next-step CTA.

## Goals / Non-Goals

**Goals:**
- Upgrade Search zero-query view with persisted clearable Recent Searches (`MOBILE_KV_KEYS.recentSearches`, wiped in `purgeMobileUserKvData()`) and Recents documents grouped by Today / This Week / Earlier, responsive to kind filters and offline-capable.
- Eliminate Quick Capture target duplication: replace the top silently-cycling chevron pill with an explicit 3-option target switcher (`daily | inbox | clip`) and collapse the 2-layer bottom dock into a single-layer glass accessory toolbar.
- Add 1-tap Due Date quick-action chips (`Today | Tomorrow | Next Week | Clear`) with Undo toast to `MobileTaskQuickSheet`, keeping `scheduledDate` and `dueDate` patches strictly separate.
- Add safe clipboard server-URL detection banner and concise recovery guidance to Connect without breaking existing `EditText` order or `connect-auth-mode-segmented` testIDs.
- Give Threads, Inbox, and Tasks empty states concise descriptive copy and a single contextual primary CTA.
- Preserve all `e2e/mobile/android-smoke.ts` / `android-smoke.test.ts` contracts, `apps/mobile/app/** <= 220L`, `inkade-arch/no-raw-mobile-palette-tokens`, `check:i18n` 100% symmetry, `check:knip` `deadExports=0`, and coverage ratchets.

**Non-Goals:**
- No DB schema / Drizzle DDL changes, no Sync V3 protocol changes, no `packages/editor-host` changes, no `apps/server` or `apps/web` changes.
- No new npm dependencies.
- No changes to Settings or Document Reader/Editor (already delivered in Pkg A & Pkg B).

## Decisions

### D1 · Persisted Recent Searches & Recency-Grouped Documents in Search
- Add `recentSearches: "inkade:mobile:recent-searches"` to `MOBILE_KV_KEYS` in `apps/mobile/src/storage/keys.ts` and clear it in `purgeMobileUserKvData()` (`apps/mobile/src/storage/session-purge.ts`) so sign-out/server-switch never leaks prior searches across principals.
- Add pure helper module `apps/mobile/src/features/search/recent-searches.ts` (with unit tests):
  - `loadRecentSearches()`, `recordRecentSearch(query)` (trim, case-insensitive dedupe, cap at 8 newest-first), `removeRecentSearch(query)`, `clearRecentSearches()`.
  - `groupRecentDocumentsByRecency(docs, now, kindFilter)` grouping active non-trashed documents into `"today" | "thisWeek" | "earlier"` sections (respecting `all | article | outline | clip` filters; sorted newest `updatedAt` first, capped cleanly for scannability).
- In `apps/mobile/app/search.tsx` (kept `<= 220L`) and `SearchResultsBody.tsx`:
  - Load recent documents from `useInkadeDocuments({ limit: 40 }, { enabled: isConnected })` (falling back gracefully when empty/offline) alongside persisted recent searches.
  - Record trimmed non-empty queries when the user submits search or opens a search result.
  - When `trimmedQuery.length === 0`, render Recent Searches chips (`testID="search-recent-queries"`, with `testID="search-recent-clear-btn"` and per-chip tap-to-fill) and Recents document sections (`testID="search-recent-docs"`) instead of a barren empty screen; fall back to a helpful `MobileEmptyState` only when both lists are empty.

### D2 · Single-Source Explicit Capture Target Switcher & Single-Layer Glass Dock
- **Header (`CaptureModalHeader.tsx`)**: Remove `resolveNextCaptureTarget` and the misleading `AltArrowDownIcon` silent-cycling pill (`capture-target-switcher-btn`). Replace the center control with a compact, explicit 3-segment target control (`testID="capture-target-segmented"`, buttons `testID="capture-target-daily"`, `testID="capture-target-inbox"`, `testID="capture-target-clip"`) so users see and tap all 3 destinations directly in 1 tap. Keep `capture-cancel-btn` and `capture-submit-btn` (including its `accessibilityLabel` matching `Save Capture` / `立即保存` for `android-smoke.ts`).
- **Bottom Dock (`CaptureAccessoryToolbar.tsx`)**: Remove the duplicated top `CAPTURE_TARGETS` pill row and collapse the 2-layer ~100dp dock into a single-layer glass dock (`testID="capture-single-layer-dock"`):
  - For `daily` and `inbox`: one `NativeGlassSurface` bar (`testID="capture-format-capsule"`) containing the optional Space pill (`testID="capture-dock-space-pill"` when `target !== "daily"`), formatting actions (`bold`, `italic`, `checklist`, `blockquote`, `preview`), and trigger inserts (`wikilink`, `tag`) in a compact horizontal layout (`~52dp`).
  - For `clip`: render only the compact single-row Space selector (`testID="capture-dock-space-pill"`, no `capture-format-capsule`, no repeated target pills).
- Update `resolveScrollPaddingBottom` in `apps/mobile/app/capture.tsx` for the slimmer single-layer dock, and migrate `apps/mobile/app/__tests__/modal-and-detail-screens.test.tsx` (tests 7 & 7b) to assert explicit header target selection, single-layer dock presence, zero duplicated target controls, and full capture submission.

### D3 · 1-Tap Due Date Quick Actions in `MobileTaskQuickSheet`
- Add `updateTaskDueDate(task, dueDate)` to `apps/mobile/src/features/tasks/useMobileTaskActions.ts` using `taskMutations.update.mutateAsync({ taskId: task.id, patch: { dueDate }, baseVersion: task.version })`, invalidating task queries, firing light impact haptic, and showing a 5-second Undo toast.
- Upgrade `MobileTaskQuickSheet.tsx` (and wire `onUpdateDueDate` in `NativeTasksListParts.tsx`): replace the read-only due-date text with interactive 1-tap `MobileChip` controls (`testID="task-quick-due-today"`, `task-quick-due-tomorrow`, `task-quick-due-next-week`, and `task-quick-due-clear` when `task.dueDate !== null`), while strictly preserving the invariant that `schedule` (`scheduledDate`) patches never modify `dueDate` and `dueDate` patches never modify `scheduledDate`.

### D4 · Connect Clipboard Server-URL Detection & Calm Recovery Hints
- Add pure helper `extractClipboardServerUrl(rawText, currentServerUrl)` (reusing `normalizeServerBaseUrl` from `apps/mobile/src/lib/url.ts`, rejecting non-http(s) strings or URLs identical to `currentServerUrl` after normalization).
- In `apps/mobile/src/api/useConnectForm.ts`, safely probe `Clipboard.getStringAsync()` on mount (swallowing unavailable/permission errors gracefully) and expose `clipboardServerUrl` + `applyClipboardServerUrl()`.
- In `apps/mobile/src/features/connect/ConnectFormFields.tsx` and `apps/mobile/app/connect.tsx`:
  - Render a quiet 1-tap suggestion card (`testID="connect-clipboard-url-banner"`) below the Server URL input whenever a different valid clipboard URL is detected; tapping applies it directly to `serverUrl`.
  - Keep `EditText` ordering (`[0]` = Server URL, `[1]` = API Token) and `connect-auth-mode-segmented` / `connect-auth-mode-*` / Connect CTA label 100% intact for `e2e/mobile/android-smoke.ts`.
  - Under `displayedError`, render a concise recovery hint line guiding users to verify server host/port, local network reachability, or switch auth mode.

### D5 · Consistent Contextual Empty States Across Secondary Flows
- **Threads (`apps/mobile/app/threads.tsx`)**: Enhance `ThreadsListEmpty` with descriptive copy; when filtered to empty (while `allBindings.length > 0` or `adeFilter !== null`), provide a single clear CTA (`Reset Filter` / `清除筛选`) to restore all threads.
- **Inbox (`apps/mobile/src/features/inbox/InboxTriageList.tsx`, `apps/mobile/app/(tabs)/inbox.tsx`)**: Give the zero-item Inbox empty state a concise descriptive subtitle and a single primary CTA (`Quick Capture` → `/capture?target=inbox`, `testID="inbox-empty-capture-btn"`).
- **Tasks (`apps/mobile/src/features/tasks/NativeTasksListParts.tsx`, `NativeTasksList.tsx`)**: Give the zero-task empty state a concise descriptive subtitle and a single primary CTA (`New Task` opening `TaskCreateSheet`, `testID="tasks-empty-create-btn"`).

## Risks / Trade-offs

- **Spec Harness Wave Ordering**: Remember that `parallel_slices` requires a clean git integration tree; because all slices consume new symmetric `packages/i18n` keys, serializing the wave chain (`i18n+kv` → `search` → `capture` → `tasks` → `connect` → `empty-states` → `convergence`) or placing `parallel_slices` strictly before any serial mutations avoids worktree dirty-tree errors cleanly.
- **Android Smoke Contract**: `e2e/mobile/android-smoke.ts` and `e2e/mobile/android-smoke.test.ts` assert specific `connect-*`, `tabs-*`, `inbox-header`, `tasks-header`, `threads-header`, `EditText` order, and Capture CTA accessibility labels; all existing smoke selectors are preserved verbatim.
- **Route Shell Line Limits**: `app/search.tsx` (120L), `app/capture.tsx` (174L), `app/connect.tsx` (76L), `app/threads.tsx` (165L), `app/(tabs)/inbox.tsx` must all remain strictly `<= 220` lines.
