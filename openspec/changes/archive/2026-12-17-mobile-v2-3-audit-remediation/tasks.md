# Tasks: Mobile V2.3 Multi-Dimensional Audit Remediation

## Wave 1 · Foundation, i18n, Server/SDK/Sync-Engine Contracts (`w1_foundation_i18n_core`)
- [x] 1.1 Add symmetric `zh-CN`/`en-US` mobile i18n keys for all Waves keeping 100% key parity.
- [x] 1.2 Fix Server search (`entityType`/`projectId`), calendar timezone windows, task completion recurrence timezone, and direct Daily lookup.
- [x] 1.3 Fix SDK Daily cross-day guard (`keepPreviousData`, `resolveDailyTargetDoc`), search `entityTypeFilter`/`projectIdFilter`, Trash restore invalidation, Milestone replica fallback, expanded `inkadeInvalidations`, local-first enqueue/rollback, and task status helpers.
- [x] 1.4 Fix Sync-Engine `SQLITE_FULL` quota detection, rejection rollback / LWW rebase, conflict `blocked_by_dependency` visibility, and protocol recheck auto-sync.

## Wave 2 · Mobile Session Lifecycle, Auth Recovery, Purge, Sync & Theme Contrast (`w2_session_sync_isolation`)
- [x] 2.1 Fix 401 `SESSION_EXPIRED` recovery & `frozenGeneration` deadlock, nested `try/finally`, namespace normalization, workspace switch flush race, offline whoami fallback, and `PROTOCOL_MISMATCH_BLOCKED` catch.
- [x] 2.2 Fix fail-closed purge completeness, `THEME_PREFS_SYNC_META_KEY` cleanup + `ThemeProvider` reset, WebView clear propagation, and Android release security assertions.
- [x] 2.3 Implement TTL-bounded `pendingDeepLink` replay and PDF `#page=` preservation.
- [x] 2.4 Add `useMobileWriteAccess`, fix Toast default accent dot contrast, calibrate light/light-dimmed `warning` WCAG AA >= 4.5:1, and pre-wire test mock routes.

## Wave 3A–3D · Parallel Vertical Slices (`w3a`, `w3b`, `w3c`, `w3d`)
- [x] 3A Daily cross-day guard, Tasks state/schema/timezone, Agenda untimed chips & Modal serialization.
- [x] 3B Capture outbox binding, voice persistence, Inbox briefing/attention/anti-fake-zero & Threads cancel/release.
- [x] 3C Search filters/nodeId, Trash refresh/prune, Saved Views, Project/Milestone guards, `ProjectFormSheet` draft & serial Modal, Settings/Space Hub hardening.
- [x] 3D Editor crash-draft safety, WebView link/origin locks, Clip read-only guard, AI rewrite matching, authenticated PDF fetchBytes/cache, ADE deep-links, Outline commands & `prepare:mobile-editor`.

## Wave 4 · Primitives Craft, ESLint Guardrails & Test Harness (`w4_primitives_guards_convergence`)
- [x] 4.1 Fix `ConfirmActionSheet`, `ToastHost insideModal` KAV, primitive touch targets, surface-aware fade, `maxFontSizeMultiplier` + a11y, dock clearance, semantic token cleanup.
- [x] 4.2 Upgrade delayed-exit Modal & `fontScale`/viewport test harness and expand ESLint mobile architecture guardrails.
- [x] 4.3 Run convergence verification (`verify:mobile-editor`, `check:static`, `lint`, `typecheck`, test suite).

## Post-Wave Architectural Remediation & Code-Quality Closure (Pinned via Parent Oversight)
- [x] 5.1 Delete custom `apps/mobile/modules/inkade-media` (1,038L) and replace with official Expo SDK 58 MIT libraries (`expo-image-picker ~58.0.10`, `expo-image-manipulator ~58.0.16`, `expo-document-picker ~58.0.5`, `expo-audio ~58.0.12`, `expo-file-system ~58.0.18`); rewrite `native-media-adapter.ts` & `capture-media-executors.ts` for real end-to-end URI streaming upload (<=10 MiB, 2048px downsample + EXIF + JPEG) and keep `inkade-glass` & `InkadeSystemBarsModule` untouched.
- [x] 5.2 Harden `apps/mobile/modules/inkade-offline-shell` (`verifyDatabaseFilesRemoved` realpath SQLite dir boundary, `base64-js@1.5.1` or `<0` rejection in `decodeBase64ToUint8Array`, `performHttpRequest` response size cap, iOS `serveAttachment` `resolvingSymlinksInPath()`), replace `runtime-polyfills.ts` weak `Date.now()` fallback with `expo-crypto` / fail-closed, and migrate `zip-archive-codec.ts` to streaming `fflate@0.8.3` with DEFLATE ZIP-bomb guards.
- [x] 5.3 Fix `packages/sync-engine/src/core/engine-dead-letters.ts` (`discardBlockedMutation` `M1->M2->M3` chain deadlock & dangling `dependsOn`; `discardDeadLetter` cascade prune & `lastChecksumAt` reset) and deduplicate optimistic prune helpers in `rebase-replica.ts` (removing redundant `tx.getAllMutations()` scan).
- [x] 5.4 Fix `packages/sdk/src/react/sync/local-first-daily.ts` offline placeholder daily document eviction across settle/pull/reject/discard with regression tests, and preserve monotonic replica version + macrotask cache flush across Web and Mobile.
- [x] 5.5 Fix `apps/mobile/app/connect.tsx` render-phase `consumePendingDeepLink()`, `apps/mobile/app/+native-intent.tsx` `connecting`-state `pendingDeepLink` write, and sink `useMobileWriteAccess` permission rules into `@inkade/core` SSOT (fail-closed `isSpacePermitted`, aligned `canAppend*`/`canWrite*` naming).
- [x] 5.6 Split near-1000L lifecycle modules (`session-lifecycle.ts`, `session-lifecycle-escape.ts`, `mobile-session-lifecycle.ts`), encapsulate `LibraryTrashList` cache helper in `@inkade/sdk`, add `fallbackKey` to `formatErrorMessage`, fix `calendar-service.ts` offset-midnight `-1ns` & shared `sanitizeTimeZone`, and fix `useTodayLocalIso.ts` early-wake timer rescheduling.
- [x] 5.7 Re-run full `check:static`, uncached `lint`, `typecheck`, `verify:mobile-editor`, and full `bun run test` (5,052 pass, 0 fail across 942/942 files) after single-model read-only audit & fixes.
