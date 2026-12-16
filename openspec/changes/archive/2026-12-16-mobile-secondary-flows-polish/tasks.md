# Tasks — Pkg C · Mobile Secondary Flows Polish

Follow [design.md](./design.md) and [spec.md](./specs/mobile-secondary-flows-polish/spec.md). Strictly uphold `apps/mobile/app/** <= 220L`, `inkade-arch/no-raw-mobile-palette-tokens`, `check:i18n` 100% `zh-CN`/`en-US` symmetry, `check:knip` (`deadExports=0`), `e2e/mobile/android-smoke.test.ts` testID contracts, and zero DB DDL / Sync V3 / `packages/editor-host` changes.

## 1. Symmetric Bilingual Copy & KV Storage Foundation

- [ ] 1.1 Add `recentSearches: "inkade:mobile:recent-searches"` to `MOBILE_KV_KEYS` in `apps/mobile/src/storage/keys.ts` and remove it in `purgeMobileUserKvData()` (`apps/mobile/src/storage/session-purge.ts`), with unit test verification that session purge wipes recent searches.
- [ ] 1.2 Add 100% symmetric `zh-CN` / `en-US` i18n keys in `packages/i18n/src/locales/zh-CN/mobile.ts` and `packages/i18n/src/locales/en-US/mobile.ts` (and `apps/mobile/src/components/native/i18n-keys.ts` if referenced) for Search Recents / Recent Searches (`Today`, `This Week`, `Earlier`, clear recent searches), Capture target switcher, Task quick due-date clear/toast, Connect clipboard URL banner & error recovery hint, and Threads/Inbox/Tasks empty-state descriptions & CTAs.

## 2. Search Zero-Query Recents & Persisted Recent Searches

- [ ] 2.1 Create `apps/mobile/src/features/search/recent-searches.ts` (and unit tests) implementing KV-backed `loadRecentSearches`, `recordRecentSearch` (trim, case-insensitive dedupe, cap 8), `removeRecentSearch`, `clearRecentSearches`, and pure `groupRecentDocumentsByRecency(docs, now, kindFilter)` grouping non-trashed documents into Today / This Week / Earlier.
- [ ] 2.2 Upgrade `apps/mobile/app/search.tsx` (keeping `<= 220L`) and `apps/mobile/src/features/search/SearchResultsBody.tsx` (plus `SearchBarHeader.tsx` / `SearchResultRow.tsx` if needed for submit/open query recording) to display `search-recent-queries` + `search-recent-clear-btn` and `search-recent-docs` when `trimmedQuery.length === 0`, recording non-empty queries on submit or result open, and add component tests in `apps/mobile/src/features/search/`.

## 3. Quick Capture Single-Source Target Switcher & Single-Layer Glass Dock

- [ ] 3.1 Refactor `apps/mobile/src/features/capture/CaptureModalHeader.tsx` to replace the silently-cycling chevron pill with an explicit 3-option target switcher (`capture-target-segmented`, `capture-target-daily|inbox|clip`) while keeping `capture-cancel-btn` and `capture-submit-btn` (`Save Capture` / `立即保存` accessibility label).
- [ ] 3.2 Refactor `apps/mobile/src/features/capture/CaptureAccessoryToolbar.tsx` and `apps/mobile/app/capture.tsx` (keeping `<= 220L`) to delete the duplicated top target chip row and collapse the 2-layer dock into a slim single-layer glass dock (`capture-single-layer-dock`) integrating `capture-dock-space-pill` (for non-daily) + formatting/trigger tools in `capture-format-capsule` (and space-only in `clip` mode), adjusting `resolveScrollPaddingBottom`.
- [ ] 3.3 Update `apps/mobile/app/__tests__/modal-and-detail-screens.test.tsx` (tests 7 & 7b) and capture unit tests to assert explicit header target selection, single-layer dock, zero duplicated target controls, and end-to-end submission.

## 4. Tasks Quick Sheet 1-Tap Due Date Actions

- [ ] 4.1 Add `updateTaskDueDate` (patching only `{ dueDate }` with 5s Undo toast + query invalidation + haptic) to `apps/mobile/src/features/tasks/useMobileTaskActions.ts`.
- [ ] 4.2 Upgrade `apps/mobile/src/features/tasks/MobileTaskQuickSheet.tsx` and wire `onUpdateDueDate` in `apps/mobile/src/features/tasks/NativeTasksListParts.tsx` so the Due Date section renders interactive 1-tap `Today` / `Tomorrow` / `Next Week` / `Clear` chips (`task-quick-due-today|tomorrow|next-week|clear`) strictly orthogonal to `scheduledDate`, and add unit/component tests in `apps/mobile/src/features/tasks/`.

## 5. Connect Clipboard URL Detection & Calm Recovery Guidance

- [ ] 5.1 Add pure `extractClipboardServerUrl(rawText, currentServerUrl)` helper and safe clipboard probing + `applyClipboardServerUrl` in `apps/mobile/src/api/useConnectForm.ts` (reusing `normalizeServerBaseUrl`, gracefully handling clipboard failures).
- [ ] 5.2 Render `connect-clipboard-url-banner` and concise error recovery guidance in `apps/mobile/src/features/connect/ConnectFormFields.tsx` and `apps/mobile/app/connect.tsx` (keeping `<= 220L`, preserving `EditText` order `[0]=URL / [1]=Token` and all `connect-auth-mode-*` testIDs), and add unit/component tests.

## 6. Secondary Empty States Polish & Full Convergence Gates

- [ ] 6.1 Polish empty states in `apps/mobile/app/threads.tsx` (`<= 220L`, descriptive copy + filter-reset CTA when filtered), `apps/mobile/src/features/inbox/InboxTriageList.tsx` & `apps/mobile/app/(tabs)/inbox.tsx` (`<= 220L`, descriptive subtitle + `inbox-empty-capture-btn` CTA to `/capture?target=inbox`), and `apps/mobile/src/features/tasks/{NativeTasksList,NativeTasksListParts}.tsx` (descriptive subtitle + `tasks-empty-create-btn` CTA opening `TaskCreateSheet`), with regression tests.
- [ ] 6.2 Run full convergence verification gates: `bun run check:static`, uncached `bun run lint`, `bun run typecheck`, `bun test apps/mobile/ packages/i18n/ e2e/mobile/android-smoke.test.ts`, and full `bun run test` (running `bun run build:plugins` if full test run dirties ADE bridge artifact parity).