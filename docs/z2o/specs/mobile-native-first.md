# Living Spec · Native-First Enterprise Mobile Workspace (`mobile-native-first`)

- **Gate**: `G5_verify_compound` **PASSED** (branch `feat/mobile-native-first` off `main@51b7c9b9`; V1 **32/32 screens** + V2 competitor-inspired upgrade **17/17 screens** all converged to **`0 P0 / 0 P1 / 0 P2`** on Android 15 ARM64 Release APK; full CI **1,745/1,745** unit + **103/103** Playwright E2E; iOS honestly `blocked` pending Xcode host)
- **Upstream Contracts**: `docs/archive/PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md`, `docs/archive/UNIVERSAL-PRIMITIVES-UX-SPEC.md`, `docs/UX-DESIGN-SYSTEM.md`, `docs/MOBILE-ARCHITECTURE.md`（历史归档：`docs/archive/MOBILE-NATIVE-ARCHITECTURE-PLAN.md`）, `docs/DEVELOPMENT-STANDARDS.md` §5

## 1. Purpose & Primitives

Replace Inkade's WebView-wrapped desktop mobile shell (`apps/mobile/app/web.tsx`) with a **Native-First React Native (Expo 58 / RN 0.88 Fabric)** enterprise mobile companion that shares 100% of zero-DOM domain, sync, SDK, and i18n logic while delivering 16–17pt native typography, native navigation/sheets/gestures, 4-tier rich-text rendering, and a prewarmed stripped `Editor-Only` WebView canvas with native dual-mode keyboard toolbars for heavy dual-engine editing (`Article` + `Outline`).

Maps directly to Inkade's 6 Universal Primitives (`G1`–`G6`):
- `G1`: Bottom-sheet batch marginalia & annotation review inside `doc/[docId]`.
- `G2`: Global Highlights Feed natively rendered in `Library` via `NativeRichText`.
- `G3`: Low-friction Quick Capture `formSheet` (`<150ms`) with voice-transcript toggle support and keyboard toolbar.
- `G4`: Pull-only silent contextual resurfacing (`<=3` items, zero popups) inside `Daily` and `doc/[docId]` sheet.
- `G5`: Transparent offline sync/conflict management (`ConflictResolutionSheet`) and diagnostics.
- `G6`: Omnimodal Share Intent + `<300ms` optimistic offline outbox capture.

## 2. Behavior & Edge Cases

- **4 Native Tabs + Thumb-Zone Quick Capture**: `Daily` · `Inbox` · `Library` · `Threads` + global `+` Quick Capture button (`formSheet`) + top-pinned `0ms` SQLite FTS5 Search modal.
- **Typography & Ergonomics**: Body/prose `16.5–17pt` (`lineHeight 1.65`), row titles `16pt`, secondary `14.5pt`, metadata `>= 13pt` (zero `<13pt` interactive/body copy); touch targets `>= 44pt (iOS) / 48dp (Android)`; Android 15 edge-to-edge + keyboard avoidance via `react-native-keyboard-controller`.
- **Read Mode Default / Explicit Edit Mode**: Opening any document lands in Read Mode (auto-hiding chrome on scroll, tap to toggle; TOC Sheet, Annotations/Backlinks Sheet, Aa Typography/Skin Sheet, Edit FAB). Explicit Edit Mode mounts native `KeyboardToolbar` (`Article` vs `Outline` modes) + native bottom-sheet completions for `[[`, `#`, `/`.
- **Offline-First & Multi-Principal Safety**: Zero-blank-screen cold boot from local `expo-sqlite` Replica; optimistic writes queue to Outbox and flush on reconnect; Server A -> B switch purges SQLite registries, `whoamiCache`, and WebView storage atomically.
- **Appearance Sync**: Canonical zero-DOM `4 Surface × 4 Accent × 10 Skin` semantic tokens in `@inkade/core` synced via `useInkadePreferences`; native shell uses crisp semantic surface/accent/radius tokens while `Editor-Only` WebView renders full 10 skins with zero flash.

## 3. Verification Contract (`must_haves`)

### Truths
1. Launching the Android 15 Release APK enters native `/(tabs)/daily` (when connected) or `/connect` with zero WebView chrome wrapper, `>= 16pt` readable list/body typography, and `0` logcat crashes.
2. All 4 native tabs (`Daily`, `Inbox`, `Library`, `Threads`), native `Search` (`0ms` FTS5), native `Quick Capture` (`<150ms` `formSheet`), native `Tasks` & `Highlights` views, and native `Settings` / `ConflictResolutionSheet` work end-to-end online and offline via `InkadeSdkProvider` + `SyncEngineProvider` + `expo-sqlite`.
3. Opening any Article or Outline document (`doc/[docId]`) renders cleanly in Read Mode via the stripped `/mobile-editor/$docId` offline canvas with zero desktop chrome (`TopHeaderBar`, `MobileNavChrome`, `Sidebar`), supports TOC/Annotations/Aa sheets, and enters Edit Mode with working native `KeyboardToolbar` (including Outline indent/outdent/move/zoom) and zero data loss on save/reload/background.
4. `packages/core` remains 100% zero-DOM / zero-`@inkade/i18n`; `apps/mobile` has zero imports from `@inkade/ui`, `@inkade/editor`, or `apps/web`; all deps pass `check:licenses` (MIT/Apache-2.0/BSD/ISC only); `zh-CN`/`en-US` pass `check:i18n` 100%.
5. Adversarial UI/UX visual QA on real Android 15 Release APK screenshots converges to `0 P0 / 0 P1 / 0 P2`, followed by Gate 5 live bug-hunt convergence and full repo CI green (`check:static`, `lint`, `typecheck`, `test`, `test:e2e`).

### Artifacts
- `packages/core/src/{markdown/inline-tokenizer.ts,markdown/block-specs.ts,markdown/syntax-wikilink.ts,triggers/trigger-detection.ts,outline/outline-helpers.ts,track-changes/diff-model.ts,theme/appearance-tokens.ts,mobile-bridge.ts}`
- `apps/web/src/features/mobile-editor/` + `/mobile-editor/$docId` route in `apps/web/src/router/`
- `apps/mobile/app/{(tabs)/_layout.tsx,(tabs)/daily.tsx,(tabs)/inbox.tsx,(tabs)/library.tsx,(tabs)/threads.tsx,doc/[docId].tsx,search.tsx,capture.tsx,settings.tsx,tasks.tsx}`
- `apps/mobile/src/{components/native/,editor/,theme/,providers/}`

### Wiring
- `packages/editor` imports extracted zero-DOM modules from `@inkade/core` (zero duplicate copies).
- `apps/mobile/app/_layout.tsx` mounts `KeyboardProvider`, `InkadeMobileThemeProvider`, `InkadeSdkProvider`, `SyncEngineProvider`, and `EditorCanvasPreloadProvider`.
- `apps/mobile/app/index.tsx` & `+native-intent.tsx` route directly to native tabs, `/doc/[docId]`, and `/capture` (legacy full-page `app/web.tsx` removed in Wave 4).

## 4. Decision Log
- **2026-12-08 · Approved Autonomous Defaults**:
  - Bottom Navigation: 4 Native Tabs (`Daily / Inbox / Library / Threads`) + Thumb-Zone `+` Quick Capture + Top `0ms` FTS5 Search (`Tasks` embedded in `Daily` Focus + `Library` view + `/tasks`).
  - Styling Engine: Zero-Babel, zero-C++ memoized `InkadeMobileThemeProvider` + `createMobileStyles` backed by canonical `@inkade/core` `appearance-tokens.ts` (chosen over `react-native-unistyles` Nitro C++ / Babel plugin to guarantee 100% `bun test` + RN 0.88 R8 build reliability with zero re-render overhead).
  - Skin Strategy: Native shell syncs canonical `4 Surface × 4 Accent` + skin semantic ground/card/border/radius tokens (preserving system native feel); `Editor-Only` WebView syncs full 10 Control UI skins.
  - Runtime Target: Android 15 ARM64 Release APK on isolated read-only `emulator-5556` (`g1scan -gpu host`) because host Xcode iOS Simulator runtime is unavailable; physical phone `833d282b` strictly untouched.
